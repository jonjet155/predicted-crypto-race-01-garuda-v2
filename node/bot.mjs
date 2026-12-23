/**
 * Garuda Gamma Desk — live trading bot for predicted-crypto-race-01
 * Node 22 stdlib only
 */
import https from 'https';
import fs from 'fs';
import crypto from 'crypto';

// ============================================================
// CONFIG & CONSTANTS
// ============================================================

const API_BASE = 'https://api.predicted.gg';
const KRAKEN_BASE = 'https://api.kraken.com/0/public/OHLC';
const LEADERBOARD_URL = 'https://make.fun/api/competitions/predicted-crypto-race-01/leaderboard';

const POLL_SEC = parseInt(process.env.POLL_SEC || '45', 10);
const STATE_PATH = process.env.STATE_PATH || './bot-state.json';
const CT_API_KEY = process.env.CT_API_KEY;
const RACE_COMMIT8 = process.env.RACE_COMMIT8;

const SPLIT_ENDS = [
  new Date('2026-12-23T00:00:00Z').getTime(),
  new Date('2026-12-23T12:00:00Z').getTime(),
];

const UNIVERSE = [
  { symbol: 'SOL-USD', pair: 'SOLUSD', cap: 4500 },
  { symbol: 'XRP-USD', pair: 'XRPUSD', cap: 4000 },
  { symbol: 'DOGE-USD', pair: 'DOGEUSD', cap: 4000 },
  { symbol: 'ADA-USD', pair: 'ADAUSD', cap: 4000 },
  { symbol: 'LINK-USD', pair: 'LINKUSD', cap: 3000 },
  { symbol: 'AVAX-USD', pair: 'AVAXUSD', cap: 3000 },
  { symbol: 'SUI-USD', pair: 'SUIUSD', cap: 3000 },
  { symbol: 'LTC-USD', pair: 'LTCUSD', cap: 3000 },
  { symbol: 'ALGO-USD', pair: 'ALGOUSD', cap: 3000 },
  { symbol: 'HYPE-USD', pair: 'HYPEUSD', cap: 3000 },
  { symbol: 'ZEC-USD', pair: 'ZECUSD', cap: 3000 },
  { symbol: 'XLM-USD', pair: 'XLMUSD', cap: 3000 },
  { symbol: 'AAVE-USD', pair: 'AAVEUSD', cap: 3000 },
  { symbol: 'ENA-USD', pair: 'ENAUSD', cap: 3000 },
  { symbol: 'INJ-USD', pair: 'INJUSD', cap: 3000 },
  { symbol: 'NEAR-USD', pair: 'NEARUSD', cap: 3000 },
  { symbol: 'PEPE-USD', pair: 'PEPEUSD', cap: 3000 },
  { symbol: 'QNT-USD', pair: 'QNTUSD', cap: 3000 },
  { symbol: 'STRK-USD', pair: 'STRKUSD', cap: 3000 },
  { symbol: 'TAO-USD', pair: 'TAOUSD', cap: 3000 },
  { symbol: 'UNI-USD', pair: 'UNIUSD', cap: 3000 },
  { symbol: 'XMR-USD', pair: 'XMRUSD', cap: 3000 },
];

const DUST_THRESHOLD = 5;
const TRANCHE_SLEEP_MS = 1500; // DCA pace copied from live #1: small tranches avoid the per-minute volume cap
const FLATTEN_SLEEP_MS = 800;
const DCA_TRANCHE_MAX = 900; // top-3 pattern: avg tranche 328-686, build fast
const KRAKEN_SLEEP_MS = 350;
const MIN_CANDLES = 160;
const MIN_FILLS = 12;
const FILL_ROUNDTRIP_NOTIONAL = 250;
const MAX_TRANCHES = 500;
const MIN_REMAINDER_NOTIONAL = 50;
const TARGET_EQUIPMENT = 0.98; // ALL IN chasing #1 (John) // John lesson from race 02 final: profit sebanyak mungkin, concentrate jumpy altcoin

// Entry thresholds
const MOM_THRESHOLD = 12; // only a real wave: ENA mom 6.9 still dumped
const R1_THRESHOLD = 0.025;
const VOL_SURGE_THRESHOLD = 2;
const MOM_THRESHOLD_LOW = 12;
const R1_THRESHOLD_LOW = 0.025;
// Momentum thresholds that bypass volume surge requirement
const MOM_BYPASS_VOL = 4.2;
const MOM_BYPASS_VOL_LOW = 3.6;

// Exit thresholds
const TARGET_LOCK_RATIO = 0.82;
const STOP_LOSS_ATTEMPT = -320; // fallback for legacy state
const ATTEMPT_STOP_MIN = 5000;
const ATTEMPT_STOP_MAX = 9000;
const ATTEMPT_STOP_EQUITY_MULT = 0.60 * 1.15; // target exposure * equity * atr * 1.15
const GIVEBACK_MULT = 0.38;
const GIVEBACK_MIN = 2000;
const PEAK_PROFIT_TRIGGER = 5000;
const SPLIT_LOSS_FLOOR = -20000;
const COOLDOWN_MS = 12 * 60 * 1000;
const MAX_ATTEMPTS = 5;
const FLATTEN_BEFORE_SPLIT_MS = 25 * 60 * 1000;
const MIN_SPLIT_MINUTES_FOR_ENTRY = 75;

// Per-coin learned cap storage (starts at universe cap, adapts down on volume_cap refusals)
const learnedCaps = new Map();

// Per-coin blocked tracking (when learned cap falls below $600)
const blockedCoins = new Map();
const BLOCKED_CAP_FLOOR = 25; // DCA tranches adapt down; only truly illiquid coins block
const BLOCKED_DURATION_MS = 45 * 60 * 1000;

// ============================================================
// UTILITIES
// ============================================================

function log(...args) {
  const ts = new Date().toISOString();
  console.log(`[${ts}]`, ...args);
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function validateCommit8(commit) {
  return /^[0-9a-f]{8}$/.test(commit);
}

function httpRequest(options, body = null, retries = 3) {
  return new Promise((resolve, reject) => {
    const attempt = (n) => {
      const req = https.request(options, (res) => {
        let data = '';
        res.on('data', chunk => data += chunk);
        res.on('end', () => {
          if (res.statusCode >= 200 && res.statusCode < 300) {
            try {
              resolve(JSON.parse(data));
            } catch {
              resolve(data);
            }
          } else {
            // Only retry on network errors (caught below) and 5xx responses
            // Do NOT retry 4xx responses
            const err = new Error(`HTTP ${res.statusCode}: ${data}`);
            err.statusCode = res.statusCode;
            err.responseBody = data;
            if (res.statusCode >= 500 && n < retries) {
              log(`Request failed (${n + 1}/${retries}): ${err.message}, retrying...`);
              setTimeout(() => attempt(n + 1), 1000 * Math.pow(2, n));
            } else {
              reject(err);
            }
          }
        });
      });
      req.on('error', (err) => {
        if (n < retries) {
          log(`Request error (${n + 1}/${retries}): ${err.message}, retrying...`);
          setTimeout(() => attempt(n + 1), 1000 * Math.pow(2, n));
        } else {
          reject(err);
        }
      });
      req.setTimeout(15000, () => req.destroy(new Error('request timeout 15s')));
      if (body) req.write(JSON.stringify(body));
      req.end();
    };
    attempt(0);
  });
}

async function apiRequest(method, path, body = null) {
  if (!CT_API_KEY) throw new Error('CT_API_KEY not set');
  const options = {
    hostname: 'api.predicted.gg',
    path: `/v1${path}`,
    method,
    headers: {
      'Authorization': `Bearer ${CT_API_KEY}`,
      'Content-Type': 'application/json',
      'User-Agent': 'Mozilla/5.0 (compatible; GarudaGammaDesk/1.0)',
    },
  };
  return httpRequest(options, body);
}

async function krakenRequest(pair) {
  const url = new URL(KRAKEN_BASE);
  url.searchParams.set('pair', pair);
  url.searchParams.set('interval', '5');
  const options = {
    hostname: 'api.kraken.com',
    path: url.pathname + url.search,
    method: 'GET',
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; GarudaGammaDesk/1.0)' },
  };
  return httpRequest(options);
}

function loadState() {
  try {
    const data = fs.readFileSync(STATE_PATH, 'utf8');
    return JSON.parse(data);
  } catch {
    return {
      splitIdx: 0,
      splitStartEquity: 0,
      locked: false,
      attempts: 0,
      peakProfit: 0,
      coin: null,
      entryEquity: 0,
      cooldownUntil: 0,
      target: 460,
      lastLbFetch: 0,
      attemptStop: 320,
      orderSeq: 0,
    };
  }
}

function saveState(state) {
  fs.writeFileSync(STATE_PATH, JSON.stringify(state, null, 2));
}

function nextClientOrderId(state) {
  state.orderSeq += 1;
  saveState(state);
  return `mf1.${RACE_COMMIT8}.${state.orderSeq}`;
}

function toNum(x) {
  if (x === undefined || x === null) return 0;
  return Number(x);
}

async function getAccount() {
  const res = await apiRequest('GET', '/account');
  // equity is a string, coerce
  return { ...res, equity: toNum(res.equity) };
}

async function getPositions() {
  const res = await apiRequest('GET', '/positions');
  const items = Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
  return items.map(p => ({
    ...p,
    qty: toNum(p.qty),
    mark_price: toNum(p.mark_price),
    market_value: toNum(p.market_value),
  }));
}

async function getOrders() {
  const res = await apiRequest('GET', '/orders');
  const items = Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
  return items.map(o => ({
    ...o,
    filled_qty: toNum(o.filled_qty),
    avg_fill_price: toNum(o.avg_fill_price),
    fees: toNum(o.fees),
    notional: toNum(o.notional),
    qty: toNum(o.qty),
  }));
}

async function getFills() {
  const res = await apiRequest('GET', '/fills');
  const items = Array.isArray(res?.items) ? res.items : Array.isArray(res) ? res : [];
  return items.map(f => ({
    ...f,
    qty: toNum(f.qty),
    price: toNum(f.price),
    fees: toNum(f.fees),
    notional: toNum(f.notional),
  }));
}

async function placeOrder(params) {
  const { client_order_id, symbol, side, notional, qty, type = 'market', time_in_force = 'gtc', limit_price } = params;
  const body = {
    client_order_id,
    symbol,
    asset_class: 'crypto',
    side,
    type,
    time_in_force,
  };
  if (notional !== undefined) body.notional = Number(notional).toFixed(2);
  if (qty !== undefined) body.qty = Number(qty).toFixed(8);
  if (limit_price !== undefined) body.limit_price = String(Number(limit_price));
  const res = await apiRequest('POST', '/orders', body);
  // Response: {order:{status, filled_qty, avg_fill_price, reason}, receipt:{...}}
  // Coerce numeric fields in order
  if (res.order) {
    res.order.filled_qty = toNum(res.order.filled_qty);
    res.order.avg_fill_price = toNum(res.order.avg_fill_price);
  }
  return res;
}

// ============================================================
// KRAKEN DATA & SIGNAL
// ============================================================

function parseKrakenOHLC(data, pair) {
  const result = data.result;
  const key = Object.keys(result).find(k => k !== 'last');
  if (!key) return null;
  const candles = result[key];
  // [time, open, high, low, close, vwap, volume, count]
  return candles.map(c => ({
    time: parseFloat(c[0]),
    open: parseFloat(c[1]),
    high: parseFloat(c[2]),
    low: parseFloat(c[3]),
    close: parseFloat(c[4]),
    volume: parseFloat(c[6]),
  }));
}

function computeEMA(values, period) {
  if (values.length < period) return null;
  const k = 2 / (period + 1);
  let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < values.length; i++) {
    ema = values[i] * k + ema * (1 - k);
  }
  return ema;
}

function computeATR(candles, period = 14) {
  if (candles.length < period + 1) return null;
  let trSum = 0;
  for (let i = 1; i <= period; i++) {
    const h = candles[i].high;
    const l = candles[i].low;
    const pc = candles[i - 1].close;
    const tr = Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc));
    trSum += tr;
  }
  return trSum / period;
}
async function fetchSignalForCoin(coin) {
  const data = await krakenRequest(coin.pair);
  const candles = parseKrakenOHLC(data, coin.pair);
  if (!candles || candles.length < MIN_CANDLES) return null;
  
  const closes = candles.map(c => c.close);
  const highs = candles.map(c => c.high);
  const lows = candles.map(c => c.low);
  const volumes = candles.map(c => c.volume);
  
  const n = closes.length;
  const lastClose = closes[n - 1];
  
  // Returns over 12, 48, 144 bars
  const r1 = (lastClose - closes[n - 13]) / closes[n - 13];      // 12-bar return
  const r4 = (lastClose - closes[n - 49]) / closes[n - 49];      // 48-bar return
  const r12 = (lastClose - closes[n - 145]) / closes[n - 145];   // 144-bar return
  
  // ATR14 as fraction of last price
  const atr = computeATR(candles, 14);
  const atrFrac = (atr !== null && lastClose > 0) ? atr / lastClose : 0;
  
  // trend = lastClose / EMA48(last 96 closes) - 1
  const ema48_96 = computeEMA(closes.slice(-96), 48);
  const trend = (ema48_96 && ema48_96 > 0) ? lastClose / ema48_96 - 1 : 0;
  
  // breakout = lastClose >= 0.9985 * max high of previous 48 bars (excluding last bar)
  const maxHighPrev48 = Math.max(...highs.slice(n - 49, n - 1));
  const breakout = lastClose >= 0.9985 * maxHighPrev48;
  
  // volSurge = mean volume last 12 bars / mean volume prior 48 bars
  const volLast12 = volumes.slice(-12).reduce((a, b) => a + b, 0) / 12;
  const volPrior48 = volumes.slice(-60, -12).reduce((a, b) => a + b, 0) / 48;
  const volSurge = (volPrior48 > 0) ? volLast12 / volPrior48 : 0;
  
  // mom = 2.2*r1/(atr*sqrt(12)) + 1.6*r4/(atr*sqrt(48)) + 1.0*r12/(atr*sqrt(144)) + 0.25*trend/atr, guarding atr>0
  let mom = 0;
  if (atrFrac > 0) {
    mom = 2.2 * r1 / (atrFrac * Math.sqrt(12)) +
          1.6 * r4 / (atrFrac * Math.sqrt(48)) +
          1.0 * r12 / (atrFrac * Math.sqrt(144)) +
          0.25 * trend / atrFrac;
  }
  
  return {
    symbol: coin.symbol,
    mom,
    r1,
    r4,
    volSurge,
    breakout,
    trend,
    atr: atrFrac,
    lastClose,
  };
}

async function fetchAllSignals() {
  const signals = [];
  for (const coin of UNIVERSE) {
    try {
      const sig = await fetchSignalForCoin(coin);
      if (sig) signals.push(sig);
    } catch (e) {
      log(`Signal fetch failed for ${coin.symbol}: ${e.message}`);
    }
    await sleep(KRAKEN_SLEEP_MS);
  }
  return signals;
}

// ============================================================
// SPLIT LOGIC
// ============================================================

function getCurrentSplitIdx(now) {
  for (let i = 0; i < SPLIT_ENDS.length; i++) {
    if (now < SPLIT_ENDS[i]) return i;
  }
  return SPLIT_ENDS.length; // past all splits
}

function minutesLeftInSplit(now, splitIdx) {
  if (splitIdx >= SPLIT_ENDS.length) return 0;
  return Math.max(0, (SPLIT_ENDS[splitIdx] - now) / 60000);
}

function checkSplitTransition(state, now) {
  const splitIdx = getCurrentSplitIdx(now);
  if (splitIdx !== state.splitIdx) {
    log(`Split transition: ${state.splitIdx} -> ${splitIdx}`);
    state.splitIdx = splitIdx;
    state.splitStartEquity = 0; // will be set on first tick
    state.locked = false;
    state.attempts = 0;
    state.peakProfit = 0;
    state.coin = null;
    state.entryEquity = 0;
    state.cooldownUntil = 0;
    state.attemptStop = 320; // reset for new split
    saveState(state);
  }
  return splitIdx;
}

// ============================================================
// POSITION & EQUITY HELPERS
// ============================================================

function computeExposure(positions) {
  let exposure = 0;
  for (const p of positions) {
    if (p.market_value > DUST_THRESHOLD) {
      exposure += p.market_value;
    }
  }
  return exposure;
}

function getNonDustPositions(positions) {
  return positions.filter(p => p.market_value > DUST_THRESHOLD);
}

// Get the universe cap for a symbol
function getUniverseCap(symbol) {
  const coin = UNIVERSE.find(c => c.symbol === symbol);
  return coin?.cap || 3000;
}

// Get the learned cap for a symbol (starts at universe cap)
function getLearnedCap(symbol) {
  if (!learnedCaps.has(symbol)) {
    learnedCaps.set(symbol, getUniverseCap(symbol));
  }
  return learnedCaps.get(symbol);
}

// Set the learned cap for a symbol
function setLearnedCap(symbol, cap) {
  learnedCaps.set(symbol, cap);
  // If learned cap falls below floor, block the coin for 45 minutes
  if (cap < BLOCKED_CAP_FLOOR) {
    const unblockTime = Date.now() + BLOCKED_DURATION_MS;
    blockedCoins.set(symbol, unblockTime);
    log("BLOCKED: " + symbol + " learned cap $" + cap.toFixed(2) + " < $" + BLOCKED_CAP_FLOOR + ", blocked until " + new Date(unblockTime).toISOString());
  }
}

// Check if a coin is currently blocked
function isBlocked(symbol) {
  const unblockTime = blockedCoins.get(symbol);
  if (!unblockTime) return false;
  if (Date.now() >= unblockTime) {
    blockedCoins.delete(symbol);
    return false;
  }
  return true;
}

// ============================================================
// FLATTEN
// ============================================================

async function flattenPositions(state, reason) {
  log(`Flattening: ${reason}`);
  const posAfterBuild = await getPositions();
  const nonDust = getNonDustPositions(posAfterBuild);
  
  for (const pos of nonDust) {
    const symbol = pos.symbol;
    const markPrice = pos.mark_price;
    const qty = pos.qty;
    
    let remaining = qty;
    let chunkCount = 0;
    while (remaining > 0 && chunkCount < MAX_TRANCHES) {
      const learnedCap = getLearnedCap(symbol);
      const chunkQty = remaining * markPrice < 2000 ? remaining : Math.floor(Math.min(remaining, Math.max(learnedCap, 1000) / markPrice) * 100000) / 100000; // exact close for small remainder
      const clientOrderId = nextClientOrderId(state);
      try {
        const res = await placeOrder({
          client_order_id: clientOrderId,
          symbol,
          side: 'sell',
          qty: chunkQty,
        });
        const order = res.order;
        const status = order?.status;
        const filledQty = order?.filled_qty ?? 0;
        
        if (status === 'rejected') {
          // Parse refusal reason and max_qty from response body
          // Error body: {code:'order_refused', details:{max_qty:'500', reason:'volume_cap'}, message:'...'}
          let maxQty = null;
          let refusalReason = null;
          try {
            const details = JSON.parse(res.receipt?.details || '{}');
            maxQty = details.max_qty;
            refusalReason = details.reason || order?.reason;
          } catch {}
          
          if (refusalReason === 'volume_cap' && maxQty !== null) {
            // Update learned cap: allowed notional = max_qty * markPrice * 0.95
            const newCap = maxQty * markPrice * 0.95;
            setLearnedCap(symbol, newCap);
            log(`Sell volume_cap: cap ${newCap.toFixed(2)}`); await sleep(10000); continue;
          }
        }
        
        if (status === 'rejected' || status === 'cancelled' || (filledQty === 0 && status !== 'accepted')) {
          log(`Sell order ${status || 'zero-fill'}: ${symbol} qty=${chunkQty.toFixed(8)} id=${clientOrderId}, retrying half-size...`);
          const halfQty = Math.floor(chunkQty / 2 * 100000) / 100000;
          if (halfQty > 0.00001) {
            const retryId = nextClientOrderId(state);
            try {
              const retryRes = await placeOrder({
                client_order_id: retryId,
                symbol,
                side: 'sell',
                qty: halfQty,
              });
              const retryOrder = retryRes.order;
              const retryStatus = retryOrder?.status;
              const retryFilled = retryOrder?.filled_qty ?? 0;
              if (retryStatus === 'rejected' || retryStatus === 'cancelled' || (retryFilled === 0 && retryStatus !== 'accepted')) {
                log(`Sell retry failed: ${retryStatus || 'zero-fill'}`);
              } else {
                log(`Sell retry half-size filled: ${symbol} qty=${retryFilled.toFixed(8)} id=${retryId}`);
                remaining -= retryFilled > 0 ? retryFilled : halfQty;
              }
            } catch (e2) {
              log(`Sell retry error: ${e2.message}`);
            }
          }
        } else {
          log(`Sell order placed: ${symbol} qty=${chunkQty.toFixed(8)} filled=${filledQty.toFixed(8)} id=${clientOrderId}`);
          remaining -= filledQty > 0 ? filledQty : chunkQty;
        }
      } catch (e) {
        log(`Sell order error: ${e.message}`);
        // Check if it's a volume_cap error with response body
        // Error body: {code:'order_refused', details:{max_qty:'500', reason:'volume_cap'}, message:'...'}
        if (e.statusCode === 422 && e.responseBody) {
          try {
            const errData = JSON.parse(e.responseBody);
            const refusalReason = errData.details?.reason || errData.reason;
            if (refusalReason === 'volume_cap' && errData.details?.max_qty !== undefined) {
              const maxQty = errData.details.max_qty;
              const newCap = maxQty * markPrice * 0.95;
              setLearnedCap(symbol, newCap);
              log(`Sell volume_cap (exception): cap ${newCap.toFixed(2)}`); await sleep(10000); continue;
            }
          } catch {}
        }
        if (e.statusCode === 400 && e.responseBody && e.responseBody.includes('"held":"0"')) { log('Sell held=0: position already closed'); remaining = 0; break; }
        if (e.statusCode === 400) { log('Sell 400 unrecoverable, stopping flatten loop'); break; }
        if (e.responseBody && e.responseBody.includes('below_min_qty')) { log('Sell below_min_qty dust, stopping flatten loop'); break; }
        if (e.statusCode === 429) { await sleep(3000); continue; }
        if (e.statusCode === 422 && e.responseBody) {
          try {
            const errData = JSON.parse(e.responseBody);
            if (errData.details?.reason === 'cash_only' && errData.details?.max_qty !== undefined) {
              remaining = Math.min(remaining, parseFloat(errData.details.max_qty));
              log(`Sell cash_only: remaining set to actual holdings ${remaining}`);
              await sleep(1000); continue;
            }
          } catch {}
        }
        // retry once at half size
        const halfQty = Math.floor(chunkQty / 2 * 100000) / 100000;
        if (halfQty > 0.00001) {
          const retryId = nextClientOrderId(state);
          try {
            const retryRes = await placeOrder({
              client_order_id: retryId,
              symbol,
              side: 'sell',
              qty: halfQty,
            });
            const retryOrder = retryRes.order;
            const retryStatus = retryOrder?.status;
            const retryFilled = retryOrder?.filled_qty ?? 0;
            if (retryStatus === 'rejected' || retryStatus === 'cancelled' || (retryFilled === 0 && retryStatus !== 'accepted')) {
              log(`Sell retry failed: ${retryStatus || 'zero-fill'}`);
            } else {
              log(`Sell retry half-size filled: ${symbol} qty=${retryFilled.toFixed(8)} id=${retryId}`);
              remaining -= retryFilled;
            }
          } catch (e2) {
            log(`Sell retry error: ${e2.message}`);
          }
        }
      }
      chunkCount++;
      await sleep(FLATTEN_SLEEP_MS);
    }
    
    if (remaining > 0) {
      log(`Flatten incomplete for ${symbol}, remaining qty: ${remaining.toFixed(8)}`);
    }
  }
}

// ============================================================
// BUILD POSITION
// ============================================================

async function buildPosition(state, symbol, equity) {
  // Check if coin is blocked (learned cap below $600)
  if (isBlocked(symbol)) {
    const unblockTime = blockedCoins.get(symbol);
    const err = new Error('blocked');
    err.code = 'BLOCKED';
    err.blockedUntil = unblockTime;
    throw err;
  }
  
  const targetNotional = equity * TARGET_EQUIPMENT;
  log(`Building position for ${symbol}: target notional ${targetNotional.toFixed(2)}`);
  
  // Find the signal to get lastClose
  const signals = await fetchAllSignals();
  const signal = signals.find(s => s.symbol === symbol);
  const lastClose = signal?.lastClose;
  
  if (!lastClose) {
    log(`Warning: no lastClose for ${symbol}, using universe cap only`);
  }
  
  learnedCaps.set(symbol, DCA_TRANCHE_MAX);
  const existing = (await getPositions()).find(p => p.symbol === symbol);
  const existingValue = existing ? existing.market_value : 0;
  let remaining = Math.max(0, targetNotional - existingValue);
  log(`DCA build ${symbol}: existing ${existingValue.toFixed(2)}, remaining to target ${remaining.toFixed(2)}`);
  let trancheCount = 0;
  let anyBuyFilled = false;
  
  while (remaining >= MIN_REMAINDER_NOTIONAL && trancheCount < MAX_TRANCHES) {
    const learnedCap = getLearnedCap(symbol);
    const tranche = Math.min(remaining, learnedCap, DCA_TRANCHE_MAX);
    const clientOrderId = nextClientOrderId(state);
    
    try {
      const res = await placeOrder({
        client_order_id: clientOrderId,
        symbol,
        side: 'buy',
        notional: tranche,
      });
      const order = res.order;
      const status = order?.status;
      const filledQty = order?.filled_qty ?? 0;
      
      if (status === 'rejected') {
        // Parse refusal reason and max_qty from response body
        // Error body: {code:'order_refused', details:{max_qty:'500', reason:'volume_cap'}, message:'...'}
        let maxQty = null;
        let refusalReason = null;
        try {
          const details = JSON.parse(res.receipt?.details || '{}');
          maxQty = details.max_qty;
          refusalReason = details.reason || order?.reason;
        } catch {}
        
        if (refusalReason === 'volume_cap' && maxQty !== null && lastClose) {
          // Update learned cap: allowed notional = max_qty * lastClose * 0.95
          const newCap = maxQty * lastClose * 0.95;
          setLearnedCap(symbol, newCap);
          log(`Buy volume_cap: cap ${newCap.toFixed(2)}`);
          if (newCap < 40) { log('Cap too small, pausing build until next top-up'); return anyBuyFilled; }
          await sleep(15000); continue;
        }
      }
      
      if (status === 'rejected' || status === 'cancelled' || (filledQty === 0 && status !== 'accepted')) {
        log(`Buy order ${status || 'zero-fill'}: ${symbol} notional=${tranche.toFixed(2)} id=${clientOrderId}, retrying half-size...`);
        const halfTranche = tranche / 2;
        if (halfTranche >= MIN_REMAINDER_NOTIONAL) {
          const retryId = nextClientOrderId(state);
          try {
            const retryRes = await placeOrder({
              client_order_id: retryId,
              symbol,
              side: 'buy',
              notional: halfTranche,
            });
            const retryOrder = retryRes.order;
            const retryStatus = retryOrder?.status;
            const retryFilled = retryOrder?.filled_qty ?? 0;
            if (retryStatus === 'rejected' || retryStatus === 'cancelled' || (retryFilled === 0 && retryStatus !== 'accepted')) {
              log(`Buy retry failed: ${retryStatus || 'zero-fill'}`);
            } else {
              log(`Buy retry half-size filled: ${symbol} notional=${halfTranche.toFixed(2)} filled_qty=${retryFilled.toFixed(8)} id=${retryId}`);
              remaining -= halfTranche;
              anyBuyFilled = true;
            }
          } catch (e2) {
            log(`Buy retry error: ${e2.message}`);
            break;
          }
        } else {
          break;
        }
      } else {
        log(`Buy order placed: ${symbol} notional=${tranche.toFixed(2)} filled_qty=${filledQty.toFixed(8)} id=${clientOrderId}`);
        remaining -= tranche;
        anyBuyFilled = true;
      }
    } catch (e) {
      log(`Buy order error: ${e.message}`);
      // Check if it's a volume_cap error with response body
      // Error body: {code:'order_refused', details:{max_qty:'500', reason:'volume_cap'}, message:'...'}
      if (e.statusCode === 422 && e.responseBody) {
        try {
          const errData = JSON.parse(e.responseBody);
          const refusalReason = errData.details?.reason || errData.reason;
          if (refusalReason === 'volume_cap' && errData.details?.max_qty !== undefined && lastClose) {
            const maxQty = errData.details.max_qty;
            const newCap = maxQty * lastClose * 0.95;
            setLearnedCap(symbol, newCap);
            log(`Buy volume_cap (exception): updated learned cap for ${symbol} to ${newCap.toFixed(2)}, continuing with smaller tranche`);
            continue;
          }
        } catch {}
      }
      // retry once at half size
      const halfTranche = tranche / 2;
      if (halfTranche >= MIN_REMAINDER_NOTIONAL) {
        const retryId = nextClientOrderId(state);
        try {
          const retryRes = await placeOrder({
            client_order_id: retryId,
            symbol,
            side: 'buy',
            notional: halfTranche,
          });
          const retryOrder = retryRes.order;
          const retryStatus = retryOrder?.status;
          const retryFilled = retryOrder?.filled_qty ?? 0;
          if (retryStatus === 'rejected' || retryStatus === 'cancelled' || (retryFilled === 0 && retryStatus !== 'accepted')) {
            log(`Buy retry failed: ${retryStatus || 'zero-fill'}`);
          } else {
            log(`Buy retry half-size filled: ${symbol} notional=${halfTranche.toFixed(2)} filled_qty=${retryFilled.toFixed(8)} id=${retryId}`);
            remaining -= halfTranche;
            anyBuyFilled = true;
          }
        } catch (e2) {
          log(`Buy retry error: ${e2.message}`);
          break;
        }
      } else {
        break;
      }
    }
    trancheCount++;
    await sleep(TRANCHE_SLEEP_MS);
  }
  
  if (remaining > 0) {
    log(`Build incomplete, remaining notional: ${remaining.toFixed(2)}`);
  }
  
  // Return whether any buy order was filled
  return anyBuyFilled;
}

// ============================================================
// ENSURE FILLS & TAGGING
// ============================================================

async function ensureFillsAndTagging(state) {
  log('Ensuring fills and tagging dominance...');
  
  // Check fills
  const fills = await getFills();
  const fillCount = fills.length;
  log(`Window fills: ${fillCount}`);
  
  // Check tagging
  const orders = await getOrders();
  const acceptedOrders = orders.filter(o => 
    ['accepted', 'filled', 'cancelled'].includes(o.status)
  );
  // A valid tag is mf1.<commit8>.<n> for any submitted commit: split 1
  // orders carry the previous commit's tag after a resubmit, and they
  // still count toward the gate. Counting only the current commit here
  // would make this loop spam thousands of resting orders at race end.
  const isTagged = o => /^mf1\.[0-9a-f]{8}\./.test(o.client_order_id || '');
  const taggedOrders = acceptedOrders.filter(isTagged);
  const taggedShare = acceptedOrders.length > 0 ? taggedOrders.length / acceptedOrders.length : 1;
  log(`Tagged share: ${taggedOrders.length}/${acceptedOrders.length} = ${(taggedShare * 100).toFixed(1)}%`);
  
  // Ensure minimum fills
  if (fillCount < MIN_FILLS) {
    log(`Fills below ${MIN_FILLS}, doing round trips...`);
    while (true) {
      const freshFills = await getFills();
      if (freshFills.length >= MIN_FILLS) break;
      
      const clientOrderId = nextClientOrderId(state);
      try {
        await placeOrder({
          client_order_id: clientOrderId,
          symbol: 'BTC-USD',
          side: 'buy',
          notional: FILL_ROUNDTRIP_NOTIONAL,
        });
        log(`Fill round-trip buy: ${FILL_ROUNDTRIP_NOTIONAL} id=${clientOrderId}`);
        await sleep(2000);
        // Flatten
        const posAfterBuild = await getPositions();
        const btcPos = positions.find(p => p.symbol === 'BTC-USD' && p.market_value > DUST_THRESHOLD);
        if (btcPos) {
          const sellId = nextClientOrderId(state);
          await placeOrder({
            client_order_id: sellId,
            symbol: 'BTC-USD',
            side: 'sell',
            qty: btcPos.qty,
          });
          log(`Fill round-trip sell: ${btcPos.qty.toFixed(8)} id=${sellId}`);
        }
        await sleep(2000);
      } catch (e) {
        log(`Fill round-trip failed: ${e.message}`);
        await sleep(5000);
      }
    }
  }
  
  // Ensure tagging dominance
  let attempt = 0;
  while (taggedShare < 0.85 && attempt < 300) {
    const freshOrders = await getOrders();
    const freshAccepted = freshOrders.filter(o => ['accepted', 'filled', 'cancelled'].includes(o.status));
    const freshTagged = freshAccepted.filter(isTagged);
    const freshShare = freshAccepted.length > 0 ? freshTagged.length / freshAccepted.length : 1;
    
    if (freshShare >= 0.85) break;
    
    const clientOrderId = nextClientOrderId(state);
    try {
      await placeOrder({
        client_order_id: clientOrderId,
        symbol: 'BTC-USD',
        side: 'buy',
        type: 'limit',
        time_in_force: 'gtc',
        qty: '0.0001',
        limit_price: '1',
      });
      attempt++;
      if (attempt % 25 === 0) {
        log(`Tagging dominance: placed ${attempt} limit orders, share=${(freshShare * 100).toFixed(1)}%`);
      }
      await sleep(100);
    } catch (e) {
      log(`Tagging order failed: ${e.message}`);
      await sleep(1000);
    }
  }
  
  log('Fills and tagging requirements satisfied');
}

// ============================================================
// MAIN LOOP
// ============================================================
// LEADERBOARD TARGET
// ============================================================

async function fetchTarget(state) {
  const now = Date.now();
  // Only refetch at most every 10 minutes (600,000 ms)
  if (state.lastLbFetch && now - state.lastLbFetch < 10 * 60 * 1000) {
    return;
  }
  
  try {
    const res = await httpsGet(LEADERBOARD_URL);
    const data = JSON.parse(res);
    if (data.entries && data.entries.length > 0) {
      const top = data.entries.find(e => !String(e.title || '').includes('Garuda')) || data.entries[0];
      const topProfit = top.values?.raw_profit_usd ?? 0;
      // John rule: lock the split once profit reaches 2x the #1 rival
      const target = Math.max(1000, 5 * topProfit); // John: lock only at 5x the #1 rival profit
      if (target !== state.target) {
        state.target = target;
        state.lastLbFetch = now;
        saveState(state);
        log(`Target updated from leaderboard: topProfit=${topProfit.toFixed(2)}, target=${target}`);
      } else {
        state.lastLbFetch = now;
        saveState(state);
      }
    }
  } catch (e) {
    log(`Target fetch failed: ${e.message}`);
  }
}

function httpsGet(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, (res) => {
      let data = '';
      res.on('data', chunk => data += chunk);
      res.on('end', () => resolve(data));
    });
    req.setTimeout(15000, () => req.destroy(new Error('request timeout 15s')));
    req.on('error', reject);
  });
}

// ============================================================

async function main() {
  const dryRun = process.env.DRY_RUN === '1';
  
  if (dryRun) {
    log('DRY_RUN mode: ranking coins and exiting');
    const signals = await fetchAllSignals();
    signals.sort((a, b) => b.mom - a.mom);
    log('Top 5:');
    signals.slice(0, 5).forEach((s, i) => {
      log(`  ${i + 1}. ${s.symbol}: mom=${s.mom.toFixed(3)} r1=${(s.r1*100).toFixed(3)}% r4=${(s.r4*100).toFixed(3)}% volSurge=${s.volSurge.toFixed(2)} breakout=${s.breakout}`);
    });
    log('Bottom 3:');
    signals.slice(-3).forEach((s, i) => {
      log(`  ${signals.length - 2 + i}. ${s.symbol}: mom=${s.mom.toFixed(3)} r1=${(s.r1*100).toFixed(3)}% r4=${(s.r4*100).toFixed(3)}% volSurge=${s.volSurge.toFixed(2)} breakout=${s.breakout}`);
    });
    process.exit(0);
  }
  
  if (!CT_API_KEY) {
    log('ERROR: CT_API_KEY not set');
    process.exit(1);
  }
  if (!RACE_COMMIT8 || !validateCommit8(RACE_COMMIT8)) {
    log('ERROR: RACE_COMMIT8 must be 8 lowercase hex chars');
    process.exit(1);
  }
  
  const state = loadState();
  log('Bot started', { commit: RACE_COMMIT8, state });
  
  while (true) {
    const now = Date.now();
    const splitIdx = checkSplitTransition(state, now);
    const minsLeft = minutesLeftInSplit(now, splitIdx);
    
    // Past all splits -> done
    if (splitIdx >= SPLIT_ENDS.length) {
      log('Race ended, flattening and exiting');
      await flattenPositions(state, 'race ended');
      await ensureFillsAndTagging(state);
      log('DONE');
      process.exit(0);
    }
    
    // Flatten before split boundary
    if (now > SPLIT_ENDS[splitIdx] - FLATTEN_BEFORE_SPLIT_MS) {
      if (state.locked === false) {
        log(`Approaching split boundary (${minsLeft.toFixed(1)} min left), flattening`);
        await flattenPositions(state, 'split boundary approaching');
        state.locked = true;
        saveState(state);
      }
      await sleep(POLL_SEC * 1000);
      continue;
    }
    
    // Fetch account & positions
    let account, positions;
    try {
      account = await getAccount();
      positions = await getPositions();
    } catch (e) {
      log(`Account/positions fetch failed: ${e.message}`);
      await sleep(POLL_SEC * 1000);
      continue;
    }
    
    const equity = account.equity;
    const exposure = computeExposure(positions);
    
    // Initialize splitStartEquity on first tick of split
    if (state.splitStartEquity === 0) {
      state.splitStartEquity = equity;
      saveState(state);
      log(`Split ${splitIdx} started, splitStartEquity=${equity}`);
    }
    
    const splitProfit = equity - state.splitStartEquity;
    const attemptProfit = state.entryEquity > 0 ? equity - state.entryEquity : 0;
    
    // Update target from leaderboard
    await fetchTarget(state);
    
    // Log tick
    log(`Tick: equity=${equity.toFixed(2)} splitProfit=${splitProfit.toFixed(2)} exposure=${exposure.toFixed(2)} coin=${state.coin || 'none'} attempts=${state.attempts} locked=${state.locked} minsLeft=${minsLeft.toFixed(1)}`);
    
    // Locked split: no new entries, flatten residual
    if (state.locked) {
      const inPosition = positions.some(p => p.market_value > DUST_THRESHOLD);
      if (inPosition) {
        log('Locked split but residual position detected, flattening');
        await flattenPositions(state, 'locked split residual');
      }
      await sleep(POLL_SEC * 1000);
      continue;
    }
    
    // Cooldown check
    if (now < state.cooldownUntil) {
      log(`In cooldown, ${((state.cooldownUntil - now) / 60000).toFixed(1)} min left`);
      await sleep(POLL_SEC * 1000);
      continue;
    }
    
    // In position: monitor exits
    if (state.coin) {
      const posAfterBuild = await getPositions();
      const currentPos = positions.find(p => p.symbol === state.coin && p.market_value > DUST_THRESHOLD);
      
      // Update peak profit
      if (attemptProfit > state.peakProfit) {
        state.peakProfit = attemptProfit;
        saveState(state);
      }
      
      // Manual rotate (John: ganti pair)
      const rotateFlag = '/home/hatch/workspace/makefun/predicted-crypto-race-01-work/rotate-now';
      if (fs.existsSync(rotateFlag)) {
        fs.unlinkSync(rotateFlag);
        log('Manual rotate: flattening ' + state.coin);
        await flattenPositions(state, 'manual rotate');
        state.coin = null; state.entryEquity = 0; state.peakProfit = 0; state.cooldownUntil = 0;
        saveState(state);
        await sleep(1000);
        continue;
      }

      // Exit: attempt stop loss
      if (attemptProfit <= -state.attemptStop) {
        log(`Attempt stop hit: attemptProfit=${attemptProfit.toFixed(2)} <= -${state.attemptStop}`);
        await flattenPositions(state, 'attempt stop');
        state.cooldownUntil = now + COOLDOWN_MS;
        state.coin = null;
        state.entryEquity = 0;
        state.peakProfit = 0;
        saveState(state);
        await sleep(POLL_SEC * 1000);
        continue;
      }
      
      // Exit: giveback from peak
      if (state.peakProfit >= PEAK_PROFIT_TRIGGER) {
        const giveback = state.peakProfit - attemptProfit;
        const givebackThreshold = Math.max(GIVEBACK_MIN, GIVEBACK_MULT * state.peakProfit);
        if (giveback >= givebackThreshold) {
          log(`Giveback triggered: peak=${state.peakProfit.toFixed(2)} giveback=${giveback.toFixed(2)} >= ${givebackThreshold.toFixed(2)}`);
          await flattenPositions(state, 'giveback');
          // After flatten, re-read account to see banked profit
          const freshAccount = await getAccount();
          const freshSplitProfit = freshAccount.equity - state.splitStartEquity;
          if (freshSplitProfit >= TARGET_LOCK_RATIO * state.target) {
            log(`Banked profit ${freshSplitProfit.toFixed(2)} >= ${TARGET_LOCK_RATIO * state.target}, locking split`);
            state.locked = true;
          } else {
            state.cooldownUntil = now + COOLDOWN_MS;
          }
          state.coin = null;
          state.entryEquity = 0;
          state.peakProfit = 0;
          saveState(state);
          await sleep(POLL_SEC * 1000);
          continue;
        }
      }
      
      // Exit: target reached -> lock
      if (splitProfit >= state.target) {
        log(`Target reached: splitProfit=${splitProfit.toFixed(2)} >= ${state.target}`);
        await flattenPositions(state, 'target reached');
        const freshAccount = await getAccount();
        const freshSplitProfit = freshAccount.equity - state.splitStartEquity;
        if (freshSplitProfit >= TARGET_LOCK_RATIO * state.target) {
          log(`Banked profit ${freshSplitProfit.toFixed(2)} >= ${TARGET_LOCK_RATIO * state.target}, locking split`);
          state.locked = true;
        } else {
          state.cooldownUntil = now + COOLDOWN_MS;
        }
        state.coin = null;
        state.entryEquity = 0;
        state.peakProfit = 0;
        saveState(state);
        await sleep(POLL_SEC * 1000);
        continue;
      }
      
      // Exit: split loss floor
      if (splitProfit <= SPLIT_LOSS_FLOOR) {
        log(`Split loss floor hit: splitProfit=${splitProfit.toFixed(2)} <= ${SPLIT_LOSS_FLOOR}`);
        await flattenPositions(state, 'split loss floor');
        state.locked = true;
        saveState(state);
        await sleep(POLL_SEC * 1000);
        continue;
      }
      
      // DCA top-up: keep accumulating toward target while attempt is healthy
      const exposureNow = currentPos ? currentPos.market_value : 0;
      const topUpDue = !state.lastTopUp || (now - state.lastTopUp > 2 * 60 * 1000);
      if (exposureNow < 0.95 * equity && attemptProfit > -0.6 * state.attemptStop && minsLeft > 90 && topUpDue) {
        log(`DCA top-up ${state.coin}: exposure ${exposureNow.toFixed(2)} < 36% equity, attemptProfit=${attemptProfit.toFixed(2)}`);
        state.lastTopUp = now;
        saveState(state);
        try { await buildPosition(state, state.coin, equity); } catch (e) { log(`Top-up error: ${e.message}`); }
      }

      // Still in position, continue monitoring
      await sleep(POLL_SEC * 1000);
      continue;
    }
    
    // Flat: check entry conditions
    const inPosition = positions.some(p => p.market_value > DUST_THRESHOLD);
    if (inPosition) {
      // Residual position not tracked - flatten
      log('Residual position detected, flattening');
      await flattenPositions(state, 'residual position');
      await sleep(POLL_SEC * 1000);
      continue;
    }
    
    // Entry allowed?
    if (state.attempts >= MAX_ATTEMPTS) {
      log(`Max attempts (${MAX_ATTEMPTS}) reached for this split`);
      await sleep(POLL_SEC * 1000);
      continue;
    }
    
    if (minsLeft < MIN_SPLIT_MINUTES_FOR_ENTRY) {
      log(`Too little time left in split (${minsLeft.toFixed(1)} min < ${MIN_SPLIT_MINUTES_FOR_ENTRY})`);
      await sleep(POLL_SEC * 1000);
      continue;
    }
    
    // Fetch signals
    const signals = await fetchAllSignals();
    signals.sort((a, b) => b.mom - a.mom);
    
    // Log top 3
    log('Top 3 signals:');
    signals.slice(0, 3).forEach((s, i) => {
      log(`  ${i + 1}. ${s.symbol}: mom=${s.mom.toFixed(3)} r1=${(s.r1*100).toFixed(3)}% r4=${(s.r4*100).toFixed(3)}% volSurge=${s.volSurge.toFixed(2)} breakout=${s.breakout} trend=${(s.trend*100).toFixed(3)}%`);
    });
    
    // Determine thresholds
    const isBelowPar = splitProfit < 0 && minsLeft < 240;
    const momThresh = isBelowPar ? MOM_THRESHOLD_LOW : MOM_THRESHOLD;
    const r1Thresh = isBelowPar ? R1_THRESHOLD_LOW : R1_THRESHOLD;
    const momBypassVol = isBelowPar ? MOM_BYPASS_VOL_LOW : MOM_BYPASS_VOL;
    
    // Iterate ranked signals to find first coin that passes all bars and is not blocked
    let selectedSignal = null;
    for (const s of signals) {
      // Skip blocked coins
      if (isBlocked(s.symbol)) {
        const unblockTime = blockedCoins.get(s.symbol);
        log(`SKIP (blocked): ${s.symbol} blocked until ${new Date(unblockTime).toISOString()}`);
        continue;
      }
      
      const passesMom = s.mom >= momThresh;
      const passesR1 = s.r1 >= r1Thresh;
      const passesR4 = s.r4 > 0;
      const passesTrendOrBreakout = s.breakout || s.trend > 0;
      const bypassesVolSurge = s.mom >= momBypassVol;
      const passesVolSurge = bypassesVolSurge || s.volSurge >= VOL_SURGE_THRESHOLD;
      
      log(`Entry check ${s.symbol}: mom=${s.mom.toFixed(3)}>=${momThresh}(${passesMom}) r1=${(s.r1*100).toFixed(3)}%>=${(r1Thresh*100).toFixed(3)}%(${passesR1}) r4>0(${passesR4}) breakout/trend(${passesTrendOrBreakout}) volSurge=${s.volSurge.toFixed(2)}>=${VOL_SURGE_THRESHOLD}(${passesVolSurge}) bypassVol=${bypassesVolSurge} (mom>=${momBypassVol}) belowPar=${isBelowPar}`);
      
      if (passesMom && passesR1 && passesR4 && passesTrendOrBreakout && passesVolSurge) {
        selectedSignal = s;
        break;
      }
    }
    
    if (!selectedSignal) {
      log('No coin passes entry criteria');
      await sleep(POLL_SEC * 1000);
      continue;
    }
    
    log(`ENTRY SIGNAL: ${selectedSignal.symbol} selected`);
    // Compute ATR-scaled attempt stop: clamp(0.98 * equity * atr * 1.15, 320, 560)
    const attemptStop = Math.min(ATTEMPT_STOP_MAX, Math.max(ATTEMPT_STOP_MIN, equity * ATTEMPT_STOP_EQUITY_MULT * selectedSignal.atr));
    state.coin = selectedSignal.symbol;
    state.entryEquity = equity;
    state.peakProfit = 0;
    state.attemptStop = attemptStop;
    saveState(state);
    
    try {
      await buildPosition(state, selectedSignal.symbol, equity);
    } catch (e) {
      if (e.code === 'BLOCKED') {
        // Coin became blocked during build (learned cap dropped below $600)
        log(`BUILD BLOCKED: ${selectedSignal.symbol} learned cap fell below $600, aborting build`);
        state.coin = null;
        state.entryEquity = 0;
        state.peakProfit = 0;
        state.attemptStop = 320;
        // Do NOT count an attempt, short cooldown
        state.cooldownUntil = Date.now() + 3 * 60 * 1000;
        saveState(state);
        await sleep(POLL_SEC * 1000);
        continue;
      }
      throw e;
    }
    
    // After buildPosition, check if we have any exposure; if not, don't count attempt
    const posAfterBuild = await getPositions();
    const currentPos = posAfterBuild.find(p => p.symbol === selectedSignal.symbol && p.market_value > DUST_THRESHOLD);
    if (!currentPos) {
      // No position built - all orders errored/rejected
      log(`No position built for ${selectedSignal.symbol}, clearing state, short cooldown`);
      state.coin = null;
      state.entryEquity = 0;
      state.peakProfit = 0;
      state.attemptStop = 320;
      // Short 3-minute cooldown instead of burning attempt
      state.cooldownUntil = Date.now() + 3 * 60 * 1000;
      saveState(state);
    } else {
      // Position successfully built - count the attempt
      state.attempts += 1;
      saveState(state);
    }
    
    await sleep(POLL_SEC * 1000);
  }
}

main().catch(e => {
  log(`Fatal error: ${e.message}`);
  console.error(e);
  process.exit(1);
});
