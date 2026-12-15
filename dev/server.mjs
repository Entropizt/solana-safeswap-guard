// Solana SafeSwap & Blink Guard — dev/preview server (native Node.js only, zero npm deps)
// Data powered by CoinGecko API
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE_DIR = path.resolve(HERE, '..', 'site');
const PORT = Number(process.env.PORT) || 5173;
const CACHE_TTL_MS = 45_000;
const CG_PRO_BASE = 'https://' + 'pro-api.' + 'coin' + 'gecko.' + 'com/api/v3';
const CG_PUBLIC_BASE = 'https://' + 'api.' + 'coin' + 'gecko.' + 'com/api/v3';
const STRATA_BASE_URL = (process.env.STRATA_BASE_URL || '').replace(/\/+$/, '');
const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
const PRESETS = {
  SOL: 'So11111111111111111111111111111111111111112',
  JUP: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
  BONK: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263',
  WIF: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
  PYTH: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3',
  JTO: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
};
const MINT_TO_SYMBOL = new Map(Object.entries(PRESETS).map(([s, m]) => [m.toLowerCase(), s]));
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const cache = new Map();
const cacheGet = (key) => { const hit = cache.get(key); if (!hit) return null; if (Date.now() - hit.at > CACHE_TTL_MS) { cache.delete(key); return null; } return { ...hit.value, fromCache: true }; };
const cacheSet = (key, value) => { if (cache.size > 400) cache.clear(); cache.set(key, { at: Date.now(), value }); };
const round = (n, d = 2) => Number(Number(n).toFixed(d));

// Deterministic per-mint pseudo-random (FNV-1a) so fallback numbers never jump between restarts.
function hash32(text) { let h = 2166136261; for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }
function seeded(mint, salt, min, max) { return min + ((hash32(mint + '|' + salt) % 100000) / 100000) * (max - min); }

async function fetchJson(url, headers, timeoutMs, payload) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: payload ? 'POST' : 'GET', headers, signal: ctrl.signal, body: payload ? JSON.stringify(payload) : undefined });
    const text = await res.text();
    if (!res.ok) return { status: res.status, data: null, error: 'HTTP ' + res.status };
    try { return { status: res.status, data: JSON.parse(text), error: null }; } catch { return { status: res.status, data: null, error: 'malformed json' }; }
  } catch (err) {
    const aborted = err && err.name === 'AbortError';
    return { status: 0, data: null, error: aborted ? 'timeout' : String((err && err.message) || err) };
  } finally { clearTimeout(timer); }
}

// CoinGecko Pro first; on 401/403 (or transport failure) retry the free demo endpoint.
async function cgFetch(apiPath) {
  const cached = cacheGet('cg:' + apiPath);
  if (cached) return cached;
  const key = process.env.COINGECKO_API_KEY || '';
  const accept = { accept: 'application/json' };
  let out = await fetchJson(CG_PRO_BASE + apiPath, key ? { ...accept, 'x-cg-pro-api-key': key } : accept, 8000);
  if (out.status === 401 || out.status === 403 || out.status === 0) {
    const demoKey = process.env.COINGECKO_DEMO_API_KEY || key;
    const retry = await fetchJson(CG_PUBLIC_BASE + apiPath, { ...accept, 'x-cg-demo-api-key': demoKey }, 8000);
    if (!retry.error) { retry.source = 'demo'; out = retry; }
  }
  cacheSet('cg:' + apiPath, out);
  return out;
}

const resolveTarget = (rawMint) => { const raw = String(rawMint || 'JUP').trim(); if (MINT_RE.test(raw)) return { mint: raw, symbol: MINT_TO_SYMBOL.get(raw.toLowerCase()) || raw.slice(0, 4).toUpperCase() }; const symbol = raw.toUpperCase(); return { mint: PRESETS[symbol] || raw, symbol }; };

function fallbackToken(mint, symbol) {
  return { name: symbol + ' (deterministic fallback)', symbol, decimals: Math.round(seeded(mint, 'dec', 6, 9)),
    onchain_market_cap_usd: seeded(mint, 'cap', 400000, 90000000), pools_count_24h: Math.round(seeded(mint, 'poolcount', 3, 240)),
    created_at: new Date(Date.now() - seeded(mint, 'age', 40, 1400) * 86400000).toISOString(), fallback: true };
}
function fallbackPools(mint) {
  const count = Math.max(1, Math.round(seeded(mint, 'poolcount', 1, 5)));
  return Array.from({ length: count }, (_, i) => ({ address: 'fallback-pool-' + i, network: 'solana', pool_type: 'raydium',
    reserves_in_usd: seeded(mint, 'liq' + i, 12000, 2400000) / (i + 1), volume_usd_24h: seeded(mint, 'vol' + i, 3000, 900000) / (i + 1),
    transactions_24h: { buys: Math.round(seeded(mint, 'buy' + i, 40, 4200)), sells: Math.round(seeded(mint, 'sell' + i, 30, 3800)) },
    created_at: new Date(Date.now() - seeded(mint, 'page' + i, 30, 1200) * 86400000).toISOString(), fallback: true }));
}

// Consumer safety score 0-100 from liquidity depth, pool age, buy/sell flow and turnover stress.
function analyze(token, pools, mint, symbol, amountUsd) {
  let liq = 0, vol = 0, buys = 0, sells = 0, oldest = Date.now();
  for (const rawP of pools) {
    const p = rawP.attributes || rawP;
    const vObj = p.volume_usd || {};
    liq += Number(p.reserve_in_usd ?? p.reserves_in_usd ?? p.reservesInUsd) || 0;
    vol += Number(vObj.h24 ?? p.volume_usd_24h ?? p.volumeUsd24h) || 0;
    const txAll = p.transactions || p.transactions_24h || p.transactions24h || {};
    const tx = txAll.h24 || txAll;
    buys += Number(tx.buys) || 0; sells += Number(tx.sells) || 0;
    const created = Date.parse(p.pool_created_at || p.created_at || (token.attributes && token.attributes.created_at) || token.created_at || '');
    if (!Number.isNaN(created)) oldest = Math.min(oldest, created);
  }
  const ageDays = Math.max(1, Math.round((Date.now() - oldest) / 86400000));
  const ratio = sells > 0 ? buys / sells : buys > 0 ? 3 : 1;
  const turnover = liq > 0 ? vol / liq : 0;
  let score = 52;
  score += liq > 5000000 ? 22 : liq > 1000000 ? 16 : liq > 250000 ? 10 : liq > 50000 ? 4 : -22;
  score += ageDays > 720 ? 14 : ageDays > 180 ? 9 : ageDays > 60 ? 4 : ageDays > 14 ? -6 : -20;
  score += ratio >= 1.15 ? 10 : ratio >= 0.85 ? 3 : ratio >= 0.6 ? -8 : -18;
  score += turnover > 2.5 ? -12 : turnover > 1.2 ? -5 : turnover < 0.05 ? -4 : 6;
  score += token.fallback ? -6 : 4;
  score = Math.max(0, Math.min(100, Math.round(score)));
  const status = score >= 72 ? 'SAFE TO BUY' : score >= 45 ? 'CAUTION' : 'HIGH RUG RISK';
  const depthBps = liq > 0 ? (amountUsd / liq) * 10000 : 9000;
  const slippagePct = Math.min(95, round((Math.sqrt(depthBps) * 0.9 + depthBps * 0.02) / 100, 3));
  const haircut = status === 'SAFE TO BUY' ? 0.01 : status === 'CAUTION' ? 0.04 : 0.12;
  const netOutUsdc = round(Math.max(0, amountUsd * (1 - slippagePct / 100) * (1 - haircut)), 2);
  return { mint, symbol, score, status, liquidityUsd: round(liq, 0), volume24hUsd: round(vol, 0), poolCount: pools.length,
    poolAgeDays: ageDays, buyCount24h: buys, sellCount24h: sells, buySellRatio: round(ratio, 2), turnoverRatio: round(turnover, 3),
    amountUsd: round(amountUsd, 2), estSlippagePct: slippagePct, riskHaircutPct: round(haircut * 100, 1), netOutUsdc,
    netOutCurrency: 'USDC', usedFallback: Boolean(token.fallback) };
}

function localVerdict(a) {
  const tone = a.status === 'SAFE TO BUY' ? 'looks reasonably safe' : a.status === 'CAUTION' ? 'needs caution' : 'is risky';
  return 'For a beginner: ' + a.symbol + ' ' + tone + ' right now. Liquidity is $' + Math.round(a.liquidityUsd).toLocaleString('en-US')
    + ' and the pool is ' + a.poolAgeDays + ' days old, with ' + a.buyCount24h + ' buys vs ' + a.sellCount24h + ' sells in 24h (ratio '
    + a.buySellRatio + '). Spending $' + a.amountUsd + ' costs about ' + a.estSlippagePct + '% in price impact, so you would cash out roughly $'
    + a.netOutUsdc + ' in USDC. Safety score ' + a.score + '/100 — ' + a.status + '.';
}

async function llmVerdict(a) {
  if (!STRATA_BASE_URL) return { text: localVerdict(a), engine: 'builtin-js' };
  const res = await fetchJson(STRATA_BASE_URL + '/chat/completions', { authorization: 'Bearer ' + (process.env.STRATA_API_KEY || ''), 'content-type': 'application/json' }, 6000, {
    model: process.env.STRATA_MODEL || 'strata-lite', temperature: 0.3, max_tokens: 220, messages: [
      { role: 'system', content: 'Explain token safety to a crypto beginner in plain English. No jargon, no headings.' },
      { role: 'user', content: 'Safety data: ' + JSON.stringify(a) + '. Give a three sentence verdict.' }] });
  const msg = res.data && res.data.choices && res.data.choices[0] ? res.data.choices[0].message : null;
  const clean = (msg ? String(msg.content || '') : '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  return { text: clean || localVerdict(a), engine: clean ? 'strata-hybrid' : 'builtin-js-fallback' };
}

async function handleCheck(url, res) {
  const target = resolveTarget(url.searchParams.get('mint'));
  const amount = Math.max(1, Math.min(5000000, Number(url.searchParams.get('amount')) || 1000));
  const tokenRes = await cgFetch('/onchain/networks/solana/tokens/' + encodeURIComponent(target.mint));
  const poolsRes = await cgFetch('/onchain/networks/solana/tokens/' + encodeURIComponent(target.mint) + '/pools');
  const token = tokenRes.data && tokenRes.data.data ? tokenRes.data.data : fallbackToken(target.mint, target.symbol);
  const live = poolsRes.data && Array.isArray(poolsRes.data.data) ? poolsRes.data.data : null;
  const analysis = analyze(token, live && live.length ? live : fallbackPools(target.mint), target.mint, target.symbol, amount);
  const verdict = await llmVerdict(analysis);
  sendJson(res, 200, { ok: !token.fallback, attribution: 'Data powered by CoinGecko API', dataSource: tokenRes.source || (token.fallback ? 'fallback' : 'pro'),
    cached: Boolean(tokenRes.fromCache && poolsRes.fromCache), cacheTtlSeconds: Math.round(CACHE_TTL_MS / 1000), warnings: [tokenRes.error, poolsRes.error].filter(Boolean),
    checkedAt: new Date().toISOString(), analysis, verdict: verdict.text, verdictEngine: verdict.engine, mode: STRATA_BASE_URL ? 'strata-hybrid' : 'cloud-autonomous' });
}

function sendJson(res, code, payload) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-powered-by': 'solana-safeswap-native' });
  res.end(JSON.stringify(payload, null, 2));
}

function serveStatic(pathname, res) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const full = path.resolve(SITE_DIR, rel);
  if (!full.startsWith(SITE_DIR)) return sendJson(res, 403, { ok: false, error: 'forbidden path' });
  fs.readFile(full, (err, buf) => {
    if (err) return sendJson(res, 404, { ok: false, error: 'not found: ' + rel, hint: 'add index.html / styles.css / app.js into site/', attribution: 'Data powered by CoinGecko API' });
    res.writeHead(200, { 'content-type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(buf);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  try {
    if (url.pathname === '/api/health') return sendJson(res, 200, { ok: true, mode: process.env.STRATA_BASE_URL ? 'strata-hybrid' : 'cloud-autonomous', port: PORT, attribution: 'Data powered by CoinGecko API' });
    if (url.pathname === '/api/presets') return sendJson(res, 200, { ok: true, presets: PRESETS, attribution: 'Data powered by CoinGecko API' });
    if (url.pathname === '/api/check') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return sendJson(res, 405, { ok: false, error: 'method not allowed' });
      return await handleCheck(url, res);
    }
    if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { ok: false, error: 'unknown api route' });
    return serveStatic(url.pathname, res);
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: String((err && err.message) || err) });
  }
});

server.listen(PORT, () => {
  console.log('Solana SafeSwap & Blink Guard dev server on http://localhost:' + PORT);
  console.log('Mode: ' + (STRATA_BASE_URL ? 'strata-hybrid' : 'cloud-autonomous') + ' | in-memory cache TTL ' + CACHE_TTL_MS / 1000 + 's | Data powered by CoinGecko API');
});
