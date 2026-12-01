// GEXShark engine: turns option-montage rows into gamma levels on NQ futures.
// Pure functions, no dependencies. Used by the browser app and by the tests.

export const UNDERLYINGS = ['NDX', 'QQQ', 'SPX', 'SPY'];

// Map whatever the montage calls the underlying (NDX-USA, NDXP, SPX-SPX, SPXW...) to one of ours.
export function normUnderlying(raw) {
  const s = String(raw || '').toUpperCase();
  if (/NDX|XND/.test(s)) return 'NDX';
  if (/QQQ/.test(s)) return 'QQQ';
  if (/SPX/.test(s)) return 'SPX';
  if (/SPY/.test(s)) return 'SPY';
  return null;
}

// Row layout returned by /api/scan, one array per strike.
export const ROW_FIELDS = ['k', 'cBid', 'cAsk', 'cIV', 'cD', 'cG', 'cV', 'cOI', 'pBid', 'pAsk', 'pIV', 'pD', 'pG', 'pV', 'pOI'];

const num = (v) => (v === null || v === undefined || v === '' || !isFinite(+v)) ? null : +v;

export function rowsFromArrays(arrays) {
  const out = [];
  for (const a of arrays || []) {
    if (!Array.isArray(a)) continue;
    const r = {};
    ROW_FIELDS.forEach((f, i) => { r[f] = num(a[i]); });
    if (r.k === null || r.k <= 0) continue;
    if (r.pD !== null) r.pD = -Math.abs(r.pD);
    if (r.cD !== null) r.cD = Math.abs(r.cD);
    out.push(r);
  }
  return out;
}

// Combine rows from several screenshots of the same chain: later values fill gaps, never erase.
export function mergeRows(...lists) {
  const by = new Map();
  for (const list of lists) for (const r of list || []) {
    const cur = by.get(r.k) || { k: r.k };
    for (const f of ROW_FIELDS) if (f !== 'k' && r[f] !== null && r[f] !== undefined) cur[f] = r[f];
    by.set(r.k, cur);
  }
  return [...by.values()].map((r) => { for (const f of ROW_FIELDS) if (!(f in r)) r[f] = null; return r; }).sort((a, b) => b.k - a.k);
}

const pdf = (x) => Math.exp(-x * x / 2) / 2.5066282746310002;
const cdf = (x) => {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const y = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - pdf(x) * y : pdf(x) * y;
};
const mid = (b, a) => (b !== null && a !== null && a >= b && a > 0) ? (b + a) / 2 : null;
const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : null; };

// Underlying price from put-call parity on bid/ask mids (C - P = S - K near the money),
// falling back to where call delta crosses 0.50.
export function deriveSpot(rows) {
  const pts = rows.map((r) => ({ k: r.k, c: mid(r.cBid, r.cAsk), p: mid(r.pBid, r.pAsk) }))
    .filter((x) => x.c !== null && x.p !== null)
    .sort((a, b) => Math.abs(a.c - a.p) - Math.abs(b.c - b.p)).slice(0, 5);
  if (pts.length) return { spot: Math.round(median(pts.map((x) => x.k + x.c - x.p)) * 100) / 100, how: 'parity' };
  const d = rows.filter((r) => r.cD !== null).sort((a, b) => a.k - b.k);
  for (let i = 1; i < d.length; i++) {
    const a = d[i - 1], b = d[i];
    if (a.cD >= 0.5 && b.cD <= 0.5 && a.cD !== b.cD) return { spot: Math.round((a.k + (a.cD - 0.5) / (a.cD - b.cD) * (b.k - a.k)) * 100) / 100, how: 'delta' };
  }
  return { spot: null, how: null };
}

const ST = Math.sqrt(1 / 252);
const bsPrice = (S, K, x, call) => {
  const d1 = (Math.log(S / K) + x * x / 2) / x, d2 = d1 - x;
  return call ? S * cdf(d1) - K * cdf(d2) : K * cdf(-d2) - S * cdf(-d1);
};
const impliedX = (S, K, price, call) => {
  const intrinsic = Math.max(0, call ? S - K : K - S);
  if (!(price > intrinsic + 1e-9)) return null;
  let lo = 1e-5, hi = 0.5;
  if (bsPrice(S, K, hi, call) < price) return null;
  for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if (bsPrice(S, K, m, call) > price) hi = m; else lo = m; }
  return (lo + hi) / 2;
};

// When the montage has bid/ask, re-derive each strike's volatility from the out-of-the-money
// mid at the parity spot. Broker greeks are sometimes computed on a stale index price; quotes are not.
// Returns rows ready for analyze(); keeps broker greeks when there are no quotes.
export function prepareRows(rows, spot) {
  const xs = new Map();
  for (const r of rows) {
    const call = r.k >= spot;
    const m = call ? mid(r.cBid, r.cAsk) : mid(r.pBid, r.pAsk);
    if (m !== null && spot > 0) { const x = impliedX(spot, r.k, m, call); if (x) xs.set(r.k, x); }
  }
  if (xs.size < 3) return rows.map((r) => ({ ...r }));
  const ks = [...xs.keys()];
  return rows.map((r) => {
    const x = xs.get(r.k) ?? xs.get(ks.reduce((b, k) => Math.abs(k - r.k) < Math.abs(b - r.k) ? k : b));
    const iv = Math.round(x / ST * 100 * 1000) / 1000;
    return { ...r, cIV: iv, pIV: iv, cD: null, pD: null, cG: null, pG: null };
  });
}

// Rough NQ from NDX plus futures carry to the next quarterly expiry (third Friday of Mar/Jun/Sep/Dec).
export function estimateNQ(ndxSpot, isoDate, carry = 0.035) {
  if (!(ndxSpot > 0)) return null;
  const d = new Date(isoDate + 'T12:00:00Z');
  let y = d.getUTCFullYear(), m = d.getUTCMonth();
  for (let i = 0; i < 6; i++) {
    const qm = Math.ceil((m + 1) / 3) * 3 - 1, first = new Date(Date.UTC(y, qm, 1));
    const third = new Date(Date.UTC(y, qm, 1 + ((5 - first.getUTCDay() + 7) % 7) + 14, 12));
    if (third > d) return Math.round(ndxSpot * (1 + carry * (third - d) / 864e5 / 365) * 4) / 4;
    m = qm + 1; if (m > 11) { m = 0; y++; }
  }
  return null;
}

// Main model: snapshots = [{date, und, spot, nq, captured}], chain = [{date, und, k, ...row}].
export function analyze(snapshots, chain, day) {
  // Method settings, fixed on purpose so every day is read the same way.
  const BAND = 0.15;   // put and call OI within 15% of each other = inflection point
  const TOP = 5;       // at most 5 levels per underlying
  const SHARE = 0.30;  // a level needs at least 30% of that chain's biggest strike OI
  const CONF = 20;     // levels from different underlyings within 20 NQ points = confluence
  const TICK = 0.25;   // NQ tick size
  const num = (v) => (v === null || v === undefined || v === '' || !isFinite(+v)) ? null : +v;
  const ivf = (v) => (v = num(v)) === null || v <= 0 ? null : (v > 3 ? v / 100 : v);
  const r2 = (v) => v === null ? null : Math.round(v * 100) / 100;
  const r1 = (v) => v === null ? null : Math.round(v * 10) / 10;
  const pdf = (x) => Math.exp(-x * x / 2) / 2.5066282746310002;
  const cdf = (x) => {
    const t = 1 / (1 + 0.2316419 * Math.abs(x));
    const y = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
    return x >= 0 ? 1 - pdf(x) * y : pdf(x) * y;
  };
  const inv = (p) => { // Acklam's inverse normal
    const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
    const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
    const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
    const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
    const tail = (q) => (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    if (p < 0.02425) return tail(Math.sqrt(-2 * Math.log(p)));
    if (p > 0.97575) return -tail(Math.sqrt(-2 * Math.log(1 - p)));
    const q = p - 0.5, r = q * q;
    return (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
  };
  const d1 = (S, K, v) => (Math.log(S / K) + v * v / 2) / v;          // v = IV x sqrt(T)
  const gam = (S, K, v) => v > 0 ? pdf(d1(S, K, v)) / (S * v) : 0;     // Black-Scholes gamma, r = q = 0
  const median = (a) => { const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
  const okDate = (s) => /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s);
  const label = (s) => {
    if (!okDate(s)) return 'Sample (not real)';
    const [y, m, dd] = s.split('-').map(Number), t = new Date(Date.UTC(y, m - 1, dd));
    return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][t.getUTCDay()] + ' ' + ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1] + ' ' + dd + ', ' + y;
  };
  const all = [...new Set((snapshots || []).map((s) => String(s.date)))];
  const days = [...all.filter(okDate).sort().reverse(), ...all.filter((s) => !okDate(s))];
  const empty = { days: [], meta: null, regime: [], unds: [], ladder: [], chain: [] };
  if (!days.length) return empty;
  const D = days.includes(day) ? day : days[0];
  const fmtK = (k) => k.toLocaleString('en-US', { maximumFractionDigits: 2 });
  const out = { days: days.map((d) => ({ day: d, label: label(d), sample: !okDate(d) })), regime: [], unds: [], ladder: [], chain: [] };
  const U = {};

  for (const und of ['NDX', 'QQQ', 'SPX', 'SPY']) {
    const s = snapshots.find((x) => String(x.date) === D && x.und === und);
    const spot = s && num(s.spot), nq = s && num(s.nq);
    if (!spot || !nq) continue;
    const rows = chain.filter((x) => String(x.date) === D && x.und === und && num(x.k) !== null).map((x) => ({
      k: num(x.k), pOI: num(x.pOI) || 0, cOI: num(x.cOI) || 0, pG: num(x.pG), cG: num(x.cG),
      pD: num(x.pD) === null ? null : -Math.abs(num(x.pD)), cD: num(x.cD) === null ? null : Math.abs(num(x.cD)),
      pIV: ivf(x.pIV), cIV: ivf(x.cIV), pV: num(x.pV), cV: num(x.cV),
    })).sort((a, b) => a.k - b.k);
    if (!rows.length) continue;
    const atm = rows.reduce((b, r) => Math.abs(r.k - spot) < Math.abs(b.k - spot) ? r : b);
    const atmIV = [atm.cIV, atm.pIV].filter(Boolean).reduce((a, v, i, l) => a + v / l.length, 0) || 0.2;
    for (const r of rows) { r.cIVf = r.cIV || r.pIV || atmIV; r.pIVf = r.pIV || r.cIV || atmIV; }

    // sqrt(time to expiry) in the montage's own IV convention, read back from OTM deltas.
    const est = [];
    for (const r of rows) {
      const L = Math.log(spot / r.k);
      if (r.k > spot && r.cD !== null && r.cD >= 0.08 && r.cD <= 0.48 && r.cIV) {
        const z = inv(r.cD), disc = z * z - 2 * L;
        if (disc > 0) est.push(-2 * L / (Math.sqrt(disc) - z) / r.cIV);
      }
      if (r.k < spot && r.pD !== null && r.pD <= -0.08 && r.pD >= -0.48 && r.pIV) {
        const z = inv(1 + r.pD), disc = z * z - 2 * L;
        if (disc > 0) est.push(2 * L / (z + Math.sqrt(disc)) / r.pIV);
      }
    }
    let st = null, how = 'delta';
    const good = est.filter((x) => x > 0.002 && x < 0.6);
    if (good.length >= 2) st = median(good);
    const g0 = atm.cG || atm.pG;
    if (st === null && g0 > 0) { // fall back to the at-the-money gamma
      let v = 0.3989 / (spot * g0);
      for (let i = 0; i < 30; i++) v = pdf(d1(spot, atm.k, v)) / (spot * g0);
      if (v > 0 && isFinite(v)) { st = v / atmIV; how = 'gamma'; }
    }
    if (!(st > 0.002 && st < 0.6)) { st = Math.sqrt(1 / 252); how = 'one trading day'; }

    const ratio = nq / spot, toNQ = (x) => Math.round(x * ratio / TICK) * TICK;
    const prof = (S) => rows.reduce((g, r) => g + r.cOI * gam(S, r.k, r.cIVf * st) - r.pOI * gam(S, r.k, r.pIVf * st), 0) * S * S;
    let maxTot = 0, maxV = 0, kc = null, kp = null, kv = null;
    for (const r of rows) {
      r.tot = r.pOI + r.cOI;
      const hi = Math.max(r.pOI, r.cOI), lo = Math.min(r.pOI, r.cOI);
      r.type = hi === 0 ? 'none' : lo / hi >= 1 - BAND ? 'infl' : r.pOI > r.cOI ? 'put' : 'call';
      const gc = r.cG !== null ? r.cG : gam(spot, r.k, r.cIVf * st), gp = r.pG !== null ? r.pG : gam(spot, r.k, r.pIVf * st);
      r.gex = (gc * r.cOI - gp * r.pOI) * spot * spot;    // $ per 1% move: gamma x OI x 100 x S x 1% of S
      const otm = r.k >= spot ? (r.cD !== null ? r.cD : cdf(d1(spot, r.k, r.cIVf * st))) : (r.pD !== null ? -r.pD : cdf(-d1(spot, r.k, r.pIVf * st)));
      r.touch = Math.min(0.99, Math.round(200 * otm) / 100);
      r.vol = r.pV === null && r.cV === null ? null : (r.pV || 0) + (r.cV || 0);
      if (r.tot > maxTot) maxTot = r.tot;
      if (kc === null || r.cOI > kc.cOI) kc = r;
      if (kp === null || r.pOI > kp.pOI) kp = r;
      if (r.vol !== null && r.vol > maxV) { maxV = r.vol; kv = r; }
    }
    const sig = rows.filter((r) => r.type !== 'none' && r.tot >= SHARE * maxTot).sort((a, b) => b.tot - a.tot).slice(0, TOP);
    for (const m of [kc, kp]) if (m && m.type !== 'none' && !sig.includes(m)) sig.push(m);
    for (const r of sig) r.sig = true;
    // 25-delta skew: put IV minus call IV, in vol points.
    const near = (key, t) => rows.filter((r) => r[key] !== null && r[key === 'pD' ? 'pIV' : 'cIV']).reduce((b, r) => !b || Math.abs(r[key] - t) < Math.abs(b[key] - t) ? r : b, null);
    const p25 = near('pD', -0.25), c25 = near('cD', 0.25);
    const sumP = rows.reduce((a, r) => a + r.pOI, 0), sumC = rows.reduce((a, r) => a + r.cOI, 0);
    U[und] = { und, s, spot, nq, ratio, toNQ, rows, st, how, atmIV, prof, sig, kc, kp, kv,
      kmin: rows[0].k, kmax: rows[rows.length - 1].k, em: nq * atmIV * st,
      skew: p25 && c25 ? r1((p25.pIV - c25.cIV) * 100) : null, pcr: sumC ? r2(sumP / sumC) : null };
  }
  if (!Object.keys(U).length) return { ...empty, days: out.days };

  // Gamma flip: the price nearest NQ where total dealer gamma changes sign.
  const flipOf = (f, lo, hi, x0) => {
    let best = null, px = lo, pv = f(lo);
    for (let i = 1; i <= 600; i++) {
      const x = lo + (hi - lo) * i / 600, v = f(x);
      if (pv !== 0 && v !== 0 && (pv < 0) !== (v < 0)) {
        let a = px, b = x, fa = pv;
        for (let j = 0; j < 40; j++) { const m = (a + b) / 2, fm = f(m); if ((fa < 0) === (fm < 0)) { a = m; fa = fm; } else b = m; }
        const z = (a + b) / 2;
        if (best === null || Math.abs(z - x0) < Math.abs(best - x0)) best = z;
      }
      px = x; pv = v;
    }
    return best;
  };
  const ref = U.NDX || U.QQQ || U.SPX || U.SPY, NQ = ref.nq;
  const groups = { NAS: ['NDX', 'QQQ'].filter((u) => U[u]), SPX: ['SPX', 'SPY'].filter((u) => U[u]) };
  const G = {};
  for (const [g, us] of Object.entries(groups)) {
    if (!us.length) continue;
    const f = (X) => us.reduce((a, u) => a + U[u].prof(X / U[u].ratio), 0);   // $ gamma at NQ price X
    const spans = us.map((u) => [U[u].kmin * U[u].ratio, U[u].kmax * U[u].ratio]);
    let lo = Math.max(...spans.map((x) => x[0])), hi = Math.min(...spans.map((x) => x[1]));
    if (!(hi > lo)) { lo = Math.min(...spans.map((x) => x[0])); hi = Math.max(...spans.map((x) => x[1])); }
    const x0 = Math.min(hi, Math.max(lo, NQ));
    const fx = flipOf(f, lo, hi, x0), flip = fx === null ? null : Math.round(fx / TICK) * TICK;
    const now = f(NQ), em = us.reduce((a, u) => a + U[u].em, 0) / us.length;
    const pos = now >= 0, dist = flip === null ? null : NQ - flip;
    const near = dist !== null && Math.abs(dist) <= Math.max(0.2 * em, 0.0005 * NQ);
    const sk = us.map((u) => U[u].skew).filter((v) => v !== null);
    const pc = us.map((u) => U[u].pcr).filter((v) => v !== null);
    const sP = pc.length ? pc.reduce((a, v) => a + v, 0) / pc.length : null;
    G[g] = { f, flip, pos, near, edge: flip !== null && (flip - lo < 0.05 * (hi - lo) || hi - flip < 0.05 * (hi - lo)) };
    out.regime.push({
      key: g === 'NAS' ? 'nasdaq' : 'sp500', name: g === 'NAS' ? 'Nasdaq (' + us.join(' + ') + ')' : 'S&P 500 (' + us.join(' + ') + ')', nq: NQ,
      flipNQ: flip, distPts: dist === null ? null : Math.round(dist),
      regime: pos ? 'Positive gamma' : 'Negative gamma',
      bias: flip !== null && near ? 'Pivot' : pos ? 'Bounce' : 'Break',
      gex: Math.round(now / 1e7) * 1e7, emPts: Math.round(em),
      emLo: Math.round((NQ - em) / TICK) * TICK, emHi: Math.round((NQ + em) / TICK) * TICK,
      skew: sk.length ? r1(sk.reduce((a, v) => a + v, 0) / sk.length) : null, pcr: r2(sP),
      edge: G[g].edge,
    });
  }
  for (const u of Object.values(U)) {
    const r0 = u.prof(u.spot), fu = flipOf(u.prof, u.kmin, u.kmax, u.spot);
    out.unds.push({
      und: u.und, nq: u.nq, spot: u.spot, ratio: Math.round(u.ratio * 1e6) / 1e6,
      flipNQ: fu === null ? null : u.toNQ(fu), flipStrike: fu === null ? null : r2(fu),
      regime: r0 >= 0 ? 'Positive gamma' : 'Negative gamma', gex: Math.round(r0 / 1e7) * 1e7,
      emPts: Math.round(u.em), atmIV: Math.round(u.atmIV * 1e4) / 1e4, sqrtT: Math.round(u.st * 1e4) / 1e4, calib: u.how,
      skew: u.skew, pcr: u.pcr,
      callWall: u.kc && u.kc.type === 'call' ? u.toNQ(u.kc.k) : null,
      putWall: u.kp && u.kp.type === 'put' ? u.toNQ(u.kp.k) : null,
      captured: u.s.captured || null,
    });
  }

  // Levels on the NQ ladder.
  const lv = [];
  const maxOf = (u) => Math.max(...u.rows.map((r) => r.tot)) || 1;
  for (const u of Object.values(U)) {
    const g = G[u.und === 'SPX' || u.und === 'SPY' ? 'SPX' : 'NAS'];
    for (const r of u.sig) {
      const nqL = u.toNQ(r.k), above = nqL > NQ;
      const zone = g.flip !== null ? nqL > g.flip : g.pos;
      const read = r.type === 'infl' ? 'Pivot' : zone ? (above ? 'Bounce down' : 'Bounce up') : (above ? 'Break up' : 'Break down');
      const tags = [];
      if (r === u.kc && r.type === 'call') tags.push('Major call wall');
      if (r === u.kp && r.type === 'put') tags.push('Major put wall');
      if (r === u.kv) tags.push('Most volume');
      if (r.vol !== null && r.tot && r.vol >= 0.5 * r.tot) tags.push('Active today');
      lv.push({ id: u.und + '-' + r.k, nq: nqL, kind: { put: 'Put wall', call: 'Call wall', infl: 'Inflection' }[r.type], type: r.type,
        from: u.und + ' ' + fmtK(r.k), und: u.und, k: r.k, read, away: Math.round(nqL - NQ),
        oi: Math.round(r.pOI).toLocaleString('en-US') + ' / ' + Math.round(r.cOI).toLocaleString('en-US'),
        str: Math.round(100 * r.tot / maxOf(u)), pShare: r.tot ? Math.round(100 * r.pOI / r.tot) : 0,
        touch: r.touch, gex: Math.round(r.gex / 1e6) * 1e6, tags });
    }
  }
  lv.sort((a, b) => a.nq - b.nq);
  for (const l of lv) l.with = [];
  for (let i = 0; i < lv.length; i++) for (let j = i + 1; j < lv.length && lv[j].nq - lv[i].nq <= CONF; j++) {
    if (lv[i].und === lv[j].und) continue;
    lv[i].with.push(lv[j].from); lv[j].with.push(lv[i].from);
  }
  for (const l of lv) { if (l.with.length) l.tags.push('Confluence: ' + l.with.join(', ')); l.conf = l.with.length > 0; delete l.with; l.tags = l.tags.join(' · '); }
  const mk = (id, nq, kind, type, from, read) => ({ id, nq, kind, type, from, und: '', k: null, read, away: type === 'now' ? null : Math.round(nq - NQ), oi: '', str: 0, pShare: 0, touch: null, gex: null, tags: '', conf: false });
  lv.push(mk('now', NQ, 'NQ now', 'now', ref.s.captured ? 'at ' + ref.s.captured + ' ET' : 'at capture', ''));
  for (const r of out.regime) {
    if (r.flipNQ !== null) lv.push(mk('flip-' + r.key, r.flipNQ, 'Gamma flip', 'flip', r.key === 'nasdaq' ? groups.NAS.join(' + ') : groups.SPX.join(' + '), 'Pivot'));
  }
  const nas = out.regime.find((x) => x.key === 'nasdaq') || out.regime[0];
  lv.push(mk('em-hi', nas.emHi, '1σ high', 'em', 'expected range', ''), mk('em-lo', nas.emLo, '1σ low', 'em', 'expected range', ''));
  out.ladder = lv.sort((a, b) => b.nq - a.nq || (a.type === 'now' ? -1 : 1));

  for (const u of Object.values(U)) for (const r of [...u.rows].reverse()) out.chain.push({
    id: u.und + '-' + r.k, und: u.und, k: r.k, nq: u.toNQ(r.k),
    label: r.type === 'none' ? '' : { put: 'Put wall', call: 'Call wall', infl: 'Inflection' }[r.type], sig: !!r.sig,
    pOI: r.pOI, cOI: r.cOI, gex: Math.round(r.gex / 1e6) * 1e6, pD: r.pD, cD: r.cD,
    pIV: r.pIV === null ? null : r2(r.pIV * 100), cIV: r.cIV === null ? null : r2(r.cIV * 100), pV: r.pV, cV: r.cV,
  });
  const snap = ref.s;
  out.meta = { day: D, label: label(D), sample: !okDate(D), captured: snap.captured || null, expiry: snap.expiry || null, nq: NQ };
  return out;
}
