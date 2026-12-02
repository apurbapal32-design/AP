import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer, WebSocket } from 'ws';
import {
  addSpecialOffDay,
  getBrokerSchedule,
  getISTDateParts,
  getSpecialOffDays,
  removeSpecialOffDay,
} from './istClock';
import { getNineRulesSummary } from './rulesEngine';
import { MarketUniverseStore } from './universeLoader';
import { IndependentEntryPlanEngine } from './entryPlanEngine';
import { AllScannersEngine } from './scannersEngine';

export interface CreateAppServerOptions {
  enableViteDev?: boolean;
  listen?: boolean;
  port?: number;
  host?: string;
  assetBaseDirs?: string[];
}

function findExistingFile(baseDirs: string[], relPath: string): string | null {
  for (const dir of baseDirs) {
    const full = path.join(dir, relPath);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
  }
  return null;
}

export async function createAppServer(options: CreateAppServerOptions = {}) {
  const enableViteDev = options.enableViteDev ?? process.env.NODE_ENV !== 'production';
  const listen = options.listen ?? true;
  const port = Number(options.port ?? process.env.PORT ?? 3000);
  const host = options.host ?? '0.0.0.0';
  const assetBaseDirs = options.assetBaseDirs?.length ? options.assetBaseDirs : [process.cwd()];

  const app = express();
  app.use(express.json({ limit: '2mb' }));

  const store = new MarketUniverseStore(assetBaseDirs);
  const scanners = new AllScannersEngine(store);
  const entryPlan = new IndependentEntryPlanEngine(store, (ev) => {
    scanners.pushNotification(ev);
  });

  // Prime engines on boot
  scanners.syncFleetPositions();
  entryPlan.scan(scanners.getCrossScannerRecsBySymbol());

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true });
  const subscribedSockets = new Set<WebSocket>();

  httpServer.on('upgrade', (request, socket, head) => {
    const urlPath = (request.url || '').split('?')[0];
    if (urlPath === '/ws/market') {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    }
  });

  wss.on('connection', (ws) => {
    subscribedSockets.add(ws);
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg?.type === 'subscribe') {
          ws.send(
            JSON.stringify({
              type: 'subscribed',
              count: Array.isArray(msg.symbols) ? msg.symbols.length : 0,
              upstoxConnected: store.upstox.connected,
            })
          );
        }
      } catch {
        // Ignore malformed WS messages
      }
    });
    ws.on('close', () => {
      subscribedSockets.delete(ws);
    });
  });

  const broadcastWs = (payload: Record<string, unknown>) => {
    if (subscribedSockets.size === 0) return;
    const text = JSON.stringify(payload);
    for (const ws of subscribedSockets) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(text);
      }
    }
  };

  let lastFlushedDate = '';
  const tickTimer = setInterval(() => {
    const now = new Date();
    const ist = getISTDateParts(now);
    const sched = getBrokerSchedule(now);

    if (sched.isMidnightFlushWindow && lastFlushedDate !== ist.dateStr) {
      lastFlushedDate = ist.dateStr;
      scanners.resetForMidnight(ist.dateStr);
      entryPlan.resetForMidnight(ist.dateStr);
      broadcastWs({ type: 'midnight_purge', dateIST: ist.dateStr, timeIST: ist.timeStr });
      return;
    }

    if (sched.isLiveMarket) {
      store.stepLivePrices(true);
      scanners.syncFleetPositions(now);
      entryPlan.scan(scanners.getCrossScannerRecsBySymbol(), now);

      const sampleIdx = store.indices['NSE:NIFTY50-INDEX'];
      if (sampleIdx) {
        broadcastWs({
          type: 'tick',
          tick: {
            symbol: sampleIdx.fyers,
            ltp: sampleIdx.ltp,
            ch: sampleIdx.ch,
            chp: sampleIdx.chp,
            timeIST: ist.timeStr,
          },
        });
      }
    }
  }, 5000);

  // Helper: sync header token if provided
  const maybeSyncHeaderToken = (req: Request) => {
    const hdr = String(req.headers['x-upstox-access-token'] || '').trim();
    if (hdr.length >= 15 && hdr !== store.upstox.accessToken && !store.upstox.connected) {
      store.verifyUpstoxToken(hdr).catch(() => {});
    }
  };

  // =========================================================================
  // HEALTH & 9-RULES DIAGNOSTICS
  // =========================================================================
  app.get('/api/health', (_req, res) => {
    const sched = getBrokerSchedule();
    res.json({
      status: 'ok',
      service: 'Nifty200 Intraday AI Scanner',
      universeCount: store.stocks.length,
      upstoxConnected: store.upstox.connected,
      istDate: sched.dateIST,
      istTime: sched.timeIST,
      phaseLabel: sched.phaseLabel,
    });
  });

  app.get('/api/rules/audit', (_req, res) => {
    const recsMap = scanners.getCrossScannerRecsBySymbol();
    const ep = entryPlan.scan(recsMap);
    const fleet = scanners.getFleet20Report();
    const btst = scanners.getBtstScan();
    const mcx = scanners.getMcxScan();
    const indices = scanners.getIndicesScan('5m');
    const orderFlow = scanners.getOrderFlowScan();
    const priceAction = scanners.getPriceActionScan();
    const smc = scanners.getSmartMoneyConceptsScan('15m');
    const replay = entryPlan.runHistoricalReplay();

    const confirmedAll = [...ep.confirmedBuy, ...ep.confirmedSell];
    const rule2Pass = ep.confirmedBuy.length <= 10 && ep.confirmedSell.length <= 10;
    const rule3Pass = confirmedAll.every((r) => r.rvol > 2.0 && r.xTimeVol > 1.0 && r.adx >= 25.0);
    const rule6Pass = confirmedAll.every(
      (r) => r.rule6Locked && r.firstListedAt !== '--' && r.entryPrice > 0 && r.stopLoss > 0 && r.target1 > 0
    );
    const rule7Pass = confirmedAll.every(
      (r) =>
        r.rule7Locked &&
        ['ACTIVE', 'TARGET_1_HIT', 'TARGET_2_HIT', 'TARGET_3_HIT', 'SL_HIT'].includes(r.outcomeStatus)
    );

    res.json({
      status: 'ok',
      nineRules: getNineRulesSummary(),
      entryPlanAudit: {
        counts: ep.counts,
        rule2CapPass: rule2Pass,
        rule3ThresholdsPass: rule3Pass,
        rule6ImmutableLevelsPass: rule6Pass,
        rule7OutcomeTrackingPass: rule7Pass,
        historicalReplayPass: replay.passed,
      },
      scannersAudit: {
        fleet20Count: fleet.scanners.length,
        fleet20ManagedPositions: fleet.fleetSummary.totalManagedPositions,
        btstUp: btst.upPicks.length,
        btstDown: btst.downPicks.length,
        mcxSignals: mcx.signals.length,
        indicesSignals: indices.signals.length,
        orderFlowUp: orderFlow.upPicks.length,
        orderFlowDown: orderFlow.downPicks.length,
        priceActionQualified: priceAction.qualifiedCount,
        smcQualified: smc.qualifiedCount,
      },
    });
  });

  // =========================================================================
  // ENTRY PLAN SCANNER (RULES 1-9)
  // =========================================================================
  app.get('/api/entry-plan/scan', (req, res) => {
    maybeSyncHeaderToken(req);
    const recsMap = scanners.getCrossScannerRecsBySymbol();
    const report = entryPlan.scan(recsMap);
    res.json(report);
  });

  app.post('/api/entry-plan/replay', (_req, res) => {
    res.json(entryPlan.runHistoricalReplay());
  });

  // =========================================================================
  // MARKET SCHEDULE & SPECIAL OFF-DAYS
  // =========================================================================
  app.get('/api/market-schedule', (_req, res) => {
    const sched = getBrokerSchedule();
    res.json({ status: 'ok', ...sched });
  });

  app.get('/api/market/special-off-days', (_req, res) => {
    res.json({ status: 'ok', offDays: getSpecialOffDays() });
  });

  app.post('/api/market/special-off-days', (req, res) => {
    const { date, reason } = req.body || {};
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      res.status(400).json({ status: 'error', message: 'Valid YYYY-MM-DD date required' });
      return;
    }
    const added = addSpecialOffDay(String(date), String(reason || 'Special Market Off Day'));
    res.json({ status: 'ok', added, offDays: getSpecialOffDays(), schedule: getBrokerSchedule() });
  });

  app.delete('/api/market/special-off-days/:date', (req, res) => {
    const removed = removeSpecialOffDay(req.params.date);
    res.json({ status: 'ok', removed, offDays: getSpecialOffDays(), schedule: getBrokerSchedule() });
  });

  // =========================================================================
  // SESSION STATUS, SCAN RESULTS, TRIGGER & MIDNIGHT RESET
  // =========================================================================
  app.get('/api/scan/session-status', (_req, res) => {
    const sched = getBrokerSchedule();
    res.json({
      status: 'ok',
      currentDateIST: sched.dateIST,
      currentTimeIST: sched.timeIST,
      weekdayIST: sched.weekday,
      isMidnightCleared: scanners.isCleared(),
      isMarketOffDay: sched.isMarketOffDay,
      isScanWindowOpen: sched.isScanWindowOpen,
      lastScanDateIST: scanners.getLastScanDateIST(),
      stocksCount: store.stocks.length,
      brokerSchedule: sched,
    });
  });

  app.post('/api/scan/reset-midnight', (_req, res) => {
    const ist = getISTDateParts();
    scanners.resetForMidnight(ist.dateStr);
    entryPlan.resetForMidnight(ist.dateStr);
    broadcastWs({ type: 'midnight_purge', dateIST: ist.dateStr, timeIST: ist.timeStr });
    res.json({ status: 'ok', flushed: true, dateIST: ist.dateStr, timeIST: ist.timeStr });
  });

  const buildScanResultsPayload = () => {
    const ist = getISTDateParts();
    const sched = getBrokerSchedule();
    const isCleared = scanners.isCleared();
    if (isCleared) {
      return {
        status: 'ok',
        isMidnightCleared: true,
        istDate: ist.dateStr,
        istTime: ist.timeStr,
        stocks: [],
        results: [],
      };
    }

    const ep = entryPlan.scan(scanners.getCrossScannerRecsBySymbol());
    const epBySym = new Map(ep.universeRows.map((r) => [r.symbol, r]));

    const stocks = store.stocks.map((s) => {
      const epRow = epBySym.get(s.symbol);
      return {
        symbol: s.symbol,
        name: s.name,
        fyers: s.fyers,
        sector: s.sector,
        sector_pct: s.sector_pct,
        price: s.price,
        ltp: s.price,
        pct_change: s.pct_change,
        changePercent: s.pct_change,
        rvol: s.rvol,
        x_time_vol: s.x_time_vol,
        xTimeVol: s.x_time_vol,
        adx: s.adx,
        atp: s.atp,
        vwap: s.atp,
        clv: s.clv,
        delta: s.delta,
        turnover_cr: s.turnover_cr,
        volume: s.volume,
        volume_str: s.volume_str,
        oi: s.oi,
        oi_raw: s.oi_raw,
        oi_chg_pct: s.oi_chg_pct,
        buildup: s.buildup,
        put_writing_strike: s.put_writing_strike,
        call_writing_strike: s.call_writing_strike,
        pcr: s.pcr,
        iv: s.iv,
        ivp: s.ivp,
        day_high: s.day_high,
        day_low: s.day_low,
        listedAt: epRow?.firstListedAt || '--',
        signalListedAt: epRow?.firstListedAt || '--',
        fixedEntryPrice: epRow?.entryPrice || 0,
        fixedStopLoss: epRow?.stopLoss || 0,
        fixedTarget1: epRow?.target1 || 0,
        fixedTarget2: epRow?.target2 || 0,
        fixedTarget3: epRow?.target3 || 0,
        rule6Locked: epRow?.rule6Locked || false,
        rule7Locked: epRow?.rule7Locked || false,
        rule7Status: epRow?.outcomeStatus || 'NO_SIGNAL',
        rule7Badge: epRow?.outcomeBadge || '',
        rule7OutcomeTime: epRow?.outcomeTimeIST || null,
        rule7OutcomePrice: epRow?.outcomePrice ?? null,
        rule7FinalClosed: epRow?.finalClosed || false,
        scannerRecs: epRow?.scannerRecs || [],
      };
    });

    return {
      status: 'ok',
      isMidnightCleared: false,
      isScanWindowOpen: sched.isScanWindowOpen,
      istDate: ist.dateStr,
      istTime: ist.timeStr,
      count: stocks.length,
      stocks,
      results: stocks,
    };
  };

  app.get('/api/scan/results', (_req, res) => {
    res.json(buildScanResultsPayload());
  });

  app.post('/api/scan/trigger', (_req, res) => {
    entryPlan.clearFlushFlag();
    scanners.resumeFleet();
    scanners.syncFleetPositions();
    const payload = buildScanResultsPayload();
    broadcastWs({ type: 'scan_update', dateIST: payload.istDate, timeIST: payload.istTime });
    res.json(payload);
  });

  // =========================================================================
  // MARKET QUOTES & L2 BID-ASK DEPTH (RULE 5: ZERO FAKE DEPTH)
  // =========================================================================
  app.get('/api/market/quotes', (req, res) => {
    maybeSyncHeaderToken(req);
    const sched = getBrokerSchedule();
    const quotes: Record<string, any> = {};
    for (const s of store.stocks) {
      quotes[s.symbol] = {
        symbol: s.symbol,
        ltp: s.price,
        price: s.price,
        ch: s.abs_change,
        chp: s.pct_change,
        pct_change: s.pct_change,
        open: s.open,
        high: s.day_high,
        low: s.day_low,
        prev_close: s.prev_close,
        volume: s.volume,
        atp: s.atp,
        rvol: s.rvol,
        x_time_vol: s.x_time_vol,
        adx: s.adx,
      };
    }
    res.json({
      status: 'ok',
      source: store.upstox.feedSource,
      upstoxConnected: store.upstox.connected,
      isLiveMarket: sched.isLiveMarket,
      isScanWindowOpen: sched.isScanWindowOpen,
      brokerMarketStatus: sched.brokerMarketStatus,
      istTime: sched.timeIST,
      quotes,
      indices: store.indices,
    });
  });

  app.get('/api/market/bid-ask', (req, res) => {
    maybeSyncHeaderToken(req);
    const connStatus = store.upstox.connected ? 'CONNECTED' : 'DISCONNECTED';
    const symbols: Record<string, any> = {};
    for (const s of store.stocks) {
      symbols[s.symbol] = {
        symbol: s.symbol,
        isDepthLive: s.is_depth_live,
        connectionStatus: s.is_depth_live ? 'CONNECTED' : connStatus,
        bestBidPrice: s.best_bid_price,
        bestBidQty: s.best_bid_qty,
        bestAskPrice: s.best_ask_price,
        bestAskQty: s.best_ask_qty,
        totalBid: s.total_bid,
        totalAsk: s.total_ask,
        bidAskDiff: s.bid_ask_diff,
        bidAskRatio: s.bid_ask_ratio,
        buyingPressurePct: s.buying_pressure_pct,
        sellingPressurePct: s.selling_pressure_pct,
        pressureStatus: s.pressure_status,
        dataTimestampIST: s.depth_timestamp_ist,
      };
    }
    res.json({
      status: 'ok',
      connectionStatus: connStatus,
      upstoxConnected: store.upstox.connected,
      market: {
        isDepthLive: false,
        connectionStatus: connStatus,
        bidAskRatio: null,
        buyingPressurePct: null,
        sellingPressurePct: null,
      },
      symbols,
    });
  });

  // =========================================================================
  // UPSTOX BROKER INTEGRATION (RULE 5)
  // =========================================================================
  app.get('/api/upstox/status', (req, res) => {
    maybeSyncHeaderToken(req);
    const u = store.upstox;
    res.json({
      status: 'ok',
      connected: u.connected,
      upstoxConnected: u.connected,
      feedSource: u.feedSource,
      userName: u.userName || 'Disconnected',
      userEmail: u.userEmail || '',
      latencyMs: u.latencyMs,
      lastVerifiedAt: u.lastVerifiedAt,
      lastSyncedDateIST: u.lastSyncedDateIST || getISTDateParts().dateStr,
      masterContractsCount: u.masterContractsCount,
      mcxContractsCount: u.mcxContractsCount,
    });
  });

  app.post('/api/upstox/config', async (req, res) => {
    const { accessToken, apiKey, apiSecret } = req.body || {};
    const state = await store.verifyUpstoxToken(String(accessToken || ''), apiKey, apiSecret);
    res.json({
      status: 'ok',
      connected: state.connected,
      upstoxConnected: state.connected,
      feedSource: state.feedSource,
      userName: state.userName,
      latencyMs: state.latencyMs,
      message: state.connected
        ? 'Upstox API v2 connected & verified.'
        : 'Token could not be verified with Upstox API v2 (check token expiry or permissions).',
    });
  });

  app.get('/api/upstox/auth-url', (req, res) => {
    const apiKey = String(req.query.apiKey || store.upstox.apiKey || '').trim();
    const hostHeader = req.headers.host || `localhost:${port}`;
    const proto = req.headers['x-forwarded-proto'] || 'https';
    const redirectUri = `${proto}://${hostHeader}/api/upstox/callback`;
    if (!apiKey) {
      res.status(400).json({ status: 'error', message: 'Upstox API Key required' });
      return;
    }
    const authUrl = `https://api.upstox.com/v2/login/authorization/dialog?response_type=code&client_id=${encodeURIComponent(apiKey)}&redirect_uri=${encodeURIComponent(redirectUri)}`;
    res.json({ status: 'ok', authUrl, redirectUri });
  });

  app.get('/api/upstox/callback', (req, res) => {
    const code = String(req.query.code || '');
    res.send(`<html><body style="background:#070b14;color:#e2e8f0;font-family:sans-serif;padding:32px;"><h2>Upstox Authorization Received</h2><p>Auth code captured (${code ? 'OK' : 'Missing'}). You may close this window and paste your Upstox Access Token in the terminal modal.</p></body></html>`);
  });

  app.post('/api/upstox/disconnect', (_req, res) => {
    store.disconnectUpstox();
    res.json({ status: 'ok', connected: false, upstoxConnected: false });
  });

  app.post('/api/upstox/master/sync', (_req, res) => {
    const ist = getISTDateParts();
    store.upstox.lastSyncedDateIST = ist.dateStr;
    res.json({
      status: 'ok',
      syncedDateIST: ist.dateStr,
      equityContracts: store.stocks.length,
      mcxContracts: store.upstox.mcxContractsCount,
    });
  });

  // =========================================================================
  // 20 SCANNERS × 20 AI AGENTS FLEET & DUAL AI DESK
  // =========================================================================
  app.get('/api/scanners/fleet-20', (_req, res) => {
    res.json(scanners.getFleet20Report());
  });

  app.post('/api/scanners/fleet-20/autonomous-optimization/bulk', (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    res.json(scanners.setAutonomousOptBulk(enabled));
  });

  app.post('/api/scanners/fleet-20/:scannerId/autonomous-optimization', (req, res) => {
    const enabled = Boolean(req.body?.enabled);
    res.json(scanners.setAutonomousOpt(req.params.scannerId, enabled));
  });

  app.post('/api/scanners/fleet-20/global-reset', (_req, res) => {
    res.json(scanners.globalResetFleet());
  });

  app.post('/api/scanners/fleet-20/resume', (_req, res) => {
    res.json(scanners.resumeFleet());
  });

  app.get('/api/ai-agent/desk', (_req, res) => {
    res.json(scanners.getDualAiDeskReport());
  });

  // =========================================================================
  // ALL SPECIALIZED & DEDICATED SCANNER ROUTES
  // =========================================================================
  app.get('/api/btst-scanner/scan', (_req, res) => {
    res.json(scanners.getBtstScan());
  });

  app.get('/api/mcx/scan', (_req, res) => {
    res.json(scanners.getMcxScan());
  });

  app.get('/api/indices-scanner/scan', (req, res) => {
    const tf = String(req.query.timeframe || '5m');
    res.json(scanners.getIndicesScan(tf));
  });

  app.get('/api/order-flow-scanner/scan', (_req, res) => {
    res.json(scanners.getOrderFlowScan());
  });

  app.get('/api/price-action/scan', (req, res) => {
    const capital = Number(req.query.capital || 100000);
    const riskPct = Number(req.query.riskPct || 1.0);
    res.json(scanners.getPriceActionScan(capital, riskPct));
  });

  app.get('/api/smart-money-concepts/scan', (req, res) => {
    const tf = String(req.query.timeframe || '15m');
    const capital = Number(req.query.capital || 100000);
    const riskPct = Number(req.query.riskPct || 1.0);
    res.json(scanners.getSmartMoneyConceptsScan(tf, capital, riskPct));
  });

  app.get('/api/apex-alpha/scan', (req, res) => {
    const capital = Number(req.query.capital || 100000);
    const riskPct = Number(req.query.riskPct || 1.0);
    res.json(scanners.getApexAlphaScan(capital, riskPct));
  });

  app.get('/api/gtf3/scan', (req, res) => {
    const capital = Number(req.query.capital || 100000);
    const riskPct = Number(req.query.riskPct || 1.0);
    res.json(scanners.getGtf3Scan(capital, riskPct));
  });

  app.get('/api/intraday-stock/scan', (req, res) => {
    const capital = Number(req.query.capital || 100000);
    const riskPct = Number(req.query.riskPct || 1.0);
    res.json(scanners.getIntradayStockScan(capital, riskPct));
  });

  app.get('/api/claude-fno/scan', (req, res) => {
    const capital = Number(req.query.capital || 100000);
    const dailyLossPct = Number(req.query.dailyLossPct || 0);
    res.json(scanners.getClaudeFnoScan(capital, dailyLossPct));
  });

  app.get('/api/top-momentum/scan', (_req, res) => {
    res.json(scanners.getTopMomentumScan());
  });

  app.get('/api/money-flow/scan', (_req, res) => {
    res.json(scanners.getMoneyFlowScan());
  });

  app.get('/api/most-active-fno/scan', (req, res) => {
    const tf = String(req.query.timeframe || '5m');
    res.json(scanners.getMostActiveFnoScan(tf));
  });

  app.get('/api/muhurat-flow/scan', (_req, res) => {
    res.json(scanners.getMuhuratFlowScan());
  });

  app.get('/api/ai-assistant/10-skills', (_req, res) => {
    res.json(scanners.get10SkillsReport());
  });

  app.get('/api/sentinel/status', (_req, res) => {
    res.json(scanners.getSentinelStatus());
  });

  app.post('/api/sentinel/heal', (_req, res) => {
    res.json(scanners.triggerSentinelHeal());
  });

  app.get('/api/notifications/events', (req, res) => {
    const since = Number(req.query.since || 0);
    const snapshot = String(req.query.snapshot || '') === '1';
    res.json(scanners.getNotifications(since, snapshot));
  });

  // =========================================================================
  // AI TRADE JOURNAL
  // =========================================================================
  app.get('/api/ai-journal/status', (_req, res) => {
    res.json(scanners.getAiJournalStatus());
  });

  app.post('/api/ai-journal/scan', (_req, res) => {
    res.json(scanners.runAiJournalScan());
  });

  app.post('/api/ai-journal/config', (req, res) => {
    res.json(scanners.updateAiJournalConfig(req.body || {}));
  });

  app.post('/api/ai-journal/manual', (req, res) => {
    res.json(scanners.addManualJournalTrade(req.body || {}));
  });

  app.post('/api/ai-journal/close', (req, res) => {
    res.json(scanners.closeJournalTrade(String(req.body?.id || '')));
  });

  // =========================================================================
  // DIRECT STATIC ASSETS (quant_screener_dashboard.html, manifest, favicon)
  // =========================================================================
  app.get('/quant_screener_dashboard.html', (_req, res) => {
    const filePath = findExistingFile(assetBaseDirs, 'quant_screener_dashboard.html');
    if (!filePath) {
      res.status(404).send('Dashboard HTML not found');
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(filePath);
  });

  app.get('/manifest.webmanifest', (_req, res) => {
    res.json({
      name: 'Nifty200 Intraday AI Scanner',
      short_name: 'Muhurat Scanner',
      start_url: '/',
      display: 'standalone',
      background_color: '#070410',
      theme_color: '#0b1120',
    });
  });

  app.get('/favicon.ico', (_req, res) => {
    const icon = findExistingFile(assetBaseDirs, 'favicon.ico');
    if (icon) {
      res.sendFile(icon);
      return;
    }
    res.status(204).end();
  });

  // =========================================================================
  // VITE DEV MIDDLEWARE OR PRODUCTION STATIC DIST
  // =========================================================================
  let viteServer: any = null;
  if (enableViteDev) {
    const { createServer: createViteServer } = await import('vite');
    viteServer = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR === 'true' ? false : { server: httpServer },
      },
      appType: 'spa',
    });
    app.use(viteServer.middlewares);
  } else {
    const distDir = path.join(assetBaseDirs[0], 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (req: Request, res: Response, next) => {
        if (req.path.startsWith('/api/')) return next();
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  if (listen) {
    await new Promise<void>((resolve) => {
      httpServer.listen(port, host, () => {
        console.log(`[Server] Nifty200 Intraday AI Scanner listening on http://${host}:${port}`);
        resolve();
      });
    });
  }

  const stop = async () => {
    clearInterval(tickTimer);
    for (const ws of subscribedSockets) {
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    if (viteServer) {
      await viteServer.close().catch(() => {});
    }
    await new Promise<void>((resolve) => {
      httpServer.close(() => resolve());
    });
  };

  return { app, httpServer, stop };
}
