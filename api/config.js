// GET /api/config: public settings the browser needs (no secrets).
import { send, env, sbPublicKey } from './_lib.js';

export default function handler(req, res) {
  send(res, 200, {
    supabaseUrl: env('SUPABASE_URL', ''),
    supabaseAnonKey: sbPublicKey(),
    guestDailyScans: Number(env('GUEST_DAILY_SCANS', 9)),
    userDailyScans: Number(env('USER_DAILY_SCANS', 45)),
    scanning: !!env('ANTHROPIC_API_KEY'),
  }, { 'cache-control': 'public, max-age=300' });
}
