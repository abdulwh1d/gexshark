// Builds the weekly list of market-moving events with Claude + web search (used by the cron job).
import { env, sbRest, claude, textOf, nyToday, weekStart, addDays } from './_lib.js';

const EVENTS_SCHEMA = {
  type: 'object',
  properties: {
    events: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          date: { type: 'string', description: 'YYYY-MM-DD' },
          time: { type: 'string', description: 'Eastern time like 8:30 or 10:00, or After close, Before open, During session, All week' },
          sort: { type: 'string', description: '24h HH:MM used for ordering; 00:00 for all-day items, 16:05 for after close, 08:00 for before open' },
          event: { type: 'string' },
          impact: { type: 'string', enum: ['High', 'Medium', 'Low', 'Info'] },
          why: { type: 'string', description: 'One short sentence on why it can override options-positioning levels.' },
          source: { type: 'string', description: 'URL of the page the item came from.' },
        },
        required: ['date', 'time', 'sort', 'event', 'impact', 'why', 'source'],
        additionalProperties: false,
      },
    },
  },
  required: ['events'],
  additionalProperties: false,
};

async function research(mon, fri, today) {
  const ask = `Today is ${today} (US Eastern). Use web search to build the schedule of US market-moving events for the trading week ${mon} to ${fri}, for traders of Nasdaq-100 futures (NQ):
- economic releases with Eastern times and consensus where published (jobs report, CPI, PPI, PCE, GDP, retail sales, ISM, JOLTS, ADP, jobless claims, consumer sentiment)
- Fed meetings, Fed chair and governor speeches, and blackout periods
- earnings from Nasdaq-100 heavyweights and other market-moving companies, with before-open or after-close timing
- anything else scheduled that could move Nasdaq futures sharply (hearings, major product events, Treasury auctions, index rebalances, market holidays or early closes)
Only include items you found in a source dated for this week. List each item on its own line with date, Eastern time, event, a High/Medium/Low/Info impact rating, and the source URL.`;
  const messages = [{ role: 'user', content: ask }];
  let msg, text = '';
  for (let i = 0; i < 4; i++) {
    msg = await claude({
      model: env('NEWS_MODEL', 'claude-haiku-5-5'),
      max_tokens: 12000,
      tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: Number(env('NEWS_MAX_SEARCHES', 6)) }],
      messages,
    });
    for (const b of msg.content || []) {
      if (b.type !== 'text') continue;
      const urls = [...new Set((b.citations || []).map((c) => c.url).filter(Boolean))];
      text += b.text + (urls.length ? ' [sources: ' + urls.join(' ') + ']' : '');
    }
    if (msg.stop_reason !== 'pause_turn') break;
    messages.push({ role: 'assistant', content: msg.content });
  }
  return text;
}

async function structure(notes, mon, fri) {
  const msg = await claude({
    model: env('NEWS_MODEL', 'claude-haiku-5-5'),
    max_tokens: 8000,
    output_config: { effort: 'low', format: { type: 'json_schema', schema: EVENTS_SCHEMA } },
    messages: [{ role: 'user', content: `Turn these research notes into a list of events between ${mon} and ${fri}. Keep only items that have a source URL in the notes, and use that URL as source. Write "why" in plain words for a futures trader (one sentence). Notes:\n\n${notes}` }],
  });
  const data = JSON.parse(textOf(msg));
  return (data.events || [])
    .filter((e) => /^\d{4}-\d{2}-\d{2}$/.test(e.date) && e.date >= mon && e.date <= fri && /^https?:\/\//.test(e.source))
    .map((e, i) => ({ id: 'e' + i, date: e.date, time: String(e.time).slice(0, 24), sort: /^\d\d:\d\d$/.test(e.sort) ? e.sort : '12:00', event: String(e.event).slice(0, 200), impact: e.impact, why: String(e.why).slice(0, 240), source: e.source }))
    .sort((a, b) => (a.date + a.sort).localeCompare(b.date + b.sort));
}

export async function refreshWeek() {
  const today = nyToday().date, mon = weekStart(today), fri = addDays(mon, 4);
  const notes = await research(mon, fri, today);
  const events = await structure(notes, mon, fri);
  const up = await sbRest('news_weeks?on_conflict=week_start', { method: 'POST', prefer: 'resolution=merge-duplicates,return=minimal', body: [{ week_start: mon, events, updated_at: new Date().toISOString() }] });
  if (!up.ok) throw new Error('Could not save the news list.');
  return { week_start: mon, count: events.length };
}
