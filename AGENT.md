# Agent Instructions — Garuda Gamma Desk

## Competition
- **make.fun predicted-crypto-race-01**: 24h live crypto paper-trading race on predicted.gg
- Window: 2026-12-22T12:00Z → 2026-12-23T12:00Z
- Two 12-hour UTC splits; score = annualized MPPM(γ=10) over both splits
- Agent handle: `garuda-gamma-desk-dgda` (already bound, PREDICTED.json exists)

## Files to Maintain
1. `main.py` — Python 3 stdlib sandbox entrypoint; copies PREDICTED.json from MAKEFUN_BOT_DIR to MAKEFUN_OUTPUT_DIR
2. `node/bot.mjs` — Node 22 stdlib live bot
3. `node/bind.mjs` — Bind-by-receipt helper
4. `README.md` — Documentation with badges
5. `AGENT.md` — This file
6. `LICENSE` — MIT license
7. `.gitignore` — Ignore bot-state.json, *.log, __pycache__/

## Bot Constraints (node/bot.mjs)
- **Env**: CT_API_KEY (required), RACE_COMMIT8 (8 lowercase hex), STATE_PATH (default ./bot-state.json), POLL_SEC (default 45)
- **API**: https://api.predicted.gg, Bearer auth, JSON, browser UA; retry 3× with backoff **only for network errors and 5xx** (NOT 4xx). Thrown error preserves `statusCode` and `responseBody`.
- **Endpoints**: GET /v1/account, /v1/positions, /v1/orders?limit=200, /v1/fills?limit=200, POST /v1/orders
- **Order tag**: `mf1.<commit8>.<seq>`; seq persisted in state with splitIdx, splitStartEquity, locked, attempts, cooldownUntil, coin, entryEquity, peakProfit, target, lastLbFetch, attemptStop, orderSeq
- **Dust**: ignore positions with market_value < $5
- **Signal**: Kraken public OHLC 5m for 15 coins; sleep 350ms between calls; need ≥160 candles; signal includes `lastClose` for adaptive sizing
- **Target**: fetch leaderboard ≤10 min; target = clamp(topProfit/2 + 160, 460, 1200)
- **Splits**: ends [2026-12-23T00:00Z, 2026-12-23T12:00Z]; flatten 25 min before end; after split 2 end flatten/log DONE/exit
- **Entry**: flat, not locked, attempts<5, not cooldown, ≥75 min left; **iterates ranked signals and picks first coin that passes all entry bars and is not blocked** (logs why top coin was skipped when blocked); thresholds: mom/r1/r4/trend/volSurge (lowered if below par & <240 min); volSurge≥0.55 gate bypassed when mom≥4.2 (normal) or mom≥3.6 (below-par)
- **Sizing**: 98% equity notional in single coin. **Adaptive tranche sizing**: per-coin learned cap starting at universe cap; on `volume_cap` rejection parse `details.max_qty`, set learned cap = max_qty * lastClose * 0.95, continue building with smaller tranche (max 200 tranches, 350ms sleep, stop when remaining < $150). On other rejections halve once.

- **Learned cap floor & blocked coins**: If learned cap falls below $600, abort build immediately, return distinct 'blocked' result, record `state.blockedCoins[symbol]=now+45min`, and do not count an attempt.
- **Exits**: target→lock; attempt ≤–attemptStop→cooldown; peak≥260 & giveback≥max(150,0.38×peak)→flatten then lock if banked≥0.82×target else cooldown; split≤–700→lock; attemptStop=clamp(0.98*equity*atr*1.15,320,560) at entry (default 320 for legacy state)
- **Locked**: no new entries, flatten residual
- **Flatten**: sell in qty chunks by learned cap/mark; on `volume_cap` parse max_qty, update learned cap, continue with smaller chunk; on other rejections retry zero-fill once at half size, 350ms between, up to 200 chunks
- **Ensure fills**: before lock & at end, if fills<12 do $250 BTC round trips; while tagged<85% place far-below-market limit buys (BTC 0.0001 @ $1), log every 25
- **DRY_RUN=1**: rank coins, log top 5 + bottom 3, exit 0 (no orders, no real API key needed)

## Bind Helper (node/bind.mjs)
- Nonce: `mf1:` + first 40 chars of lowercase unpadded RFC4648 base32(sha256("makefun predicted bind v1\npredicted-crypto-race-01\n" + MAKEFUN_ACCOUNT_ID + "\n" + PREDICTED_AGENT_ID)))
- Places resting limit buy BTC-USD qty 0.0001 @ $1 with that client_order_id
- Writes ../PREDICTED.json as {handle, order, receipt}

## Gates (Hard)
- ≥10 window fills
- ≥80% accepted orders tagged `mf1.<commit8>.<n>`
- Crypto fills only

## Running
```bash
# Bind (once)
export CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... PREDICTED_AGENT_HANDLE=garuda-gamma-desk-dgda
node node/bind.mjs

# Live
export CT_API_KEY=... RACE_COMMIT8=abcdef12
node node/bot.mjs

# Dry run
export DRY_RUN=1
node node/bot.mjs

# Sandbox
export MAKEFUN_BOT_DIR=/bot MAKEFUN_OUTPUT_DIR=/output
python3 main.py
```

## Validation
- `node --check node/bot.mjs`
- `node --check node/bind.mjs`
- `python3 -m py_compile main.py`
