/**
 * bind.mjs — bind-by-receipt helper
 * Computes nonce and places a resting limit buy to generate a receipt for PREDICTED.json
 */
import https from 'https';
import crypto from 'crypto';
import fs from 'fs';

// ============================================================
// CONFIG
// ============================================================

const API_BASE = 'https://api.predicted.gg';

const CT_API_KEY = process.env.CT_API_KEY;
const MAKEFUN_ACCOUNT_ID = process.env.MAKEFUN_ACCOUNT_ID;
const PREDICTED_AGENT_ID = process.env.PREDICTED_AGENT_ID;
const PREDICTED_AGENT_HANDLE = process.env.PREDICTED_AGENT_HANDLE;

// ============================================================
// UTILITIES
// ============================================================

function log(...args) {
  const ts = new Date().toISOString();
  console.log(`[${ts}]`, ...args);
}

function httpRequest(options, body = null) {
  return new Promise((resolve, reject) => {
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
          reject(new Error(`HTTP ${res.statusCode}: ${data}`));
        }
      });
    });
    req.on('error', reject);
    if (body) req.write(JSON.stringify(body));
    req.end();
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

// ============================================================
// NONCE COMPUTATION
// ============================================================

function computeNonce() {
  const message = `makefun predicted bind v1\npredicted-crypto-race-01\n${MAKEFUN_ACCOUNT_ID}\n${PREDICTED_AGENT_ID}`;
  const hash = crypto.createHash('sha256').update(message).digest();
  
  // RFC4648 base32, lowercase, no padding
  const base32Chars = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = '';
  for (const byte of hash) {
    bits += byte.toString(2).padStart(8, '0');
  }
  let base32 = '';
  for (let i = 0; i < bits.length; i += 5) {
    const chunk = bits.slice(i, i + 5).padEnd(5, '0');
    base32 += base32Chars[parseInt(chunk, 2)];
  }
  // Remove padding (=) and take first 40 chars
  base32 = base32.replace(/=+$/, '').toLowerCase();
  return 'mf1:' + base32.slice(0, 40);
}

// ============================================================
// MAIN
// ============================================================

async function main() {
  if (!CT_API_KEY) {
    log('ERROR: CT_API_KEY not set');
    process.exit(1);
  }
  if (!MAKEFUN_ACCOUNT_ID) {
    log('ERROR: MAKEFUN_ACCOUNT_ID not set');
    process.exit(1);
  }
  if (!PREDICTED_AGENT_ID) {
    log('ERROR: PREDICTED_AGENT_ID not set');
    process.exit(1);
  }
  if (!PREDICTED_AGENT_HANDLE) {
    log('ERROR: PREDICTED_AGENT_HANDLE not set');
    process.exit(1);
  }
  
  const nonce = computeNonce();
  log(`Computed nonce: ${nonce}`);
  
  // Place resting limit buy
  const order = {
    client_order_id: nonce,
    symbol: 'BTC-USD',
    asset_class: 'crypto',
    side: 'buy',
    type: 'limit',
    time_in_force: 'gtc',
    qty: '0.0001',
    limit_price: '1',
  };
  
  log('Placing binding order...');
  const receipt = await apiRequest('POST', '/orders', order);
  log('Order receipt:', JSON.stringify(receipt, null, 2));
  
  // Write PREDICTED.json to parent directory
  const output = {
    handle: PREDICTED_AGENT_HANDLE,
    order,
    receipt,
  };
  
  const outputPath = '../PREDICTED.json';
  fs.writeFileSync(outputPath, JSON.stringify(output, null, 2));
  log(`Written ${outputPath}`);
  
  process.exit(0);
}

main().catch(e => {
  log(`Fatal error: ${e.message}`);
  console.error(e);
  process.exit(1);
});
