// GET /api/news-refresh: rebuilds this week's market-moving events. Vercel Cron calls it every weekday morning (see vercel.json).
// Safe to leave public: unless the caller sends "Authorization: Bearer <CRON_SECRET>", it only runs when the
// saved week is more than 6 hours old, so the cost of a refresh can't be run up by strangers.
import { send, env, sbRest, nyToday, weekStart } from './_lib.js';
import { refreshWeek } from './_news.js';

const FRESH_MS = 6 * 3600 * 1000;

export default async function handler(req, res) {
  const secret = env('CRON_SECRET');
  const authed = !!secret && (req.headers && req.headers.authorization) === 'Bearer ' + secret;
  if (!authed) {
    const r = await sbRest('news_weeks?select=updated_at&week_start=eq.' + weekStart(nyToday().date));
    const last = r.ok && Array.isArray(r.data) && r.data[0] ? Date.parse(r.data[0].updated_at) || 0 : 0;
    if (Date.now() - last < FRESH_MS) return send(res, 200, { skipped: true, reason: 'Already updated in the last 6 hours.' });
  }
  try {
    return send(res, 200, await refreshWeek());
  } catch (e) {
    return send(res, 502, { error: 'News refresh failed: ' + e.message });
  }
}
