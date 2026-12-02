import {
  getBrokerSchedule,
  getISTDateParts,
  timeStringToSeconds,
  RULE1_SCAN_START_MIN,
  RULE1_SCAN_END_MIN,
  RULE1_FLUSH_MIN,
  RULE8_BTST_START_MIN,
  RULE8_BTST_END_MIN,
  RULE9_MCX_START_MIN,
  RULE9_MCX_END_MIN,
} from './istClock';
import type { RawStockRecord } from './universeLoader';

export type TradeSide = 'BUY' | 'SELL';

export type Rule7OutcomeStatus =
  | 'ACTIVE'
  | 'TARGET_1_HIT'
  | 'TARGET_2_HIT'
  | 'TARGET_3_HIT'
  | 'SL_HIT';

export interface Rule3CheckResult {
  passed: boolean;
  rvolPass: boolean;
  xTimeVolPass: boolean;
  adxPass: boolean;
  reason: string;
}

export interface Rule6LockedLevels {
  entryPrice: number;
  stopLoss: number;
  target1: number;
  target2: number;
  target3: number;
  riskPoints: number;
}

/**
 * RULE 3 LOCKED:
 * - RVOL > 2.00
 * - Vol Bazaar X-Time (x_time_vol) > 1.00
 * - ADX >= 25.0 (directional ADX gate)
 */
export const RULE3_THRESHOLDS = {
  MIN_RVOL: 2.0,
  MIN_X_TIME_VOL: 1.0,
  MIN_ADX: 25.0,
  MAX_PER_SIDE: 10, // Rule 2: Best 10 UP & Best 10 DOWN
} as const;

export function checkRule3(stock: Pick<RawStockRecord, 'rvol' | 'x_time_vol' | 'adx'>): Rule3CheckResult {
  const rvol = Number(stock.rvol || 0);
  const xVol = Number(stock.x_time_vol || 0);
  const adx = Number(stock.adx || 0);

  const rvolPass = rvol > RULE3_THRESHOLDS.MIN_RVOL;
  const xTimeVolPass = xVol > RULE3_THRESHOLDS.MIN_X_TIME_VOL;
  const adxPass = adx >= RULE3_THRESHOLDS.MIN_ADX;
  const passed = rvolPass && xTimeVolPass && adxPass;

  const missing: string[] = [];
  if (!rvolPass) missing.push(`RVOL ${rvol.toFixed(2)} <= 2.00`);
  if (!xTimeVolPass) missing.push(`VolX ${xVol.toFixed(2)} <= 1.00`);
  if (!adxPass) missing.push(`ADX ${adx.toFixed(1)} < 25`);

  return {
    passed,
    rvolPass,
    xTimeVolPass,
    adxPass,
    reason: passed ? 'Rule 3 Passed (RVOL>2, VolX>1, ADX≥25)' : `Rule 3 Blocked: ${missing.join(' · ')}`,
  };
}

/**
 * RULE 6 LOCKED:
 * Exact live clock LTP = Entry Price.
 * Risk derived from intraday volatility / ATR proxy (0.75% - 1.45% clamped),
 * yielding 1:1.5 (T1), 1:2.5 (T2), 1:3.5 (T3).
 */
export function computeRule6Levels(ltp: number, side: TradeSide, dayHigh?: number, dayLow?: number): Rule6LockedLevels {
  const entry = Number(Math.max(0.05, ltp).toFixed(2));
  const rawRangePct =
    dayHigh && dayLow && dayHigh > dayLow && entry > 0
      ? ((dayHigh - dayLow) / entry) * 0.42
      : 0.011;
  const riskPct = Math.max(0.0075, Math.min(0.015, rawRangePct));
  const riskPoints = Number(Math.max(0.1, entry * riskPct).toFixed(2));

  if (side === 'BUY') {
    return {
      entryPrice: entry,
      stopLoss: Number((entry - riskPoints).toFixed(2)),
      target1: Number((entry + riskPoints * 1.5).toFixed(2)),
      target2: Number((entry + riskPoints * 2.5).toFixed(2)),
      target3: Number((entry + riskPoints * 3.5).toFixed(2)),
      riskPoints,
    };
  }
  return {
    entryPrice: entry,
    stopLoss: Number((entry + riskPoints).toFixed(2)),
    target1: Number((entry - riskPoints * 1.5).toFixed(2)),
    target2: Number((entry - riskPoints * 2.5).toFixed(2)),
    target3: Number((entry - riskPoints * 3.5).toFixed(2)),
    riskPoints,
  };
}

/**
 * RULE 7 LOCKED:
 * No Auto-Remove. Evaluate live LTP against Rule 6 locked levels.
 * Once SL_HIT or TARGET_3_HIT is reached, outcome is terminal (final closed),
 * while the stock remains listed with its badge & outcome timestamp until 23:59 IST flush.
 */
export function evaluateRule7Outcome(
  side: TradeSide,
  liveLtp: number,
  levels: { stopLoss: number; target1: number; target2: number; target3: number },
  prevStatus: Rule7OutcomeStatus,
  prevOutcomeTime: string | null,
  prevOutcomePrice: number | null,
  nowTimeIST: string
): {
  outcomeStatus: Rule7OutcomeStatus;
  outcomeTimeIST: string | null;
  outcomePrice: number | null;
  finalClosed: boolean;
  badge: string;
} {
  const rankMap: Record<Rule7OutcomeStatus, number> = {
    ACTIVE: 0,
    TARGET_1_HIT: 1,
    TARGET_2_HIT: 2,
    TARGET_3_HIT: 3,
    SL_HIT: 4,
  };

  if (prevStatus === 'SL_HIT' || prevStatus === 'TARGET_3_HIT') {
    return {
      outcomeStatus: prevStatus,
      outcomeTimeIST: prevOutcomeTime,
      outcomePrice: prevOutcomePrice,
      finalClosed: true,
      badge: formatRule7Badge(prevStatus, prevOutcomeTime),
    };
  }

  let nextStatus: Rule7OutcomeStatus = prevStatus;
  let nextTime = prevOutcomeTime;
  let nextPrice = prevOutcomePrice;

  if (side === 'BUY') {
    if (liveLtp <= levels.stopLoss && prevStatus === 'ACTIVE') {
      nextStatus = 'SL_HIT';
      nextTime = nowTimeIST;
      nextPrice = liveLtp;
    } else if (liveLtp >= levels.target3) {
      nextStatus = 'TARGET_3_HIT';
      nextTime = nowTimeIST;
      nextPrice = liveLtp;
    } else if (liveLtp >= levels.target2 && rankMap[prevStatus] < rankMap.TARGET_2_HIT) {
      nextStatus = 'TARGET_2_HIT';
      nextTime = nowTimeIST;
      nextPrice = liveLtp;
    } else if (liveLtp >= levels.target1 && rankMap[prevStatus] < rankMap.TARGET_1_HIT) {
      nextStatus = 'TARGET_1_HIT';
      nextTime = nowTimeIST;
      nextPrice = liveLtp;
    }
  } else {
    if (liveLtp >= levels.stopLoss && prevStatus === 'ACTIVE') {
      nextStatus = 'SL_HIT';
      nextTime = nowTimeIST;
      nextPrice = liveLtp;
    } else if (liveLtp <= levels.target3) {
      nextStatus = 'TARGET_3_HIT';
      nextTime = nowTimeIST;
      nextPrice = liveLtp;
    } else if (liveLtp <= levels.target2 && rankMap[prevStatus] < rankMap.TARGET_2_HIT) {
      nextStatus = 'TARGET_2_HIT';
      nextTime = nowTimeIST;
      nextPrice = liveLtp;
    } else if (liveLtp <= levels.target1 && rankMap[prevStatus] < rankMap.TARGET_1_HIT) {
      nextStatus = 'TARGET_1_HIT';
      nextTime = nowTimeIST;
      nextPrice = liveLtp;
    }
  }

  const finalClosed = nextStatus === 'SL_HIT' || nextStatus === 'TARGET_3_HIT';
  return {
    outcomeStatus: nextStatus,
    outcomeTimeIST: nextTime,
    outcomePrice: nextPrice,
    finalClosed,
    badge: formatRule7Badge(nextStatus, nextTime),
  };
}

export function formatRule7Badge(status: Rule7OutcomeStatus, outcomeTimeIST: string | null): string {
  const t = outcomeTimeIST ? ` @ ${outcomeTimeIST}` : '';
  switch (status) {
    case 'SL_HIT':
      return `SL HIT${t}`;
    case 'TARGET_3_HIT':
      return `T3 HIT${t}`;
    case 'TARGET_2_HIT':
      return `T2 HIT${t}`;
    case 'TARGET_1_HIT':
      return `T1 HIT${t}`;
    default:
      return 'ACTIVE • LOCKED';
  }
}

/**
 * RULE 4 & RULE 9 LOCKED SORT:
 * 1. Listed At newest-first (descending seconds)
 * 2. Category / Sector Z -> A
 * 3. Symbol Z -> A
 */
export function sortByRule4<
  T extends { listedAt?: string | null; firstListedAt?: string | null; sector?: string; category?: string; symbol?: string }
>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const tA = timeStringToSeconds(a.firstListedAt || a.listedAt);
    const tB = timeStringToSeconds(b.firstListedAt || b.listedAt);
    if (tA !== tB) return tB - tA;
    const catA = String(a.category || a.sector || '').toUpperCase();
    const catB = String(b.category || b.sector || '').toUpperCase();
    const catCmp = catB.localeCompare(catA);
    if (catCmp !== 0) return catCmp;
    return String(b.symbol || '').toUpperCase().localeCompare(String(a.symbol || '').toUpperCase());
  });
}

export function getNineRulesSummary(now: Date = new Date()) {
  const ist = getISTDateParts(now);
  const sched = getBrokerSchedule(now);
  return {
    istDate: ist.dateStr,
    istTime: ist.timeStr,
    rules: [
      { id: 1, name: 'Scan Window & Daily Flush', window: '09:25–15:15 IST (Flush 23:59 IST)', active: sched.isScanWindowOpen, flushed: sched.isMidnightFlushWindow },
      { id: 2, name: 'Best 10 UP & 10 DOWN', cap: RULE3_THRESHOLDS.MAX_PER_SIDE, zeroFakeSignals: true },
      { id: 3, name: 'Institutional Threshold Gate', minRvol: RULE3_THRESHOLDS.MIN_RVOL, minXTimeVol: RULE3_THRESHOLDS.MIN_X_TIME_VOL, minAdx: RULE3_THRESHOLDS.MIN_ADX },
      { id: 4, name: 'Sticky Lock & Z→A Sort', stickyUntil: '23:59 IST', sortOrder: 'ListedAt DESC, Category Z→A, Symbol Z→A' },
      { id: 5, name: 'Upstox Primary Price Feed', primaryProvider: 'UPSTOX_API_V2' },
      { id: 6, name: 'Live Clock = Entry LTP', immutableEntryAndTime: true },
      { id: 7, name: 'No Auto-Remove • T/SL Tracking', tracksOutcomes: ['ACTIVE', 'TARGET_1_HIT', 'TARGET_2_HIT', 'TARGET_3_HIT', 'SL_HIT'] },
      { id: 8, name: 'BTST Closing Dominance', window: '14:45–15:20 IST', active: sched.isBtstWindowOpen },
      { id: 9, name: 'MCX Commodities Hours & Sort', window: '09:00–23:30 IST', active: sched.isMcxWindowOpen },
    ],
    windows: {
      rule1StartMin: RULE1_SCAN_START_MIN,
      rule1EndMin: RULE1_SCAN_END_MIN,
      rule1FlushMin: RULE1_FLUSH_MIN,
      rule8StartMin: RULE8_BTST_START_MIN,
      rule8EndMin: RULE8_BTST_END_MIN,
      rule9StartMin: RULE9_MCX_START_MIN,
      rule9EndMin: RULE9_MCX_END_MIN,
    },
  };
}
