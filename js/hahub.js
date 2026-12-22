/* Lets the installed app (outside a Home Assistant dashboard) reach the shared copy on S:\AppBackups.
   You sign in on Home Assistant's own page once; after that the app talks to Home Assistant directly and uses
   the same shell_command.app_backup steps, and the same file, as the dashboard's app-bridge-card.
   The address and sign-in stay on this device only. */
const KEY = 'wt.hub';
const RETURN_KEY = 'wt.hubReturn';
const FILE = 'movie-tracker';
const PIECE = 60000;     // base64 characters per save step (45,000 bytes)
const READ = 45000;      // bytes per read step
const appUrl = () => new URL('./', location.href.split(/[?#]/)[0]).href;

const get = () => { try { return JSON.parse(localStorage.getItem(KEY) || 'null') || {}; } catch { return {}; } };
const put = (patch) => localStorage.setItem(KEY, JSON.stringify({ ...get(), ...patch }));
const needSignIn = () => Object.assign(new Error('Home Assistant sign-in expired'), { code: 401 });

export function cleanAddress(text) {
  let t = (text || '').trim();
  if (!t) throw new Error('Type your Home Assistant address first.');
  if (!/^[a-z]+:\/\//i.test(t)) t = `https://${t}`;
  let u;
  try { u = new URL(t); } catch { throw new Error('That address doesn\'t look right.'); }
  if (u.protocol !== 'https:') throw new Error('Use the address that starts with https://. Phones block the http:// one here.');
  return u.origin;
}

async function tokenCall(url, fields) {
  let res;
  try {
    res = await fetch(`${url}/auth/token`, { method: 'POST', body: new URLSearchParams({ client_id: appUrl(), ...fields }) });
  } catch { throw new Error('Couldn\'t reach Home Assistant. Check the address and your connection'); }
  if (res.status === 400 || res.status === 401 || res.status === 403) throw needSignIn();
  if (!res.ok) throw new Error(`Home Assistant answered ${res.status}`);
  return res.json();
}

let sock = null, seq = 0, waiting = new Map();
function drop(err) {
  const s = sock; sock = null;
  for (const w of waiting.values()) { clearTimeout(w.t); w.bad(err); }
  waiting = new Map();
  try { s?.ws.close(); } catch { /* already closed */ }
}

async function accessToken() {
  const h = get();
  if (h.access && h.exp > Date.now() + 60e3) return h.access;
  if (!h.refresh) throw needSignIn();
  try {
    const t = await tokenCall(h.url, { grant_type: 'refresh_token', refresh_token: h.refresh });
    put({ access: t.access_token, exp: Date.now() + (t.expires_in || 1800) * 1000 });
    return t.access_token;
  } catch (e) { if (e.code === 401) put({ access: null, refresh: null }); throw e; }
}

function connect() {
  if (sock) return sock.ready;
  const me = { ws: null, ready: null };
  sock = me;
  me.ready = (async () => {
    const token = await accessToken();
    if (sock !== me) throw new Error('Disconnected from Home Assistant');
    await new Promise((ok, bad) => {
      const ws = me.ws = new WebSocket(`${get().url.replace(/^http/, 'ws')}/api/websocket`);
      const fail = (e) => { clearTimeout(t); bad(e); if (sock === me) drop(e); };
      const t = setTimeout(() => fail(new Error('Home Assistant didn\'t answer')), 15000);
      ws.onclose = ws.onerror = () => fail(new Error('Lost the connection to Home Assistant'));
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data);
        if (m.type === 'auth_required') ws.send(JSON.stringify({ type: 'auth', access_token: token }));
        else if (m.type === 'auth_ok') { clearTimeout(t); ok(); }
        else if (m.type === 'auth_invalid') { put({ access: null }); fail(needSignIn()); }
        else if (m.type === 'result') {
          const w = waiting.get(m.id);
          if (!w) return;
          waiting.delete(m.id); clearTimeout(w.t);
          m.success ? w.ok(m.result) : w.bad(new Error(m.error?.message || 'Home Assistant couldn\'t do that'));
        }
      };
    });
  })();
  me.ready.catch(() => { if (sock === me) sock = null; });
  return me.ready;
}

async function run(op, id, part) {
  await connect();
  const s = sock;
  if (!s) throw new Error('Lost the connection to Home Assistant');
  const result = await new Promise((ok, bad) => {
    const n = ++seq;
    // A connection that went quiet (the phone slept) is dropped, so the next try starts a new one.
    waiting.set(n, { ok, bad, t: setTimeout(() => drop(new Error('Home Assistant didn\'t answer. Is the office PC on?')), 30000) });
    s.ws.send(JSON.stringify({ id: n, type: 'call_service', domain: 'shell_command', service: 'app_backup', service_data: { op, name: FILE, id, part }, return_response: true }));
  });
  const r = result?.response;
  if (!r || r.returncode !== 0) throw new Error(r?.stderr || r?.stdout || 'Couldn\'t reach the S: drive. Is the office PC on?');
  return (r.stdout || '').trim();
}

const toB64 = (text) => { let s = ''; for (const b of new TextEncoder().encode(text)) s += String.fromCharCode(b); return btoa(s); };
const fromB64 = (b64) => new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));

export const Hub = {
  address: () => get().url || '',
  linked: () => !!get().linked,
  signedIn: () => !!get().refresh,

  /* Goes to Home Assistant's own sign-in page, which sends you back here. */
  signIn(address) {
    const url = cleanAddress(address || get().url);
    const st = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
    localStorage.setItem(RETURN_KEY, JSON.stringify({ st, url }));
    location.href = `${url}/auth/authorize?${new URLSearchParams({ response_type: 'code', client_id: appUrl(), redirect_uri: appUrl(), state: st })}`;
  },
  /* On startup: if this is a return from that page, tidy the address bar and hand back what's needed to finish. */
  takeReturn() {
    const p = new URLSearchParams(location.search);
    if (!p.get('code') || !p.get('state')) return null;
    let want = null;
    try { want = JSON.parse(localStorage.getItem(RETURN_KEY) || 'null'); } catch { /* ignore */ }
    history.replaceState(null, '', location.pathname + location.hash);
    if (!want || want.st !== p.get('state')) return null;
    localStorage.removeItem(RETURN_KEY);
    return { url: want.url, code: p.get('code') };
  },
  async finish({ url, code }) {
    const t = await tokenCall(url, { grant_type: 'authorization_code', code });
    drop(new Error('Signed in again'));
    put({ url, linked: true, refresh: t.refresh_token, access: t.access_token, exp: Date.now() + (t.expires_in || 1800) * 1000 });
  },
  signOut() {
    const h = get();
    if (h.refresh) fetch(`${h.url}/auth/revoke`, { method: 'POST', body: new URLSearchParams({ token: h.refresh }) }).catch(() => {});
    localStorage.setItem(KEY, JSON.stringify({ url: h.url }));
    drop(new Error('Signed out'));
  },

  /* the saved text, or null if nothing is saved yet */
  async load() {
    const size = parseInt(await run('size', 'r1', ''), 10);
    if (!(size >= 0)) return null;
    let b64 = '';
    for (let off = 0; off < size; off += READ) b64 += await run('read', 'r1', String(off));
    return fromB64(b64);
  },
  async save(text) {
    if (!text) throw new Error('Nothing to save');
    const b64 = toB64(text);
    const id = Math.random().toString(36).slice(2, 10).padEnd(8, '0');
    for (let i = 0; i < b64.length; i += PIECE) await run(i ? 'add' : 'begin', id, b64.slice(i, i + PIECE));
    await run('commit', id, '');
  },
};
