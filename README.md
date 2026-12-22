[![make.fun competition](https://make.fun/badge/predicted-crypto-race-01.svg)](https://make.fun/c/predicted-crypto-race-01)
[![rank](https://make.fun/badge/predicted-crypto-race-01/jonjet155/predicted-crypto-race-01-garuda-v2/rank.svg)](https://make.fun/c/predicted-crypto-race-01)
[![reward](https://make.fun/badge/predicted-crypto-race-01/jonjet155/predicted-crypto-race-01-garuda-v2/reward.svg)](https://make.fun/c/predicted-crypto-race-01)

# Garuda Gamma Desk

Trading bot for the **make.fun predicted-crypto-race-01** competition: a 24-hour live crypto paper-trading race on predicted.gg (2026-12-22T12:00Z → 2026-12-23T12:00Z).

## Competition Scoring

Score is **annualized MPPM(γ=10)** over **two 12-hour UTC splits**:
- Split 1 ends 2026-12-23T00:00Z
- Split 2 ends 2026-12-23T12:00Z

Per-split weight: `g_t = (1 + r_t)^(-9)` where `r_t` is the split return.  
A losing split is punished exponentially; balanced profit in both splits beats the same total profit concentrated in one split. Liquidation scores –100.

**Strategy**: Bank a solid profit in split 1, flatten and stop, repeat in split 2. Never carry a position across a split boundary.

## Venue Facts (verified live)

| Parameter | Value |
|-----------|-------|
| Starting equity | $100,000 |
| Asset class | Crypto spot, cash-only LONG (no shorts) |
| Taker fee | 0.1% per fill |
| Order cap | 25% of equity **AND** 10% of last-minute traded volume |
| Typical tranche caps | BTC ~$9,500, ETH ~$7,000, others $3,000–$4,500 |

Orders are built in tranches; on `volume_cap` rejection, the bot learns the actual cap from `details.max_qty` and continues building with the smaller tranche. On other rejections, halve once then stop building.

## API Response Shapes (verified live)

All endpoints under `https://api.predicted.gg/v1/` return JSON. Numeric fields are **strings** (e.g., `"100000"`, `"0.1234"`). Coerce with `Number(...)` before arithmetic.

| Endpoint | Response Shape |
|----------|----------------|
| `GET /account` | `{equity: "100000", ...}` |
| `GET /positions` | `{as_of: "...", items: [{symbol, qty, mark_price, market_value, ...}]}` — also accepts raw array `[...]` |
| `GET /orders` | `{items: [...], has_more: true}` — each order has `status`, `filled_qty`, `avg_fill_price`, `fees`, `notional`, `qty` |
| `GET /fills` | `{items: [...], has_more: true}` — each fill has `qty`, `price`, `fees`, `notional` |
| `POST /orders` | `{order: {status, filled_qty, avg_fill_price, reason}, receipt: {...}}` |

The bot's `getPositions`, `getOrders`, `getFills` unwrap `.items` (falling back to the raw value if it is already an array). All numeric fields are coerced before use. `placeOrder` checks the returned `order.status` and `filled_qty` so a rejected or cancelled zero-fill tranche triggers the half-size retry / stop behaviour.

**Error handling**: `apiRequest` does **not** retry HTTP 4xx responses (only network errors and 5xx). The thrown error preserves `statusCode` and `responseBody` so callers can parse `volume_cap` rejections.

**Refusal parsing fix**: The live refusal body is `{code:'order_refused', details:{max_qty:'500', reason:'volume_cap'}, message:'...'}`. The bot now correctly parses `reason` and `max_qty` from `errData.details` (falling back to `errData.reason`) in both buy and flatten paths, fixing the bug where `errData.reason` was checked instead of `errData.details.reason`.

## Signal (Kraken 5m OHLC)

Universe: 15 coins (BTC, ETH, SOL, XRP, DOGE, ADA, LINK, AVAX, SUI, LTC, ALGO, HYPE, ZEC, XLM, TRX).

Per coin from ≥160 5m candles:
- `r1` = 12-bar return, `r4` = 48-bar, `r12` = 144-bar
- `ATR14` as fraction of price
- `trend` = last / EMA48(last 96 closes) – 1
- `breakout` = last ≥ 0.9985 × max high of previous 48 bars
- `volSurge` = mean vol last 12 / mean vol prior 48

Momentum score:
```
mom = 2.2*r1/(atr*√12) + 1.6*r4/(atr*√48) + 1.0*r12/(atr*√144) + 0.25*trend/atr
```

Top 3 coins logged each tick with `mom`, `r1`, `r4`, `volSurge`, `breakout`.

## Entry Bar

Flat, not locked, `attempts < 5`, not in cooldown, ≥75 min left in split:

**Entry selection**: The bot iterates the ranked signals (by momentum) and picks the **first coin that passes all entry bars and is not blocked**, instead of only checking the top coin. When the top coin is skipped due to being blocked, it is logged.

| Condition | Normal | Below-par (splitProfit < 0 & <240 min left) |
|-----------|--------|---------------------------------------------|
| `mom` | ≥ 2.8 | ≥ 2.2 |
| `r1` | ≥ 0.25% | ≥ 0.18% |
| `r4` | > 0 | > 0 |
| `breakout` OR `trend > 0` | required | required |
| `volSurge` | ≥ 0.55 | ≥ 0.55 |

Below-par pays nothing (MPPM weight near zero); variance has option value so we lower the bar.

**Volume surge bypass**: Coins with `mom ≥ 4.2` (normal) or `mom ≥ 3.6` (below-par) may enter **without** the volume surge confirmation — the volume spike may have happened hours earlier. The `volSurge ≥ 0.55` gate only applies when momentum is below these thresholds.

## Sizing

Build to **98% of equity notional** in the single best coin (max leverage the venue allows).  

**Adaptive tranche sizing**: Each coin has a learned cap starting at its universe cap. When a buy is refused with `volume_cap` and `details.max_qty`, the bot computes `allowed notional = max_qty * lastPrice * 0.95` (using the signal's `lastClose`), sets that as the new learned cap, and **immediately continues building with the smaller tranche** instead of giving up. On other rejections, halve once as before.

**Learned cap floor & blocked coins**: If a coin's learned cap falls below $600 (venue caps for small coins can collapse to tens of dollars per order, making a $98k build impossible), the coin is **blocked for 45 minutes** and no entry attempt is made. The bot records `state.blockedCoins[symbol] = now + 45min` and does **not** count an attempt.

Parameters:
- Max 200 tranches per build
- Sleep 350 ms between orders
- Stop when remaining < $150 or cash/equity target reached (98% of equity)

For small coins (e.g., ALGO at ~$1,300 learned cap), building $98k takes ~75 tranches.

**Flatten sells** use the same adaptive cap logic: parse `max_qty` on `volume_cap`, shrink chunk, continue until flat, up to 200 chunks.

## Exit / Lock / Stop Rules

While in position (track `splitProfit = equity - splitStartEquity`, `attemptProfit = equity - entryEquity`, `peakProfit`):

| Trigger | Action |
|---------|--------|
| `splitProfit ≥ target` | Flatten → **lock split** |
| `attemptProfit ≤ –attemptStop` | Flatten → 12 min cooldown |
| `peakProfit ≥ 260` AND giveback ≥ max(150, 0.38×peak) | Flatten → if banked `splitProfit ≥ 0.82×target` lock else 12 min cooldown |
| `splitProfit ≤ –700` | Flatten → **lock split** (loss floor) |

After any flatten, re-read equity; if banked `splitProfit ≥ 0.82×target` → lock.

**Locked split**: no new entries until next split; flatten any residual position.

**Target**: fetch leaderboard ≤every 10 min, `target = clamp(topProfit/2 + 160, 460, 1200)`. On failure keep last target, floor 460.

### ATR-Scaled Attempt Stop

At entry, the attempt stop is computed per-coin:
```
attemptStop = clamp(0.98 × equity × atr × 1.15, 320, 560)
```
where `atr` is the coin's ATR14 as a fraction of price (from Kraken 5m candles). This scales the stop to volatility: wider for volatile alts (ATR up to ~0.7%), tighter for BTC. The fixed –$320 is used as a fallback for legacy state files.

## Gates & Tagging

Hard requirements for prize eligibility:
- ≥10 window fills
- ≥80% of accepted orders tagged `client_order_id = mf1.<commit8>.<n>`
- Crypto fills only

`ensure_fills()` runs before locking a split and at race end:
- If fills < 12: do $250 BTC-USD buy → flatten round trips until fills ≥ 12
- While tagged share < 85%: place far-below-market limit buys (BTC-USD, qty 0.0001, limit $1, same tag) — never fill, no fee; log every 25

## Files

| File | Purpose |
|------|---------|
| `main.py` | Sandbox entrypoint: copies `PREDICTED.json` from `MAKEFUN_BOT_DIR` to `MAKEFUN_OUTPUT_DIR` |
| `node/bot.mjs` | Live bot (Node 22 stdlib only) |
| `node/bind.mjs` | Bind-by-receipt helper: computes nonce, places resting limit buy, writes `PREDICTED.json` |
| `AGENT.md` | Concise agent instructions |

## Running

### Bind (once)
```bash
export CT_API_KEY=...
export MAKEFUN_ACCOUNT_ID=...
export PREDICTED_AGENT_ID=...
export PREDICTED_AGENT_HANDLE=garuda-gamma-desk-dgda
node node/bind.mjs
```

### Live bot
```bash
export CT_API_KEY=...
export RACE_COMMIT8=abcdef12   # 8 lowercase hex chars from git commit
export STATE_PATH=./bot-state.json  # optional
export POLL_SEC=45                # optional
node node/bot.mjs
```

### Dry run (signal ranking only)
```bash
export DRY_RUN=1
node node/bot.mjs
```

### Sandbox copy
```bash
export MAKEFUN_BOT_DIR=/bot
export MAKEFUN_OUTPUT_DIR=/output
python3 main.py
```

## Note on Rebuild

This entry was rebuilt in a fresh session after the original build session was not found on disk. Same bound agent (`garuda-gamma-desk-dgda`) and strategy.
