// POST /api/scan  { image: <base64>, mediaType: "image/jpeg", expiration?: "YYYY-MM-DD" }
// Reads one option-montage screenshot with Claude and returns its rows as numbers.
import { send, readJson, env, supabaseUser, bumpUsage, claude, textOf, clientIp, hashKey } from './_lib.js';

const num = { anyOf: [{ type: 'number' }, { type: 'null' }] };
const SCHEMA = {
  type: 'object',
  properties: {
    underlying: { type: 'string', description: 'Underlying symbol exactly as shown, e.g. QQQ-USA, NDX, NDXP, SPX-SPX, SPXW, SPY.' },
    expiration: { type: 'string', description: 'Expiration date of the extracted rows, YYYY-MM-DD, or empty if not shown.' },
    other_expirations: { type: 'array', items: { type: 'string' }, description: 'Other expiration dates visible, YYYY-MM-DD.' },
    underlying_price: num,
    columns_seen: { type: 'array', items: { type: 'string' } },
    rows: {
      type: 'array',
      description: 'One array per strike: [strike, call_bid, call_ask, call_iv, call_delta, call_gamma, call_volume, call_open_interest, put_bid, put_ask, put_iv, put_delta, put_gamma, put_volume, put_open_interest].',
      items: { type: 'array', items: num },
    },
    notes: { type: 'string' },
  },
  required: ['underlying', 'expiration', 'other_expirations', 'underlying_price', 'columns_seen', 'rows', 'notes'],
  additionalProperties: false,
};

const SYSTEM = `You transcribe screenshots and photos of option chains ("option montages") into numbers for a gamma-exposure calculator.
Exact digits matter more than completeness: a wrong open interest moves a trader's levels. Copy what is printed; never estimate, interpolate or infer a value.`;

const prompt = (expiration) => `Read the option chain in this image.

1. underlying: the symbol as shown (for example QQQ-USA, NDX, NDXP, SPX-SPX, SPXW, SPY).
2. Pick one expiration group: ${expiration ? `the ${expiration} expiration if it is shown, otherwise the nearest one` : 'the nearest (earliest) expiration shown'}. Put its date in expiration as YYYY-MM-DD and list any other expiration dates you can see in other_expirations.
3. For every strike row of that expiration, output one array in exactly this order:
   [strike, call_bid, call_ask, call_iv, call_delta, call_gamma, call_volume, call_open_interest, put_bid, put_ask, put_iv, put_delta, put_gamma, put_volume, put_open_interest]
   - Use the column headers to map values. Calls and puts can be on either side of the strike column, and columns can be in any order.
   - Remove thousands separators. Keep the minus sign on put deltas. Give IV as the number printed (16.611 for 16.611%).
   - Use null for any cell that is missing, shown as "--", cut off, truncated (like "15,2..." or "12,…"), hidden behind a popup, or not clearly readable.
   - One array per strike, in the order shown.
4. underlying_price: the underlying's last price only if it is printed on screen, else null.
5. columns_seen: the column headers you used. notes: anything that limits accuracy (glare, angle, rows cut off, blurry areas), or "" if none.`;

async function checkLimits(req, user) {
  const guestLimit = Number(env('GUEST_DAILY_SCANS', 9)), userLimit = Number(env('USER_DAILY_SCANS', 45)), globalLimit = Number(env('GLOBAL_DAILY_SCANS', 600));
  const key = user ? 'user:' + user.id : 'ip:' + hashKey(clientIp(req));
  const limit = user ? userLimit : guestLimit;
  const used = await bumpUsage(key);
  if (used === null) return { ok: true, remaining: null };
  if (used > limit) {
    return { ok: false, message: user ? `You've used today's ${limit} screenshot scans. They reset at midnight UTC.` : `Guests get ${limit} screenshot scans a day. Create a free account for more.` };
  }
  const all = await bumpUsage('global');
  if (all !== null && all > globalLimit) return { ok: false, message: 'GEXShark hit its scan limit for today. Try again tomorrow.' };
  return { ok: true, remaining: Math.max(0, limit - used) };
}

export default async function handler(req, res) {
  if (req.method !== 'POST') return send(res, 405, { error: 'Use POST.' });
  if (!env('ANTHROPIC_API_KEY')) return send(res, 503, { error: 'Scanning is not configured yet.' });

  let body;
  try { body = await readJson(req); } catch (e) { return send(res, e.status || 400, { error: e.message || 'Bad request.' }); }
  const image = body && body.image;
  const mediaType = (body && body.mediaType) || 'image/jpeg';
  const expiration = /^\d{4}-\d{2}-\d{2}$/.test((body && body.expiration) || '') ? body.expiration : '';
  if (typeof image !== 'string' || image.length < 1000 || !/^[A-Za-z0-9+/=]+$/.test(image.slice(0, 4000))) return send(res, 400, { error: 'Send the screenshot as a base64 image.' });
  if (image.length > 6_200_000) return send(res, 413, { error: 'That image is too large. Try a screenshot under 4 MB.' });
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(mediaType)) return send(res, 400, { error: 'Use a JPEG, PNG or WebP image.' });

  const user = await supabaseUser(req.headers && req.headers.authorization);
  let lim;
  try { lim = await checkLimits(req, user); } catch { return send(res, 503, { error: 'Scanning is briefly unavailable. Try again in a minute.' }); }
  if (!lim.ok) return send(res, 429, { error: lim.message });

  try {
    const msg = await claude({
      model: env('SCAN_MODEL', 'claude-haiku-5-5'),
      max_tokens: 16000,
      system: SYSTEM,
      output_config: { effort: env('SCAN_EFFORT', 'medium'), format: { type: 'json_schema', schema: SCHEMA } },
      messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: mediaType, data: image } }, { type: 'text', text: prompt(expiration) }] }],
    });
    if (msg.stop_reason === 'max_tokens') return send(res, 422, { error: 'That screenshot has more rows than one scan can read. Crop it to about 60 strikes and try again.' });
    if (msg.stop_reason === 'refusal') return send(res, 422, { error: "That image couldn't be read as an option chain." });
    const data = JSON.parse(textOf(msg));
    const rows = (data.rows || [])
      .filter((a) => Array.isArray(a) && a.length >= 15 && typeof a[0] === 'number' && a[0] > 0)
      .map((a) => a.slice(0, 15).map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : null)));
    return send(res, 200, {
      underlying: String(data.underlying || ''),
      expiration: /^\d{4}-\d{2}-\d{2}$/.test(data.expiration || '') ? data.expiration : '',
      other_expirations: (data.other_expirations || []).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)),
      underlying_price: typeof data.underlying_price === 'number' ? data.underlying_price : null,
      columns_seen: (data.columns_seen || []).slice(0, 40).map(String),
      notes: String(data.notes || '').slice(0, 600),
      rows,
      remaining: lim.remaining,
    });
  } catch (e) {
    return send(res, e.status || 502, { error: e.status === 503 ? 'The scanner is busy. Try again in a minute.' : 'The scan failed: ' + (e.message || 'unknown error') });
  }
}
