import assert from 'assert/strict';
import { Readable } from 'node:stream';
process.env.ANTHROPIC_API_KEY = 'sk-test';
process.env.SUPABASE_URL = 'https://proj.supabase.co';
process.env.SUPABASE_ANON_KEY = 'anon';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service';
process.env.CRON_SECRET = 'cron';
process.env.GUEST_DAILY_SCANS = '2';
const calls = [];
let usage = {};
globalThis.fetch = async (url, opts = {}) => {
  calls.push({ url, opts });
  const json = (o, status = 200) => ({ ok: status < 300, status, json: async () => o, text: async () => JSON.stringify(o) });
  if (url.endsWith('/auth/v1/user')) return opts.headers.Authorization === 'Bearer good' ? json({ id: 'u1', email: 'a@b.c', email_confirmed_at: 'x' }) : json({}, 401);
  if (url.includes('/rest/v1/rpc/bump_usage')) { const k = JSON.parse(opts.body).p_key; usage[k] = (usage[k] || 0) + 1; return json(usage[k]); }
  if (url.includes('/rest/v1/news_weeks?on_conflict')) return json(null, 201);
  if (url.includes('/rest/v1/news_weeks?select')) return json([{ week_start: '2026-11-30', events: [{ id: 'e0', event: 'Jobs report' }], updated_at: new Date().toISOString() }]);
  if (url === 'https://api.anthropic.com/v1/messages') {
    const b = JSON.parse(opts.body);
    assert.equal(opts.headers['anthropic-version'], '2026-10-21');
    if (b.tools) return json({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Dec 4 8:30 jobs report', citations: [{ url: 'https://example.com/cal' }] }] });
    if (b.output_config.format.schema.properties.events) return json({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ events: [{ date: '2026-12-04', time: '8:30', sort: '08:30', event: 'Jobs report', impact: 'High', why: 'Big mover', source: 'https://example.com/cal' }, { date: '2027-01-01', time: 'x', sort: 'x', event: 'out of range', impact: 'Low', why: '', source: 'https://e.com' }] }) }] });
    assert.equal(b.messages[0].content[0].type, 'image');
    return json({ stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify({ underlying: 'QQQ-USA', expiration: '2026-12-01', other_expirations: ['2026-12-02'], underlying_price: null, columns_seen: ['Bid'], notes: '', rows: [[662, 2.36, 2.38, 16.6, 0.511, 0.064, null, 2859, 2.2, 2.22, 16.5, -0.489, 0.064, null, 849], [0, 1], 'bad'] }) }] });
  }
  throw new Error('unexpected fetch ' + url);
};
const { default: scan } = await import('../api/scan.js');
const { default: news } = await import('../api/news.js');
const { default: newsRefresh } = await import('../api/news-refresh.js');
const { default: config } = await import('../api/config.js');
function mkRes() { const r = { statusCode: 0, headers: {}, body: '' }; r.setHeader = (k, v) => { r.headers[k.toLowerCase()] = v; }; r.end = (b) => { r.body = b; r.json = JSON.parse(b || 'null'); }; return r; }
function mkReq(method, url, body, headers = {}) { const s = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]); s.method = method; s.url = url; s.headers = { 'x-forwarded-for': '1.2.3.4', ...headers }; return s; }
const img = 'A'.repeat(5000);
let res = mkRes(); await scan(mkReq('POST', '/api/scan', { image: img, mediaType: 'image/jpeg' }), res);
assert.equal(res.statusCode, 200, res.body); assert.equal(res.json.rows.length, 1); assert.equal(res.json.underlying, 'QQQ-USA'); assert.equal(res.json.remaining, 1);
res = mkRes(); await scan(mkReq('POST', '/api/scan', { image: img }), res); assert.equal(res.statusCode, 200);
res = mkRes(); await scan(mkReq('POST', '/api/scan', { image: img }), res); assert.equal(res.statusCode, 429); console.log('guest limit:', res.json.error);
res = mkRes(); await scan(mkReq('POST', '/api/scan', { image: img }, { authorization: 'Bearer good' }), res); assert.equal(res.statusCode, 200); assert.equal(res.json.remaining, 44);
res = mkRes(); await scan(mkReq('POST', '/api/scan', { image: 'short' }), res); assert.equal(res.statusCode, 400);
res = mkRes(); await scan(mkReq('GET', '/api/scan'), res); assert.equal(res.statusCode, 405);
res = mkRes(); await newsRefresh(mkReq('GET', '/api/news-refresh', undefined, { authorization: 'Bearer nope' }), res); assert.equal(res.statusCode, 200); assert.equal(res.json.skipped, true);
res = mkRes(); await newsRefresh(mkReq('GET', '/api/news-refresh', undefined, { authorization: 'Bearer cron' }), res); assert.equal(res.statusCode, 200, res.body); console.log('news refresh:', res.json);
res = mkRes(); await news(mkReq('GET', '/api/news?week=2026-12-02'), res); assert.equal(res.statusCode, 200); assert.equal(res.json.events.length, 1);
res = mkRes(); config(mkReq('GET', '/api/config'), res); assert.equal(res.json.supabaseAnonKey, 'anon'); assert.ok(!JSON.stringify(res.json).includes('service'));
const lib = await import('../api/_lib.js');
assert.equal(lib.sbAdminHeaders().Authorization, 'Bearer service');
process.env.SUPABASE_SECRET_KEY = 'sb_secret_x'; process.env.SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_y';
assert.deepEqual(lib.sbAdminHeaders(), { apikey: 'sb_secret_x' });
res = mkRes(); config(mkReq('GET', '/api/config'), res); assert.equal(res.json.supabaseAnonKey, 'sb_publishable_y'); assert.ok(!JSON.stringify(res.json).includes('sb_secret'));
console.log('ALL API TESTS PASSED');
