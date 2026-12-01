// DELETE /api/account with "Authorization: Bearer <access token>": deletes the caller's account,
// saved scans (cascade) and uploaded screenshots.
import { send, supabaseUser, sbUrl, sbSecretKey, sbAdminHeaders } from './_lib.js';

export default async function handler(req, res) {
  if (req.method !== 'DELETE') return send(res, 405, { error: 'Use DELETE.' });
  const user = await supabaseUser(req.headers && req.headers.authorization);
  if (!user) return send(res, 401, { error: 'Log in again, then retry.' });
  const url = sbUrl();
  if (!url || !sbSecretKey()) return send(res, 503, { error: 'Accounts are not configured.' });
  const h = sbAdminHeaders({ 'content-type': 'application/json' });
  try {
    // Remove screenshots: list each scan folder under <user id>/ and delete the files.
    const top = await fetch(`${url}/storage/v1/object/list/montages`, { method: 'POST', headers: h, body: JSON.stringify({ prefix: user.id + '/', limit: 1000 }) }).then((r) => r.json());
    const paths = [];
    for (const f of Array.isArray(top) ? top : []) {
      const inner = await fetch(`${url}/storage/v1/object/list/montages`, { method: 'POST', headers: h, body: JSON.stringify({ prefix: `${user.id}/${f.name}/`, limit: 1000 }) }).then((r) => r.json());
      for (const g of Array.isArray(inner) ? inner : []) paths.push(`${user.id}/${f.name}/${g.name}`);
    }
    if (paths.length) await fetch(`${url}/storage/v1/object/montages`, { method: 'DELETE', headers: h, body: JSON.stringify({ prefixes: paths }) });
    const r = await fetch(`${url}/auth/v1/admin/users/${user.id}`, { method: 'DELETE', headers: h });
    if (!r.ok) return send(res, 502, { error: 'Could not delete the account. Try again.' });
    return send(res, 200, { deleted: true, files: paths.length });
  } catch {
    return send(res, 502, { error: 'Could not delete the account. Try again.' });
  }
}
