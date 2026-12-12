// Solana SafeSwap & Blink Guard — end-to-end smoke test (scripts/e2e_verify.mjs)
// Boots dev/server.mjs on a test port with STRATA_BASE_URL="" and exercises every public route.
// Zero npm dependencies: node:http + child_process only. Data powered by CoinGecko API
import { spawn } from 'node:child_process';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER = path.resolve(HERE, '..', 'dev', 'server.mjs');
const PORT = Number(process.env.E2E_PORT) || 5199;
const JUP_MINT = 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN';
const RANDOM_MINT = '4k3Dyjzvzp8eMZWUXbBCjEvwSkkk59S5iCNLY3QrkX6R';
const ATTRIBUTION = 'Data powered by CoinGecko API';
const STATUSES = new Set(['SAFE TO BUY', 'CAUTION', 'HIGH RUG RISK']);
const started = Date.now(); let passed = 0; let failed = 0;

const say = (line) => process.stdout.write(line + '\n');
function check(name, condition, detail) {
  if (condition) { passed++; say('  ok   ' + name); } else { failed++; say('  FAIL ' + name + (detail ? ' -> ' + detail : '')); }
  return Boolean(condition);
}

function request(pathname, timeoutMs = 45000) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: pathname, timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => { let json = null; try { json = JSON.parse(body); } catch (err) { json = null; } resolve({ status: res.statusCode || 0, body, json, type: String(res.headers['content-type'] || '') }); });
    });
    req.on('timeout', () => req.destroy(new Error('client timeout after ' + timeoutMs + 'ms')));
    req.on('error', reject);
  });
}

say('E2E: starting dev/server.mjs on 127.0.0.1:' + PORT + ' (STRATA_BASE_URL="")');
const server = spawn(process.execPath, [SERVER], {
  env: { ...process.env, PORT: String(PORT), STRATA_BASE_URL: '' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = ''; let exited = false;
server.stdout.on('data', (chunk) => { serverLog += chunk; });
server.stderr.on('data', (chunk) => { serverLog += chunk; });
server.on('exit', (code, signal) => { exited = true; say('  info server exited code=' + code + ' signal=' + signal); });
server.on('error', (err) => { exited = true; say('  FAIL cannot spawn server -> ' + err.message); });

const watchdog = setTimeout(() => {
  say('  FAIL watchdog: e2e exceeded 180s');
  say('--- server log ---\n' + serverLog.slice(-1500));
  server.kill('SIGKILL');
  process.exit(1);
}, 180000);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitForServer() {
  for (let attempt = 1; attempt <= 60; attempt++) {
    if (exited) return false;
    try { const health = await request('/api/health', 2000); if (health.status === 200) return true; } catch (err) { /* port not open yet */ }
    await sleep(250);
  }
  return false;
}

function verifyAnalysis(label, json, expectedMint, expectedAmount) {
  const a = json && json.analysis ? json.analysis : {};
  check(label + ' status is SAFE / CAUTION / HIGH RUG RISK', STATUSES.has(a.status), 'got ' + a.status);
  check(label + ' score sits inside 0-100', Number.isFinite(a.score) && a.score >= 0 && a.score <= 100, 'got ' + a.score);
  check(label + ' resolves the requested mint', a.mint === expectedMint, 'got ' + a.mint);
  check(label + ' echoes the requested ticket', Number(a.amountUsd) === expectedAmount, 'got ' + a.amountUsd);
  check(label + ' net USDC output is positive and never above the ticket', Number.isFinite(a.netOutUsdc) && a.netOutUsdc > 0 && a.netOutUsdc <= expectedAmount, 'got ' + a.netOutUsdc);
  check(label + ' settles in USDC and reports slippage', a.netOutCurrency === 'USDC' && Number.isFinite(a.estSlippagePct) && a.estSlippagePct >= 0, 'ccy=' + a.netOutCurrency + ' slip=' + a.estSlippagePct);
  check(label + ' liquidity, volume and pool age are reported', Number.isFinite(a.liquidityUsd) && Number.isFinite(a.volume24hUsd) && Number.isFinite(a.poolAgeDays), 'liq=' + a.liquidityUsd + ' vol=' + a.volume24hUsd);
  check(label + ' plain-English verdict is not empty', typeof json.verdict === 'string' && json.verdict.trim().length > 40, 'len=' + (json.verdict ? json.verdict.length : 0));
  check(label + ' attribution present in the API payload', json.attribution === ATTRIBUTION, 'got ' + json.attribution);
}

async function main() {
  if (!check('server is listening on 127.0.0.1:' + PORT, await waitForServer(), 'no /api/health answer within 15s')) return;
  const home = await request('/');
  check('GET / returns 200 text/html', home.status === 200 && home.type.includes('text/html'), 'status=' + home.status + ' type=' + home.type);
  check('GET / shows attribution "' + ATTRIBUTION + '"', home.body.includes(ATTRIBUTION), 'string missing from index.html');
  check('GET / wires up site/app.js and the verdict widgets', home.body.includes('app.js') && home.body.includes('statusBadge') && home.body.includes('mOutput'), 'script tag or element ids missing');
  const app = await request('/app.js');
  check('GET /app.js serves javascript with attribution', app.status === 200 && app.type.includes('javascript') && app.body.includes(ATTRIBUTION), 'status=' + app.status + ' type=' + app.type);
  const health = await request('/api/health');
  check('GET /api/health returns 200 with ok=true', health.status === 200 && Boolean(health.json && health.json.ok), 'status=' + health.status);
  check('GET /api/health runs cloud-autonomous on port ' + PORT, health.json && health.json.mode === 'cloud-autonomous' && Number(health.json.port) === PORT, 'mode=' + (health.json && health.json.mode) + ' port=' + (health.json && health.json.port));
  check('GET /api/health carries attribution', health.json && health.json.attribution === ATTRIBUTION, 'got ' + (health.json && health.json.attribution));
  const presets = await request('/api/presets');
  check('GET /api/presets exposes the canonical JUP mint', presets.status === 200 && presets.json && presets.json.presets && presets.json.presets.JUP === JUP_MINT, 'got ' + (presets.json && presets.json.presets && presets.json.presets.JUP));
  const jup = await request('/api/check?mint=JUP&amount=1000');
  if (check('GET /api/check?mint=JUP&amount=1000 returns 200', jup.status === 200, 'status=' + jup.status + ' body=' + jup.body.slice(0, 180))) verifyAnalysis('JUP $1,000', jup.json, JUP_MINT, 1000);
  const arbitrary = await request('/api/check?mint=' + RANDOM_MINT + '&amount=5000');
  if (check('GET /api/check with an arbitrary mint returns 200', arbitrary.status === 200, 'status=' + arbitrary.status + ' body=' + arbitrary.body.slice(0, 180))) verifyAnalysis('arbitrary mint $5,000', arbitrary.json, RANDOM_MINT, 5000);
  const unknown = await request('/api/nope');
  check('GET /api/nope fails fast with 404 instead of hanging', unknown.status === 404, 'got ' + unknown.status);
  say('');
  say('E2E ' + (failed === 0 ? 'PASSED' : 'FAILED') + ': ' + passed + ' ok, ' + failed + ' failed, in ' + ((Date.now() - started) / 1000).toFixed(1) + 's');
  if (failed > 0) say('--- server log ---\n' + serverLog.slice(-1500));
  server.kill('SIGKILL');
  clearTimeout(watchdog);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  say('  FAIL e2e crashed -> ' + ((err && err.stack) || err));
  say('--- server log ---\n' + serverLog.slice(-1500));
  server.kill('SIGKILL');
  clearTimeout(watchdog);
  process.exit(1);
});
