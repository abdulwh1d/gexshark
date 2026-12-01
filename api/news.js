// GET /api/news?week=YYYY-MM-DD -> cached market-moving events for that trading week.
import { send, sbRest, nyToday, weekStart } from './_lib.js';

export default async function handler(req, res) {
  const q = new URL(req.url, 'http://x').searchParams;
  const asked = q.get('week') || '';
  const week = weekStart(/^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : nyToday().date);
  const r = await sbRest('news_weeks?select=week_start,events,updated_at&week_start=eq.' + week);
  const row = r.ok && Array.isArray(r.data) && r.data[0];
  send(res, 200, row || { week_start: week, events: [], updated_at: null }, { 'cache-control': 'public, max-age=600' });
}
