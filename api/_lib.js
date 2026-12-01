// Shared helpers for the API functions. No dependencies: plain Node 20+ (fetch, crypto).
import crypto from 'node:crypto';

export const env = (k, d) => (process.env[k] === undefined || process.env[k] === '' ? d : process.env[k]);

export function send(res, status, obj, headers = {}) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.setHeader('cache-control', 'no-store');
  for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
  res.end(JSON.stringify(obj));
}

export async function readJson(req, limitBytes = 6_500_000) {
  if (req.body && typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
  if (typeof req.body === 'string') return JSON.parse(req.body || '{}');
  const chunks = [];
  let n = 0;
  for await (const c of req) {
    n += c.length;
    if (n > limitBytes) throw Object.assign(new Error('That image is too large. Try a screenshot under 4 MB.'), { status: 413 });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

export function clientIp(req) {
  const h = req.headers || {};
  return String(h['x-real-ip'] || String(h['x-forwarded-for'] || '').split(',')[0] || '').trim() || 'unknown';
}

export const sbUrl = () => String(env('SUPABASE_URL', '')).replace(/\/$/, '');
// Supabase keys: new style (sb_publishable_ / sb_secret_) or legacy (anon / service_role JWTs).
export const sbPublicKey = () => env('SUPABASE_PUBLISHABLE_KEY') || env('SUPABASE_ANON_KEY') || '';
export const sbSecretKey = () => env('SUPABASE_SECRET_KEY') || env('SUPABASE_SERVICE_ROLE_KEY') || '';
// New keys aren't JWTs, so they go in the apikey header only; legacy JWT keys also go in Authorization.
export function sbAdminHeaders(extra = {}) {
  const key = sbSecretKey();
  return { apikey: key, ...(key.startsWith('sb_') ? {} : { Authorization: 'Bearer ' + key }), ...extra };
}

export const hashKey = (s) => crypto.createHash('sha256').update(s + '|' + (env('RATE_SALT') || sbSecretKey() || 'gexshark')).digest('hex').slice(0, 32);

// Who is calling? Returns the Supabase user id from a "Bearer <access token>" header, or null for guests.
export async function supabaseUser(authHeader) {
  const url = sbUrl(), anon = sbPublicKey();
  if (!url || !anon || !authHeader || !/^Bearer\s+\S+/.test(authHeader)) return null;
  try {
    const r = await fetch(url + '/auth/v1/user', { headers: { apikey: anon, Authorization: authHeader } });
    if (!r.ok) return null;
    const u = await r.json();
    return u && u.id ? { id: u.id, email: u.email || null, confirmed: !!(u.email_confirmed_at || u.confirmed_at) } : null;
  } catch {
    return null;
  }
}

// Server-side database calls with the service role key (never sent to browsers).
export async function sbRest(path, { method = 'GET', body, prefer } = {}) {
  const url = sbUrl();
  if (!url || !sbSecretKey()) return { ok: false, status: 0, data: null, missing: true };
  const headers = sbAdminHeaders({ 'content-type': 'application/json' });
  if (prefer) headers.Prefer = prefer;
  const r = await fetch(url + '/rest/v1/' + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { ok: r.ok, status: r.status, data };
}

// Count one use against a daily limit. Returns the count after this use, or null when the database isn't set up.
export async function bumpUsage(key) {
  const r = await sbRest('rpc/bump_usage', { method: 'POST', body: { p_key: key } });
  if (r.missing) return null;
  if (!r.ok) throw new Error('Usage counter unavailable');
  return Number(r.data);
}

export async function claude(body) {
  const key = env('ANTHROPIC_API_KEY');
  if (!key) throw Object.assign(new Error('Scanning is not configured yet.'), { status: 503 });
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': key, 'anthropic-version': env('ANTHROPIC_VERSION', '2026-10-21'), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = (data && data.error && data.error.message) || 'HTTP ' + r.status;
    throw Object.assign(new Error(msg), { status: r.status === 429 || r.status === 529 ? 503 : 502 });
  }
  return data;
}

export const textOf = (msg) => (msg.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');

// Today's date in New York as YYYY-MM-DD, plus weekday 0-6.
export function nyToday(now = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' })
    .formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday) };
}

export function addDays(iso, n) {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Monday of the trading week a date belongs to (Saturday and Sunday look ahead to the coming week).
export function weekStart(iso) {
  const wd = new Date(iso + 'T12:00:00Z').getUTCDay();
  return addDays(iso, wd === 0 ? 1 : wd === 6 ? 2 : 1 - wd);
}
