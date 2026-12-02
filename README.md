# Muhurat Quant Screener & Claude AI Options Hub
### Finwurl Enterprises Private Limited • Powered by FinURL

High-performance institutional quant stock screener and live options intelligence radar for Indian Equity & Derivatives markets (NSE / NIFTY 200).

---

## 🌟 Key Features
- **Muhurat Home Cockpit**:
  - Central Pivot Range (CPR) Engine with TC, Pivot, BC, R1-R3, S1-S3, and Camarilla H4/L3 levels.
  - Multi-Index Radar: NIFTY 50, BANK NIFTY, FIN NIFTY, MIDCAP NIFTY, NIFTY NEXT 50, INDIA VIX.
  - Live NIFTY Option Chain Matrix: Interactive strike ladder, Open Interest (OI) bars, Put-Call Ratio (PCR), Max Pain, and ATM indicators.
- **Claude AI Options Hub**:
  - Real-time Buy/Sell trade setups across all 6 indices with listed timestamps, target levels, stop-loss, risk-reward ratios, and conviction scores.
- **Full Market & Sector Heatmap**:
  - Fullscreen treemap visualization with breadth ratios (Advances/Declines).
  - Multi-metric view switchers: % Price Change, OI Change %, PCR, IVP, Bid/Ask Ratio.
- **Quant Algorithmic Models**:
  - Muhurat Elite Engine (3m)
  - Muhurat Elite Pro Engine (6m)
  - Muhurat Pulse Model (RVOL & HyperFlow™)
  - Muhurat Flow Model (Institutional Whale Sweeps)
- **Live Broker Integration**:
  - Seamless real-time data streaming and order routing via Fyers API v3.

---

## 🚀 Live Access
Open `quant_screener_dashboard.html` in any modern web browser or run the local Node streaming server:

```powershell
npm install
npm run dev
```

---

## 🔄 Automatic GitHub Sync (`https://github.com/apurbapal32-design/Muhurat.git`)
- **Check sync & auth status:** `npm run github:status`
- **Sync & push once (verify, commit, rebase, push):** `npm run github:sync`
- **Watch every saved edit and auto-update GitHub:** `npm run github:watch` (or double-click `auto_update_github.bat`)
- **Auto-push on every `git commit`:** `npm run github:hooks` (uses `.githooks/post-commit`)
- **One-time GitHub login (if `pushReady` is `false`):** run `git push -u origin main` once in your terminal to sign in via Git Credential Manager, or set `GITHUB_TOKEN`.
