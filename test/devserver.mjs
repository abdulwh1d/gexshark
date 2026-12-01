// Local test server: serves the site and fakes the API (no keys, no network).
// test/fixtures.json holds synthetic option chains generated from Black-Scholes, not real market data.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const fixtures = JSON.parse(fs.readFileSync(path.join(root, 'test/fixtures.json')));
let n = 0;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain' };
const news = { week_start: '2026-11-30', updated_at: '2026-12-01T11:20:00Z', events: [
  { id: 'e1', date: '2026-12-01', time: '10:00', sort: '10:00', event: 'ISM Manufacturing (Nov) and JOLTS (Oct)', impact: 'High', why: 'Two releases at once can push NQ through walls.', source: 'https://example.com/calendar' },
  { id: 'e2', date: '2026-12-04', time: '8:30', sort: '08:30', event: 'November jobs report', impact: 'High', why: 'Biggest risk of the week.', source: 'https://example.com/jobs' },
  { id: 'e0', date: '2026-11-30', time: '9:45', sort: '09:45', event: 'Chicago PMI', impact: 'Low', why: 'Minor.', source: 'https://example.com/pmi' }] };
http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  const json = (o, s = 200) => { res.writeHead(s, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (u.pathname === '/api/config') return json({ supabaseUrl: process.env.FAKE_SB ? 'https://fake.supabase.co' : '', supabaseAnonKey: process.env.FAKE_SB ? 'anon' : '', guestDailyScans: 9, userDailyScans: 45, scanning: true });
  if (u.pathname === '/api/news') return json(news);
  if (u.pathname === '/api/scan') {
    let body = ''; for await (const c of req) body += c;
    const j = JSON.parse(body);
    if (!j.image || j.image.length < 1000) return json({ error: 'Send the screenshot as a base64 image.' }, 400);
    await new Promise((r) => setTimeout(r, 300));
    return json(fixtures[n++ % fixtures.length]);
  }
  if (u.pathname === '/api/account') return json({ deleted: true });
  let p = path.join(root, u.pathname === '/' ? 'index.html' : u.pathname);
  if (!path.extname(p) && fs.existsSync(p + '.html')) p += '.html';
  if (!p.startsWith(root) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'content-type': types[path.extname(p)] || 'application/octet-stream' });
  fs.createReadStream(p).pipe(res);
}).listen(Number(process.env.PORT || 8787), () => console.log('dev server on', process.env.PORT || 8787));
