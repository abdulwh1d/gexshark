// Stand-in for @supabase/supabase-js used only by the local browser tests.
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const db = load('fakeSB', { users: {}, scans: [], files: {} });
const save = () => localStorage.setItem('fakeSB', JSON.stringify(db));
let session = load('fakeSession', null);
const listeners = new Set();
const emit = (ev) => listeners.forEach((f) => f(ev, session));
class Q {
  constructor(t) { this.t = t; this.op = 'select'; this.filters = []; this.orders = []; this.one = false; }
  select() { if (this.op === 'select') this.op = 'select'; return this; }
  insert(row) { this.op = 'insert'; this.row = row; return this; }
  update(p) { this.op = 'update'; this.patch = p; return this; }
  delete() { this.op = 'delete'; return this; }
  eq(k, v) { this.filters.push([k, v]); return this; }
  order(k, o) { this.orders.push([k, o && o.ascending === false ? -1 : 1]); return this; }
  limit(n) { this.lim = n; return this; }
  single() { this.one = true; return this; }
  then(a, b) { return Promise.resolve(this.run()).then(a, b); }
  run() {
    const uid = session && session.user.id;
    if (!uid) return { data: null, error: { message: 'not authenticated' } };
    let rows = db[this.t].filter((r) => r.user_id === uid);
    for (const [k, v] of this.filters) rows = rows.filter((r) => r[k] === v);
    if (this.op === 'insert') { const r = { id: 'scan-' + Math.random().toString(36).slice(2, 8), user_id: uid, created_at: new Date().toISOString(), images: [], ...this.row }; db[this.t].push(r); save(); return { data: this.one ? { id: r.id } : [r], error: null }; }
    if (this.op === 'update') { rows.forEach((r) => Object.assign(r, this.patch)); save(); return { data: null, error: null }; }
    if (this.op === 'delete') { db[this.t] = db[this.t].filter((r) => !rows.includes(r)); save(); return { data: null, error: null }; }
    for (const [k, d] of [...this.orders].reverse()) rows = [...rows].sort((a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0) * d);
    if (this.lim) rows = rows.slice(0, this.lim);
    return { data: this.one ? rows[0] || null : rows, error: this.one && !rows[0] ? { message: 'not found' } : null };
  }
}
export function createClient() {
  window.__fakeConfirm = (email) => { db.users[email].confirmed = true; save(); };
  return {
    auth: {
      async getSession() { return { data: { session } }; },
      onAuthStateChange(cb) { listeners.add(cb); setTimeout(() => cb('INITIAL_SESSION', session)); return { data: { subscription: { unsubscribe() { listeners.delete(cb); } } } }; },
      async signUp({ email, password }) { if (!db.users[email]) { db.users[email] = { id: 'u-' + Math.random().toString(36).slice(2, 8), email, password, confirmed: false }; save(); } return { data: { user: { email }, session: null }, error: null }; },
      async signInWithPassword({ email, password }) {
        const u = db.users[email];
        if (!u || u.password !== password) return { data: {}, error: { message: 'Invalid login credentials' } };
        if (!u.confirmed) return { data: {}, error: { message: 'Email not confirmed' } };
        session = { access_token: 'tok-' + u.id, user: { id: u.id, email } };
        localStorage.setItem('fakeSession', JSON.stringify(session)); emit('SIGNED_IN');
        return { data: { session }, error: null };
      },
      async signOut() { session = null; localStorage.removeItem('fakeSession'); emit('SIGNED_OUT'); return { error: null }; },
      async resend() { return { error: null }; },
      async resetPasswordForEmail() { return { error: null }; },
      async updateUser({ password }) { const u = Object.values(db.users).find((x) => session && x.id === session.user.id); if (!u) return { error: { message: 'Not logged in' } }; u.password = password; save(); return { data: {}, error: null }; },
    },
    from: (t) => new Q(t),
    storage: { from: () => ({ async upload(p) { db.files[p] = true; save(); return { data: { path: p }, error: null }; }, async createSignedUrls(paths) { return { data: paths.map((p) => ({ path: p, signedUrl: '/og.png?f=' + encodeURIComponent(p) })) }; } }) },
  };
}
