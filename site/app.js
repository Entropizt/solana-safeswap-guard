// Solana SafeSwap & Blink Guard — live scanner front-end (site/app.js)
// Traffic light, 4 metric cards, net USDC output after slippage, shareable Solana Action / Blink link.
// Data powered by CoinGecko API
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const PRESETS = {
    SOL: 'So11111111111111111111111111111111111111112', JUP: 'JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN',
    BONK: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263', WIF: 'EKpQGSJtjMFqKZ9KQanSqYXRcF8fBopzLHYxdM65zcjm',
    PYTH: 'HZ1JovNiVvGrGNiiYvEozEVgZ58xaU3RKwX8eACQBCt3', JTO: 'jtojtomepa8beP8AuQc6eXt5FriJwfFMwQx2v2f9mCL',
  };
  const MINT_TO_SYMBOL = new Map(Object.entries(PRESETS).map(([s, m]) => [m.toLowerCase(), s]));
  const MINT_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
  const ATTRIBUTION = 'Data powered by CoinGecko API';
  const DEFAULT_MINT = PRESETS.JUP, DEFAULT_AMOUNT = 1000;
  const state = { mint: DEFAULT_MINT, amount: DEFAULT_AMOUNT, busy: false, controller: null, copyTimer: 0 };

  const money = (n, d = 0) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  const compactUsd = (n) => { const v = Number(n) || 0; if (v >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B'; if (v >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M'; if (v >= 1e3) return '$' + Math.round(v / 1e3) + 'K'; return '$' + Math.round(v); };
  const shortMint = (m) => (m && m.length > 12 ? m.slice(0, 4) + '…' + m.slice(-4) : m || 'no mint');
  const toneOf = (status) => (status === 'SAFE TO BUY' ? 'safe' : status === 'CAUTION' ? 'caution' : 'risk');
  const clock = () => new Date().toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' });
  const symbolOf = (mint) => MINT_TO_SYMBOL.get(String(mint).toLowerCase()) || String(mint).slice(0, 4).toUpperCase();
  const clampAmount = (raw) => { const n = Math.round(Number(raw)); return Number.isFinite(n) && n > 0 ? Math.min(5000000, n) : DEFAULT_AMOUNT; };
  const resolveMint = (raw) => { const t = String(raw || '').trim(); const preset = PRESETS[t.toUpperCase()]; if (preset) return preset; return MINT_RE.test(t) ? t : null; };

  function setHint(message, tone) { const el = $('hint'); el.textContent = message; el.style.color = tone === 'error' ? 'var(--risk)' : tone === 'ok' ? 'var(--safe)' : ''; }
  function setPill(id, label, tone) { const el = $(id); el.textContent = label; el.className = 'pill ' + tone; }
  function setBadge(status, tone) { const badge = $('statusBadge'); badge.textContent = status; badge.dataset.state = tone; }
  function markActive(selector, predicate) { document.querySelectorAll(selector).forEach((el) => el.classList.toggle('is-active', Boolean(predicate(el)))); }
  function syncControls() { $('mint').value = state.mint; markActive('.chip', (c) => resolveMint(c.dataset.mint) === state.mint || resolveMint(c.dataset.name) === state.mint); markActive('.amount', (b) => Number(b.dataset.amount) === state.amount); }
  function blinkUrl(mint, amount) { const page = location.origin + location.pathname + '?mint=' + encodeURIComponent(mint) + '&amount=' + encodeURIComponent(amount); return 'https://solana.com/action?url=' + encodeURIComponent(page); }

  function setBusy(busy) {
    state.busy = busy;
    const btn = $('checkBtn');
    btn.disabled = busy;
    btn.textContent = busy ? 'Checking safety…' : 'Check Token Safety';
    $('verdict').setAttribute('aria-busy', busy ? 'true' : 'false');
    if (!busy) return;
    setBadge('CHECKING…', 'caution');
    $('statusNote').textContent = 'Reading live pool depth, 24h volume and buy/sell flow…';
    setHint('Scanning the pool for ' + shortMint(state.mint) + ' at ' + money(state.amount) + ' — usually under 3 seconds.', 'ok');
  }

  function renderError(message) {
    setBadge('CHECK FAILED', 'risk');
    $('tokenName').textContent = symbolOf(state.mint); $('tokenMint').textContent = shortMint(state.mint);
    $('statusNote').textContent = 'No live numbers this time · ' + ATTRIBUTION;
    $('plainText').textContent = message + ' Nothing was bought and nothing is broken — your mint and ticket stay exactly as you typed them, so press "Check Token Safety" again in a few seconds.';
    $('plainList').innerHTML = '<li class="warn">Safety score, liquidity depth and buy/sell pressure stay hidden until a check succeeds.</li><li class="warn">Your ' + money(state.amount) + ' output estimate is paused — never swap on a blank verdict.</li>';
    ['mLiquidity', 'mVolume', 'mPressure', 'mOutput'].forEach((id) => { $(id).textContent = '—'; });
    setPill('pillLiquidity', 'No data', 'info'); setPill('pillVolume', 'No data', 'info'); setPill('pillPressure', 'No data', 'info'); setPill('pillOutput', 'No data', 'info');
    $('mOutputNote').textContent = 'Estimated USDC output appears after a successful check.';
    $('scoreRing').style.setProperty('--score', 0); $('scoreValue').textContent = '0';
    $('rcToken').textContent = symbolOf(state.mint); $('rcStatus').textContent = 'UNKNOWN'; $('rcScore').textContent = '(—/100)';
    $('rcAmount').textContent = money(state.amount); $('rcOutput').textContent = '—'; $('rcDepth').textContent = '—';
    $('checkedAt').textContent = 'failed ' + clock();
    $('blinkLink').value = blinkUrl(state.mint, state.amount);
    setHint(message + ' — press "Check Token Safety" to retry.', 'error');
  }

  function render(data) {
    const a = data.analysis, tone = toneOf(a.status), symbol = a.symbol || symbolOf(a.mint);
    const buys = Number(a.buyCount24h) || 0, sells = Number(a.sellCount24h) || 0;
    const sellShare = buys + sells > 0 ? Math.round((sells / (buys + sells)) * 100) : 50;
    const ratio = Number(a.buySellRatio) || 0, slippage = Number(a.estSlippagePct) || 0, net = Number(a.netOutUsdc) || 0;
    setBadge(a.status, tone);
    $('tokenName').textContent = symbol; $('tokenMint').textContent = shortMint(a.mint);
    $('scoreRing').style.setProperty('--score', a.score); $('scoreValue').textContent = a.score;
    const source = data.cached ? 'cached ' + data.cacheTtlSeconds + 's ago' : (data.dataSource || 'live');
    $('statusNote').textContent = 'Checked ' + clock() + ' · ' + source + (data.ok === false ? ' · fallback numbers' : '') + ' · ' + ATTRIBUTION;
    $('plainText').textContent = data.verdict || ('For a beginner: ' + symbol + ' scores ' + a.score + '/100 (' + a.status + '). Spending ' + money(a.amountUsd) + ' costs about ' + slippage + '% in price impact, so you would cash out roughly ' + money(net, 2) + ' in USDC.');
    $('plainList').innerHTML = '<li class="' + (a.liquidityUsd > 1e6 ? 'ok' : 'warn') + '">Pool depth is ' + compactUsd(a.liquidityUsd) + ', so your ' + money(a.amountUsd) + ' ticket is ' + (a.liquidityUsd > 1e6 ? 'only a small slice of a real market.' : 'a big slice of a thin pool — expect slippage.') + '</li>'
      + '<li class="' + (a.turnoverRatio > 2.5 ? 'warn' : 'ok') + '">24h volume is ' + compactUsd(a.volume24hUsd) + ' across ' + a.poolCount + ' pool' + (a.poolCount === 1 ? '' : 's') + ', the oldest pool is ' + a.poolAgeDays + ' day' + (a.poolAgeDays === 1 ? '' : 's') + ' old.</li>'
      + '<li class="' + (ratio >= 1 ? 'ok' : 'warn') + '">Buy/sell ratio is ' + ratio.toFixed(2) + ' (' + (100 - sellShare) + '% buys) — ' + (ratio >= 1 ? 'buyers are leading today.' : 'sellers are leading today, so expect dips.') + '</li>';
    $('mLiquidity').textContent = compactUsd(a.liquidityUsd);
    setPill('pillLiquidity', a.liquidityUsd > 5e6 ? 'Deep' : a.liquidityUsd > 1e6 ? 'Fair' : 'Thin', a.liquidityUsd > 1e6 ? 'good' : 'warn');
    $('mVolume').textContent = compactUsd(a.volume24hUsd) + ' / 24h';
    setPill('pillVolume', a.turnoverRatio > 2.5 ? 'Overheated' : a.turnoverRatio < 0.05 ? 'Quiet' : 'Healthy', a.turnoverRatio > 2.5 || a.turnoverRatio < 0.05 ? 'warn' : 'good');
    $('mPressure').textContent = ratio.toFixed(2);
    setPill('pillPressure', sellShare + '% sells', ratio >= 1 ? 'good' : 'warn');
    $('mOutput').textContent = money(net, 2) + ' USDC';
    setPill('pillOutput', '-' + slippage + '% impact', tone === 'risk' ? 'warn' : 'info');
    $('mOutputNote').textContent = money(a.amountUsd) + ' in → ' + money(net, 2) + ' USDC out after ' + slippage + '% price impact and a ' + a.riskHaircutPct + '% risk buffer.';
    $('rcToken').textContent = symbol; $('rcStatus').textContent = a.status; $('rcScore').textContent = '(' + a.score + '/100)';
    $('rcAmount').textContent = money(a.amountUsd); $('rcOutput').textContent = money(net, 2) + ' USDC'; $('rcDepth').textContent = compactUsd(a.liquidityUsd);
    $('checkedAt').textContent = clock();
    $('blinkLink').value = blinkUrl(a.mint, a.amountUsd);
    setHint(a.status + ' · ' + money(a.amountUsd) + ' would return about ' + money(net, 2) + ' in USDC. ' + ATTRIBUTION, tone === 'risk' ? 'error' : 'ok');
  }

  async function runCheck() {
    if (state.busy) return;
    if (state.controller) state.controller.abort();
    state.controller = new AbortController();
    const timer = setTimeout(() => state.controller.abort(), 20000);
    setBusy(true);
    try {
      const res = await fetch('/api/check?mint=' + encodeURIComponent(state.mint) + '&amount=' + encodeURIComponent(state.amount), { headers: { accept: 'application/json' }, signal: state.controller.signal });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data || !data.analysis) throw new Error(data && data.error ? 'the server said: ' + data.error : 'the scanner replied with an unreadable answer');
      render(data);
    } catch (err) {
      const timedOut = err && err.name === 'AbortError';
      renderError(timedOut ? 'The check timed out after 20 seconds.' : 'We could not reach the safety scanner (' + String((err && err.message) || err) + ').');
    } finally {
      clearTimeout(timer); state.controller = null; setBusy(false);
    }
  }

  function selectTarget(mint, amount) {
    state.mint = mint; state.amount = amount; syncControls();
    history.replaceState(null, '', location.pathname + '?mint=' + encodeURIComponent(mint) + '&amount=' + encodeURIComponent(amount));
    runCheck();
  }

  function readUrl() {
    const params = new URL(location.href).searchParams;
    return { mint: resolveMint(params.get('mint')) || DEFAULT_MINT, amount: clampAmount(params.get('amount') || params.get('amt') || DEFAULT_AMOUNT) };
  }

  async function copyLink() {
    const btn = $('copyBtn'), hint = $('copyHint'), input = $('blinkLink'), value = input.value;
    const flash = (label, message, tone) => {
      btn.textContent = label; hint.textContent = message; hint.style.color = tone === 'error' ? 'var(--risk)' : 'var(--safe)';
      clearTimeout(state.copyTimer);
      state.copyTimer = setTimeout(() => { btn.textContent = 'Copy link'; hint.textContent = 'Format: solana.com/action → Blink card → your hosted check page · ' + ATTRIBUTION; hint.style.color = ''; }, 2200);
    };
    try {
      if (navigator.clipboard && window.isSecureContext) await navigator.clipboard.writeText(value);
      else { input.focus(); input.select(); input.setSelectionRange(0, value.length); document.execCommand('copy'); }
      flash('Copied ✓', 'Blink link is on your clipboard — paste it into your group chat.', 'ok');
    } catch (err) {
      flash('Copy failed', 'Clipboard is blocked — the link is selected, press Ctrl/Cmd + C.', 'error');
    }
  }

  function boot() {
    const start = readUrl();
    state.mint = start.mint; state.amount = start.amount; syncControls();
    $('chips').addEventListener('click', (event) => { const chip = event.target.closest('.chip'); if (!chip) return; selectTarget(resolveMint(chip.dataset.mint) || resolveMint(chip.dataset.name) || chip.dataset.mint, state.amount); });
    $('amounts').addEventListener('click', (event) => { const button = event.target.closest('.amount'); if (!button) return; selectTarget(state.mint, clampAmount(button.dataset.amount)); });
    $('checkBtn').addEventListener('click', () => {
      const mint = resolveMint($('mint').value);
      if (!mint) { setHint('That does not look like a Solana mint — 32-44 base58 characters, or type a ticker like SOL / JUP.', 'error'); return; }
      selectTarget(mint, state.amount);
      $('verdict').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    $('mint').addEventListener('keydown', (event) => { if (event.key === 'Enter') { event.preventDefault(); $('checkBtn').click(); } });
    $('copyBtn').addEventListener('click', copyLink);
    runCheck();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
