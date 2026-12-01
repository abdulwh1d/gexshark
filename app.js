// GEXShark app: upload -> scan -> check -> levels, plus accounts and history.
import * as E from '/engine.js';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return el;
}
const en = (v, o) => Number(v).toLocaleString('en-US', o);
const F = {
  nq: (v) => en(v, { minimumFractionDigits: 2, maximumFractionDigits: 2 }),
  pts: (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + en(Math.abs(v)),
  usd: (v) => (v < 0 ? '−' : '+') + '$' + (Math.abs(v) >= 1e9 ? (Math.abs(v) / 1e9).toFixed(2) + 'B' : Math.round(Math.abs(v) / 1e6) + 'M'),
  pct: (v) => Math.round(v * 100) + '%',
  int: (v) => en(Math.round(v)),
  k: (v) => en(v, { maximumFractionDigits: 2 }),
  x2: (v) => Number(v).toFixed(2),
  d3: (v) => Number(v).toFixed(3),
  vol: (v) => (v > 0 ? '+' : '') + Number(v).toFixed(1) + ' vol pts',
  iv: (v) => (v * 100).toFixed(1) + '%',
};
const show = (v, f) => (v === null || v === undefined || v === '' ? '' : F[f](v));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function fmtDate(iso, short) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso || '')) return iso || '';
  const [y, m, d] = iso.split('-').map(Number), wd = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return short ? `${MONTHS[m - 1]} ${d}` : `${wd} ${MONTHS[m - 1]} ${d}, ${y}`;
}
function nyNow() {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 4200);
}
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch { return false; } },
};

const S = { cfg: {}, sb: null, session: null, user: null, uploads: [], unds: {}, edits: {}, expiration: '', reviewTab: null, current: null, model: null, resultTab: null, acctMode: 'login', next: '' };
let queue = Promise.resolve();

/* ---------------- boot, auth, routing ---------------- */
async function boot() {
  wire();
  const initialHash = location.hash;
  try { S.cfg = await (await fetch('/api/config')).json(); } catch { S.cfg = {}; }
  if (S.cfg.supabaseUrl && S.cfg.supabaseAnonKey) {
    try {
      const { createClient } = await import('https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm');
      S.sb = createClient(S.cfg.supabaseUrl, S.cfg.supabaseAnonKey, { auth: { flowType: 'implicit', detectSessionInUrl: true, persistSession: true, autoRefreshToken: true } });
      S.sb.auth.onAuthStateChange((event, session) => {
        S.session = session; S.user = session ? session.user : null;
        updateAuthUI();
        if (event === 'PASSWORD_RECOVERY') location.hash = '#/reset';
      });
      const { data } = await S.sb.auth.getSession();
      S.session = data.session; S.user = data.session ? data.session.user : null;
    } catch (e) { console.warn('Accounts unavailable', e); }
  }
  updateAuthUI();
  if (/error_description=/.test(initialHash)) {
    const msg = new URLSearchParams(initialHash.slice(1)).get('error_description');
    toast(msg ? msg.replace(/\+/g, ' ') : 'That link has expired. Try again.');
    location.hash = '#/account';
  } else if (/type=recovery/.test(initialHash)) location.hash = '#/reset';
  else if (/access_token=/.test(initialHash)) { toast("Email confirmed. You're logged in."); location.hash = '#/scan'; }
  window.addEventListener('hashchange', route);
  route();
}

function route() {
  const raw = location.hash.replace(/^#/, '') || '/';
  if (/access_token=|error_description=/.test(raw)) return;
  const [path, query] = raw.split('?');
  const parts = path.split('/').filter(Boolean), page = parts[0] || 'home';
  const params = new URLSearchParams(query || '');
  const view = { home: 'view-home', scan: 'view-scan', history: parts[1] ? 'view-scan' : 'view-history', account: 'view-account', reset: 'view-reset' }[page] || 'view-home';
  for (const v of $$('.view')) v.hidden = v.id !== view;
  for (const a of $$('[data-nav]')) a.setAttribute('aria-current', a.dataset.nav === page ? 'page' : 'false');
  const titles = { scan: 'Scan a montage', history: 'History', account: 'Account', reset: 'New password' };
  document.title = titles[page] ? `${titles[page]} · GEXShark` : 'GEXShark: NQ gamma exposure levels from any options montage';
  if (page === 'scan') {
    if (S.current && S.current.fromHistory) resetScan();
    if (S.mode === 'results' && S.current) showResults(); else showInput();
  }
  if (page === 'history') { if (parts[1]) openScan(parts[1]); else renderHistory(); }
  if (page === 'account') { S.next = params.get('next') || ''; showAccount(params.get('mode')); }
  if (page === 'reset' && !S.user) { toast('Open the reset link from your email to choose a new password.'); }
  window.scrollTo(0, 0);
}

function updateAuthUI() {
  $('#nav-account').textContent = S.user ? 'Account' : 'Log in';
  for (const el of $$('[data-show="guest"]')) el.hidden = !!S.user;
  updateSaveBtn();
  if (!$('#view-account').hidden) showAccount();
}

function showAccount(mode) {
  const signedIn = !!S.user;
  $('#acct-in').hidden = !signedIn; $('#acct-out').hidden = signedIn;
  if (signedIn) { $('#acct-email').textContent = S.user.email || ''; return; }
  setMode(mode || S.acctMode);
}
function setMode(m) {
  S.acctMode = m === 'signup' ? 'signup' : 'login';
  for (const t of $$('#acct-out .tab')) t.setAttribute('aria-selected', String(t.dataset.mode === S.acctMode));
  for (const f of $$('#acct-out form')) f.hidden = f.dataset.mode !== S.acctMode;
  $('#check-email').hidden = true;
  if (!S.sb) for (const e of $$('#acct-out .error')) e.textContent = "Accounts aren't switched on yet. You can still scan as a guest.";
}
const busy = (form, on) => { for (const b of $$('button', form)) b.disabled = on; };

/* ---------------- wiring ---------------- */
function wire() {
  const input = $('#files'), drop = $('#drop');
  input.addEventListener('change', () => { addFiles([...input.files]); input.value = ''; });
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); addFiles([...e.dataTransfer.files]); });
  window.addEventListener('paste', (e) => {
    if ($('#view-scan').hidden) return;
    const files = [...((e.clipboardData && e.clipboardData.files) || [])];
    if (files.length) addFiles(files);
  });
  $('#nq-estimate').addEventListener('click', () => {
    const ndx = S.unds.NDX;
    const est = ndx && E.estimateNQ(Number(ndx.spot), $('#trade-date').value || nyNow().date);
    if (!est) { toast('Upload an NDX montage first, or type the NQ price.'); return; }
    $('#nq-price').value = est.toFixed(2); $('#nq-price').dataset.estimated = '1';
    $('#nq-note').textContent = 'Estimated from NDX plus futures carry. Type the real NQ price if you have it; every level shifts with it.';
  });
  $('#nq-price').addEventListener('input', (e) => { e.target.dataset.estimated = ''; });
  $('#go').addEventListener('click', go);
  $('#save').addEventListener('click', saveCurrent);
  $('#copy').addEventListener('click', copyLevels);
  $('#new-scan').addEventListener('click', () => { resetScan(); if (location.hash !== '#/scan') location.hash = '#/scan'; else showInput(); });
  for (const el of $$('#cv-spot, #cv-nq, #cv-k')) el.addEventListener('input', convert);
  $('#cv-und').addEventListener('change', () => { prefillConverter(); convert(); });
  $('#conv').addEventListener('submit', (e) => e.preventDefault());

  for (const t of $$('#acct-out .tab')) t.addEventListener('click', () => setMode(t.dataset.mode));
  $('#login-form').addEventListener('submit', login);
  $('#signup-form').addEventListener('submit', signup);
  $('#forgot').addEventListener('click', forgot);
  $('#resend').addEventListener('click', resend);
  $('#reset-form').addEventListener('submit', resetPassword);
  $('#logout').addEventListener('click', async () => { if (S.sb) await S.sb.auth.signOut(); toast('Logged out.'); location.hash = '#/'; });
  $('#delete-account').addEventListener('click', deleteAccount);
}

/* ---------------- uploads and scanning ---------------- */
function addFiles(files) {
  const imgs = files.filter((f) => /^image\//.test(f.type) || /\.(png|jpe?g|webp|heic)$/i.test(f.name));
  if (!imgs.length) return;
  if (S.mode === 'results') resetScan();
  showInput();
  for (const file of imgs) {
    const up = { id: Math.random().toString(36).slice(2), file, status: 'queued', msg: 'Waiting…' };
    S.uploads.push(up);
    queue = queue.then(() => processUpload(up));
  }
  renderUploads();
}

async function compress(file) {
  let bmp;
  try { bmp = await createImageBitmap(file); } catch { throw new Error("This image format can't be opened here. Use a PNG or JPEG screenshot."); }
  const scale = Math.min(1, 2560 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  let q = 0.9, blob, b64;
  for (;;) {
    blob = await new Promise((res) => c.toBlob(res, 'image/jpeg', q));
    b64 = await new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });
    if (b64.length < 5_800_000 || q < 0.5) break;
    q -= 0.15;
  }
  return { blob, b64, url: URL.createObjectURL(blob) };
}

async function processUpload(up) {
  if (!S.uploads.includes(up)) return;
  try {
    up.status = 'reading'; up.msg = 'Preparing the image…'; renderUploads();
    Object.assign(up, await compress(up.file));
    up.msg = 'Reading every strike… this takes about 20–60 seconds'; renderUploads();
    const token = S.session && S.session.access_token;
    const r = await fetch('/api/scan', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
      body: JSON.stringify({ image: up.b64, mediaType: 'image/jpeg', expiration: S.expiration || '' }),
    });
    const j = await r.json().catch(() => ({ error: 'The scanner sent back something unreadable. Try again.' }));
    if (!r.ok) throw new Error(j.error || 'The scan failed. Try again.');
    const und = E.normUnderlying(j.underlying);
    if (!und) throw new Error(`This looks like ${j.underlying || 'an unknown symbol'}. GEXShark maps NDX, QQQ, SPX and SPY options to NQ.`);
    const rows = E.rowsFromArrays(j.rows);
    if (rows.length < 3) throw new Error('Found fewer than 3 strikes. Try a sharper screenshot that shows more rows.');
    if (!S.expiration && j.expiration) S.expiration = j.expiration;
    Object.assign(up, { status: 'ok', und, exp: j.expiration, rows, notes: j.notes, uPrice: typeof j.underlying_price === 'number' && j.underlying_price > 0 ? j.underlying_price : null });
    up.msg = `${und} · ${j.expiration ? fmtDate(j.expiration, true) + ' expiration' : 'expiration not shown'} · ${rows.length} strikes`;
    if (j.expiration && S.expiration && j.expiration !== S.expiration) up.msg += ` · not the ${fmtDate(S.expiration, true)} expiration`;
    if (j.notes) up.msg += ` · ${j.notes}`;
    if (j.remaining !== null && j.remaining !== undefined) $('#quota').textContent = `${j.remaining} screenshot scans left today.`;
  } catch (e) {
    up.status = 'bad'; up.msg = e.message || String(e);
  }
  delete up.b64;
  renderUploads(); rebuildUnds();
}

function renderUploads() {
  $('#uploads').replaceChildren(...S.uploads.map((up) => h('li', {},
    up.url ? h('img', { src: up.url, alt: '' }) : h('span', { class: 'spin', 'aria-hidden': 'true' }),
    h('div', {}, h('div', { text: up.file.name || 'Screenshot' }), h('div', { class: 'st ' + (up.status === 'ok' ? 'ok' : up.status === 'bad' ? 'bad' : '') }, up.status === 'reading' ? h('span', { class: 'spin', 'aria-hidden': 'true' }) : null, ' ', up.msg)),
    h('button', { type: 'button', 'aria-label': 'Remove ' + (up.file.name || 'screenshot'), onclick: () => { S.uploads = S.uploads.filter((x) => x !== up); renderUploads(); rebuildUnds(); } }, '×'))));
}

function rebuildUnds() {
  const groups = {}, shown = {};
  for (const up of S.uploads) if (up.status === 'ok') {
    (groups[up.und] = groups[up.und] || []).push(up.rows);
    if (up.uPrice) shown[up.und] = up.uPrice;
  }
  const prev = S.unds;
  S.unds = {};
  for (const und of E.UNDERLYINGS) {
    if (!groups[und]) continue;
    const rows = E.mergeRows(...groups[und]);
    const d = E.deriveSpot(rows);
    if (!(d.spot > 0) && shown[und]) { d.spot = shown[und]; d.how = 'screen'; }
    const kept = prev[und] && prev[und].spotEdited;
    S.unds[und] = { rows, spot: kept ? prev[und].spot : d.spot, spotHow: kept ? 'you' : d.how, spotEdited: !!kept };
  }
  if (!S.reviewTab || !S.unds[S.reviewTab]) S.reviewTab = Object.keys(S.unds)[0] || null;
  renderPrices(); renderReview();
}

function renderPrices() {
  const any = Object.keys(S.unds).length > 0;
  $('#prices-panel').hidden = !any; $('#review-panel').hidden = !any;
  if (!any) return;
  const now = nyNow();
  if (!$('#trade-date').value) $('#trade-date').value = S.expiration || now.date;
  if (!$('#captured').value) $('#captured').value = now.time;
  $('#nq-estimate').disabled = !S.unds.NDX;
  $('#spots').replaceChildren(...Object.entries(S.unds).map(([und, u]) => {
    const inp = h('input', { type: 'number', step: 'any', inputmode: 'decimal', value: u.spot === null ? '' : String(u.spot), required: true });
    inp.addEventListener('input', () => { u.spot = inp.value === '' ? null : Number(inp.value); u.spotEdited = true; u.spotHow = 'you'; });
    const how = { parity: 'from bid/ask', delta: 'from deltas', screen: 'from the screenshot', you: 'typed by you' }[u.spotHow] || 'type it in';
    return h('label', {}, `${und} price (${how})`, inp);
  }));
}

const editsFor = (und) => (S.edits[und] = S.edits[und] || {});
function rowsWithEdits(und) {
  const ed = editsFor(und);
  return S.unds[und].rows.filter((r) => !(ed[r.k] && ed[r.k].deleted)).map((r) => ({ ...r, ...(ed[r.k] || {}) }));
}

function renderReview() {
  const unds = Object.keys(S.unds);
  $('#review-tabs').replaceChildren(...unds.map((und) => h('button', { type: 'button', class: 'tab', role: 'tab', 'aria-selected': String(und === S.reviewTab), onclick: () => { S.reviewTab = und; renderReview(); } }, `${und} (${rowsWithEdits(und).length})`)));
  const t = $('#review-table');
  if (!S.reviewTab) { t.replaceChildren(); return; }
  const und = S.reviewTab, ed = editsFor(und);
  const head = h('thead', {}, h('tr', {}, ['Put OI', 'Put vol', 'Put bid', 'Put ask', 'Put IV', 'Put Δ', 'Strike', 'Call Δ', 'Call IV', 'Call bid', 'Call ask', 'Call vol', 'Call OI', ''].map((x) => h('th', { text: x, class: x === 'Strike' ? 'k' : null }))));
  const oiInput = (r, f) => {
    const i = h('input', { type: 'number', min: '0', step: '1', value: r[f] === null ? '' : String(r[f]), 'aria-label': `${und} ${r.k} ${f === 'pOI' ? 'put' : 'call'} open interest` });
    i.addEventListener('change', () => { (ed[r.k] = ed[r.k] || {})[f] = i.value === '' ? null : Number(i.value); });
    return h('td', {}, i);
  };
  const body = h('tbody', {}, rowsWithEdits(und).map((r) => h('tr', {},
    oiInput(r, 'pOI'), h('td', { text: show(r.pV, 'int') }), h('td', { text: show(r.pBid, 'x2') }), h('td', { text: show(r.pAsk, 'x2') }), h('td', { text: show(r.pIV, 'x2') }), h('td', { text: show(r.pD, 'd3') }),
    h('td', { class: 'k', text: F.k(r.k) }),
    h('td', { text: show(r.cD, 'd3') }), h('td', { text: show(r.cIV, 'x2') }), h('td', { text: show(r.cBid, 'x2') }), h('td', { text: show(r.cAsk, 'x2') }), h('td', { text: show(r.cV, 'int') }),
    oiInput(r, 'cOI'),
    h('td', {}, h('button', { type: 'button', class: 'del', 'aria-label': `Remove strike ${r.k}`, onclick: () => { (ed[r.k] = ed[r.k] || {}).deleted = true; renderReview(); } }, '×')))));
  t.replaceChildren(head, body);
}

/* ---------------- compute and results ---------------- */
function go() {
  const err = $('#go-error');
  err.textContent = '';
  if (S.uploads.some((u) => u.status === 'queued' || u.status === 'reading')) { err.textContent = 'Wait for every screenshot to finish reading.'; return; }
  const D = $('#trade-date').value, captured = $('#captured').value, nq = Number($('#nq-price').value);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(D)) { err.textContent = 'Pick the trading day.'; return; }
  if (!(nq > 1000)) { err.textContent = 'Enter the NQ price from when you took the screenshots.'; $('#nq-price').focus(); return; }
  const snapshots = [], chain = [];
  for (const [und, u] of Object.entries(S.unds)) {
    if (!(u.spot > 0)) { err.textContent = `Enter the ${und} price.`; return; }
    snapshots.push({ date: D, und, spot: Number(u.spot), nq, captured, expiry: S.expiration || D });
    for (const r of E.prepareRows(rowsWithEdits(und), Number(u.spot))) chain.push({ ...r, date: D, und });
  }
  if (!snapshots.length) { err.textContent = 'Upload at least one montage first.'; return; }
  const model = E.analyze(snapshots, chain, D);
  if (!model.meta) { err.textContent = "Those numbers didn't produce any levels. Check the prices and open interest."; return; }
  const notes = S.uploads.filter((u) => u.status === 'ok' && u.notes).map((u) => `${u.und}: ${u.notes}`);
  S.current = {
    trade_date: D, captured_at: captured, nq_price: nq, nq_estimated: $('#nq-price').dataset.estimated === '1',
    inputs: { snapshots, chain }, summary: summarize(model, nq, snapshots), images: [], saved: false,
    blobs: S.uploads.filter((u) => u.status === 'ok' && u.blob).map((u) => u.blob), previews: S.uploads.filter((u) => u.status === 'ok' && u.url).map((u) => u.url), notes,
  };
  S.model = model;
  showResults();
}

function summarize(m, nq, snaps) {
  const g = (key) => { const r = m.regime.find((x) => x.key === key); return r ? { regime: r.regime, bias: r.bias, flipNQ: r.flipNQ } : null; };
  return { nq, nasdaq: g('nasdaq'), sp500: g('sp500'), unds: snaps.map((s) => s.und) };
}

function resetScan() {
  S.uploads = []; S.unds = {}; S.edits = {}; S.expiration = ''; S.reviewTab = null; S.current = null; S.model = null; S.mode = 'input';
  for (const id of ['#trade-date', '#captured', '#nq-price']) $(id).value = '';
  $('#nq-price').dataset.estimated = '';
  $('#nq-note').textContent = 'Enter NQ as it was when you took the screenshots. Every level is converted with it.';
  $('#go-error').textContent = ''; $('#quota').textContent = '';
  renderUploads(); renderPrices(); renderReview();
}
function showInput() { S.mode = 'input'; $('#scan-input').hidden = false; $('#results').hidden = true; }
function showResults() {
  S.mode = 'results';
  $('#scan-input').hidden = true; $('#results').hidden = false;
  renderResults(); window.scrollTo(0, 0);
}

function headline(m) {
  const r = m.regime.find((x) => x.key === 'nasdaq') || m.regime[0];
  if (!r) return ['Levels are ready.'];
  const nm = r.key === 'nasdaq' ? 'Nasdaq' : 'S&P', pos = r.regime === 'Positive gamma';
  const tail = pos ? ["That's positive gamma, so look for ", h('strong', { text: 'bounces' }), ' off the walls, not breaks.'] : ["That's negative gamma, so walls are more likely to ", h('strong', { text: 'break' }), ' than hold.'];
  if (r.flipNQ === null) return [`Every visible ${nm} strike is in ${r.regime.toLowerCase()}, with no flip in range. `, ...tail];
  const nq = h('b', { text: F.nq(r.nq) }), flip = h('b', { text: F.nq(r.flipNQ) });
  if (r.bias === 'Pivot') return ['NQ ', nq, ` is sitting on the ${nm} gamma flip at `, flip, '. Wait for price to pick a side before trusting a bounce or a break.'];
  return ['NQ ', nq, ` is ${r.distPts > 0 ? 'above' : 'below'} the ${nm} gamma flip at `, flip, '. ', ...tail];
}

function renderResults() {
  const c = S.current, m = S.model;
  if (!c || !m) return;
  $('#r-date').textContent = `${fmtDate(c.trade_date)} · captured ${c.captured_at || '—'} ET · NQ ${F.nq(c.nq_price)}${c.nq_estimated ? ' (estimated)' : ''}`;
  $('#r-headline').replaceChildren(...headline(m));
  const flags = [];
  if (c.nq_estimated) flags.push('NQ was estimated from NDX, so every level can be off by the gap between the estimate and the real NQ price.');
  if (!m.regime.find((r) => r.key === 'nasdaq')) flags.push('No NDX or QQQ montage, so this is the S&P read only. Add QQQ or NDX for the Nasdaq read that drives NQ.');
  if (m.regime.some((r) => r.edge)) flags.push('A gamma flip sits near the edge of the strikes you captured. A screenshot with more strikes around it would firm it up.');
  for (const n of c.notes || []) flags.push('Scanner note, ' + n);
  $('#r-flags').hidden = !flags.length; $('#r-flags').textContent = flags.join(' ');
  renderCards(m); renderLadder(m); renderNews(c.trade_date); renderChainTabs(m); renderImages(c);
  $('#cv-und').replaceChildren(...m.unds.map((u) => h('option', { value: u.und, text: u.und })));
  prefillConverter(); convert();
  updateSaveBtn();
}

function renderCards(m) {
  $('#r-cards').replaceChildren(...m.regime.map((r) => h('article', { class: 'card' },
    h('h2', { text: r.name }),
    h('p', { class: 'reg ' + (r.regime === 'Positive gamma' ? 'pos' : 'neg'), text: r.regime }),
    h('p', { class: 'look' }, 'Look for ', h('b', { class: 'b-' + r.bias, text: r.bias })),
    h('dl', { class: 'stats' }, [
      ['Gamma flip on NQ', r.flipNQ === null ? 'Outside visible strikes' : F.nq(r.flipNQ)],
      ['NQ vs flip', r.distPts === null ? '—' : F.pts(r.distPts) + ' pts'],
      ['1σ low today', F.nq(r.emLo)], ['1σ high today', F.nq(r.emHi)],
      ['Net GEX at NQ, per 1%', F.usd(r.gex)], ['Put/call OI', r.pcr === null ? '—' : F.x2(r.pcr)],
    ].map(([k, v]) => h('div', {}, h('dt', { text: k }), h('dd', { text: v })))))));
}

function renderLadder(m) {
  const tb = $('#r-ladder tbody');
  tb.replaceChildren(...m.ladder.map((r) => {
    const oi = h('td', { class: 'oi', text: r.oi });
    if (r.str > 0) oi.append(h('span', { class: 'meter' }, h('i', { style: `width:${Math.max(4, Math.min(100, r.str))}%` }, h('b', { style: `width:${r.pShare}%` }), h('s'))));
    return h('tr', { class: 't-' + r.type + (r.conf ? ' conf' : '') },
      h('td', { class: 'px', text: F.nq(r.nq) }),
      h('td', { class: 'kind' }, h('span', { class: 'pill', text: r.kind })),
      h('td', { class: 'from', text: r.from }),
      h('td', { class: 'read r-' + String(r.read).split(' ')[0].toLowerCase(), text: r.read }),
      h('td', { class: 'away r', text: show(r.away, 'pts') }),
      oi,
      h('td', { class: 'touch r', text: show(r.touch, 'pct') }),
      h('td', { class: 'tags', text: r.tags }));
  }));
}

async function renderNews(day) {
  const ul = $('#r-news');
  ul.replaceChildren(h('li', { class: 'muted', text: 'Loading this week’s calendar…' }));
  let events = [];
  try { const j = await (await fetch('/api/news?week=' + encodeURIComponent(day))).json(); events = (j.events || []).filter((e) => e.date >= day); } catch { /* shown below */ }
  if (S.current && S.current.trade_date !== day) return;
  if (!events.length) { ul.replaceChildren(h('li', { class: 'muted', text: 'No calendar for this week yet. It updates every weekday morning.' })); return; }
  ul.replaceChildren(...events.map((e) => h('li', { class: e.date === day ? 'today' : '' },
    h('span', { class: 'when', text: `${fmtDate(e.date, true)} · ${e.time}` }),
    h('span', { class: 'ev', text: e.event }),
    h('span', { class: 'imp i-' + e.impact, text: e.impact }),
    h('span', { class: 'why' }, e.why + ' ', /^https?:\/\//.test(e.source) ? h('a', { href: e.source, target: '_blank', rel: 'noopener nofollow', text: 'Source' }) : null))));
}

function renderChainTabs(m) {
  const unds = m.unds.map((u) => u.und);
  if (!unds.includes(S.resultTab)) S.resultTab = unds[0];
  $('#r-tabs').replaceChildren(...unds.map((und) => h('button', { type: 'button', class: 'tab', role: 'tab', 'aria-selected': String(und === S.resultTab), onclick: () => { S.resultTab = und; renderChainTabs(m); } }, und)));
  const u = m.unds.find((x) => x.und === S.resultTab);
  $('#r-und-line').textContent = u ? `${u.und} at capture ${F.nq(u.spot)} · NQ ÷ ${u.und} = ${u.ratio.toFixed(6)} · ${u.und} gamma flip on NQ ${u.flipNQ === null ? 'outside visible strikes' : F.nq(u.flipNQ)} · ATM IV ${F.iv(u.atmIV)}` : '';
  const head = h('thead', {}, h('tr', {}, ['Put OI', 'Put IV', 'Strike', 'NQ', 'Call IV', 'Call OI', 'Label', 'Net GEX'].map((x) => h('th', { text: x, class: x === 'Strike' || x === 'NQ' ? 'k' : null }))));
  const rows = m.chain.filter((r) => r.und === S.resultTab);
  const body = h('tbody', {}, rows.map((r) => h('tr', { class: r.sig ? 'sig' : null },
    h('td', { text: show(r.pOI, 'int') }), h('td', { text: show(r.pIV, 'x2') }),
    h('td', { class: 'k', text: F.k(r.k) }), h('td', { class: 'k', text: F.nq(r.nq) }),
    h('td', { text: show(r.cIV, 'x2') }), h('td', { text: show(r.cOI, 'int') }),
    h('td', { class: 'lab-' + ({ 'Put wall': 'put', 'Call wall': 'call', Inflection: 'infl' }[r.label] || 'none'), text: r.label }),
    h('td', { text: show(r.gex, 'usd') }))));
  $('#r-chain').replaceChildren(head, body);
}

async function renderImages(c) {
  const box = $('#r-thumbs');
  box.replaceChildren();
  let urls = c.previews || [];
  if (!urls.length && c.images && c.images.length && S.sb) {
    const { data } = await S.sb.storage.from('montages').createSignedUrls(c.images, 3600);
    urls = (data || []).map((x) => x.signedUrl).filter(Boolean);
  }
  $('#r-images').hidden = !urls.length;
  box.replaceChildren(...urls.map((u, i) => h('a', { href: u, target: '_blank', rel: 'noopener' }, h('img', { src: u, alt: `Screenshot ${i + 1}`, loading: 'lazy' }))));
}

function prefillConverter() {
  const u = S.model && S.model.unds.find((x) => x.und === $('#cv-und').value);
  if (!u) return;
  $('#cv-spot').value = u.spot; $('#cv-nq').value = u.nq;
}
function convert() {
  const spot = Number($('#cv-spot').value), nq = Number($('#cv-nq').value), k = Number($('#cv-k').value), out = $('#cv-out');
  if (!(spot > 0 && nq > 0 && k > 0)) { out.textContent = 'Type a strike.'; return; }
  const ratio = nq / spot, raw = k * ratio;
  out.replaceChildren(h('strong', { text: 'NQ ' + F.nq(Math.round(raw / 0.25) * 0.25) }), h('span', { text: `${F.k(k)} × (${F.k(nq)} ÷ ${F.k(spot)} = ${ratio.toFixed(6)}) = ${F.nq(raw)}, rounded to the 0.25 tick` }));
}

async function copyLevels() {
  if (!S.model) return;
  const lines = [`GEXShark levels for ${fmtDate(S.current.trade_date)} (NQ ${F.nq(S.current.nq_price)})`];
  for (const r of S.model.ladder) lines.push([r.nq.toFixed(2), r.kind, r.from, r.read].filter(Boolean).join('  '));
  try { await navigator.clipboard.writeText(lines.join('\n')); toast('Levels copied.'); } catch { toast("Your browser blocked copying. Select the table instead."); }
}

/* ---------------- saving and history ---------------- */
function updateSaveBtn() {
  const b = $('#save');
  if (!b) return;
  const c = S.current;
  b.disabled = !c || c.saved;
  b.textContent = c && c.saved ? 'Saved' : S.user ? 'Save to history' : 'Save on this device';
}

async function saveCurrent() {
  const c = S.current, b = $('#save');
  if (!c || c.saved) return;
  if (S.user && S.sb) {
    b.disabled = true; b.textContent = 'Saving…';
    const { data, error } = await S.sb.from('scans').insert({ trade_date: c.trade_date, captured_at: c.captured_at, nq_price: c.nq_price, nq_estimated: c.nq_estimated, inputs: c.inputs, summary: c.summary }).select('id').single();
    if (error) { toast('Could not save: ' + error.message); updateSaveBtn(); return; }
    const paths = [];
    for (const [i, blob] of (c.blobs || []).entries()) {
      const p = `${S.user.id}/${data.id}/${i + 1}.jpg`;
      const up = await S.sb.storage.from('montages').upload(p, blob, { contentType: 'image/jpeg' });
      if (!up.error) paths.push(p);
    }
    if (paths.length) await S.sb.from('scans').update({ images: paths }).eq('id', data.id);
    Object.assign(c, { id: data.id, images: paths, saved: true });
    history.replaceState(null, '', '#/history/' + data.id);
    toast('Saved to your history.');
  } else {
    const list = store.get('gexshark.scans', []);
    const id = Date.now().toString(36);
    list.unshift({ id, trade_date: c.trade_date, captured_at: c.captured_at, nq_price: c.nq_price, nq_estimated: c.nq_estimated, inputs: c.inputs, summary: c.summary, created_at: new Date().toISOString() });
    let ok = store.set('gexshark.scans', list.slice(0, 15));
    if (!ok) ok = store.set('gexshark.scans', list.slice(0, 5));
    if (!ok) { toast('This browser has no room to save. Create an account instead.'); return; }
    Object.assign(c, { id: 'local-' + id, saved: true });
    history.replaceState(null, '', '#/history/local-' + id);
    toast('Saved on this device. Create an account to keep scans everywhere.');
  }
  updateSaveBtn();
}

function historyItem(href, it) {
  const s = it.summary || {}, r = s.nasdaq || s.sp500 || {};
  return h('li', {}, h('a', { href },
    h('span', { class: 'd', text: fmtDate(it.trade_date) }),
    h('span', { class: 'b ' + (r.bias ? 'b-' + r.bias : ''), text: r.bias || '' }),
    h('span', { class: 's', text: [it.captured_at ? it.captured_at + ' ET' : '', it.nq_price ? 'NQ ' + F.nq(it.nq_price) : '', (s.unds || []).join(', ')].filter(Boolean).join(' · ') }),
    h('span', { class: 's', text: r.flipNQ ? 'Flip ' + F.nq(r.flipNQ) : '' })));
}

async function renderHistory() {
  const ul = $('#history-list'), note = $('#history-note');
  ul.replaceChildren();
  const local = store.get('gexshark.scans', []);
  if (S.user && S.sb) {
    note.textContent = 'Every scan saved to your account, newest trading day first.';
    ul.append(h('li', { class: 'muted', text: 'Loading…' }));
    const { data, error } = await S.sb.from('scans').select('id, trade_date, captured_at, nq_price, summary, created_at').order('trade_date', { ascending: false }).order('created_at', { ascending: false }).limit(500);
    ul.replaceChildren();
    if (error) ul.append(h('li', { class: 'error', text: "Couldn't load your history. Refresh to try again." }));
    else if (!data.length) ul.append(h('li', { class: 'muted' }, 'No saved scans yet. ', h('a', { href: '#/scan', text: 'Scan a montage' }), ' and press Save.'));
    else ul.append(...data.map((it) => historyItem('#/history/' + it.id, it)));
  } else {
    note.replaceChildren('Scans saved in this browser. ', h('a', { href: '#/account?mode=login', text: 'Log in' }), ' to see scans saved to your account on any device.');
    if (!local.length) ul.append(h('li', { class: 'muted' }, 'Nothing saved yet. ', h('a', { href: '#/scan', text: 'Scan a montage' }), ' and press Save.'));
  }
  if (local.length) {
    if (S.user) ul.append(h('li', {}, h('h2', { text: 'Also saved in this browser' })));
    ul.append(...local.map((it) => historyItem('#/history/local-' + it.id, it)));
  }
}

async function openScan(id) {
  $('#scan-input').hidden = true; $('#results').hidden = true;
  let rec = null;
  if (id.startsWith('local-')) rec = store.get('gexshark.scans', []).find((x) => 'local-' + x.id === id);
  else if (S.sb && S.user) { const { data } = await S.sb.from('scans').select('*').eq('id', id).single(); rec = data; }
  else { toast('Log in to open scans saved to your account.'); location.hash = '#/account?mode=login&next=history'; return; }
  if (!rec) { toast("That scan wasn't found."); location.hash = '#/history'; return; }
  S.current = { ...rec, id, saved: true, fromHistory: true, previews: [], blobs: [], notes: [], images: rec.images || [] };
  S.model = E.analyze(rec.inputs.snapshots, rec.inputs.chain, rec.trade_date);
  showResults();
}

/* ---------------- account actions ---------------- */
async function login(e) {
  e.preventDefault();
  const f = e.target, err = $('.error', f);
  err.textContent = '';
  if (!S.sb) { err.textContent = "Accounts aren't switched on yet."; return; }
  busy(f, true);
  const { error } = await S.sb.auth.signInWithPassword({ email: f.email.value.trim(), password: f.password.value });
  busy(f, false);
  if (error) { err.textContent = /confirm/i.test(error.message) ? 'Confirm your email first: open the link we sent you.' : error.message; return; }
  f.reset(); toast("You're logged in.");
  location.hash = S.next === 'history' ? '#/history' : '#/scan';
}

async function signup(e) {
  e.preventDefault();
  const f = e.target, err = $('.error', f);
  err.textContent = '';
  const email = f.email.value.trim(), pw = f.password.value;
  if (pw.length < 8) { err.textContent = 'Use at least 8 characters.'; return; }
  if (pw !== f.confirm.value) { err.textContent = "The two passwords don't match."; return; }
  if (!S.sb) { err.textContent = "Accounts aren't switched on yet."; return; }
  busy(f, true);
  const { data, error } = await S.sb.auth.signUp({ email, password: pw, options: { emailRedirectTo: location.origin + '/' } });
  busy(f, false);
  if (error) { err.textContent = error.message; return; }
  if (data.session) { f.reset(); toast('Account created.'); location.hash = '#/scan'; return; }
  S.pendingEmail = email; f.reset();
  $('#sent-to').textContent = email;
  for (const x of $$('#acct-out form')) x.hidden = true;
  $('#check-email').hidden = false;
}

async function resend() {
  if (!S.sb || !S.pendingEmail) return;
  const { error } = await S.sb.auth.resend({ type: 'signup', email: S.pendingEmail, options: { emailRedirectTo: location.origin + '/' } });
  $('#resend-note').textContent = error ? error.message : 'Sent again. Check your spam folder too.';
}

async function forgot() {
  const f = $('#login-form'), err = $('.error', f), email = f.email.value.trim();
  if (!email) { err.textContent = 'Type your email above first.'; f.email.focus(); return; }
  if (!S.sb) { err.textContent = "Accounts aren't switched on yet."; return; }
  const { error } = await S.sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/' });
  err.textContent = error ? error.message : 'If that email has an account, a reset link is on its way.';
}

async function resetPassword(e) {
  e.preventDefault();
  const f = e.target, err = $('.error', f);
  if (f.password.value.length < 8) { err.textContent = 'Use at least 8 characters.'; return; }
  if (f.password.value !== f.confirm.value) { err.textContent = "The two passwords don't match."; return; }
  if (!S.sb || !S.user) { err.textContent = 'Open the reset link from your email again.'; return; }
  busy(f, true);
  const { error } = await S.sb.auth.updateUser({ password: f.password.value });
  busy(f, false);
  if (error) { err.textContent = error.message; return; }
  f.reset(); toast('Password updated.'); location.hash = '#/scan';
}

async function deleteAccount() {
  const err = $('#delete-error'), b = $('#delete-account');
  if (b.dataset.armed !== '1') { b.dataset.armed = '1'; b.textContent = 'Press again to delete everything'; return; }
  b.disabled = true; err.textContent = '';
  const token = S.session && S.session.access_token;
  const r = await fetch('/api/account', { method: 'DELETE', headers: { authorization: 'Bearer ' + token } }).catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : {};
  if (!r || !r.ok) { err.textContent = j.error || 'Could not delete the account.'; b.disabled = false; return; }
  await S.sb.auth.signOut().catch(() => {});
  store.set('gexshark.scans', []);
  toast('Your account and data are deleted.'); location.hash = '#/';
}

boot();
