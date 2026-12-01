import * as E from '../engine.js';
import assert from 'assert/strict';
// Synthetic SPX-like 0DTE chain priced with Black-Scholes at S=7369, total vol x=0.0062, quotes +/- 2%
const pdf = (x) => Math.exp(-x * x / 2) / Math.sqrt(2 * Math.PI);
const cdf = (x) => { let s = 0, t = x, n = 0; /* erf series via numeric integration */ const N = 2000, a = -10; const h = (x - a) / N; for (let i = 0; i <= N; i++) { const w = i === 0 || i === N ? 1 : (i % 2 ? 4 : 2); s += w * pdf(a + i * h); } return s * h / 3; };
const S = 7369, X = 0.0062;
const price = (K, call) => { const d1 = (Math.log(S / K) + X * X / 2) / X, d2 = d1 - X; return call ? S * cdf(d1) - K * cdf(d2) : K * cdf(-d2) - S * cdf(-d1); };
const arrays = [];
for (let K = 7250; K <= 7500; K += 5) {
  const c = price(K, true), p = price(K, false);
  arrays.push([K, c * 0.98, c * 1.02, 3.9, 0.9, 0.004, 100, 1000 + (K === 7400 ? 3000 : 0), p * 0.98, p * 1.02, 23.4, -0.5, 0.004, 100, 900 + (K === 7300 ? 2500 : 0)]);
}
const rows = E.rowsFromArrays(arrays);
const { spot, how } = E.deriveSpot(rows);
console.log('spot', spot, how);
assert.ok(Math.abs(spot - S) < 0.5, 'parity spot');
const prep = E.prepareRows(rows, spot);
const atm = prep.find((r) => r.k === 7370);
const x = atm.cIV / 100 * Math.sqrt(1 / 252);
console.log('recovered x', x.toFixed(5), 'deltas cleared', atm.cD === null);
assert.ok(Math.abs(x - X) < 0.0004, 'iv recovery');
// split into two "screenshots" and merge
const merged = E.mergeRows(rows.slice(0, 30), rows.slice(25));
assert.equal(merged.length, rows.length);
// full analyze
const D = '2026-12-01';
const snaps = [{ date: D, und: 'SPX', spot, nq: 27290.5, captured: '10:45' }];
const chain = prep.map((r) => ({ ...r, date: D, und: 'SPX' }));
const m = E.analyze(snaps, chain, D);
console.log(m.regime.map((r) => [r.key, r.flipNQ, r.regime, r.emPts]), m.ladder.filter((l) => l.type !== 'em').map((l) => l.kind + ' ' + l.nq));
assert.ok(m.ladder.some((l) => l.id === 'SPX-7400' && l.type === 'call'));
assert.ok(m.ladder.some((l) => l.id === 'SPX-7300' && l.type === 'put'));
// SPY support
const m2 = E.analyze([{ date: D, und: 'SPY', spot: 736.9, nq: 27290.5 }], prep.map((r) => ({ ...r, k: r.k / 10, date: D, und: 'SPY' })), D);
assert.ok(m2.regime.find((r) => r.key === 'sp500'));
console.log('ALL ENGINE TESTS PASSED');
