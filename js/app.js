// Movie & Show Tracker: app shell, tabs and screens.
// Layout mirrors Luke's Book Tracker: Overview, Library, Discover, Alerts, Me.
import * as store from './store.js';
import * as T from './tmdb.js';
import { checkUpdates, unseenCount, daysUntil } from './updates.js';
import * as sync from './sync.js';
import { Hub } from './hahub.js';
import { HA } from './habridge.js';
import { makeLocalFolder } from './localfolder.js';
import { readZip, parseTrakt, summarize } from './trakt.js';

const APP_VERSION = '0.9.31';
const $id = (id) => document.getElementById(id);
const topEl = $id('top');
const bodyEl = $id('body');
const navEl = $id('nav');

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = (sel, root = bodyEl) => root.querySelector(sel);
const $$ = (sel, root = bodyEl) => [...root.querySelectorAll(sel)];
const YEAR = () => new Date().getFullYear();

function toast(msg, ms = 2600) {
  const el = $id('toast');
  el.textContent = msg; el.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { el.hidden = true; }, ms);
}
function fmtDate(d, withYear = true) {
  if (!d) return 'Date TBA';
  const [y, m, day] = d.split('-').map(Number);
  const opts = { month: 'short', day: 'numeric' };
  if (withYear && y !== YEAR()) opts.year = 'numeric';
  return new Date(y, m - 1, day).toLocaleDateString(undefined, opts);
}
function inDays(d) {
  const n = daysUntil(d);
  if (n === null) return 'date TBA';
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n > 1) return `in ${n} days`;
  if (n === -1) return 'yesterday';
  return `${-n} days ago`;
}
// "9 of 10 episodes out · next one Dec 3, in 15 days" for a season that is still airing.
function releaseLine(out, total, next) {
  if (!total || out >= total) return '';
  const when = next?.air_date ? `${fmtDate(next.air_date)}, ${inDays(next.air_date)}` : 'date TBA';
  if (!out) return `Premieres ${when}`;
  const which = next?.episode_number && next.episode_number === total ? 'finale' : 'next one';
  return `${out} of ${total} episodes out · ${which} ${when}`;
}
const localDay = (dt = new Date()) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;

const STATUS = {
  watchlist: { name: 'Watchlist', color: '#7a8597' },
  watching: { name: 'Watching', color: 'var(--accent)' },
  watched: { name: 'Watched', color: 'var(--blue)' },
};
const PALETTE = ['#1d6b58', '#2f5fb8', '#7b4fc9', '#c07a12', '#a64a4f', '#2a8fa8', '#4a5566', '#6d5a2e'];
const colorFor = (s) => { let h = 0; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return PALETTE[h % PALETTE.length]; };
const typeTxt = (t) => [t.type === 'tv' ? 'TV' : 'Movie', t.year].filter(Boolean).join(' · ');

// Poster in the Book Tracker "cover" style: colored title card underneath, image on top.
// Whether a show is still running, from TMDB's status: ongoing (green), canceled (red), ended (purple).
const RUN = {
  ongoing: { name: 'Ongoing', tip: 'Still making new episodes' },
  canceled: { name: 'Canceled', tip: 'Canceled before the story finished' },
  ended: { name: 'Ended', tip: 'The story is finished' },
};
function runState(status) {
  const s = String(status || '').toLowerCase();
  if (!s) return null;
  if (s.includes('cancel')) return 'canceled';
  if (s === 'ended') return 'ended';
  return 'ongoing'; // Returning Series, In Production, Planned, Pilot
}
// Status for shows not in the library (Discover, search), looked up once and kept for a week.
const RUN_CACHE_KEY = 'wt.runStatus';
const runCache = (() => { try { return JSON.parse(localStorage.getItem(RUN_CACHE_KEY) || '{}'); } catch { return {}; } })();
const cachedRun = (id) => { const c = runCache[id]; return c && Date.now() - c.t < 7 * 864e5 ? c.s : undefined; };
const runOf = (t) => (t.type === 'tv' && t.id ? runState(t.runStatus || store.getShowInfo(t.id)?.status || cachedRun(t.id)) : null);
// Find show cards on screen without a status yet, look them up a few at a time, and color them in place.
const runQueue = new Set();
let runBusy = false;
function fillRunStatus(root = bodyEl) {
  if (!store.getSettings().tmdbKey) return;
  root.querySelectorAll('[data-tv]:not([data-run])').forEach((el) => runQueue.add(el.dataset.tv));
  if (runBusy) return;
  runBusy = true;
  (async () => {
    let saved = 0;
    const work = async () => {
      for (const id of runQueue) {
        runQueue.delete(id);
        let status = store.getShowInfo(id)?.status || cachedRun(id);
        if (status === undefined) {
          try { status = (await T.tvLite(Number(id))).status || ''; runCache[id] = { s: status, t: Date.now() }; saved++; } catch { continue; }
        }
        const r = runState(status);
        document.querySelectorAll(`[data-tv="${id}"]:not([data-run])`).forEach((card) => {
          card.dataset.run = r || 'none';
          if (!r) return;
          card.querySelector('.cover')?.classList.add(`ring-${r}`);
          card.querySelector('.why, .author')?.insertAdjacentHTML('beforeend', `<span class="run run-${r}" title="${RUN[r].tip}">${RUN[r].name}</span>`);
        });
      }
    };
    await Promise.all(Array.from({ length: 4 }, work));
    if (saved) { try { localStorage.setItem(RUN_CACHE_KEY, JSON.stringify(runCache)); } catch { /* ignore */ } }
    runBusy = false;
    if (runQueue.size) fillRunStatus();
  })();
}
const runTag = (t) => { const r = runOf(t); return r ? `<span class="run run-${r}" title="${RUN[r].tip}">${RUN[r].name}</span>` : ''; };

function cover(t, style = '', size = 'w342') {
  const src = T.img(t.poster, size);
  const run = runOf(t);
  const lib = t.key ? t : store.getItem(t.type, t.id);
  const check = lib?.status === 'watched'
    ? '<span class="check" aria-label="Watched"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8.4l2.6 2.6L12 5.4" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></span>' : '';
  return `<div class="cover${run ? ` ring-${run}` : ''}" style="background:${colorFor(t.title)};${style}"><b>${esc(t.title)}</b><i>${esc(typeTxt(t))}</i>${src ? `<img src="${esc(src)}" alt="" loading="lazy">` : ''}${check}</div>`;
}
const stars = (r) => `<span class="stars-row" aria-label="${r} of 5 stars">${[1, 2, 3, 4, 5].map((i) => `<span class="star ${r >= i ? 'on' : ''}">★</span>`).join('')}</span>`;
const statusTag = (s) => `<span class="status"><span class="dot" style="background:${STATUS[s].color}"></span>${STATUS[s].name}</span>`;

// Episode progress for a show in the library.
// seen/aired count the whole series; season is the one you're on now.
const realEps = (it) => (it?.eps || []).filter((c) => !c.startsWith('0x'));
// Seasons of a show that are out (at least one episode aired). Falls back to listed seasons.
function seasonCount(id) {
  const info = store.getShowInfo(id);
  if (!info) return 0;
  const all = Object.values(info.seasons);
  return all.filter((x) => x.aired).length || all.filter((x) => x.count).length;
}
const seasonsTxt = (n) => `${n} Season${n === 1 ? '' : 's'}`;
function showProgress(it) {
  if (!it || it.type !== 'tv') return null;
  const info = store.getShowInfo(it.id);
  const eps = realEps(it);
  const allDone = it.status === 'watched' && !eps.length; // marked Watched without episode detail
  const aired = info?.aired || it.progress?.aired || 0;
  let seen = allDone ? aired : eps.length || (it.progress?.seen ?? 0);
  if (aired) seen = Math.min(seen, aired);
  let season = null;
  if (info) {
    const nums = Object.keys(info.seasons).map(Number).filter((n) => info.seasons[n].aired).sort((a, b) => a - b);
    const per = (n) => (allDone ? info.seasons[n].aired : Math.min(eps.filter((c) => c.startsWith(`${n}x`)).length, info.seasons[n].aired));
    const n = nums.find((x) => per(x) < info.seasons[x].aired) ?? nums[nums.length - 1];
    if (n) season = { n, seen: per(n), aired: info.seasons[n].aired };
  }
  if (!aired) return season ? { seen, aired, left: 0, season, mins: 0 } : null;
  const left = Math.max(0, aired - seen);
  return { seen, aired, left, season, mins: left * (info?.runtime || 0) };
}
// Watch time as "2h 30m", "45m" or "3d 4h" for long stretches.
function fmtTime(mins) {
  mins = Math.round(mins);
  if (!mins) return '';
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60), m = mins % 60;
  if (h >= 48) { const d = Math.floor(h / 24), hh = h % 24; return `${d}d${hh ? ` ${hh}h` : ''}`; }
  return `${h}h${m ? ` ${m}m` : ''}`;
}
const bar = (a, b) => `<span class="prog" role="progressbar" aria-valuemin="0" aria-valuemax="${b}" aria-valuenow="${a}"><span style="width:${b ? Math.round((a / b) * 100) : 0}%"></span></span>`;
function progressHtml(it) {
  const p = showProgress(it);
  if (!p || !p.aired) return '';
  return `<div class="progress">${p.season ? `<div class="prog-line"><span>Season ${p.season.n}${seasonCount(it.id) >= p.season.n ? ` of ${seasonCount(it.id)}` : ''}</span><span>${p.season.seen} of ${p.season.aired}</span></div>${bar(p.season.seen, p.season.aired)}` : bar(p.seen, p.aired)}
    <div class="prog-sub"><span>${p.seen} of ${p.aired} watched · ${p.left ? `${p.left} left` : 'all caught up'}</span>${p.left && p.mins ? `<span class="time-left">${fmtTime(p.mins)} left</span>` : ''}</div></div>`;
}
const CHECK_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 8.4l2.6 2.6L12 5.4" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// Updates feed entries for one title (used for the little indicator pills).
function entriesFor(type, id) {
  return store.getUpdatesCache().entries.filter((e) => e.itemType === type && e.id === id);
}
function indicators(type, id) {
  const out = [];
  for (const e of entriesFor(type, id).slice(0, 2)) {
    if (e.upcoming) out.push(`<span class="ind soon">${esc(e.what)}${e.date ? ` ${inDays(e.date)}` : ''}</span>`);
    else out.push(`<span class="ind new">${esc(e.what)}</span>`);
  }
  return out.length ? `<div class="ind-row">${out.join('')}</div>` : '';
}

function errorBox(e) {
  if (e instanceof T.MissingKeyError) return '<div class="empty-note">This app needs a TMDB key. Add one under Me.</div>';
  const msg = navigator.onLine ? e.message : "You're offline. Titles you've opened before still work.";
  return `<div class="empty-note">${esc(msg)} <button class="text-btn" data-a="retry">Try again</button></div>`;
}

// Cache of titles seen on screen, so quick-add buttons know the title and poster.
const seen = new Map();
const remember = (t) => { seen.set(`${t.type}:${t.id}`, t); return t; };

// ---------- shell ----------
const ICONS = {
  home: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 11l8-6.5 8 6.5V20h-5.5v-5.5h-5V20H4z"/></svg>',
  library: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3.5" y="5.5" width="17" height="12" rx="2"/><path d="M8 20.5h8M10.5 9.5v5l4-2.5z"/></svg>',
  search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
  lists: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="4" y="4" width="16" height="16" rx="2.5"/><path d="M8 9h8M8 12.5h8M8 16h5"/></svg>',
  services: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M8 3.5l4 2.5 4-2.5M10.5 10v4l3.5-2z"/></svg>',
  alerts: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M6 16V11a6 6 0 0112 0v5l1.5 2h-15zM10 20.5a2 2 0 004 0"/></svg>',
  more: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="8" r="3.5"/><path d="M5 20a7 7 0 0114 0"/></svg>',
};
const TABS = [
  { id: 'home', label: 'Overview', icon: ICONS.home },
  { id: 'lists', label: 'Lists', icon: ICONS.lists },
  { id: 'services', label: 'Services', icon: ICONS.services },
  { id: 'discover', label: 'Discover', icon: ICONS.search },
  { id: 'alerts', label: 'Alerts', icon: ICONS.alerts },
  { id: 'me', label: 'Me', icon: ICONS.more },
];
const SCREENS = { home: renderHome, continue: renderContinue, library: renderLibrary, discover: renderDiscover, alerts: renderAlerts, me: renderMe, about: renderAbout, title: renderTitle, season: renderSeason, browse: renderBrowse, mylists: renderMyLists, lists: renderLists, list: renderLibrary, services: renderServices, service: renderLibrary, pickservices: renderPickServices, top: renderTop };
const ALIASES = { updates: 'alerts', settings: 'me', search: 'discover', calendar: 'alerts' };
const TAB_OF = { continue: 'home', about: 'me', title: null, season: null, browse: 'discover', mylists: 'lists', list: 'lists', library: 'lists', service: 'services', pickservices: 'me', top: 'discover' };
let current = { name: 'home', args: [], query: new URLSearchParams() };
let activeTab = 'home';

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '') || 'home';
  const [path, qs] = raw.split('?');
  const parts = path.split('/').filter(Boolean);
  let name = parts[0];
  if (ALIASES[name]) name = ALIASES[name];
  if (!SCREENS[name]) name = 'home';
  return { name, args: parts.slice(1), query: new URLSearchParams(qs || '') };
}

function renderNav() {
  const n = unseenCount();
  navEl.innerHTML = TABS.map((t) => `<a href="#/${t.id}" aria-current="${activeTab === t.id}">${t.icon}${t.label}${t.id === 'alerts' && n ? `<span class="badge">${n > 99 ? '99+' : n}</span>` : ''}</a>`).join('');
  if ('setAppBadge' in navigator) (n ? navigator.setAppBadge(n) : navigator.clearAppBadge()).catch(() => {});
}

// ---------- Coming back to the same spot ----------
// Each history entry gets a key. Leaving a screen saves its scroll position (and the sideways rows) under that
// key, so pressing Back puts you exactly where you were, even in lists that load as you scroll.
const scrollOf = {};
let lastHash = null;
let curKey = null;
const SPOT_KEY = 'wt.spots';
const spots = (() => { try { return JSON.parse(sessionStorage.getItem(SPOT_KEY) || '{}'); } catch { return {}; } })();
const SIDEWAYS = '.shelf-scroll, .genre-chips, .svc-pick, .shelf-tabs, .cast';
function saveSpot() {
  if (!curKey) return;
  spots[curKey] = { y: bodyEl.scrollTop, x: [...bodyEl.querySelectorAll(SIDEWAYS)].map((el) => el.scrollLeft), at: Date.now() };
  const keys = Object.keys(spots);
  if (keys.length > 60) keys.sort((a, b) => spots[a].at - spots[b].at).slice(0, keys.length - 60).forEach((k) => delete spots[k]);
  try { sessionStorage.setItem(SPOT_KEY, JSON.stringify(spots)); } catch { /* ignore */ }
}
// While a screen is still loading its rows, keep putting the scroll back until it fits (or you start scrolling).
let restoring = null;
const restoreTargetY = () => restoring?.y || 0;
function stopRestore() { if (!restoring) return; restoring.mo.disconnect(); clearTimeout(restoring.timer); clearTimeout(restoring.quiet); restoring = null; }
function restoreSpot(spot) {
  stopRestore();
  const xDone = [];
  const apply = () => {
    if (!restoring) return;
    if (Math.abs(bodyEl.scrollTop - spot.y) > 2) bodyEl.scrollTop = spot.y;
    const els = bodyEl.querySelectorAll(SIDEWAYS);
    (spot.x || []).forEach((x, i) => {
      const el = els[i];
      if (!x || xDone[i] || !el) return;
      el.scrollLeft = x;
      if (Math.abs(el.scrollLeft - x) < 2) xDone[i] = true;
    });
    // Rows above can still change size as they load, so hold the spot until the screen settles.
    clearTimeout(restoring.quiet);
    restoring.quiet = setTimeout(stopRestore, 1200);
  };
  const mo = new MutationObserver(() => requestAnimationFrame(apply));
  restoring = { y: spot.y, mo, timer: setTimeout(stopRestore, 8000) };
  mo.observe(bodyEl, { childList: true, subtree: true });
  apply();
}
for (const ev of ['touchstart', 'wheel', 'pointerdown', 'keydown']) bodyEl.addEventListener(ev, stopRestore, { passive: true });

async function route() {
  if (lastHash !== null) { scrollOf[lastHash] = bodyEl.scrollTop; saveSpot(); }
  stopRestore();
  lastHash = location.hash;
  // A history entry we've been on before means you came back to it (Back or Forward).
  const back = history.state?.wtKey && spots[history.state.wtKey];
  if (!history.state?.wtKey) history.replaceState({ ...(history.state || {}), wtKey: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}` }, '');
  curKey = history.state.wtKey;
  current = parseHash();
  if (current.name in TAB_OF) { if (TAB_OF[current.name]) activeTab = TAB_OF[current.name]; } else activeTab = current.name;
  renderNav();
  await draw();
  if (back) restoreSpot(back);
  else bodyEl.scrollTop = ['title', 'season', 'browse'].includes(current.name) ? 0 : (scrollOf[location.hash] || 0);
}
// Save the spot when the app is closed or reloaded too.
window.addEventListener('pagehide', saveSpot);
let drawSeq = 0;
async function draw() {
  const my = ++drawSeq;
  try {
    const out = (await SCREENS[current.name](current)) || {};
    if (my !== drawSeq) return;
    topEl.innerHTML = out.top || '';
    bodyEl.innerHTML = out.body || '';
    out.after?.();
  } catch (e) {
    console.error(e);
    if (my !== drawSeq) return;
    topEl.innerHTML = '<button class="icon-btn" data-a="back">‹ Back</button><h2>Something went wrong</h2>';
    bodyEl.innerHTML = errorBox(e);
  }
}
// Redraw in place (after a change) without losing the scroll position.
async function redraw() {
  const spot = { y: bodyEl.scrollTop, x: [...bodyEl.querySelectorAll(SIDEWAYS)].map((el) => el.scrollLeft) };
  renderNav();
  await draw();
  restoreSpot(spot);
}
window.addEventListener('hashchange', route);

// ---------- actions ----------
const actions = {
  retry: () => redraw(),
  back: () => { if (history.length > 1) history.back(); else location.hash = '#/home'; },
  // Top-right button: sync (if connected), then check for new seasons and releases.
  refresh: async (el) => {
    el.disabled = true;
    let synced = false;
    if (sync.isSignedIn()) {
      el.textContent = 'Syncing…';
      try { await sync.syncNow({ interactive: true }); synced = true; } catch (e) { toast(`Sync failed: ${e.message}`, 4000); }
    }
    el.textContent = 'Checking…';
    try { await checkUpdates({ force: true }); toast(synced ? 'Synced and up to date.' : 'Everything is up to date.'); } catch (e) { toast(e.message, 4000); }
    redraw();
  },
  'quick-add': (el) => {
    const t = seen.get(`${el.dataset.type}:${el.dataset.id}`);
    if (!t) return;
    if (store.getItem(t.type, t.id)) { location.hash = `#/title/${t.type}/${t.id}`; return; }
    store.upsertItem(t, { status: 'watchlist' });
    el.classList.add('done'); el.textContent = '✓ Watchlist';
    toast(`Added ${t.title} to your Watchlist`);
  },
  'mark-read': () => { store.markUpdatesSeen(store.getUpdatesCache().entries.map((e) => e.key)); redraw(); },
  theme: (el) => { applyTheme(el.dataset.v); redraw(); },
};
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-a]');
  if (!el || !actions[el.dataset.a]) return;
  e.preventDefault();
  try { actions[el.dataset.a](el, e); } catch (err) { console.error(err); toast('Something went wrong: ' + err.message); }
});

// Enter or Space on a card that acts as a button (the Watching card).
document.addEventListener('keydown', (e) => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('[role="button"][data-a]')) { e.preventDefault(); e.target.click(); }
});

function applyTheme(t) {
  const root = document.documentElement;
  if (t === 'light' || t === 'dark') { root.dataset.theme = t; try { localStorage.setItem('wt.theme', t); } catch { /* ignore */ } }
  else { delete root.dataset.theme; try { localStorage.removeItem('wt.theme'); } catch { /* ignore */ } }
  const dark = t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => { m.setAttribute('content', dark ? '#12171d' : '#1d6b58'); m.removeAttribute('media'); });
}
const currentTheme = () => { try { return localStorage.getItem('wt.theme') || 'auto'; } catch { return 'auto'; } };

// ---------- Overview ----------
function countdown(d) {
  return `<div class="cd">${d === null ? '<span>TBA</span>' : d <= 0 ? '<b>Today</b>' : `<b>${d}</b><span>${d === 1 ? 'day' : 'days'}</span>`}</div>`;
}
// Overview selector: 'all' shows every row; 'tv' or 'movie' keeps only the rows for that kind.
// Overview shows either shows or movies, picked by the toggle at the top (remembered; shows by default).
let homeType = (() => { try { return localStorage.getItem('wt.homeType') === 'movie' ? 'movie' : 'tv'; } catch { return 'tv'; } })();
Object.assign(actions, {
  'home-type': (el) => { homeType = el.dataset.v; try { localStorage.setItem('wt.homeType', homeType); } catch { /* ignore */ } redraw(); },
});

// ---------- Continue Watching ----------
// Each show you're on, with the next released episode you haven't seen in the season you're on.
// A show leaves the list when that season is done (or you're caught up), and comes back when a new
// episode of it comes out. A new season that premiered in the past month shows too, as a Premiere.
// Episode names, dates and run times come from TMDB's season lists, kept on this device for 6 hours.
const CW_KEY = 'wt.cwSeasons';
const CW_MS = 6 * 3600e3;
const cwCache = (() => { try { return JSON.parse(localStorage.getItem(CW_KEY) || '{}'); } catch { return {}; } })();
const cwSave = () => {
  const old = Date.now() - 14 * 864e5;
  for (const [k, v] of Object.entries(cwCache)) if (v.t < old) delete cwCache[k];
  try { localStorage.setItem(CW_KEY, JSON.stringify(cwCache)); } catch { /* ignore */ }
};
const cwSeason = (id, n) => cwCache[`${id}x${n}`] || null;
const cwWant = new Set(); // season lists to fetch: "id x n"
const cwTried = new Set(); // fetched (or tried) since the app opened, so being offline can't loop
const NEW_EP_DAYS = 7, PREMIERE_DAYS = 30;

function cwEntry(it) {
  if (it.type !== 'tv') return null;
  const info = store.getShowInfo(it.id);
  if (!info) return null;
  const eps = realEps(it);
  const allDone = it.status === 'watched' && !eps.length; // marked Watched without episode detail
  const set = new Set(eps);
  const nums = Object.keys(info.seasons).map(Number).filter((n) => n > 0 && info.seasons[n].count).sort((a, b) => a - b);
  if (!nums.length) return null;
  const seen = nums.filter((n) => eps.some((c) => c.startsWith(`${n}x`)));
  const today = isoDay();
  // Released episodes of a season, from the season list if we have it, else from the cached counts.
  const released = (n) => {
    const sd = cwSeason(it.id, n);
    if (!sd || Date.now() - sd.t > CW_MS) cwWant.add(`${it.id}x${n}`);
    if (sd) return sd.eps.filter((e) => e.d && e.d <= today);
    return Array.from({ length: info.seasons[n]?.aired || 0 }, (_, k) => ({ e: k + 1 }));
  };
  const build = (n, kind) => {
    const out = released(n);
    const left = out.filter((e) => !set.has(`${n}x${e.e}`));
    if (!left.length) return null;
    const next = left[0];
    const days = next.d ? daysUntil(next.d) : null;
    const fresh = (lim) => days !== null && days <= 0 && days >= -lim;
    const pill = next.e === 1 && fresh(PREMIERE_DAYS) ? 'Premiere' : fresh(NEW_EP_DAYS) ? 'New' : '';
    const rt = (e) => e.r || info.runtime || 0;
    return {
      it, n, next, code: `${n}x${next.e}`, pill, left: left.length, done: out.length - left.length, out: out.length,
      mins: left.reduce((m, e) => m + rt(e), 0), rt: rt(next), still: next.s || '', bd: info.bd || '',
      name: next.name || '', allDone,
    };
  };
  // Where you are: the last season you've watched any of (on Watching with nothing checked yet: the first).
  if (!allDone && (seen.length || (it.status === 'watching' && !it.progress?.seen))) {
    const cur = seen.length ? seen[seen.length - 1] : nums[0];
    const here = build(cur, 'next');
    if (here) return here;
  }
  // A new season that is airing now (or ended in the past month), for a show you've started, until you finish it.
  const last = info.last;
  if (!last?.s || !last.date) return null;
  const airing = (info.seasons[last.s]?.count || 0) > (info.seasons[last.s]?.aired || 0) || info.next;
  if (!airing && daysUntil(last.date) < -PREMIERE_DAYS) return null;
  // Only for shows you've started: a Watchlist show you haven't watched any of stays off.
  if (!seen.length && !allDone) return null;
  if (seen.length && last.s <= seen[seen.length - 1]) return null;
  return build(last.s, 'new-season');
}
// Shows to continue, most recently checked or changed first.
function continueList() {
  return store.listItems().filter((it) => it.type === 'tv').map(cwEntry).filter(Boolean);
}
const epLabel = (c) => `S${c.n} · E${c.next.e}${c.name ? ` - ${c.name}` : ''}`;
const cwPill = (c) => (c.pill ? `<span class="cw-new${c.pill === 'Premiere' ? ' prem' : ''}"><i></i>${c.pill}</span>` : '');
const cwBar = (c) => `<span class="cw-bar"><span class="fill" style="width:${c.out ? Math.round((c.done / c.out) * 100) : 0}%"></span>
  <span class="l">${esc(fmtTime(c.rt) || `E${c.next.e}`)}</span><span class="r">${c.left} left${c.mins ? ` · ${esc(fmtTime(c.mins))}` : ''}</span></span>`;
const cwCheck = (c) => `<button class="cw-check" data-a="cw-check" data-id="${c.it.id}" data-v="${c.code}" aria-label="Mark ${esc(c.it.title)} ${esc(epLabel(c))} watched"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 12.5l5 5L19.5 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>`;
// Overview card: wide picture with the progress pill on it, title and episode under it.
function cwCard(c) {
  const pic = T.img(c.bd, 'w780') || T.img(c.still, 'w780') || T.img(c.it.poster, 'w500');
  return `<div class="cw-card"><a class="cw-pic" href="#/title/tv/${c.it.id}" style="background:${colorFor(c.it.title)}">${pic ? `<img src="${esc(pic)}" alt="" loading="lazy">` : `<b>${esc(c.it.title)}</b>`}${cwPill(c)}${cwBar(c)}</a>
    <div class="cw-foot"><a href="#/title/tv/${c.it.id}" class="cw-txt"><span class="t">${esc(c.it.title)}</span><span class="why">${esc(epLabel(c))}</span></a>${cwCheck(c)}</div></div>`;
}
// Full list row: poster, title, episode, progress pill and the check.
function cwRow(c) {
  const bg = T.img(c.bd || c.still, 'w780');
  return `<div class="cw-row-item">${bg ? `<img class="cw-bg" src="${esc(bg)}" alt="" loading="lazy">` : ''}<a class="cw-poster" href="#/title/tv/${c.it.id}">${cover(c.it, '', 'w154')}</a>
    <div class="cw-mid"><a href="#/season/${c.it.id}/${c.n}" class="cw-txt"><span class="t">${esc(c.it.title)}</span><span class="why">${esc(epLabel(c))}</span></a>${cwPill(c)}${cwBar(c)}</div>${cwCheck(c)}</div>`;
}
// Look up season lists (and the show's wide picture) for the shows on the list, then redraw once.
let cwBusy = false;
async function fillContinue() {
  if (cwBusy || !store.getSettings().tmdbKey) return;
  const todo = [...cwWant].filter((k) => !cwTried.has(k));
  const noInfo = store.listItems().filter((it) => it.type === 'tv' && !store.getShowInfo(it.id)).map((it) => it.id);
  const shows = [...continueList().map((c) => c.it.id), ...noInfo].filter((id) => store.getShowInfo(id)?.bd === undefined && !cwTried.has(`bd${id}`));
  cwWant.clear();
  if (!todo.length && !shows.length) return;
  cwBusy = true;
  const jobs = [
    ...todo.map((k) => async () => {
      cwTried.add(k);
      const [id, n] = k.split('x').map(Number);
      const s = await T.tmdb(`/tv/${id}/season/${n}`);
      cwCache[k] = { t: Date.now(), eps: (s.episodes || []).map((e) => ({ e: e.episode_number, name: e.name || '', d: e.air_date || '', r: e.runtime || 0, s: e.still_path || '' })) };
    }),
    ...shows.map((id) => async () => { cwTried.add(`bd${id}`); store.saveShowInfo(await T.tvLite(id)); }),
  ];
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => { while (i < jobs.length) { try { await jobs[i++](); } catch { /* try again next time */ } } }));
  cwSave();
  cwBusy = false;
  if (['home', 'continue'].includes(current.name)) {
    continueList(); // may ask for more seasons (a premiere)
    await redraw();
    if (cwWant.size) fillContinue();
  }
}
Object.assign(actions, {
  'cw-check': (el) => {
    const id = Number(el.dataset.id); const code = el.dataset.v;
    const it = store.getItem('tv', id);
    if (!it) return;
    const c = cwEntry(it);
    const label = c && c.code === code ? epLabel(c) : `S${code.split('x')[0]} · E${code.split('x')[1]}`;
    const info = store.getShowInfo(id);
    const codes = [code];
    // Marked Watched without episode detail: earlier seasons count as watched.
    if (c?.allDone && info) for (const [sn, si] of Object.entries(info.seasons)) if (Number(sn) > 0 && Number(sn) < c.n) for (let k = 1; k <= si.aired; k++) codes.push(`${sn}x${k}`);
    store.setEpisodes(it, codes, true, info?.aired);
    toast(`Marked ${it.title} ${label} as watched now!`);
    // The show moves to the front of the list (it was just changed).
    redraw().then(() => { const row = $('.cw-scroll'); if (row) row.scrollLeft = 0; });
  },
});
function renderContinue() {
  const top = '<button class="icon-btn" data-a="back">‹ Back</button><h2>Continue Watching</h2>';
  const list = continueList();
  const body = list.length ? `<div class="cw-list">${list.map(cwRow).join('')}</div>`
    : '<p class="author">You\'re all caught up. Shows you\'re watching show up here when there\'s a new episode to watch.</p>';
  return { top, body, after: () => fillContinue() };
}

function renderHome() {
  const y = YEAR();
  const all = store.listItems();
  const hasKey = !!store.getSettings().tmdbKey;
  // Show rows first, then the same rows for movies only.
  const homeRows = ['trending-tv', 'for-you', 'popular-tv', 'new-tv', 'trending-movie', 'for-you-movie', 'popular-movie', 'new-movie'];
  if (!genreCat) loadGenres().catch(() => {});
  // The Shows / Movies toggle at the top: every row below is for that type only, in the same order.
  const isTv = homeType === 'tv';
  const want = (t) => homeType === t;
  // It sits top right where Refresh used to be (pull down to refresh instead, Luke's request).
  const picker = `<div class="seg home-type" role="group" aria-label="Show">${[['tv', 'Shows'], ['movie', 'Movies']].map(([k, l]) => `<button data-a="home-type" data-v="${k}" aria-pressed="${homeType === k}">${l}</button>`).join('')}</div>`;
  const top = `<h2>Movie &amp; Show Tracker</h2>${picker}`;
  const rowsHtml = hasKey ? homeRows.filter((k) => want(rowSpec(k).type)).map((k) => `<section data-home-row="${k}"><div class="section-h"><span>${esc(rowSpec(k).title)}</span><a href="#/browse/${k}">See all ›</a></div><div class="shelf-scroll">${skeletonRow()}</div></section>`).join('') : '';
  const loadRows = () => {
    const io = new IntersectionObserver((ents) => {
      for (const en of ents) {
        if (!en.isIntersecting) continue;
        io.unobserve(en.target);
        const sc = en.target.querySelector('.shelf-scroll');
        const k = en.target.dataset.homeRow;
        const t0 = rowSpec(k)?.type || 'tv';
        loadRow(k, 1, t0).then(({ items }) => {
          const list = notInLibrary(items).filter((t) => t.type === t0).slice(0, 20);
          sc.innerHTML = list.length ? list.map(sugCard).join('') : '<p class="author">Nothing new here right now.</p>';
          fillRunStatus(sc);
        }).catch((e) => { sc.outerHTML = errorBox(e); });
      }
    }, { root: bodyEl, rootMargin: '400px 0px' });
    $$('[data-home-row]').forEach((el) => io.observe(el));
  };

  if (!all.length) {
    return { top, body: `<div class="empty-state"><h3>Welcome${store.getSettings().name ? `, ${esc(store.getSettings().name)}` : ''}</h3>
      <p>Your library is empty. Find movies and shows to add to your Watchlist, and they'll show up here with countdowns to new seasons and releases.</p>
      <a class="primary" href="#/discover">Find something to watch</a></div>${rowsHtml}`, after: loadRows };
  }
  const mine = all.filter((i) => want(i.type));
  const watching = store.listItems('watching').filter((i) => want(i.type));
  const watchlist = store.listItems('watchlist').filter((i) => want(i.type));
  const watchedYear = store.listItems('watched').filter((i) => want(i.type)).filter((i) => new Date(i.watchedAt || i.updatedAt).getFullYear() === y);
  const upcoming = store.getUpdatesCache().entries.filter((e) => e.upcoming);

  let body = '';
  // Continue Watching (shows only): the next episode of each show you're on, in wide cards you swipe through by hand.
  if (isTv) {
    const cw = continueList();
    body += `<div class="section-h"><span>Continue Watching</span><a href="#/continue">See all ›</a></div>`;
    body += cw.length ? `<div class="shelf-scroll cw-scroll">${cw.map(cwCard).join('')}</div>`
      : '<p class="author">You\'re all caught up. Open a show and check off an episode to see it here.</p>';
  }

  // Coming up, split into movies only and shows only (the mixed row was removed at Luke's request).
  const comingCard = (e) => `<a class="sug rel" href="#/title/${e.itemType}/${e.id}">${cover({ title: e.title, poster: e.poster, type: e.itemType, id: e.id })}<span class="ago">${esc(untilTxt(daysUntil(e.date)))}</span>
      <span class="t">${esc(e.title)}</span><span class="why">${esc(e.what)}</span><span class="why">${esc(fmtDate(e.date))}</span></a>`;
  for (const [t, label] of [['movie', 'Movies coming up'], ['tv', 'Shows coming up']]) {
    const part = upcoming.filter((e) => e.itemType === t);
    if (part.length && want(t)) body += `<div class="section-h">${label} <a href="#/alerts">Alerts ›</a></div><div class="auto-scroll" id="coming-${t}"><div class="track">${part.map(comingCard).join('')}</div></div>`;
  }

  const tw = timeWatched(mine);
  const leftMins = watching.reduce((n, it) => n + (showProgress(it)?.mins || 0), 0);
  body += `<div class="section-h">${y} so far</div><div class="sum">
    <div><b>${watchedYear.length}</b><span>Watched in ${y}</span></div>
    ${isTv ? `<div><b>${watching.length}</b><span>Watching now</span></div>` : ''}
    <div><b>${watchlist.length}</b><span>On your Watchlist</span></div>
    <div${isTv ? '' : ' class="wide"'}><b id="time-watched">${fmtTime(tw.mins) || '–'}</b><span>Total time watched${tw.pending ? ' (adding up…)' : ''}</span></div>
    ${isTv ? `<div class="wide"><b>${fmtTime(leftMins) || '–'}</b><span>Left to watch on the shows you're watching</span></div>` : ''}</div>`;

  for (const [t, label] of [['movie', 'Newly released movies'], ['tv', 'Newly released shows']]) {
    if (want(t)) body += `<section id="new-rel-${t}"><div class="section-h"><span>${label}</span><a href="#/browse/new-releases?type=${t}">See all ›</a></div><div class="auto-scroll" id="new-auto-${t}"><div class="track">${skeletonRow()}</div></div></section>`;
  }
  const fillNew = () => {
    const secs = [['movie', $('#new-rel-movie')], ['tv', $('#new-rel-tv')]].filter(([, sec]) => sec);
    if (!secs.length) return;
    newReleases().then((all) => {
      for (const [t, sec] of secs) {
        if (!sec.isConnected) continue;
        const list = all.filter((x) => x.type === t);
        if (!list.length) { sec.remove(); continue; }
        // The whole past month, newest first, slowly scrolling like Coming up.
        sec.querySelector('.track').innerHTML = list.map(releaseCard).join('');
        autoScroll(sec.querySelector('.auto-scroll'));
      }
    }).catch(() => { secs.forEach(([, sec]) => sec.remove()); });
  };

  const upNextCard = (it) => `<a class="sug" href="#/title/${it.type}/${it.id}">${cover(it, '', 'w342')}<span class="t">${esc(it.title)}</span><span class="why">${esc(typeTxt(it))}${runTag(it)}</span>${genreLine(it)}</a>`;
  if (watchlist.length) {
    // Your Watchlist (already narrowed to the toggle's type).
    for (const [t, label] of [['movie', 'Movies up next'], ['tv', 'Shows up next']]) {
      const part = watchlist.filter((it) => it.type === t);
      if (part.length && want(t)) body += `<div class="section-h">${label} <a href="#/library">Library ›</a></div><div class="shelf-scroll">${part.map(upNextCard).join('')}</div>`;
    }
  }
  body += rowsHtml;
  return { top, body, after: () => { autoScroll($('#coming-movie')); autoScroll($('#coming-tv')); fillContinue(); fillNew(); loadRows(); if (tw.pending) fetchMovieInfo(); } };
}

const NEW_DAYS = 30;
const recent = (d) => { const n = daysUntil(d); return n !== null && n <= 0 && n >= -NEW_DAYS; };
// Everything released in the past month: the most popular new movies and new shows on TMDB,
// newest first. Titles already in your library are left out (Coming up covers those). Kept for 30 minutes.
let newRelCache = null;
async function newReleases() {
  if (newRelCache && Date.now() - newRelCache.t < 30 * 60e3) return noAnim(notInLibrary(newRelCache.list));
  const region = store.getSettings().region;
  const pages = [1, 2, 3];
  const [movies, shows] = await Promise.all([
    Promise.all(pages.map((page) => T.tmdb('/discover/movie', { 'primary_release_date.gte': isoDay(-NEW_DAYS), 'primary_release_date.lte': isoDay(), sort_by: 'popularity.desc', page }))),
    Promise.all(pages.map((page) => T.tmdb('/discover/tv', { 'first_air_date.gte': isoDay(-NEW_DAYS), 'first_air_date.lte': isoDay(), sort_by: 'popularity.desc', watch_region: region, page }))),
  ]);
  const found = [
    ...movies.flatMap((d) => (d.results || []).map((r) => ({ ...T.norm(r, 'movie'), what: 'New movie' }))),
    ...shows.flatMap((d) => (d.results || []).map((r) => ({ ...T.norm(r, 'tv'), what: 'New show' }))),
  ].filter((t) => t.poster && t.date && recent(t.date));
  const byKey = new Map();
  for (const t of found) { const k = `${t.type}:${t.id}`; if (!byKey.has(k)) byKey.set(k, t); }
  const list = [...byKey.values()].sort((a, b) => b.date.localeCompare(a.date));
  list.forEach(remember);
  newRelCache = { t: Date.now(), list };
  return noAnim(notInLibrary(list));
}
// A poster card like the other rows, with how long ago it came out on the cover.
function releaseCard(e) {
  return `<a class="sug rel" href="#/title/${e.type}/${e.id}">${cover(e)}<span class="ago">${esc(agoTxt(daysUntil(e.date)))}</span>
    <span class="t">${esc(e.title)}</span><span class="why">${esc(e.what)} · ${esc(fmtDate(e.date))}</span>${genreLine(e)}</a>`;
}
// "In 5 days" badge for the Coming up cards.
function untilTxt(d) {
  if (d === null) return 'Date TBA';
  if (d <= 0) return 'Today';
  if (d === 1) return 'Tomorrow';
  return `In ${d} days`;
}
function agoTxt(d) {
  const n = -d;
  if (n === 0) return 'Today';
  if (n === 1) return 'Yesterday';
  return `${n} days ago`;
}

// Run time and genres for movies in the library, kept on this device: { id: { r: minutes, g: [genre ids] } }.
const MOVIE_INFO_KEY = 'wt.movieInfo';
const movieInfo = () => { try { return JSON.parse(localStorage.getItem(MOVIE_INFO_KEY) || '{}'); } catch { return {}; } };
// Total time watched: episodes watched times each show's episode length, plus watched movies' run times.
function timeWatched(all) {
  const mi = movieInfo();
  let mins = 0, pending = false;
  for (const it of all) {
    if (it.type === 'tv') { const p = showProgress(it); const info = store.getShowInfo(it.id); if (p && info?.runtime) mins += p.seen * info.runtime; }
    else if (it.status === 'watched') { if (!mi[it.id]) pending = true; else mins += mi[it.id].r || 0; }
  }
  return { mins, pending: pending && !!store.getSettings().tmdbKey };
}
let fetchingMovies = false;
async function fetchMovieInfo() {
  if (fetchingMovies) return; // once per app open, so being offline can't loop
  fetchingMovies = true;
  const mi = movieInfo();
  const todo = store.listItems().filter((i) => i.type === 'movie' && (!mi[i.id] || (mi[i.id].d === undefined && i.status !== 'watched')));
  let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < todo.length) { const it = todo[i++]; try { const d = await T.movieLite(it.id); mi[it.id] = { r: d.runtime || 0, g: (d.genres || []).map((g) => g.id), d: d.release_date || '' }; } catch { /* try again next time */ } }
  }));
  try { localStorage.setItem(MOVIE_INFO_KEY, JSON.stringify(mi)); } catch { /* ignore */ }
  if (todo.length && ['home', 'library', 'list', 'service'].includes(current.name)) redraw();
}

// ---------- Genres ----------
// TMDB has separate movie and TV genre lists ("Action" vs "Action & Adventure"), so they're joined by name.
const GENRE_KEY = 'wt.genres';
let genreCat = (() => { try { return JSON.parse(localStorage.getItem(GENRE_KEY) || 'null'); } catch { return null; } })();
// More genres than TMDB's own list: each is one or more TMDB keywords, looked up by name once and kept on this device.
const EXTRA_GENRES = [
  ['Anime', ['anime']], ['Superhero', ['superhero']], ['True Crime', ['true crime']], ['Based on a True Story', ['based on true story', 'based on a true story']],
  ['Biography', ['biography']], ['Sports', ['sports', 'sport']], ['Martial Arts', ['martial arts']], ['Spy', ['spy', 'espionage']], ['Heist', ['heist']],
  ['Time Travel', ['time travel']], ['Space', ['outer space', 'space travel']], ['Dystopia', ['dystopia']], ['Post-Apocalyptic', ['post-apocalyptic future', 'post-apocalyptic']],
  ['Cyberpunk', ['cyberpunk']], ['Zombies', ['zombie']], ['Vampires', ['vampire']], ['Supernatural', ['supernatural']], ['Slasher', ['slasher']],
  ['Haunted House', ['haunted house']], ['Psychological Thriller', ['psychological thriller']], ['Serial Killer', ['serial killer']], ['Mafia', ['mafia', 'organized crime']],
  ['Disaster', ['disaster', 'natural disaster']], ['Survival', ['survival']], ['Military', ['military']], ['Romantic Comedy', ['romantic comedy']],
  ['Dark Comedy', ['dark comedy']], ['Sitcom', ['sitcom']], ['Satire', ['satire']], ['Parody', ['parody', 'spoof']], ['Mockumentary', ['mockumentary']],
  ['Stand-Up Comedy', ['stand-up comedy']], ['Musical', ['musical']], ['Coming of Age', ['coming of age']], ['High School', ['high school']],
  ['Medical', ['medical drama', 'hospital']], ['Legal', ['legal drama', 'courtroom']], ['Political', ['politics', 'political thriller']], ['Christmas', ['christmas']],
  ['Religious', ['religion', 'christianity', 'faith', 'bible']], ['Spiritual', ['spirituality', 'spiritual']],
  ['Metaphysical', ['metaphysics', 'metaphysical', 'existentialism', 'consciousness', 'reincarnation', 'afterlife']],
  ['Dinosaurs', ['dinosaur']], ['Cooking', ['cooking']], ['Miniseries', ['miniseries']], ['Film Noir', ['film noir', 'neo-noir']],
];
const GENRE_VER = 4; // bump when EXTRA_GENRES changes so phones look the new ones up
let genreRetryAt = 0;
async function extraGenres() {
  let failed = false;
  const out = await Promise.all(EXTRA_GENRES.map(async ([name, words]) => {
    const ids = [];
    for (const w of words) {
      try {
        const d = await T.tmdb('/search/keyword', { query: w });
        const hit = (d.results || []).find((k) => k.name.toLowerCase() === w.toLowerCase());
        if (hit && !ids.includes(hit.id)) ids.push(hit.id);
      } catch { failed = true; }
    }
    return ids.length ? { name, movie: [], tv: [], kw: ids.join('|'), extra: true } : null;
  }));
  return { list: out.filter(Boolean), failed };
}
async function loadGenres() {
  const lang = store.getSettings().language;
  if (genreCat?.list?.length && genreCat.lang === lang && (genreCat.v === GENRE_VER || Date.now() < genreRetryAt)) return genreCat;
  const [m, t] = await Promise.all([T.tmdb('/genre/movie/list'), T.tmdb('/genre/tv/list')]);
  const alias = { 'Science Fiction': 'Sci-Fi' };
  const tv = t.genres || [];
  const usedTv = new Set();
  const list = [];
  for (const g of m.genres || []) {
    if (g.name === 'TV Movie') continue;
    const n = alias[g.name] || g.name;
    const tvIds = tv.filter((x) => x.name === g.name || x.name.split(' & ').includes(n)).map((x) => x.id);
    tvIds.forEach((x) => usedTv.add(x));
    list.push({ name: g.name, movie: [g.id], tv: tvIds });
  }
  for (const g of tv) if (!usedTv.has(g.id)) list.push({ name: g.name, movie: [], tv: [g.id] });
  list.sort((a, b) => a.name.localeCompare(b.name));
  // Keyword genres go after TMDB's own. If any lookup failed (offline), try again in a while.
  const ex = await extraGenres();
  ex.list.sort((a, b) => a.name.localeCompare(b.name));
  list.push(...ex.list);
  if (ex.failed) genreRetryAt = Date.now() + 10 * 60 * 1000;
  genreCat = { lang, list, v: ex.failed ? 0 : GENRE_VER };
  try { localStorage.setItem(GENRE_KEY, JSON.stringify(genreCat)); } catch { /* ignore */ }
  return genreCat;
}
const genreByName = (n) => genreCat?.list.find((g) => g.name === n) || null;
const myGenres = () => (store.getSettings().genres || []).map(genreByName).filter(Boolean);
// Genre ids for a title: from TMDB results directly, or cached details for library titles.
const genreIdsOf = (t) => (t.genres?.length ? t.genres : t.type === 'tv' ? store.getShowInfo(t.id)?.genres : movieInfo()[t.id]?.g) || null;
// Keyword genres can't be checked from a title's genre ids; titles fetched for a keyword carry kwHit instead.
const kwMatch = (t, g) => !!(g.kw && t.kwHit) && t.kwHit.split('|').some((k) => g.kw.split('|').includes(k));
const inGenre = (t, g) => { const ids = genreIdsOf(t); return (!!ids && ids.some((i) => (g[t.type] || []).includes(i))) || kwMatch(t, g); };
const stdGenres = () => (genreCat?.list || []).filter((g) => !g.extra);
const extraGenreList = () => (genreCat?.list || []).filter((g) => g.extra);
// Up to two genre names for a card, in TMDB's order ("Drama · Comedy").
function genreTxt(t) {
  const ids = genreIdsOf(t);
  if (!ids?.length || !genreCat?.list) return '';
  const names = [];
  for (const id of ids) {
    const g = genreCat.list.find((x) => (x[t.type] || []).includes(id));
    const n = g && ({ 'Science Fiction': 'Sci-Fi' }[g.name] || g.name);
    if (n && !names.includes(n)) names.push(n);
    if (names.length === 2) break;
  }
  return names.join(' · ');
}
// Animation is left out of Overview and Discover unless you picked it under Me or chose it as the genre.
const ANIMATION = 16; // same id for movies and shows on TMDB
const animOk = (genre) => (genre?.names || [genre?.name]).some((n) => n === 'Animation' || n === 'Anime') || (store.getSettings().genres || []).includes('Animation');
const noAnim = (items, genre = null) => (animOk(genre) ? items : items.filter((t) => !(genreIdsOf(t) || []).includes(ANIMATION)));
const genreLine = (t) => { const g = genreTxt(t); return g ? `<span class="gen">${esc(g)}</span>` : ''; };
// Genre chips that allow several at once (a title matches if it's in any of them). An empty value clears them.
const toggleGenre = (cur, name) => (!name ? [] : cur.includes(name) ? cur.filter((n) => n !== name) : [...cur, name]);
function genreChipsHtml(list, picked, action) {
  const n = picked.length;
  return `<div class="chips genre-chips" role="group" aria-label="Genres (pick one or more)"><button class="chip" data-a="${action}" data-v="" aria-pressed="${!n}">${n ? `Clear ${n} genre${n > 1 ? 's' : ''} ✕` : 'All genres'}</button>${list.map((g) => { const on = picked.includes(g.name); return `<button class="chip${on ? ' on' : ''}" data-a="${action}" data-v="${esc(g.name)}" aria-pressed="${on}">${on ? '✓ ' : ''}${esc(g.name)}</button>`; }).join('')}</div>`;
}

// Slowly scroll a row sideways on its own, looping. Pauses while you touch it.
function autoScroll(el) {
  if (!el || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const track = el.querySelector('.track');
  if (track.scrollWidth <= el.clientWidth + 4) return;
  track.insertAdjacentHTML('beforeend', track.innerHTML.replace(/<a /g, '<a aria-hidden="true" tabindex="-1" '));
  const half = track.scrollWidth / 2;
  let pos = el.scrollLeft, pausedUntil = 0, last = performance.now();
  const pause = () => { pausedUntil = performance.now() + 4000; };
  ['pointerdown', 'touchstart', 'wheel', 'focusin'].forEach((ev) => el.addEventListener(ev, pause, { passive: true }));
  const step = (now) => {
    if (!el.isConnected) return;
    const dt = Math.min(64, now - last); last = now;
    if (now >= pausedUntil && document.visibilityState === 'visible') {
      pos += dt * 0.03;
      if (pos >= half) pos -= half;
      el.scrollLeft = pos;
    } else {
      if (el.scrollLeft >= half) el.scrollLeft -= half;
      pos = el.scrollLeft;
    }
    requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

// ---------- Library ----------
const libState = (() => { const d = { shelf: 'all', type: 'all', sort: 'recent', view: 'list', list: '' }; try { return { ...d, ...JSON.parse(localStorage.getItem('wt.libView') || '{}') }; } catch { return d; } })();
// Library opens on Shows each time the app starts; the other choices stay one tap away.
libState.type = 'tv';
// Older versions kept one genre as a string.
if (!Array.isArray(libState.genres)) libState.genres = libState.genre ? [libState.genre] : [];
delete libState.genre;
const saveLib = () => { try { localStorage.setItem('wt.libView', JSON.stringify(libState)); } catch { /* ignore */ } };
Object.assign(actions, {
  shelf: (el) => { libState.shelf = el.dataset.v; saveLib(); redraw(); },
  // Genre chips: tap several to see titles in any of them; "All genres" clears them.
  'lib-genre': (el) => { libState.genres = toggleGenre(libState.genres, el.dataset.v); saveLib(); redraw(); },
  'lib-type': (el) => { libState.type = el.dataset.v; saveLib(); redraw(); },
  'lib-view': (el) => { libState.view = el.dataset.v; saveLib(); redraw(); },
});

function libRow(it) {
  return `<a class="book-row" href="#/title/${it.type}/${it.id}">${cover(it, '', 'w154')}<div class="meta">
    <span class="title">${esc(it.title)}</span><span class="author">${esc(typeTxt(it))}${runTag(it)}</span>
    ${it.rating ? stars(it.rating) : ''}
    ${it.type === 'tv' && it.status !== 'watchlist' ? progressHtml(it) : ''}
    ${it.type === 'tv' && (it.status === 'watchlist' || !showProgress(it)?.season) && seasonCount(it.id) ? `<span class="season-count">${seasonsTxt(seasonCount(it.id))}</span>` : ''}
    ${it.status === 'watched' && it.watchedAt ? `<span class="series">Watched ${new Date(it.watchedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}</span>` : ''}
    ${it.watchOn ? watchOnLine(it) : current.name === 'service' && current.args[0] === NONE_SVC ? whereLine(it) : ''}
    ${it.followed ? indicators(it.type, it.id) : ''}</div>${pctHtml(it)}</a>`;
}
// Which services a title streams on (used on the "No selected services" screen).
function whereLine(it) {
  const w = whereStore().items[it.key];
  if (!w) return '<span class="where-line">Not checked yet</span>';
  const svcs = whereServices();
  if (!w.s.length) return '<span class="where-line">Not streaming right now (rent or buy only)</span>';
  return `<span class="where-line">On ${w.s.map((k) => `<span class="where-chip">${svcs[k]?.logo ? `<img src="${esc(T.img(svcs[k].logo, 'w92'))}" alt="">` : ''}${esc(svcs[k]?.name || k)}</span>`).join('')}</span>`;
}
// The service you picked for a title on its page.
function watchOnLine(it) {
  const logo = svcLogo(it.watchOn);
  return `<span class="where-line">Watching on <span class="where-chip${logo ? '' : ' plain'}">${logo ? `<img src="${esc(T.img(logo, 'w92'))}" alt="">` : ''}${esc(it.watchOn)}</span></span>`;
}
// Percent of the series watched, shown on the right of a show card.
function pctHtml(it) {
  const p = it.type === 'tv' ? showProgress(it) : null;
  if (!p?.aired) return '';
  const n = Math.round((p.seen / p.aired) * 100);
  return `<span class="pct ${n >= 100 ? 'done' : ''}"><b>${n}%</b><span>complete</span>${p.left && p.mins ? `<em>${fmtTime(p.mins)} left</em>` : ''}</span>`;
}
function libCell(it) {
  return `<a class="gcell" href="#/title/${it.type}/${it.id}">${cover(it, '', 'w342')}<span class="t">${esc(it.title)}</span>
    <span class="st">${it.rating ? stars(it.rating) : statusTag(it.status)}</span></a>`;
}

async function renderLibrary(r) {
  const listName = r?.name === 'list' ? decodeURIComponent(r.args[0] || '') : '';
  if (listName && !store.listNames().includes(listName)) { location.hash = '#/lists'; return {}; }
  const svc = r?.name === 'service' ? decodeURIComponent(r.args[0] || '') : '';
  let svcInfo = null, mine = [];
  if (svc) {
    mine = await myServices();
    svcInfo = svc === NONE_SVC ? { name: 'No selected services' } : (mine.find((m) => m.key === svc) || whereServices()[svc] || null);
    if (!svcInfo) { location.hash = '#/services'; return {}; }
  }
  // The service itself, to explore what else it has.
  let svcRows = [];
  if (svc && svc !== NONE_SVC) {
    try {
      const prov = (await T.providerList()).find((p) => T.serviceKey(p.name) === svc);
      if (prov) svcRows = await serviceRows(prov, { fresh: true });
    } catch { /* offline */ }
  }
  const mineKeys = new Set(mine.map((m) => m.key));
  const inSvc = (i) => (svc === NONE_SVC ? !whereOf(i).some((k) => mineKeys.has(k)) : whereOf(i).includes(svc));
  // Genre filter: the genres that titles in your library are in (your Me picks only add Discover rows).
  if (store.listItems().some((i) => i.type === 'movie')) fetchMovieInfo();
  const libItems = store.listItems();
  const gs = stdGenres().filter((g) => libState.genres.includes(g.name) || libItems.some((i) => inGenre(i, g)));
  libState.genres = libState.genres.filter((n) => gs.some((g) => g.name === n));
  const libGenre = comboGenre(libState.genres.map(genreByName).filter(Boolean));
  const top = svc
    ? `<button class="icon-btn" data-a="back">‹ Services</button><h2>${svcInfo.logo ? `<img class="h-logo" src="${esc(T.img(svcInfo.logo, 'w92'))}" alt="">` : ''}${esc(svcInfo.name)}</h2>`
    : listName
    ? `<button class="icon-btn" data-a="back">‹ Lists</button><h2>${esc(listName)}</h2>`
    : '<button class="icon-btn" data-a="back">‹ Lists</button><h2>Library</h2><a class="plus-btn" href="#/discover" aria-label="Add a movie or show">+</a>';
  const all = store.listItems().filter((i) => (libState.type === 'all' || i.type === libState.type) && (!listName || (i.lists || []).includes(listName)) && (!svc || inSvc(i)) && (!libGenre || inGenre(i, libGenre)));
  const counts = { all: all.length };
  for (const k of Object.keys(STATUS)) counts[k] = all.filter((i) => i.status === k).length;
  const sorters = {
    recent: (a, b) => b.updatedAt - a.updatedAt,
    title: (a, b) => a.title.localeCompare(b.title),
    rating: (a, b) => (b.rating || 0) - (a.rating || 0) || b.updatedAt - a.updatedAt,
    year: (a, b) => String(b.year).localeCompare(String(a.year)),
  };
  const list = (libState.shelf === 'all' ? all : all.filter((i) => i.status === libState.shelf)).sort(sorters[libState.sort] || sorters.recent);

  let body = `<div class="shelf-tabs" role="tablist" aria-label="Lists">${[['all', 'All'], ['watching', 'Watching'], ['watchlist', 'Watchlist'], ['watched', 'Watched']].map(([k, l]) =>
    `<button role="tab" data-a="shelf" data-v="${k}" aria-selected="${libState.shelf === k}"><span>${l}</span><b>${counts[k]}</b></button>`).join('')}</div>
    <div class="toolbar">
      <div class="seg" role="group" aria-label="Type">${[['all', 'All'], ['movie', 'Movies'], ['tv', 'Shows']].map(([k, l]) => `<button data-a="lib-type" data-v="${k}" aria-pressed="${libState.type === k}">${l}</button>`).join('')}</div>
      <span class="grow"></span>
      <select id="lib-sort" aria-label="Sort">${[['recent', 'Recent'], ['title', 'Title'], ['rating', 'Rating'], ['year', 'Year']].map(([k, l]) => `<option value="${k}" ${libState.sort === k ? 'selected' : ''}>${l}</option>`).join('')}</select>
      <div class="seg" role="group" aria-label="View"><button data-a="lib-view" data-v="list" aria-pressed="${libState.view === 'list'}" aria-label="List">☰</button><button data-a="lib-view" data-v="grid" aria-pressed="${libState.view === 'grid'}" aria-label="Grid">▦</button></div>
    </div>
    ${gs.length ? genreChipsHtml(gs, libState.genres, 'lib-genre') : ''}`;

  if (!list.length) {
    body += svc
      ? `<div class="empty-state"><p>${svc === NONE_SVC ? 'Everything here streams on a service you have.' : `Nothing ${libState.shelf === 'all' ? '' : `on ${STATUS[libState.shelf].name} `}in your library streams on ${esc(svcInfo.name)} right now.`}${libGenre ? ` (Showing ${esc(libGenre.name)} only.)` : ''}</p></div>`
      : listName
      ? `<div class="empty-state"><p>${libState.shelf === 'all' ? `Nothing on ${esc(listName)} yet.` : `Nothing on ${esc(listName)} is on ${STATUS[libState.shelf].name}.`} Open any show or movie and tap the list name to add it.</p></div>`
      : `<div class="empty-state"><p>${libState.shelf === 'all' ? 'Nothing here yet.' : `Nothing on ${STATUS[libState.shelf].name} yet.`}</p><a class="ghost-btn" href="#/discover">Find something to watch</a></div>`;
  } else if (libState.view === 'grid') {
    body += `<div class="grid" style="margin-top:8px">${list.map(libCell).join('')}</div>`;
  } else if (libState.shelf === 'all') {
    for (const k of ['watching', 'watchlist', 'watched']) {
      const group = list.filter((i) => i.status === k);
      if (group.length) body += `<div class="section-h">${STATUS[k].name}</div>` + group.map(libRow).join('');
    }
  } else {
    body += list.map(libRow).join('');
  }
  if (svcRows.length) body += `<div class="svc-explore"><h3>More on ${esc(svcInfo.name)}</h3><p class="author">${libState.type === 'tv' ? 'Shows' : libState.type === 'movie' ? 'Movies' : 'Movies and shows'} you don't have yet.</p>${rowsHtml(svcRows, libState.type)}</div>`;
  return { top, body, after: () => { if (svcRows.length) wireRows(svcRows, libState.type); $('#lib-sort')?.addEventListener('change', (e) => { libState.sort = e.target.value; saveLib(); redraw(); }); } };
}

// ---------- Discover ----------
let discType = 'all';
let discQuery = '';
// Discover's genre chips last through a refresh (but not a fresh start of the app).
let discGenres = (() => { try { return JSON.parse(sessionStorage.getItem('wt.discGenres') || '[]'); } catch { return []; } })();
const saveDiscGenres = () => { try { sessionStorage.setItem('wt.discGenres', JSON.stringify(discGenres)); } catch { /* ignore */ } };
let discSvc = 0;
Object.assign(actions, {
  'disc-svc': (el) => { discSvc = Number(el.dataset.v) || 0; redraw(); },
  'disc-type': (el) => { discType = el.dataset.v; redraw(); },
  'disc-genre': (el) => { discGenres = toggleGenre(discGenres, el.dataset.v); saveDiscGenres(); redraw(); },
  'refresh-discover': () => { T.clearMemo(); randomSalt++; redraw(); },
});

function sugCard(t) {
  remember(t);
  const lib = store.getItem(t.type, t.id);
  const known = runOf(t);
  return `<div class="sug"${t.type === 'tv' ? ` data-tv="${t.id}"${known ? ` data-run="${known}"` : ''}` : ''}><a href="#/title/${t.type}/${t.id}" style="display:contents;color:inherit;text-decoration:none">${cover(t)}<span class="t">${esc(t.title)}</span></a>
    <span class="why">${esc(typeTxt(t))}${t.vote ? ` · ★ ${t.vote.toFixed(1)}` : ''}${runTag(t)}</span>${genreLine(t)}
    <button class="add ${lib ? 'done' : ''}" data-a="quick-add" data-type="${t.type}" data-id="${t.id}">${lib ? `✓ ${STATUS[lib.status].name}` : '+ Watchlist'}</button></div>`;
}
function resultRow(t) {
  remember(t);
  const lib = store.getItem(t.type, t.id);
  const known = runOf(t);
  return `<div class="book-row" style="cursor:default"${t.type === 'tv' ? ` data-tv="${t.id}"${known ? ` data-run="${known}"` : ''}` : ''}><a href="#/title/${t.type}/${t.id}" style="display:contents;color:inherit;text-decoration:none">${cover(t, '', 'w154')}
    <div class="meta"><span class="title">${esc(t.title)}</span><span class="author">${esc(typeTxt(t))}${t.vote ? ` · ★ ${t.vote.toFixed(1)}` : ''}${runTag(t)}</span>
    <span class="author" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${esc(t.overview)}</span></div></a>
    <button class="add ${lib ? 'done' : ''}" style="align-self:center" data-a="quick-add" data-type="${t.type}" data-id="${t.id}">${lib ? `✓ ${STATUS[lib.status].name}` : '+ Add'}</button></div>`;
}
const skeletonRow = () => Array.from({ length: 5 }, () => '<div class="sug sk"><div class="cover"></div><span class="t">&nbsp;</span></div>').join('');
const byType = (items) => items.filter((t) => discType === 'all' || t.type === discType);

async function renderDiscover() {
  const top = '<h2>Discover</h2><button class="icon-btn" data-a="refresh-discover">↻ Refresh</button>';
  const head = `<label class="search">${ICONS.search}<input id="q" type="search" placeholder="Search movies and shows" value="${esc(discQuery)}" autocomplete="off" enterkeyhint="search" aria-label="Search movies and shows"></label>
    <div class="seg" role="group" aria-label="Show" style="margin-bottom:6px">${[['all', 'All'], ['movie', 'Movies'], ['tv', 'Shows']].map(([k, l]) => `<button data-a="disc-type" data-v="${k}" aria-pressed="${discType === k}">${l}</button>`).join('')}</div>`;
  if (!store.getSettings().tmdbKey) return { top, body: head + errorBox(new T.MissingKeyError()) };

  try { await loadGenres(); } catch { /* offline: no genre chips */ }
  // Genre chips: every genre, TMDB's own first, then the extra ones. Only these filter Discover.
  const chipGenres = genreCat?.list || [];
  discGenres = discGenres.filter((n) => chipGenres.some((g) => g.name === n));
  const genre = comboGenre(discGenres.map(genreByName).filter(Boolean));
  const genreChips = chipGenres.length ? genreChipsHtml(chipGenres, discGenres, 'disc-genre') : '';

  // Your services as cards: tap one to explore just that service.
  let mine = [];
  try { mine = await T.selectedServices(); } catch { /* offline with no saved list */ }
  const pick = mine.find((p) => p.id === discSvc) || null;
  if (!pick) discSvc = 0;
  const svcPick = mine.length ? `<div class="svc-pick" role="group" aria-label="Your services">
    <button data-a="disc-svc" data-v="0" aria-pressed="${!pick}"><span class="all-ic">All</span><span class="n">All services</span></button>
    ${mine.map((p) => `<button data-a="disc-svc" data-v="${p.id}" aria-pressed="${pick?.id === p.id}"><img src="${esc(T.img(p.logo, 'w92'))}" alt=""><span class="n">${esc(p.name)}</span></button>`).join('')}</div>` : '';

  let rows;
  if (pick) {
    rows = [{ rank: true, title: `Top 50 on ${pick.name}`, provider: (pick.ids || [pick.id]).join('|'), svcName: pick.name, genre }, ...await serviceRows(pick, { genre })];
  } else {
    // Every streaming service gets a row: yours first (picked under Me), then the rest.
    let services = [...mine];
    try {
      const ids = new Set(mine.map((p) => p.id));
      services.push(...T.matchKnown(await T.providerList()).map((k) => k.provider).filter((p) => p && !ids.has(p.id)));
    } catch { /* offline */ }
    rows = ['suggest', 'trending', 'random', 'popular-movie', 'popular-tv', 'upcoming-movie', 'onair-tv', 'new-tv', ...services.map((p) => `provider-${p.id}`)]
      .map((key) => ({ key, ...rowSpec(key, services) }))
      .filter((r) => !r.type || discType === 'all' || r.type === discType)
      .map((r) => ({ ...r, genre, title: genre && !r.provider ? `${r.title} · ${genre.name}` : r.title }));
    // One extra row for each genre picked under Me (hidden while genre chips here filter the page).
    if (!genre) rows.splice(rows.findIndex((r) => r.key === 'random') + 1, 0, ...myGenres().map((g) => ({ key: 'genre-pop', title: g.name, genre: g, custom: true })));
    rows.unshift({ rank: true, title: genre ? `Top 50 · ${genre.name}` : 'Top 50', genre });
  }
  const body = `${head}${svcPick}${genreChips}<div id="results"></div><div id="rows">${rowsHtml(rows, discType)}</div>`;

  return {
    top, body,
    after: () => {
      wireRows(rows, discType);
      if (pick) $('.svc-pick [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });

      const input = $('#q'); const out = $('#results'); const rowsEl = $('#rows');
      let seq = 0, timer;
      async function run(term) {
        discQuery = term;
        const my = ++seq;
        if (!term.trim()) { out.innerHTML = ''; rowsEl.hidden = false; return; }
        rowsEl.hidden = true;
        out.innerHTML = '<p class="loading">Searching…</p>';
        try {
          // Search results can't be matched to keyword genres, so those don't narrow a search.
          const res = byType(await T.search(term.trim())).filter((t) => !genre || genre.kw || inGenre(t, genre));
          if (my !== seq) return;
          out.innerHTML = res.length ? `<div class="section-h">Results</div>${res.map(resultRow).join('')}` : `<div class="empty-note">No results for “${esc(term)}”.</div>`;
          fillRunStatus(out);
        } catch (e) { if (my === seq) out.innerHTML = errorBox(e); }
      }
      input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => run(input.value), 350); });
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(timer); run(input.value); input.blur(); } });
      if (discQuery) run(discQuery);
    },
  };
}

// ---------- Rows shared by Discover, Overview and See all ----------
const isoDay = (offset = 0) => localDay(new Date(Date.now() + offset * 864e5));
function rowSpec(key, services = []) {
  const region = () => store.getSettings().region;
  const specs = {
    trending: { title: 'Trending this week', path: (t) => `/trending/${t === 'all' ? 'all' : t}/week` },
    'trending-tv': { title: 'Trending shows', type: 'tv', path: () => '/trending/tv/week' },
    'trending-movie': { title: 'Trending movies', type: 'movie', path: () => '/trending/movie/week' },
    'popular-movie': { title: 'Popular movies', type: 'movie', path: () => '/movie/popular' },
    'popular-tv': { title: 'Popular shows', type: 'tv', path: () => '/tv/popular' },
    'upcoming-movie': { title: 'Coming soon to theaters', type: 'movie', path: () => '/movie/upcoming', params: () => ({ region: region() }), keep: (m) => !m.date || m.date >= isoDay() },
    'onair-tv': { title: 'New episodes this week', type: 'tv', path: () => '/tv/on_the_air' },
    'new-tv': { title: 'New shows', type: 'tv', path: () => '/discover/tv', params: () => ({ 'first_air_date.gte': isoDay(-90), 'first_air_date.lte': isoDay(), sort_by: 'popularity.desc', watch_region: region(), with_watch_monetization_types: 'flatrate|free|ads' }) },
    'new-movie': { title: 'New movies', type: 'movie', path: () => '/discover/movie', params: () => ({ 'primary_release_date.gte': isoDay(-90), 'primary_release_date.lte': isoDay(), sort_by: 'popularity.desc', 'vote_count.gte': 20, region: region() }) },
    'for-you': { title: 'Suggested for you', type: 'tv' },
    'for-you-movie': { title: 'Suggested movies for you', type: 'movie' },
    suggest: { title: 'Suggestions for you', fresh: true },
    random: { title: 'Random picks', fresh: true },
    'genre-pop': { title: 'Popular' },
  };
  if (specs[key]) return specs[key];
  const m = key.match(/^provider-(\d+)$/);
  if (m) {
    const p = services.find((x) => x.id === Number(m[1]));
    return { title: p?.name || 'Streaming service', logo: p?.logo, provider: (p?.ids || [Number(m[1])]).join('|') };
  }
  return null;
}
// A row of titles: { key, title, logo?, genre?, top? (well rated only), fresh? (not in your library) }.
const TOP = { 'vote_average.gte': 7, 'vote_count.gte': 100 };
function rowQs(r, type) {
  const q = new URLSearchParams();
  if (type !== 'all' && !r.type) q.set('type', type);
  if (r.genre) q.set('genre', r.genre.name);
  if (r.top) q.set('top', '1');
  if (r.fresh) q.set('fresh', '1');
  if (r.top || r.fresh || r.custom) q.set('t', r.title);
  const x = q.toString(); return x ? `?${x}` : '';
}
function topHref(r, type) {
  const q = new URLSearchParams();
  if (type !== 'all') q.set('type', type);
  if (r.genre) q.set('genre', r.genre.name);
  if (r.provider) { q.set('p', r.provider); q.set('n', r.svcName || ''); }
  const x = q.toString(); return `#/top${x ? `?${x}` : ''}`;
}
function rowsHtml(rows, type) {
  return rows.map((r, i) => `<section data-row="${i}"><div class="section-h"><span>${r.logo ? `<img src="${esc(T.img(r.logo, 'w92'))}" alt="">` : ''}${esc(r.title)}</span>${r.rank ? `<a href="${topHref(r, type)}">Show top 100 ›</a>` : `<a href="#/browse/${r.key}${rowQs(r, type)}">See all ›</a>`}</div>
    <div class="shelf-scroll">${skeletonRow()}</div></section>`).join('');
}
// Fill each row as it scrolls near the screen.
function wireRows(rows, type) {
  const io = new IntersectionObserver((ents) => {
    for (const en of ents) {
      if (!en.isIntersecting) continue;
      io.unobserve(en.target);
      const r = rows[Number(en.target.dataset.row)];
      const sc = en.target.querySelector('.shelf-scroll');
      if (r.rank) {
        topList(50, type, r.genre, r.provider).then((items) => {
          sc.innerHTML = items.length ? items.map(rankCard).join('') + `<a class="sug more-card" href="${topHref(r, type)}"><span class="cover"><b>Show top 100</b><span>›</span></span></a>` : `<p class="author">Nothing here${r.genre ? ` in ${esc(r.genre.name)}` : ''} right now.</p>`;
          fillRunStatus(sc);
        }).catch((e) => { sc.outerHTML = errorBox(e); });
        continue;
      }
      loadRow(r.key, 1, type, r.genre, r.top ? TOP : {}).then(({ items }) => {
        let list = items.filter((t) => type === 'all' || t.type === type);
        if (r.fresh) list = notInLibrary(list);
        list = list.slice(0, 20);
        sc.innerHTML = list.length ? list.map(sugCard).join('') : `<p class="author">Nothing here${r.genre ? ` in ${esc(r.genre.name)}` : ''} right now.</p>`;
        fillRunStatus(sc);
      }).catch((e) => { sc.outerHTML = errorBox(e); });
    }
  }, { root: bodyEl, rootMargin: '500px 0px' });
  $$('[data-row]').forEach((el) => io.observe(el));
}
// The best-rated titles, highest first: movies and shows merged, following the type, genre and service filters.
async function topList(n, type = 'all', genre = null, provider = '') {
  const region = store.getSettings().region;
  const types = (type === 'all' ? ['movie', 'tv'] : [type]).filter((t) => genreQueries(genre, t).length);
  const lists = await Promise.all(types.map(async (t) => {
    const out = [];
    const minVotes = genre?.kw ? (t === 'movie' ? 300 : 100) : provider || genre ? (t === 'movie' ? 800 : 250) : (t === 'movie' ? 2000 : 600);
    for (let page = 1; out.length < n && page <= Math.ceil(n / 20); page++) {
      const { lists: ls, more } = await discoverMerged(t, {
        sort_by: 'vote_average.desc', 'vote_count.gte': minVotes,
        // Talk, news and soap shows rank oddly on votes alone.
        without_genres: [t === 'tv' ? '10767,10763,10766' : '', animOk(genre) ? '' : ANIMATION].filter(Boolean).join(','),
        ...(provider ? { with_watch_providers: provider, watch_region: region, with_watch_monetization_types: 'flatrate|free|ads' } : {}),
      }, genre, page);
      out.push(...ls.flat());
      if (!more) break;
    }
    return out;
  }));
  const seen = new Set();
  return lists.flat().filter((t) => !seen.has(`${t.type}:${t.id}`) && seen.add(`${t.type}:${t.id}`)).sort((a, b) => (b.vote || 0) - (a.vote || 0)).slice(0, n);
}
const rankCard = (t, i) => sugCard(t).replace('<div class="sug"', `<div class="sug ranked" data-rank="${i + 1}"`);

// Top 100: the full ranked list.
async function renderTop(r) {
  const head = (t) => `<button class="icon-btn" data-a="back">‹ Back</button><h2>${esc(t)}</h2>`;
  try { await loadGenres(); } catch { /* ignore */ }
  const type = ['movie', 'tv'].includes(r.query.get('type')) ? r.query.get('type') : 'all';
  const genre = genreFromQuery(r.query.get('genre'));
  const provider = r.query.get('p') || '';
  const svcName = r.query.get('n') || '';
  const what = type === 'movie' ? 'movies' : type === 'tv' ? 'shows' : 'movies and shows';
  const title = `Top 100${svcName ? ` on ${svcName}` : ''}`;
  const sub = `The best-rated ${genre ? `${genre.name} ` : ''}${what}${svcName ? ` streaming on ${svcName}` : ''}, by TMDB rating.`;
  return {
    top: head(title),
    body: `<p class="author" style="margin:0 0 10px">${esc(sub)}</p><div class="grid browse ranked-grid" id="top100"></div><div id="top-more" class="loading">Loading…</div>`,
    after: async () => {
      try {
        const items = await topList(100, type, genre, provider);
        const grid = $id('top100'); if (!grid) return;
        grid.innerHTML = items.map(rankCard).join('');
        fillRunStatus(grid);
        $id('top-more').outerHTML = items.length ? '' : '<div class="empty-note">Nothing matches those filters right now.</div>';
      } catch (e) { const m = $id('top-more'); if (m) m.outerHTML = errorBox(e); }
    },
  };
}

// Several genres as one ("any of these").
const comboGenre = (gs) => (!gs.length ? null : gs.length === 1 ? gs[0] : { name: gs.map((g) => g.name).join(', '), names: gs.map((g) => g.name), movie: [...new Set(gs.flatMap((g) => g.movie || []))], tv: [...new Set(gs.flatMap((g) => g.tv || []))], kw: [...new Set(gs.flatMap((g) => (g.kw ? g.kw.split('|') : [])))].join('|') });
const genreFromQuery = (v) => { const gs = String(v || '').split(/,\s*/).map(genreByName).filter(Boolean); return gs.length ? comboGenre(gs) : null; };
// The genres your library leans toward most.
function libraryGenres(n = 3) {
  const items = store.listItems();
  return (genreCat?.list || []).map((g) => [g, items.filter((it) => inGenre(it, g)).length]).filter(([, c]) => c > 0).sort((a, b) => b[1] - a[1]).slice(0, n).map(([g]) => g);
}
const DEFAULT_GENRES = ['Comedy', 'Drama', 'Action', 'Crime', 'Science Fiction', 'Documentary'];
// Rows for exploring one streaming service: picks for you, popular, then a few genres.
async function serviceRows(prov, { genre = null, fresh = false } = {}) {
  const rows = await serviceRows0(prov, genre);
  return fresh ? rows.map((r) => ({ ...r, fresh: true, custom: true })) : rows;
}
async function serviceRows0(prov, genre) {
  try { await loadGenres(); } catch { /* offline */ }
  const key = `provider-${prov.id}`, n = prov.name;
  if (genre) return [
    { key, title: `Popular ${genre.name} on ${n}`, genre, custom: true },
    { key, title: `Top rated ${genre.name} on ${n}`, genre, top: true },
  ];
  const liked = myGenres().length ? myGenres() : libraryGenres(3);
  const rows = [];
  if (liked.length) rows.push({ key, title: `Top picks for you on ${n}`, genre: comboGenre(liked), top: true, fresh: true });
  rows.push({ key, title: `Popular on ${n}`, custom: true });
  const gs = myGenres().length ? myGenres() : DEFAULT_GENRES.map(genreByName).filter(Boolean);
  for (const g of gs.slice(0, 6)) rows.push({ key, title: `${g.name} on ${n}`, genre: g, custom: true });
  return rows;
}

// Load one page of a row, optionally in one genre. Returns { items, more }.
async function loadRow(key, page = 1, type = 'all', genre = null, filters = {}) {
  const r = await loadRowRaw(key, page, type, genre, filters);
  return { ...r, items: noAnim(r.items, genre) };
}
async function loadRowRaw(key, page = 1, type = 'all', genre = null, filters = {}) {
  const spec = rowSpec(key, T.cachedProviders());
  if (!spec) throw new Error('That list is not available.');
  const region = store.getSettings().region;
  const typesFor = (t0) => (t0 ? [t0] : type === 'all' ? ['tv', 'movie'] : [type]).filter((t) => genreQueries(genre, t).length);
  // Movies and shows (and each part of a genre filter) fetched side by side, then mixed.
  const fromDiscover = async (types, params) => {
    if (!types.length) return { items: [], more: false };
    const res = await Promise.all(types.map((t) => discoverMerged(t, typeof params === 'function' ? params(t) : params, genre, page)));
    return { items: interleave(res.flatMap((r) => r.lists)), more: res.some((r) => r.more) };
  };
  if (key === 'for-you') { const r = await suggestions(page); return genre ? { ...r, items: r.items.filter((t) => inGenre(t, genre)) } : r; }
  if (key === 'for-you-movie') { const r = await suggestionsAll(page, 'movie'); return genre ? { ...r, items: r.items.filter((t) => inGenre(t, genre)) } : r; }
  if (key === 'genre-pop') return genre ? fromDiscover(typesFor(), { sort_by: 'popularity.desc', 'vote_count.gte': 50 }) : { items: [], more: false };
  if (key === 'suggest') {
    if (genre?.kw) return loadRowRaw('genre-pop', page, type, genre, filters);
    const r = await suggestionsAll(page, type);
    return genre ? { ...r, items: r.items.filter((t) => inGenre(t, genre)) } : r;
  }
  if (key === 'random') return randomPicks(page, typesFor(), genre);
  // Popular rows in a genre come from TMDB's discover search, which can filter by genre.
  if (genre && (key === 'popular-movie' || key === 'popular-tv')) return fromDiscover(typesFor(spec.type), { sort_by: 'popularity.desc', 'vote_count.gte': 50 });
  if (spec.provider) return fromDiscover(typesFor(), { with_watch_providers: spec.provider, watch_region: region, with_watch_monetization_types: 'flatrate|free|ads', sort_by: 'popularity.desc', ...filters });
  if (genre && key === 'new-tv') return fromDiscover(typesFor('tv'), spec.params());
  if (genre && key === 'new-movie') return fromDiscover(typesFor('movie'), spec.params());
  // Keyword genres can't be checked on these lists, so they come from discover searches that match them instead.
  if (genre?.kw && key === 'trending') return fromDiscover(typesFor(), { sort_by: 'popularity.desc', 'vote_count.gte': 20 });
  if (genre?.kw && key === 'upcoming-movie') return fromDiscover(typesFor('movie'), { 'primary_release_date.gte': isoDay(), 'primary_release_date.lte': isoDay(120), region, with_release_type: '2|3', sort_by: 'popularity.desc' });
  if (genre?.kw && key === 'onair-tv') return fromDiscover(typesFor('tv'), { 'air_date.gte': isoDay(), 'air_date.lte': isoDay(7), sort_by: 'popularity.desc' });
  if (genre && spec.type && !genreQueries(genre, spec.type).length) return { items: [], more: false };
  const d = await T.tmdb(spec.path(type), { ...(spec.params?.() || {}), page });
  let items = (d.results || []).filter((r) => !r.media_type || r.media_type === 'movie' || r.media_type === 'tv').map((r) => T.norm(r, spec.type));
  if (spec.keep) items = items.filter(spec.keep);
  if (genre) items = items.filter((t) => inGenre(t, genre));
  return { items, more: page < Math.min(d.total_pages || 1, 500) };
}
// Shows like the ones you rate highly or are watching, that aren't in your library yet.
async function suggestions(page = 1) {
  const seeds = store.listItems().filter((i) => i.type === 'tv')
    .sort((a, b) => (b.rating || 0) - (a.rating || 0) || (b.status === 'watching') - (a.status === 'watching') || b.updatedAt - a.updatedAt)
    .slice(0, 8);
  if (!seeds.length) { const p = await loadRow('popular-tv', page); return p; }
  const res = await Promise.all(seeds.map((it) => T.tmdb(`/tv/${it.id}/recommendations`, { page }).catch(() => ({ results: [] }))));
  const lists = res.map((d) => (d.results || []).map((r) => T.norm(r, 'tv')));
  const out = new Map();
  for (let i = 0; i < 20; i++) for (const l of lists) if (l[i] && !out.has(l[i].id)) out.set(l[i].id, l[i]);
  return { items: [...out.values()], more: res.some((d) => page < Math.min(d.total_pages || 1, 20)) };
}
const notInLibrary = (items) => items.filter((t) => !store.getItem(t.type, t.id));

// The discover filters for a genre and a type. A genre made of TMDB genres and keywords needs two searches,
// because TMDB can only match genres and keywords together, not either one. No entries: the genre has nothing of that type.
function genreQueries(genre, t) {
  if (!genre) return [{}];
  const q = [];
  const ids = (genre[t] || []).join('|');
  if (ids) q.push({ with_genres: ids });
  if (genre.kw) q.push({ with_keywords: genre.kw });
  return q;
}
// One page of a discover search for each part of the genre. Returns { lists, more, pages }.
async function discoverMerged(t, params, genre, page = 1) {
  const qs = genreQueries(genre, t);
  const res = await Promise.all(qs.map((g) => T.tmdb(`/discover/${t}`, { ...params, ...g, page })));
  const lists = res.map((d, i) => (d.results || []).map((r) => { const x = T.norm(r, t); if (qs[i].with_keywords) x.kwHit = qs[i].with_keywords; return x; }));
  const pages = Math.max(0, ...res.map((d) => Math.min(d.total_pages || 1, 500)));
  return { lists, more: page < pages, pages };
}
// Take one from each list in turn, skipping repeats.
function interleave(lists) {
  const seen = new Set(), out = [];
  const n = Math.max(0, ...lists.map((l) => l.length));
  for (let i = 0; i < n; i++) for (const l of lists) { const x = l[i]; if (x && !seen.has(`${x.type}:${x.id}`)) { seen.add(`${x.type}:${x.id}`); out.push(x); } }
  return out;
}

// Movies and shows like the ones you rated well, are watching or finished, that aren't in your library yet.
async function suggestionsAll(page = 1, type = 'all') {
  const types = type === 'all' ? ['movie', 'tv'] : [type];
  const score = (i) => (i.rating || 0) * 2 + (i.status === 'watching' ? 3 : i.status === 'watched' ? 2 : 0);
  const seeds = store.listItems().filter((i) => types.includes(i.type) && !(i.rating && i.rating < 3) && (i.rating || i.status !== 'watchlist'))
    .sort((a, b) => score(b) - score(a) || b.updatedAt - a.updatedAt)
    .slice(0, 10);
  if (!seeds.length) return loadRowRaw('trending', page, type);
  const res = await Promise.all(seeds.map((it) => T.tmdb(`/${it.type}/${it.id}/recommendations`, { page }).catch(() => ({ results: [] }))));
  const lists = res.map((d, i) => (d.results || []).map((r) => T.norm(r, seeds[i].type)));
  return { items: notInLibrary(interleave(lists)), more: res.some((d) => page < Math.min(d.total_pages || 1, 5)) };
}

// Random picks: well-liked movies and shows from random spots in TMDB's catalog. They change every few hours, and on ↻ Refresh.
const RANDOM_HOURS = 3;
let randomSalt = 0;
const randomSeed = () => Math.floor(Date.now() / (RANDOM_HOURS * 3600e3)) * 101 + randomSalt * 7919;
function seededRand(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
async function randomPicks(page, types, genre = null) {
  if (!types.length) return { items: [], more: false };
  const lists = await Promise.all(types.map(async (t) => {
    const rnd = seededRand(randomSeed() + page * 131 + (t === 'tv' ? 17 : 0));
    const base = { sort_by: 'popularity.desc', 'vote_count.gte': t === 'movie' ? 300 : 100, 'vote_average.gte': 6.5, without_genres: t === 'tv' ? '10767,10763,10766' : '' };
    const first = await discoverMerged(t, base, genre, 1);
    const p = 1 + Math.floor(rnd() * Math.min(first.pages || 1, 100));
    const { lists: ls } = p === 1 ? first : await discoverMerged(t, base, genre, p);
    const items = ls.flat();
    for (let i = items.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [items[i], items[j]] = [items[j], items[i]]; }
    return items;
  }));
  return { items: notInLibrary(interleave(lists)), more: page < 10 };
}

// "See all" for one row: as many titles as TMDB has, loaded a page at a time as you scroll.
async function renderBrowse(r) {
  const key = r.args[0] || '';
  if (key === 'new-releases') {
    const only = ['movie', 'tv'].includes(r.query.get('type')) ? r.query.get('type') : '';
    const what = only === 'movie' ? 'movies' : only === 'tv' ? 'shows' : '';
    const top = `<button class="icon-btn" data-a="back">‹ Back</button><h2>Newly released${what ? ` ${what}` : ''}</h2>`;
    const list = (await newReleases()).filter((x) => !only || x.type === only);
    return { top, body: list.length ? `<p class="author">${what ? what[0].toUpperCase() + what.slice(1) : 'Movies and shows'} out in the past month, newest first. Titles already in your library are under Coming up.</p><div class="grid browse">${list.map(releaseCard).join('')}</div><p class="muted-note">${list.length} titles</p>` : '<div class="empty-note">Nothing new in the past month.</div>' };
  }
  let services = [];
  if (key.startsWith('provider-')) { try { services = await T.providerList(); } catch { /* ignore */ } }
  try { await loadGenres(); } catch { /* ignore */ }
  const genre = genreFromQuery(r.query.get('genre'));
  const top = r.query.get('top') ? TOP : {};
  const fresh = !!r.query.get('fresh');
  const spec0 = rowSpec(key, services);
  const custom = r.query.get('t');
  const spec = spec0 && custom ? { ...spec0, title: custom } : spec0 && genre ? { ...spec0, title: `${spec0.title} · ${genre.name}` } : spec0;
  const type = spec?.type || r.query.get('type') || 'all';
  const head = `<button class="icon-btn" data-a="back">‹ Back</button><h2>${esc(spec?.title || 'Browse')}</h2>`;
  if (!spec) return { top: head, body: '<div class="empty-note">That list is not available.</div>' };
  const body = `<div class="grid browse" id="browse"></div><div id="browse-more" class="loading">Loading…</div>`;
  return {
    top: head, body,
    after: () => {
      const grid = $('#browse'); const more = $('#browse-more');
      const shown = new Set();
      let page = 0, busy = false, done = false;
      const next = async () => {
        if (busy || done) return;
        busy = true;
        try {
          const { items, more: hasMore } = await loadRow(key, ++page, type, genre, top);
          if (!grid.isConnected) return;
          const newOnes = items.filter((t) => (type === 'all' || t.type === type) && !shown.has(`${t.type}:${t.id}`) && (!fresh || !store.getItem(t.type, t.id)));
          newOnes.forEach((t) => shown.add(`${t.type}:${t.id}`));
          grid.insertAdjacentHTML('beforeend', newOnes.map(sugCard).join(''));
          fillRunStatus(grid);
          done = !hasMore;
          more.textContent = done ? `${shown.size} titles` : 'Loading…';
          more.className = done ? 'muted-note' : 'loading';
        } catch (e) { more.outerHTML = errorBox(e); done = true; }
        busy = false;
        // Keep going until the screen is full.
        // Coming back with Back: keep loading pages until the spot you were at is there again.
        if (!done && more.isConnected && more.getBoundingClientRect().top - bodyEl.getBoundingClientRect().top < Math.max(0, restoreTargetY() - bodyEl.scrollTop) + bodyEl.clientHeight + 800) next();
      };
      const io = new IntersectionObserver((ents) => { if (ents.some((e) => e.isIntersecting)) next(); }, { root: bodyEl, rootMargin: '800px 0px' });
      io.observe(more);
      next();
    },
  };
}

// ---------- Title page ----------
async function renderTitle(r) {
  const [type, idStr] = r.args;
  const id = Number(idStr);
  if (!['movie', 'tv'].includes(type) || !id) { location.hash = '#/home'; return {}; }
  const top = `<button class="icon-btn" data-a="back">‹ Back</button><h2>${type === 'tv' ? 'Show' : 'Movie'}</h2>`;
  const svcList = Promise.all([allServices(), T.selectedServices()]).catch(() => null); // null when offline with no saved list
  const d = await T.details(type, id);
  if (type === 'tv') store.saveShowInfo(d);
  const t = remember(T.norm(d, type));
  const runtime = type === 'movie'
    ? (d.runtime ? `${Math.floor(d.runtime / 60)}h ${d.runtime % 60}m` : '')
    : (d.number_of_seasons ? `${d.number_of_seasons} season${d.number_of_seasons > 1 ? 's' : ''}` : '');
  const genres = (d.genres || []).slice(0, 3).map((g) => g.name).join(', ');
  const region = store.getSettings().region;
  const wp = d['watch/providers']?.results?.[region];
  saveWhere(type, id, wp);
  if (wp) for (const k of ['flatrate', 'free', 'ads', 'rent', 'buy']) {
    const seen = new Set();
    if (wp[k]) wp[k] = wp[k].filter((p) => { const key = T.serviceKey(p.provider_name); return !seen.has(key) && seen.add(key); });
  }
  const groups = [['flatrate', 'Stream'], ['free', 'Free'], ['ads', 'Free with ads'], ['rent', 'Rent'], ['buy', 'Buy']]
    .filter(([k]) => wp?.[k]?.length)
    .map(([k, label]) => `<div class="pgroup"><small>${label}</small><div class="providers">${wp[k].map((p) => `<a href="${esc(watchUrl(p.provider_name, t.title, wp.link))}" target="_blank" rel="noopener" title="Open in ${esc(p.provider_name)}"><img src="${esc(T.img(p.logo_path, 'w92'))}" alt="${esc(p.provider_name)}"></a>`).join('')}</div></div>`).join('');
  const streams = ['flatrate', 'free', 'ads'].flatMap((k) => wp?.[k] || []);
  const seasons = type === 'tv' ? (d.seasons || []).filter((s) => s.season_number > 0) : [];
  const nextEp = d.next_episode_to_air;
  const cast = (d.credits?.cast || []).slice(0, 15);
  const releaseSoon = type === 'movie' && d.release_date && daysUntil(d.release_date) > 0;
  const base = { id, type, title: t.title, poster: t.poster, year: t.year };
  const it = store.getItem(type, id);
  const trailer = pickTrailer(d.videos?.results);
  // The service you picked comes first on the Watch button, even if TMDB doesn't list the title there.
  const picked = it?.watchOn || '';
  const mainProv = picked
    ? { provider_name: picked, logo_path: streams.find((p) => serviceKey(p.provider_name) === serviceKey(picked))?.logo_path || svcLogo(picked) }
    : streams[0];
  const svcOptions = watchOnOptions(picked, streams, await svcList);

  // Actions for this title page.
  Object.assign(actions, {
    'set-status': (el) => { store.upsertItem(base, { status: el.dataset.v }); toast(`Set to ${STATUS[el.dataset.v].name}`); redraw(); },
    rate: (el) => {
      const cur = store.getItem(type, id); const n = Number(el.dataset.v);
      const rating = cur?.rating === n ? 0 : n;
      store.upsertItem(base, cur ? { rating } : { rating, status: 'watched' });
      if (!cur) toast('Rated and added to Watched');
      redraw();
    },
    follow: () => { const cur = store.getItem(type, id); if (cur) store.upsertItem(base, { followed: !cur.followed }); redraw(); },
    remove: () => { store.removeItem(type, id); toast('Removed from your library'); redraw(); },
    'list-toggle': (el) => { store.toggleInList(base, el.dataset.v); redraw(); },
    'list-new': () => { newListOpen = true; redraw().then(() => $('#new-list')?.focus()); },
    'list-create': () => {
      const name = ($('#new-list')?.value || '').trim();
      try { store.createList(name); store.toggleInList(base, name); newListOpen = false; toast(`Added to ${name}`); } catch (e) { toast(e.message); }
      redraw();
    },
  });
  const names = store.listNames();
  const lists = it?.lists || [];
  const listChips = `<div class="chips">${names.map((n) => `<button class="chip" data-a="list-toggle" data-v="${esc(n)}" aria-pressed="${lists.includes(n)}">${lists.includes(n) ? '✓ ' : ''}${esc(n)}</button>`).join('')}
    ${newListOpen ? '' : '<button class="chip add-chip" data-a="list-new">+ New list</button>'}</div>
    ${newListOpen ? '<div class="name-edit" style="margin-top:8px"><input id="new-list" placeholder="List name, like Our shows" style="flex:1;width:auto"><button class="text-btn" data-a="list-create">Create</button></div>' : ''}`;
  const prog = type === 'tv' ? showProgress(it) : null;
  const info = type === 'tv' ? store.getShowInfo(id) : null;
  const eps = realEps(it);
  const seasonSeen = (n) => (it?.status === 'watched' && !eps.length ? (info?.seasons[n]?.aired || 0) : eps.filter((c) => c.startsWith(`${n}x`)).length);

  const body = `
    ${trailer ? heroTrailer(trailer.key, d.backdrop_path) : d.backdrop_path ? `<div class="backdrop"><img src="${esc(T.img(d.backdrop_path, 'w780'))}" alt=""></div>` : ''}
    <div class="hero">${cover(t)}<div style="min-width:0">
      <h3>${esc(t.title)}</h3>
      <div class="author">${esc([type === 'tv' ? 'TV' : 'Movie', t.year, runtime].filter(Boolean).join(' · '))}</div>
      ${genres ? `<div class="author">${esc(genres)}</div>` : ''}
      ${d.vote_average ? `<div class="series" style="margin-top:4px">TMDB ★ ${d.vote_average.toFixed(1)}/10</div>` : ''}
      ${type === 'tv' && d.status ? `<div class="series">${runTag({ type, id, runStatus: d.status }) || esc(d.status)}</div>` : ''}
      ${nextEp?.air_date ? `<span class="pill warn" style="margin-top:6px">S${nextEp.season_number} E${nextEp.episode_number} ${esc(inDays(nextEp.air_date))}</span>` : ''}
      ${releaseSoon ? `<span class="pill warn" style="margin-top:6px">Releases ${esc(inDays(d.release_date))}</span>` : ''}
      ${trailer ? `<button class="trailer-btn" data-a="trailer" data-v="${esc(trailer.key)}" data-t="${esc(t.title)}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l11-6.5z" fill="currentColor"/></svg>Trailer</button>` : ''}
    </div></div>

    <div class="label" style="margin-top:0">Status</div>
    <div class="status-pick">${Object.entries(STATUS).map(([k, s]) => `<button data-a="set-status" data-v="${k}" aria-pressed="${it?.status === k}"><span class="dot" style="background:${s.color}"></span>${s.name}</button>`).join('')}</div>
    <div class="label">Your rating</div>
    <div>${[1, 2, 3, 4, 5].map((n) => `<button class="star ${(it?.rating || 0) >= n ? 'on' : ''}" data-a="rate" data-v="${n}" aria-label="${n} star${n > 1 ? 's' : ''}">★</button>`).join('')}</div>
    <label class="label" for="watch-on" style="display:block">Where you watch it</label>
    <select id="watch-on" class="watch-on">${svcOptions}</select>
    <div class="label">Lists</div>${listChips}
    ${it ? `<div class="toggle-row" style="margin-top:12px"><div>Follow updates<small>${type === 'tv' ? 'New seasons and episodes show up in Alerts.' : 'The release date shows up in Alerts.'}</small></div><button class="switch" role="switch" aria-checked="${!!it.followed}" aria-label="Follow updates" data-a="follow"></button></div>` : ''}

    ${d.tagline ? `<p class="author" style="margin:16px 0 4px"><i>${esc(d.tagline)}</i></p>` : ''}
    <p style="margin:${d.tagline ? '0' : '16px'} 0 0">${esc(d.overview || 'No overview available.')}</p>

    ${seasons.length ? `<div class="label">Seasons</div>
      ${prog?.aired && prog.seen ? `<div class="card">${progressHtml(it)}</div>` : ''}
      <div class="seasons">${seasons.map((s) => {
        const aired = info?.seasons[s.season_number]?.aired ?? 0;
        const got = Math.min(seasonSeen(s.season_number), aired || Infinity);
        const rel = aired ? releaseLine(aired, s.episode_count, nextEp?.season_number === s.season_number ? nextEp : null) : '';
        return `<a class="season-row" href="#/season/${id}/${s.season_number}">${cover({ title: s.name, poster: s.poster_path || t.poster, type: 'tv', year: s.air_date?.slice(0, 4) || '' }, '', 'w154')}
        <div class="meta"><span class="title">${esc(s.name)}</span>
          <span class="author">${s.episode_count || '?'} episodes${s.air_date ? ` · ${esc(daysUntil(s.air_date) > 0 ? `premieres ${fmtDate(s.air_date)}` : s.air_date.slice(0, 4))}` : ' · date TBA'}</span>
          ${rel ? `<span class="pill warn release">${esc(rel)}</span>` : ''}
          ${aired ? `${bar(got, aired)}<span class="series">${got === aired ? '✓ Watched' : `${got} of ${aired} watched`}</span>` : ''}</div><span class="chev">›</span></a>`;
      }).join('')}</div>` : ''}

    <div class="label">Where to watch</div>
    <div class="card">${mainProv ? `<a class="primary watch-btn" href="${esc(watchUrl(mainProv.provider_name, t.title, wp?.link))}" target="_blank" rel="noopener">${mainProv.logo_path ? `<img src="${esc(T.img(mainProv.logo_path, 'w92'))}" alt="">` : ''}Watch on ${esc(mainProv.provider_name)}</a>
      <p class="author" style="margin:6px 0 10px">${groups ? `Tap any logo to open the ${type === 'tv' ? 'show' : 'movie'} in that service.` : ''}</p>` : ''}${groups || `<p class="author" style="margin:0">No streaming info for region ${esc(region)} yet.</p>`}
      <div class="srcnote">Streaming info from <a href="https://www.justwatch.com" target="_blank" rel="noopener">JustWatch</a> via TMDB · ${esc(region)}</div></div>

    ${cast.length ? `<div class="label">Cast</div><div class="cast">${cast.map((c) => `<div>${c.profile_path ? `<img loading="lazy" src="${esc(T.img(c.profile_path, 'w185'))}" alt="">` : '<span class="ph"></span>'}<b>${esc(c.name)}</b><br><span>${esc(c.character || '')}</span></div>`).join('')}</div>` : ''}
    ${it ? '<button class="danger-btn" style="margin-top:18px" data-a="remove">Remove from library</button>' : ''}
    <div class="srcnote"><a href="https://www.themoviedb.org/${type}/${id}" target="_blank" rel="noopener">View on TMDB ↗</a></div>`;
  return { top, body, after: () => {
    $('#watch-on')?.addEventListener('change', (e) => {
      const isNew = !store.getItem(type, id);
      store.upsertItem(base, { watchOn: e.target.value });
      toast(!e.target.value ? 'Service cleared' : `Set to ${e.target.value}${isNew ? ' and added to Watchlist' : ''}`);
      redraw();
    });
    $('#new-list')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') actions['list-create'](); if (e.key === 'Escape') { newListOpen = false; redraw(); } });
  } };
}

// Choices for "Where you watch it": services that stream the title now, then the ones you have, then the rest.
// `lists` is [allServices(), selectedServices()], or null when they can't be loaded.
function watchOnOptions(picked, streams, lists) {
  const pickedKey = picked && serviceKey(picked);
  const used = new Set();
  const group = (label, names) => {
    const opts = names.filter((n) => { const k = serviceKey(n); return !used.has(k) && used.add(k); });
    return opts.length ? `<optgroup label="${label}">${opts.map((n) => `<option value="${esc(n)}" ${serviceKey(n) === pickedKey ? 'selected' : ''}>${esc(n)}</option>`).join('')}</optgroup>` : '';
  };
  const mine = lists ? lists[1].map((p) => p.name) : [];
  const rest = (lists ? lists[0].ordered.map((p) => p.name) : T.KNOWN_SERVICES.map((k) => k.names[0])).sort((a, b) => a.localeCompare(b));
  const groups = group('Streaming it now', streams.map((p) => T.baseServiceName(p.provider_name))) + group('Your services', mine) + group('Other services', rest);
  // Keep a choice made on another phone even if this one doesn't list that service.
  const extra = picked && !used.has(pickedKey) ? `<option value="${esc(picked)}" selected>${esc(picked)}</option>` : '';
  return `<option value="">Not set</option>${extra}${groups}`;
}

let newListOpen = false;

// ---------- Season: every episode, with a check on the ones you've watched ----------
let openOverview = new Set();
async function renderSeason(r) {
  const id = Number(r.args[0]); const n = Number(r.args[1]);
  if (!id || Number.isNaN(n)) { location.hash = '#/home'; return {}; }
  const [show, season] = await Promise.all([T.tvLite(id), T.tmdb(`/tv/${id}/season/${n}`)]);
  store.saveShowInfo(show);
  const t = remember(T.norm(show, 'tv'));
  const base = { id, type: 'tv', title: t.title, poster: t.poster, year: t.year };
  const it = store.getItem('tv', id);
  const info = store.getShowInfo(id);
  const today = isoDay();
  const episodes = season.episodes || [];
  const allDone = it?.status === 'watched' && !realEps(it).length;
  const watched = (e) => allDone ? (e.air_date && e.air_date <= today) : !!it?.eps?.includes(`${n}x${e.episode_number}`);
  const airedCodes = episodes.filter((e) => e.air_date && e.air_date <= today).map((e) => `${n}x${e.episode_number}`);
  const seenHere = episodes.filter(watched).length;
  const nextUp = episodes.find((e) => !(e.air_date && e.air_date <= today));
  const rel = releaseLine(airedCodes.length, Math.max(episodes.length, info?.seasons[n]?.count || 0), nextUp);
  const minsLeft = episodes.filter((e) => e.air_date && e.air_date <= today && !watched(e)).reduce((m, e) => m + (e.runtime || info?.runtime || 0), 0);
  // If the show was marked Watched without episode detail, write the full list out before changing one.
  const expand = () => {
    if (!allDone || !info) return;
    const codes = [];
    for (const [sn, si] of Object.entries(info.seasons)) for (let k = 1; k <= si.aired; k++) codes.push(`${sn}x${k}`);
    store.setEpisodes(base, codes, true, info.aired);
  };
  Object.assign(actions, {
    ep: (el) => {
      expand();
      const code = el.dataset.v; const on = !store.getItem('tv', id)?.eps?.includes(code);
      const after = store.setEpisodes(base, [code], on, store.getShowInfo(id)?.aired);
      if (on && after.status === 'watched') toast(`All caught up on ${t.title}`);
      redraw();
    },
    'season-all': (el) => { expand(); store.setEpisodes(base, airedCodes, el.dataset.v === 'on', store.getShowInfo(id)?.aired); redraw(); },
    'ep-more': (el) => { const k = el.dataset.v; openOverview.has(k) ? openOverview.delete(k) : openOverview.add(k); el.classList.toggle('open'); },
  });
  const top = `<button class="icon-btn" data-a="back">‹ Back</button><h2>${esc(season.name || `Season ${n}`)}</h2>`;
  const runtime = (m) => (m ? (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`) : '');
  const body = `
    <a class="season-head" href="#/title/tv/${id}">${cover(t, '', 'w154')}<div class="meta"><span class="title">${esc(t.title)}</span>
      <span class="author">${esc([season.name, season.air_date?.slice(0, 4), `${episodes.length} episodes`].filter(Boolean).join(' · '))}</span>
      ${airedCodes.length ? `${bar(seenHere, airedCodes.length)}<span class="series">${seenHere} of ${airedCodes.length} watched${minsLeft && seenHere < airedCodes.length ? ` · ${fmtTime(minsLeft)} left` : ''}</span>` : ''}</div></a>
    ${rel ? `<span class="pill warn release">${esc(rel)}</span>` : ''}
    ${season.overview ? `<p class="author" style="margin:10px 0 0">${esc(season.overview)}</p>` : ''}
    ${airedCodes.length ? `<button class="ghost-btn" style="border-style:solid;margin:12px 0 4px" data-a="season-all" data-v="${seenHere >= airedCodes.length ? 'off' : 'on'}">${seenHere >= airedCodes.length ? 'Mark season unwatched' : 'Mark season watched'}</button>` : ''}
    <div class="eps">${episodes.map((e) => {
      const code = `${n}x${e.episode_number}`;
      const aired = e.air_date && e.air_date <= today;
      const w = watched(e);
      const still = T.img(e.still_path || show.backdrop_path, 'w300');
      const meta = [e.air_date ? (aired ? fmtDate(e.air_date) : `Airs ${fmtDate(e.air_date)} · ${inDays(e.air_date)}`) : 'Date TBA', runtime(e.runtime), e.vote_average ? `★ ${e.vote_average.toFixed(1)}` : ''].filter(Boolean).join(' · ');
      return `<div class="ep ${w ? 'seen' : ''}">
        <button class="still" ${aired ? `data-a="ep" data-v="${code}"` : 'disabled'} aria-label="${w ? 'Mark not watched' : 'Mark watched'}: episode ${e.episode_number}">
          ${still ? `<img src="${esc(still)}" alt="" loading="lazy">` : ''}<span class="ep-num">E${e.episode_number}</span>${w ? `<span class="check">${CHECK_SVG}</span>` : ''}</button>
        <div class="meta"><span class="title">${e.episode_number}. ${esc(e.name || `Episode ${e.episode_number}`)}</span>
          <span class="author">${esc(meta)}</span>
          ${e.overview ? `<p class="ep-ov ${openOverview.has(code) ? 'open' : ''}" data-a="ep-more" data-v="${code}">${esc(e.overview)}</p>` : ''}
          ${aired ? `<button class="text-btn" data-a="ep" data-v="${code}">${w ? '✓ Watched' : 'Mark watched'}</button>` : ''}</div></div>`;
    }).join('') || '<p class="author">No episode details yet.</p>'}</div>`;
  return { top, body };
}

// ---------- Your lists ----------
let renaming = null;
let confirmDelete = null;
let haRestoreArmed = false;
Object.assign(actions, {
  'mylist-open': (el) => { location.hash = `#/list/${encodeURIComponent(el.dataset.v)}`; },
  'mylist-create': () => { try { store.createList($('#ml-new').value); toast('List created'); } catch (e) { toast(e.message); } redraw(); },
  'mylist-rename': (el) => { renaming = el.dataset.v; confirmDelete = null; redraw().then(() => $('#ml-rename')?.focus()); },
  'mylist-save': () => {
    try { store.renameList(renaming, $('#ml-rename').value); renaming = null; } catch (e) { toast(e.message); }
    redraw();
  },
  'mylist-cancel': () => { renaming = null; confirmDelete = null; redraw(); },
  'mylist-delete': (el) => {
    if (confirmDelete !== el.dataset.v) { confirmDelete = el.dataset.v; redraw(); return; }
    store.deleteList(el.dataset.v); confirmDelete = null; toast('List deleted. The titles stay in your library.'); redraw();
  },
});
function renderMyLists() {
  const names = store.listNames();
  const items = store.listItems();
  const top = '<button class="icon-btn" data-a="back">‹ Lists</button><h2>Edit lists</h2>';
  const body = `<p class="author" style="margin:0 0 10px">Make as many lists as you like, such as one for you, one for your wife, and one you watch together. A title can be on more than one list. Add titles from each title's page.</p>
    <div class="card"><h3>New list</h3><div class="name-edit"><input id="ml-new" placeholder="List name" style="flex:1;width:auto"><button class="text-btn" data-a="mylist-create">Create</button></div></div>
    ${names.length ? names.map((n) => {
      const on = items.filter((i) => i.lists?.includes(n));
      const shows = on.filter((i) => i.type === 'tv').length;
      return `<div class="list-row">${renaming === n
        ? `<div class="name-edit" style="flex:1"><input id="ml-rename" value="${esc(n)}" style="flex:1;width:auto"><button class="text-btn" data-a="mylist-save">Save</button><button class="text-btn" data-a="mylist-cancel" style="color:var(--muted)">Cancel</button></div>`
        : `<button class="list-name" data-a="mylist-open" data-v="${esc(n)}"><b>${esc(n)}</b><span class="author">${shows} show${shows === 1 ? '' : 's'} · ${on.length - shows} movie${on.length - shows === 1 ? '' : 's'}</span></button>
          <button class="text-btn" data-a="mylist-rename" data-v="${esc(n)}">Rename</button>
          <button class="text-btn" style="color:var(--red)" data-a="mylist-delete" data-v="${esc(n)}">${confirmDelete === n ? 'Tap again to delete' : 'Delete'}</button>`}</div>`;
    }).join('') : '<div class="empty-note">No lists yet. Create one above.</div>'}`;
  return { top, body, after: () => {
    $('#ml-new')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') actions['mylist-create'](); });
    $('#ml-rename')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') actions['mylist-save'](); if (e.key === 'Escape') actions['mylist-cancel'](); });
  } };
}

// ---------- Lists tab: a card for each list ----------
function renderLists() {
  const names = store.listNames();
  const items = store.listItems();
  const top = `<h2>Lists</h2>${names.length ? '<a class="icon-btn" href="#/mylists">Edit</a>' : ''}<a class="plus-btn" href="#/mylists" aria-label="New list">+</a>`;
  if (!names.length) {
    return { top, body: `${libraryCard(items)}<div class="empty-state"><h3>No lists yet</h3><p>Make lists for anything you like, such as one for you, one for your wife, and one you watch together.</p><a class="primary" href="#/mylists">Make a list</a></div>` };
  }
  const body = `<div class="list-cards">${names.map((n) => {
    const on = items.filter((i) => i.lists?.includes(n));
    const shows = on.filter((i) => i.type === 'tv').length;
    const watching = on.filter((i) => i.status === 'watching').length;
    const toWatch = on.filter((i) => i.status === 'watchlist').length;
    return `<a class="list-card" data-list="${esc(n)}" href="#/list/${encodeURIComponent(n)}">
      <span class="fan">${on.length ? on.slice(0, 4).map((it, i) => cover(it, `--i:${i}`, 'w154')).join('') : '<span class="cover empty-cover" style="--i:0"></span>'}</span>
      <span class="meta"><span class="title">${esc(n)}</span>
        <span class="author">${shows} show${shows === 1 ? '' : 's'} · ${on.length - shows} movie${on.length - shows === 1 ? '' : 's'}</span>
        ${on.length ? `<span class="series">${watching} watching · ${toWatch} to watch</span>` : '<span class="series">Empty</span>'}</span>
      <span class="chev" aria-hidden="true">›</span></a>`;
  }).join('')}${libraryCard(items)}</div>${names.length > 1 ? '<p class="muted-note" style="text-align:center">Press and hold a list to drag it up or down.</p>' : ''}`;
  return { top, body, after: () => enableListDrag($('.list-cards')) };
}

// Press and hold a list card for half a second, then drag it up or down to reorder.
function enableListDrag(box) {
  if (!box) return;
  let card = null, timer = null, startY = 0, lastY = 0, dragging = false, justDragged = false;
  const cards = () => [...box.querySelectorAll('.list-card[data-list]')];
  const yOf = (e) => (e.touches ? e.touches[0].clientY : e.clientY);
  const cancel = () => { clearTimeout(timer); timer = null; if (!dragging) card = null; };
  const start = (e) => {
    const c = e.target.closest('.list-card[data-list]');
    if (!c || (e.button !== undefined && e.button !== 0)) return;
    card = c; startY = lastY = yOf(e);
    timer = setTimeout(() => {
      dragging = true;
      card.classList.add('dragging'); box.classList.add('sorting');
      navigator.vibrate?.(15);
    }, 450);
  };
  const move = (e) => {
    if (!card) return;
    lastY = yOf(e);
    if (!dragging) { if (Math.abs(lastY - startY) > 8) cancel(); return; }
    e.preventDefault();
    card.style.transform = `translateY(${lastY - startY}px)`;
    const mid = card.getBoundingClientRect().top + card.offsetHeight / 2;
    const list = cards();
    const i = list.indexOf(card);
    const prev = list[i - 1], next = list[i + 1];
    const swap = (target, before) => {
      const top0 = card.offsetTop;
      before ? box.insertBefore(card, target) : target.after(card);
      startY += card.offsetTop - top0;
      card.style.transform = `translateY(${lastY - startY}px)`;
    };
    if (prev && mid < prev.getBoundingClientRect().top + prev.offsetHeight / 2) swap(prev, true);
    else if (next && mid > next.getBoundingClientRect().top + next.offsetHeight / 2) swap(next, false);
  };
  const end = () => {
    clearTimeout(timer); timer = null;
    if (dragging && card) {
      card.style.transform = ''; card.classList.remove('dragging'); box.classList.remove('sorting');
      justDragged = true; setTimeout(() => { justDragged = false; }, 400);
      store.setListOrder(cards().map((c) => c.dataset.list));
    }
    dragging = false; card = null;
  };
  box.addEventListener('touchstart', start, { passive: true });
  box.addEventListener('touchmove', move, { passive: false });
  box.addEventListener('touchend', end); box.addEventListener('touchcancel', end);
  box.addEventListener('mousedown', start);
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', end, { once: false });
  box.addEventListener('click', (e) => { if (justDragged) { e.preventDefault(); e.stopPropagation(); } }, true);
  box.addEventListener('contextmenu', (e) => { if (e.target.closest('.list-card[data-list]')) e.preventDefault(); });
  box.addEventListener('dragstart', (e) => e.preventDefault());
}
// The whole library, as the last card on the Lists screen.
function libraryCard(items) {
  const shows = items.filter((i) => i.type === 'tv').length;
  const watching = items.filter((i) => i.status === 'watching').length;
  const toWatch = items.filter((i) => i.status === 'watchlist').length;
  return `<a class="list-card lib-card" href="#/library">
    <span class="fan">${items.length ? items.slice(0, 4).map((it, i) => cover(it, `--i:${i}`, 'w154')).join('') : '<span class="cover empty-cover" style="--i:0"></span>'}</span>
    <span class="meta"><span class="title">Library</span>
      <span class="author">Everything you've added: ${shows} show${shows === 1 ? '' : 's'} · ${items.length - shows} movie${items.length - shows === 1 ? '' : 's'}</span>
      <span class="series">${watching} watching · ${toWatch} to watch</span></span>
    <span class="chev" aria-hidden="true">›</span></a>`;
}

// ---------- Open a title in a streaming service ----------
// Services don't share title links with other apps, so each one opens its own search for the title.
// That opens the service's app on phones that have it. Anything unknown falls back to the JustWatch page on TMDB.
const WATCH_SEARCH = [
  [/^netflix/, 'https://www.netflix.com/search?q='],
  [/amazon prime|prime video|amazon video/, 'https://www.amazon.com/s?i=instant-video&k='],
  [/disney/, 'https://www.disneyplus.com/search?q='],
  [/^(hbo )?max|hbo/, 'https://play.hbomax.com/search?q='],
  [/^hulu/, 'https://www.hulu.com/search?q='],
  [/apple tv/, 'https://tv.apple.com/search?term='],
  [/paramount/, 'https://www.paramountplus.com/search/?q='],
  [/peacock/, 'https://www.peacocktv.com/search?q='],
  [/^tubi/, 'https://tubitv.com/search/'],
  [/pluto/, 'https://pluto.tv/search/details?query='],
  [/youtube tv/, 'https://tv.youtube.com/search?q='],
  [/youtube/, 'https://www.youtube.com/results?search_query='],
  [/crunchyroll/, 'https://www.crunchyroll.com/search?q='],
  [/roku/, 'https://therokuchannel.roku.com/search/'],
  [/fandango|vudu/, 'https://athome.fandango.com/content/search?searchString='],
  [/google play/, 'https://play.google.com/store/search?c=movies&q='],
  [/amc/, 'https://www.amcplus.com/search?q='],
  [/starz/, 'https://www.starz.com/us/en/search?q='],
  [/mgm|epix/, 'https://www.mgmplus.com/search?q='],
  [/angel/, 'https://www.angel.com/search?q='],
  [/shudder/, 'https://www.shudder.com/search?q='],
  [/britbox/, 'https://www.britbox.com/us/search?q='],
  [/plex/, 'https://watch.plex.tv/search?q='],
];
function watchUrl(provider, title, fallback) {
  const name = String(provider).toLowerCase();
  const hit = WATCH_SEARCH.find(([re]) => re.test(name));
  return hit ? hit[1] + encodeURIComponent(title) : (fallback || `https://www.justwatch.com/us/search?q=${encodeURIComponent(title)}`);
}

// ---------- Streaming services: which titles in your library stream where ----------
// Kept on this device: { region, items: { "tv:1": { t, s: [service key] } }, services: { key: { name, logo, priority } } }
const WHERE_KEY = 'wt.where';
const WHERE_DAYS = 7;
let whereData = (() => { try { return JSON.parse(localStorage.getItem(WHERE_KEY) || 'null'); } catch { return null; } })();
// v0.8.2: re-key saved services so variants ("Paramount+ with Showtime") count as the main service.
if (whereData && whereData.v !== 2) {
  try {
    const old = whereData.services || {};
    const svcs = {};
    for (const [k, v] of Object.entries(old)) {
      const nk = T.serviceKey(v.name || k);
      if (!svcs[nk] || (v.priority ?? 999) < (svcs[nk].priority ?? 999)) svcs[nk] = { ...v, name: T.baseServiceName(v.name || k) };
    }
    for (const it of Object.values(whereData.items || {})) it.s = [...new Set((it.s || []).map((k) => T.serviceKey(old[k]?.name || k)))];
    whereData.services = svcs; whereData.v = 2;
  } catch { whereData = null; }
}
function whereStore() {
  const region = store.getSettings().region;
  if (!whereData || whereData.region !== region) whereData = { v: 2, region, items: {}, services: {} };
  return whereData;
}
const saveWhereStore = () => { try { localStorage.setItem(WHERE_KEY, JSON.stringify(whereData)); } catch { /* ignore */ } };
// "Netflix Standard with Ads" and "Paramount+ Amazon Channel" count as Netflix and Paramount+.
const serviceKey = T.serviceKey;
function saveWhere(type, id, wp, { persist = true } = {}) {
  const w = whereStore();
  const names = new Map();
  for (const k of ['flatrate', 'free', 'ads']) for (const p of wp?.[k] || []) {
    const key = serviceKey(p.provider_name);
    if (!names.has(key)) names.set(key, p);
    const prev = w.services[key];
    const plain = T.baseServiceName(p.provider_name) === p.provider_name.trim();
    if (!prev || (plain && !prev.plain) || (plain === !!prev.plain && (p.display_priority ?? 999) < (prev.priority ?? 999))) w.services[key] = { name: T.baseServiceName(p.provider_name), logo: p.logo_path, priority: p.display_priority ?? 999, plain };
  }
  w.items[`${type}:${id}`] = { t: Date.now(), s: [...names.keys()] };
  if (persist) saveWhereStore();
}
// Where TMDB says a title streams, plus the service you picked for it.
const whereOf = (it) => {
  const s = whereStore().items[`${it.type}:${it.id}`]?.s || [];
  return it.watchOn ? [...new Set([serviceKey(it.watchOn), ...s])] : s;
};
const svcLogo = (name) => { const k = serviceKey(name); return whereServices()[k]?.logo || T.cachedProviders().find((p) => serviceKey(p.name) === k)?.logo || ''; };
const whereServices = () => whereStore().services;
let whereBusy = null;
// Look up where every library title streams (a few at a time), refreshing ones older than a week.
function updateWhere() {
  if (whereBusy || !store.getSettings().tmdbKey) return whereBusy;
  const w = whereStore();
  const todo = store.listItems().filter((it) => !w.items[it.key] || Date.now() - w.items[it.key].t > WHERE_DAYS * 864e5);
  if (!todo.length) return null;
  whereProgress = { done: 0, total: todo.length };
  let i = 0;
  whereBusy = Promise.all(Array.from({ length: 4 }, async () => {
    while (i < todo.length) {
      const it = todo[i++];
      try { const d = await T.tmdb(`/${it.type}/${it.id}/watch/providers`); saveWhere(it.type, it.id, d.results?.[w.region], { persist: false }); } catch { /* try again next time */ }
      whereProgress.done++;
      const line = $id('where-line'); if (line) line.textContent = `Checking where your titles stream… ${whereProgress.done} of ${whereProgress.total}`;
    }
  })).then(() => { saveWhereStore(); whereBusy = null; whereProgress = null; if (['services', 'service'].includes(current.name)) redraw(); });
  return whereBusy;
}
let whereProgress = null;
Object.assign(actions, { 'where-refresh': () => { const w = whereStore(); for (const k of Object.keys(w.items)) w.items[k].t = 0; updateWhere(); redraw(); } });

// The services you picked under Me, as { key, name, logo }.
const NONE_SVC = '__none';
async function myServices() {
  try { return (await T.selectedServices()).map((p) => ({ key: serviceKey(p.name), name: p.name, logo: p.logo })); } catch { return []; }
}
async function renderServices() {
  const top = '<h2>Services</h2><button class="icon-btn" data-a="where-refresh">↻ Refresh</button>';
  if (!store.getSettings().tmdbKey) return { top, body: errorBox(new T.MissingKeyError()) };
  updateWhere();
  const items = store.listItems();
  const mine = await myServices();
  const keys = new Set(mine.map((m) => m.key));
  const cards = mine.map((m) => [m.key, items.filter((it) => whereOf(it).includes(m.key)), m]);
  const none = items.filter((it) => !whereOf(it).some((k) => keys.has(k)));
  const checking = whereProgress ? `<p class="muted-note" id="where-line">Checking where your titles stream… ${whereProgress.done} of ${whereProgress.total}</p>` : '';
  const card = (k, list, s, href) => {
      const shows = list.filter((i) => i.type === 'tv').length;
      const watching = list.filter((i) => i.status === 'watching').length;
      const toWatch = list.filter((i) => i.status === 'watchlist').length;
      const mins = list.reduce((n, it) => n + (showProgress(it)?.mins || 0), 0);
      return `<a class="svc-card${k === NONE_SVC ? ' none-card' : ''}" href="${href}">
        <span class="svc-head">${s.logo ? `<img src="${esc(T.img(s.logo, 'w92'))}" alt="">` : k === NONE_SVC ? '<span class="svc-none-icon" aria-hidden="true">?</span>' : ''}<span class="meta"><span class="title">${esc(s.name)}</span>
          <span class="author">${list.length} title${list.length === 1 ? '' : 's'} · ${shows} show${shows === 1 ? '' : 's'} · ${list.length - shows} movie${list.length - shows === 1 ? '' : 's'}</span></span><span class="chev" aria-hidden="true">›</span></span>
        <span class="svc-strip">${list.slice(0, 6).map((it) => cover(it, '', 'w154')).join('')}</span>
        <span class="svc-stats"><span><b>${watching}</b> watching</span><span><b>${toWatch}</b> to watch</span>${mins ? `<span><b>${fmtTime(mins)}</b> left</span>` : ''}</span></a>`;
  };
  const body = `${checking}<p class="author" style="margin:0 0 10px">The titles in your library on each service you have. Pick your services under <a href="#/me">Me</a>.</p>
    ${mine.length ? '' : '<div class="empty-note">You haven\'t picked any services yet. Go to <a href="#/me">Me</a> and tap the ones you have.</div>'}
    <div class="svc-cards">${cards.map(([k, list, s]) => card(k, list, s, `#/service/${encodeURIComponent(k)}`)).join('')}
    ${none.length ? card(NONE_SVC, none, { name: 'No selected services' }, `#/service/${NONE_SVC}`) : ''}</div>
    <div class="srcnote">Streaming info from <a href="https://www.justwatch.com" target="_blank" rel="noopener">JustWatch</a> via TMDB · ${esc(whereStore().region)}</div>`;
  return { top, body };
}

// ---------- Trailers (YouTube, from TMDB) ----------
// Best pick: an official YouTube trailer in your language, then any trailer, then a teaser.
function pickTrailer(videos = []) {
  const yt = videos.filter((v) => v.site === 'YouTube' && v.key);
  const lang = (store.getSettings().language || 'en-US').slice(0, 2);
  const score = (v) => (v.type === 'Trailer' ? 4 : v.type === 'Teaser' ? 2 : 0) + (v.official ? 2 : 0) + (v.iso_639_1 === lang ? 1 : 0);
  return yt.filter((v) => ['Trailer', 'Teaser'].includes(v.type)).sort((a, b) => score(b) - score(a) || String(b.published_at).localeCompare(String(a.published_at)))[0] || null;
}
// The trailer plays muted at the top of a title page, where the backdrop picture was.
// Phones only allow muted autoplay; tap the player for sound. Reduce motion turns autoplay off.
function heroTrailer(key, backdrop) {
  const k = encodeURIComponent(key);
  const auto = matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 1;
  return `<div class="backdrop hero-trailer">${backdrop ? `<img src="${esc(T.img(backdrop, 'w780'))}" alt="">` : ''}
    <iframe src="https://www.youtube.com/embed/${k}?autoplay=${auto}&mute=1&playsinline=1&loop=1&playlist=${k}&rel=0&modestbranding=1" title="Trailer" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe></div>`;
}
function closeTrailer() { $id('trailer')?.remove(); document.removeEventListener('keydown', trailerKey); }
const trailerKey = (e) => { if (e.key === 'Escape') closeTrailer(); };
Object.assign(actions, {
  trailer: (el) => {
    closeTrailer();
    const key = encodeURIComponent(el.dataset.v);
    const wrap = document.createElement('div');
    wrap.id = 'trailer'; wrap.className = 'trailer'; wrap.setAttribute('role', 'dialog'); wrap.setAttribute('aria-label', `Trailer: ${el.dataset.t}`);
    wrap.innerHTML = `<div class="trailer-box"><div class="trailer-bar"><b>${esc(el.dataset.t)}</b><button class="icon-btn" data-a="trailer-close" aria-label="Close trailer">✕ Close</button></div>
      <div class="trailer-frame"><iframe src="https://www.youtube.com/embed/${key}?autoplay=1&playsinline=1&rel=0" title="Trailer" allow="autoplay; encrypted-media; picture-in-picture; fullscreen; web-share" allowfullscreen></iframe></div>
      <div class="trailer-foot"><span>Tap the cast icon in the player, or open it in the YouTube app to cast or AirPlay to your TV.</span>
      <a class="cast-btn" href="https://www.youtube.com/watch?v=${key}" target="_blank" rel="noopener"><svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M21 3H3a2 2 0 0 0-2 2v3h2V5h18v14h-7v2h7a2 2 0 0 0 2-2V5a2 2 0 0 0-2-2zM1 18v3h3a3 3 0 0 0-3-3zm0-4v2a5 5 0 0 1 5 5h2a7 7 0 0 0-7-7zm0-4v2a9 9 0 0 1 9 9h2A11 11 0 0 0 1 10z"/></svg>Cast with YouTube</a></div></div>`;
    wrap.addEventListener('click', (e) => { if (e.target === wrap) closeTrailer(); });
    document.body.appendChild(wrap);
    document.addEventListener('keydown', trailerKey);
  },
  'trailer-close': () => closeTrailer(),
});
window.addEventListener('hashchange', closeTrailer);

// ---------- Alerts ----------
function renderAlerts() {
  const cache = store.getUpdatesCache();
  const seenKeys = store.getLibrary().seenUpdates;
  const any = cache.entries.some((e) => !seenKeys[e.key]);
  const top = `<h2>Alerts</h2>${any ? '<button class="icon-btn" data-a="mark-read">Mark all read</button>' : ''}`;
  const row = (e) => `<a class="notif ${seenKeys[e.key] ? '' : 'unread'}" href="#/title/${e.itemType}/${e.id}" data-key="${esc(e.key)}">${cover({ title: e.title, poster: e.poster, type: e.itemType, id: e.id }, '', 'w92')}
      <div class="txt"><strong>${esc(e.title)}</strong><div>${esc(e.what)}</div><div class="when">${esc(fmtDate(e.date))}${e.date ? ` · ${esc(inDays(e.date))}` : ''}</div></div>${e.upcoming ? countdown(daysUntil(e.date)) : ''}</a>`;
  const upcoming = cache.entries.filter((e) => e.upcoming);
  const recent = cache.entries.filter((e) => !e.upcoming);
  const followed = store.listItems().filter((i) => i.followed).length;
  let body = '';
  if (upcoming.length) body += '<div class="section-h">Coming up</div>' + upcoming.map(row).join('');
  if (recent.length) body += '<div class="section-h">Recently released</div>' + recent.map(row).join('');
  if (!cache.entries.length) body += `<div class="empty-state"><p>${followed ? 'No new seasons, episodes or releases for the titles you follow right now.' : "Add movies and shows to your Library and you'll get alerts here for new seasons, episodes and releases."}</p></div>`;
  if (cache.failures) body += `<p class="muted-note">${cache.failures} title(s) couldn't be checked. They'll be retried next time.</p>`;
  body += `<p class="muted-note">${cache.checkedAt ? `Checked ${new Date(cache.checkedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : 'Not checked yet'} · following ${followed} · <button class="text-btn" data-a="refresh">Check now</button></p>`;
  return {
    top, body,
    after: () => $$('.notif').forEach((a) => a.addEventListener('click', () => store.markUpdatesSeen([a.dataset.key]))),
  };
}

// ---------- Me ----------
let editingName = false;
let traktPreview = null; // { items, summary }
let importing = null;    // { done, total }
async function fillDetails(items) {
  const todo = items.filter((i) => !i.poster);
  importing = { done: 0, total: todo.length }; redraw();
  const patches = [];
  let i = 0;
  const worker = async () => {
    while (i < todo.length) {
      const it = todo[i++];
      try {
        const d = await T.tmdb(`/${it.type}/${it.id}`);
        const n = T.norm(d, it.type);
        patches.push([`${it.type}:${it.id}`, { poster: n.poster, title: n.title, year: n.year }]);
      } catch { /* leave it; the colored title card shows instead */ }
      importing.done++;
      if (importing.done % 10 === 0) { const line = $id('import-line'); if (line) line.textContent = `Getting posters… ${importing.done} of ${importing.total}`; }
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  store.patchQuietly(patches);
  importing = null;
}
Object.assign(actions, {
  'trakt-pick': () => {
    const inp = Object.assign(document.createElement('input'), { type: 'file', accept: '.zip,application/zip,application/json,.json', multiple: true });
    inp.onchange = async () => {
      const fs = [...(inp.files || [])]; if (!fs.length) return;
      try {
        let files = {};
        for (const f of fs) {
          if (/\.zip$/i.test(f.name) || f.type.includes('zip')) Object.assign(files, await readZip(await f.arrayBuffer()));
          else files[f.name] = await f.text();
        }
        const items = parseTrakt(files);
        if (!items.length) throw new Error('No movies or shows found in that file.');
        traktPreview = { items, summary: summarize(items), lists: [...new Set(items.flatMap((i) => i.lists))] };
        redraw();
      } catch (e) { toast(e.message, 5000); }
    };
    inp.click();
  },
  'trakt-cancel': () => { traktPreview = null; redraw(); },
  'trakt-go': async () => {
    if (!traktPreview) return;
    const { items } = traktPreview;
    traktPreview = null;
    const r = store.bulkImport(items);
    toast(`Imported ${r.added} new title${r.added === 1 ? '' : 's'}${r.updated ? `, updated ${r.updated}` : ''}.`, 4000);
    await fillDetails(store.listItems().filter((i) => items.some((x) => x.type === i.type && x.id === i.id)));
    try { await checkUpdates({ force: true }); } catch { /* shown in Alerts */ }
    redraw();
  },
});
Object.assign(actions, {
  'genre-toggle': (el) => {
    const cur = new Set(store.getSettings().genres || []);
    const n = el.dataset.v;
    cur.has(n) ? cur.delete(n) : cur.add(n);
    store.saveSettings({ genres: [...cur] });
    el.setAttribute('aria-pressed', String(cur.has(n)));
  },
  'edit-name': () => { editingName = true; redraw().then(() => $('#name')?.focus()); },
  'save-name': () => { store.saveSettings({ name: ($('#name')?.value || '').trim() }); editingName = false; redraw(); },
  svc: async (el) => {
    const id = Number(el.dataset.id);
    let ids = [];
    try { ids = (await T.selectedServices()).map((p) => p.id); } catch { /* offline */ }
    const on = ids.includes(id);
    const next = on ? ids.filter((x) => x !== id) : [...ids, id];
    store.saveSettings({ services: next });
    $$(`.pin-grid button[data-id="${id}"]`).forEach((b) => b.setAttribute('aria-pressed', String(!on)));
    $$('.svc-count').forEach((n) => { n.textContent = svcCount(next.length); });
  },
  'sign-in': async () => { try { await sync.signIn(); await sync.syncNow(); toast('Signed in. Your lists are backed up.'); } catch (e) { toast(e.message, 4000); } redraw(); },
  'sync-now': async () => { try { await sync.syncNow({ interactive: true }); toast('Synced'); } catch (e) { toast(e.message, 4000); } redraw(); },
  'sign-out': () => { sync.signOut(); redraw(); },
  'ha-restore': async () => {
    if (!haRestoreArmed) { haRestoreArmed = true; redraw(); setTimeout(() => { haRestoreArmed = false; }, 8000); return; }
    haRestoreArmed = false;
    try { await sync.sharedRestore(); toast('This device now matches the shared list'); } catch (e) { toast(e.message, 4000); } redraw();
  },
  // The installed app signs in on Home Assistant's own page, which sends you back here.
  'hub-in': () => { try { Hub.signIn($('#hub-url')?.value); } catch (e) { toast(e.message, 4000); } },
  'hub-out': () => { sync.hubSignOut(); toast('Signed out. Your lists stay on this device.'); redraw(); },
  // Inside Home Assistant: hand the backup file to the phone's share sheet (pick Drive there).
  'drive-share': () => {
    const file = new File([store.exportJSON()], `movie-show-tracker-${localDay()}.json`, { type: 'application/json' });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file], title: 'Movie & Show backup' }).then(() => toast('Backup shared')).catch(() => {});
    } else actions.export();
  },
  export: () => {
    if (framed) return actions['drive-share']();
    const blob = new Blob([store.exportJSON()], { type: 'application/json' });
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `movie-show-tracker-${localDay()}.json` });
    a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  },
  import: () => {
    const inp = Object.assign(document.createElement('input'), { type: 'file', accept: 'application/json,.json' });
    inp.onchange = async () => { const f = inp.files[0]; if (!f) return; try { store.importJSON(await f.text()); toast('Backup imported and merged'); redraw(); } catch (err) { toast(err.message, 4000); } };
    inp.click();
  },
});

// Running inside a Home Assistant dashboard (a frame)? Google sign-in can't open there.
const framed = (() => { try { return window.top !== window; } catch { return true; } })();

// ---------- Backup & sync card (the same card in Movie Tracker, Weekly Budget and Book Tracker) ----------
// The S: drive holds the one shared list (through Home Assistant). Google Drive and a folder on this device hold separate backups.
const folder = makeLocalFolder({ key: 'movie-tracker', fileName: 'movie-show-tracker-backup.json', datedName: `movie-show-tracker-${localDay()}.json`, framed });
folder.ready().then(() => { if (current.name === 'me' && folder.folderName()) redraw(); });
const SDRIVE_KEY = 'wt.showSDrive';
function showSDrive() { try { return localStorage.getItem(SDRIVE_KEY) !== '0'; } catch { return true; } }
let driveRestoreArmed = false, driveBusy = '', driveMsg = null;
const bsTime = (t) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
function backupCard(s, st) {
  const ha = sync.haMode(), sd = showSDrive(), gOauth = !framed, on = sync.isShared();
  const here = ha ? HA.origin() : '';
  const sdrive = !sd ? '' : `<div class="bs-sec">
      <div class="bs-head"><b>Shared list (S: drive)</b>${ha ? '<span class="bs-tag">Connected</span>' : on ? '<button class="text-btn" data-a="hub-out">Sign out</button>' : ''}</div>
      ${on ? `<p class="author">One list for everyone, kept on the S: drive. Changes go out right away, and changes from other phones show up within a minute while the app is open. The office PC needs to be on.</p>
      <button class="primary" data-a="sync-now">⟳ Sync now</button>
      <p class="muted-note" id="sync-line">${esc(syncLine(st))}</p>
      <div class="btn-pair"><button class="ghost-btn" data-a="ha-restore">${haRestoreArmed ? 'Tap again to replace' : 'Replace this device\'s list with the shared one'}</button></div>
      ${/^https:.*\.ui\.nabu\.casa$/.test(here) ? `<p class="muted-note">To connect the installed app, use this address: <b style="user-select:all;overflow-wrap:anywhere">${esc(here)}</b></p>` : ''}`
      : framed ? '<p class="author">Home Assistant isn\'t answering. Close this page and open it from the dashboard again.</p>'
      : `<p class="author">Sign in to Home Assistant once to share one list with the other phones and the dashboard. Titles already on this device are added to the shared list. Your sign-in stays on this device.</p>
      <input id="hub-url" class="bs-input" type="url" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(Hub.address())}" placeholder="https://….ui.nabu.casa" aria-label="Home Assistant address">
      <button class="primary" data-a="hub-in">Sign in to Home Assistant</button>
      <p class="muted-note">The address is in Home Assistant under Settings › Home Assistant Cloud.</p>`}</div>`;
  const signedIn = gOauth && !on && sync.googleOn();
  const gNote = !gOauth ? 'Save opens your phone\'s share menu: pick <b>Drive</b>. Restore opens the file picker: go to <b>Google Drive</b> and open your backup.'
    : 'Kept in a private app folder in your Google Drive, so your lists can follow you between phone and PC. The first time, Google asks which account to use.';
  const gLine = driveBusy ? driveBusy : driveMsg ? driveMsg.t : signedIn ? syncLine(st) : '';
  const google = `<div class="bs-sec">
      <div class="bs-head"><b>Google Drive</b>${signedIn ? '<button class="text-btn" data-a="sign-out">Sign out</button>' : ''}</div>
      <p class="author">${gNote}</p>
      ${gOauth && !store.builtIn.google ? `<div class="name-edit" style="margin-bottom:8px"><input id="gcid" value="${esc(s.googleClientId)}" placeholder="OAuth client ID" style="width:100%"><button class="text-btn" id="save-gcid">Save</button></div>` : ''}
      <div class="btn-pair"><button class="ghost-btn" data-a="g-save" ${gOauth && !s.googleClientId ? 'disabled' : ''}>Save to Google Drive</button><button class="ghost-btn" data-a="g-restore" ${gOauth && !s.googleClientId ? 'disabled' : ''}>${driveRestoreArmed ? 'Tap again to replace' : 'Restore from Google Drive'}</button></div>
      <p class="muted-note${driveMsg && driveMsg.err ? ' bs-err' : ''}" id="g-line">${gOauth ? esc(gLine) || 'Save replaces the copy in Google Drive with this device\'s lists. Restore replaces your lists with that copy' + (on ? ', for everyone on the shared list.' : '.') : 'Restore adds what\'s in the backup to the lists on this device.'}</p></div>`;
  const fname = folder.folderName();
  const local = `<div class="bs-sec">
      <div class="bs-head"><b>This device or an external drive</b>${folder.canPick() ? `<button class="text-btn" data-a="folder-pick">${fname ? 'Change folder' : 'Choose folder'}</button>` : ''}</div>
      <p class="author">${folder.canPick() ? (fname ? `Saves <b>movie-show-tracker-backup.json</b> in your <b>${esc(fname)}</b> folder.` : 'Choose a folder, such as one on an external hard drive, or pick where to save each time.')
        : 'Save asks where to put the backup file (on iPhone, pick <b>Save to Files</b> and choose a folder). Restore lets you open it from any folder.'}</p>
      <div class="btn-pair"><button class="ghost-btn" data-a="folder-save">${fname ? 'Save to folder' : 'Save a backup file'}</button><button class="ghost-btn" data-a="folder-restore">${fname ? 'Restore from folder' : 'Restore from a backup file'}</button></div>
      <p class="muted-note">Restore adds what's in the backup to ${on ? 'the shared list' : 'the lists on this device'}.</p></div>`;
  return `<div class="card bs-card"><h3>Backup &amp; sync</h3>
      <div class="toggle-row bs-toggle"><div>Show shared list<small>Keeps every phone on the same list through Home Assistant. Turning this off only hides it.</small></div><button class="switch" role="switch" aria-checked="${sd}" aria-label="Show shared list" data-a="sdrive-toggle"></button></div>
      ${sdrive}${google}${local}</div>`;
}
const gWork = async (label, fn) => {
  driveBusy = label; driveMsg = null; redraw();
  try { driveMsg = { t: await fn() }; } catch (e) { driveMsg = { t: e.message, err: true }; }
  driveBusy = ''; redraw();
};
Object.assign(actions, {
  'sdrive-toggle': () => { try { localStorage.setItem(SDRIVE_KEY, showSDrive() ? '0' : '1'); } catch { /* ignore */ } redraw(); },
  'g-save': () => {
    if (framed) return actions['drive-share']();
    gWork('Saving to Google Drive…', async () => { await sync.driveSaveLocal(); return `Saved to Google Drive ${bsTime(Date.now())}.`; });
  },
  'g-restore': () => {
    if (framed) return actions.import();
    if (!driveRestoreArmed) { driveRestoreArmed = true; redraw(); setTimeout(() => { driveRestoreArmed = false; }, 8000); return; }
    driveRestoreArmed = false;
    gWork('Getting your lists from Google Drive…', async () => { await sync.driveRestore(); return 'Restored from Google Drive.'; });
  },
  'folder-pick': async () => { try { const n = await folder.choose(); if (n) toast(`Backups will be saved in ${n}`); } catch (e) { toast(e.message, 4000); } redraw(); },
  'folder-save': async () => {
    try {
      const r = await folder.save(store.exportJSON());
      if (r) toast(r.where === 'share' ? 'Backup handed off' : r.where === 'download' ? 'Backup file saved' : `Saved to ${r.where}`);
    } catch (e) { toast(e.message, 4000); }
  },
  'folder-restore': async () => {
    try { const f = await folder.restore(); if (!f) return; store.importJSON(f.text); toast('Backup restored and merged'); redraw(); } catch (e) { toast(e.message || 'That file isn\'t a backup from this app.', 4000); }
  },
});

function syncLine(st) {
  if (!sync.isSignedIn()) return 'Not signed in. Your lists are saved on this device only.';
  const when = st.lastSync ? `Last synced ${new Date(st.lastSync).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : 'Not synced yet';
  if (st.status === 'syncing') return 'Syncing…';
  if (st.status === 'error') return `Sync failed: ${st.error}. ${when}.`;
  if (st.status === 'needs-signin') return `${sync.isShared() ? 'Home Assistant' : 'Google'} sign-in expired. Tap Sync now to sign in again. ${when}.`;
  if (st.status === 'offline') return `Offline. Changes will sync when you're back online. ${when}.`;
  return when + '.';
}

const svcCount = (n) => (n ? `${n} selected` : 'None selected yet');
const svcBtn = (p, on) => `<button data-a="svc" data-id="${p.id}" data-name="${esc([p.name, ...(p.names || [])].join(' ').toLowerCase())}" aria-pressed="${on}"><img src="${esc(T.img(p.logo, 'w92'))}" alt="" loading="lazy">${esc(p.name)}</button>`;
// The well-known services TMDB lists for your region, plus the next most popular, one entry per brand. Services you
// picked before the list was trimmed stay listed (and selected) so you can still turn them off.
async function allServices() {
  const list = await T.providerList();
  const known = T.matchKnown(list).filter((k) => k.provider);
  const knownIds = new Set(known.map((k) => k.provider.id));
  let picked = [];
  try { picked = (await T.selectedServices()).filter((p) => !knownIds.has(p.id)); } catch { /* ignore */ }
  // Then the most popular of the rest, one per brand: skip names that share a brand with one
  // already listed ("Amazon MX Player" after Prime Video, "Apple TV" store after Apple TV+),
  // and store, rental, free or kids versions.
  const brand = (n) => (String(n).toLowerCase().replace(/^the\s+/, '').match(/[a-z0-9]+/) || [''])[0];
  const brands = new Set(['freevee']); // Amazon's old free service, now part of Prime Video
  known.forEach((k) => k.names.forEach((n) => brands.add(brand(n))));
  const taken = new Set([...knownIds, ...picked.map((p) => p.id)]);
  picked.forEach((p) => brands.add(brand(p.name)));
  const more = [];
  for (const p of [...list].sort((a, b) => a.priority - b.priority)) {
    if (known.length + picked.length + more.length >= SERVICE_LIMIT) break;
    if (taken.has(p.id) || /\b(store|rent|rental|buy|free|kids)\b/i.test(p.name)) continue;
    const b = brand(p.name);
    if (!b || brands.has(b)) continue;
    brands.add(b); more.push(p);
  }
  return { list, known, ordered: [...known.map((k) => k.provider), ...picked, ...more] };
}
const SERVICE_LIMIT = 150;
// Me: the services you've picked plus the popular ones, with a link to the full list.
async function servicesHtml(s) {
  if (!s.tmdbKey) return '<p class="author">Add a TMDB key first.</p>';
  try {
    const { ordered, known } = await allServices();
    const selected = await T.selectedServices();
    const selIds = new Set(selected.map((p) => p.id));
    const top = [...selected, ...known.filter((k) => k.row).map((k) => k.provider).filter((p) => !selIds.has(p.id))];
    return `<span class="author svc-count">${svcCount(selected.length)}</span>
      <div class="pin-grid top">${top.map((p) => svcBtn(p, selIds.has(p.id))).join('')}</div>
      <a class="link-row" href="#/pickservices" style="padding-bottom:0">More services <span class="author" style="font-weight:500">${ordered.length} in all ›</span></a>`;
  } catch (e) { return errorBox(e); }
}
// The full list, on its own screen.
async function renderPickServices() {
  const top = '<button class="icon-btn" data-a="back">‹ Back</button><h2>Streaming services</h2>';
  const s = store.getSettings();
  if (!s.tmdbKey) return { top, body: errorBox(new T.MissingKeyError()) };
  let ordered, selIds;
  try { ({ ordered } = await allServices()); selIds = new Set((await T.selectedServices()).map((p) => p.id)); } catch (e) { return { top, body: errorBox(e) }; }
  const body = `<p class="author" style="margin:0 0 6px">Tap the services you have. Each gets a card on the Services tab and shows first on Discover. Showing what's available in ${esc(s.region)}.</p>
    <span class="author svc-count">${svcCount(selIds.size)}</span>
    <label class="search" style="margin:8px 0 0">${ICONS.search}<input type="search" id="svc-filter" placeholder="Search services" aria-label="Search services"></label>
    <div class="pin-grid all">${ordered.map((p) => svcBtn(p, selIds.has(p.id))).join('')}</div>
    <p class="muted-note" id="svc-none" hidden>No service by that name.</p>`;
  return {
    top, body,
    after: () => {
      $('#svc-filter')?.addEventListener('input', (e) => {
        const q = e.target.value.trim().toLowerCase();
        let n = 0;
        $$('.pin-grid button').forEach((b) => { b.hidden = !!q && !b.dataset.name.includes(q); if (!b.hidden) n++; });
        $id('svc-none').hidden = n > 0;
      });
    },
  };
}

const meGenreChip = (g) => `<button class="chip" data-a="genre-toggle" data-v="${esc(g.name)}" aria-pressed="${(store.getSettings().genres || []).includes(g.name)}">${esc(g.name)}</button>`;
async function renderMe() {
  try { await loadGenres(); } catch { /* offline */ }
  const s = store.getSettings();
  if (s.googleClientId) sync.preload();
  const all = store.listItems();
  const y = YEAR();
  const watchedYear = store.listItems('watched').filter((i) => new Date(i.watchedAt || i.updatedAt).getFullYear() === y).length;
  const initial = (s.name || '').trim().charAt(0).toUpperCase() || '?';
  const theme = currentTheme();
  const st = sync.syncState();
  const body = `
    <div class="profile"><div class="avatar">${esc(initial)}</div><div style="min-width:0">
      ${editingName ? `<div class="name-edit"><input id="name" value="${esc(s.name)}" placeholder="Your name"><button class="text-btn" data-a="save-name">Save</button></div>`
        : `<div><b style="font-size:16px">${esc(s.name || 'Add your name')}</b> <button class="text-btn" data-a="edit-name">✎ Edit</button></div>`}
      <div class="author">${watchedYear} watched in ${y} · ${all.length} in library</div></div></div>

    <div class="card"><h3>Appearance</h3>
      <div class="seg wide" role="group" aria-label="Appearance" style="margin:8px 0 6px">${[['auto', 'Auto'], ['light', '☀ Light'], ['dark', '☾ Dark']].map(([k, l]) => `<button data-a="theme" data-v="${k}" aria-pressed="${theme === k}">${l}</button>`).join('')}</div>
      <p class="author" style="margin:0">Auto follows your phone's light or dark mode.</p></div>

    <div class="card"><h3>Streaming services</h3>
      <p class="author" style="margin:0 0 4px">Tap the services you have. Each gets a card on the Services tab and shows first on Discover.</p>${await servicesHtml(s)}
      <div class="gfield" style="margin-top:12px;border-top:1px solid var(--line);padding-top:10px"><span>Region for streaming info<br><small class="author">Two-letter country code</small></span><input id="region" value="${esc(s.region)}" maxlength="2" aria-label="Region"></div></div>

    ${store.builtIn.tmdb ? '' : `<div class="card"><h3>TMDB key</h3><p class="author">Get one free at <a href="https://www.themoviedb.org/settings/api" target="_blank" rel="noopener">themoviedb.org</a>. Saved only on this device.</p>
      <div class="name-edit"><input id="tmdbKey" type="password" value="${esc(s.tmdbKey)}" style="width:100%"><button class="text-btn" id="save-tmdb">Save</button></div></div>`}

    <div class="card"><h3>Genres you like</h3>
      <p class="author" style="margin:0 0 8px">Each genre you pick adds its own row on Discover. Nothing else is filtered or hidden.</p>
      ${genreCat?.list?.length ? `<div class="chips">${stdGenres().map(meGenreChip).join('')}</div>${extraGenreList().length ? `<p class="author" style="margin:12px 0 6px"><b>More genres</b></p><div class="chips">${extraGenreList().map(meGenreChip).join('')}</div>` : ''}` : '<p class="author" style="margin:0">Genres load when you\'re online.</p>'}</div>

    ${backupCard(s, st)}

    <div class="card"><h3>Import from Trakt</h3>
      ${importing ? `<p class="author" id="import-line" style="margin:0">Getting posters… ${importing.done} of ${importing.total}</p>`
        : traktPreview ? `<p style="margin:4px 0 6px">Found <b>${traktPreview.summary.total}</b> titles: ${traktPreview.summary.shows} shows and ${traktPreview.summary.movies} movies.</p>
          <dl class="kv" style="margin-bottom:8px"><dt>Watched</dt><dd>${traktPreview.summary.watched}</dd><dt>Watching</dt><dd>${traktPreview.summary.watching} (shows you haven't caught up on)</dd><dt>Watchlist</dt><dd>${traktPreview.summary.watchlist} (on your lists, not watched yet)</dd>${traktPreview.summary.rated ? `<dt>Rated</dt><dd>${traktPreview.summary.rated}</dd>` : ''}${traktPreview.lists.length ? `<dt>Lists</dt><dd>${esc(traktPreview.lists.join(', '))}</dd>` : ''}</dl>
          <p class="author" style="margin:0">Titles already in this app keep what you set here. Every imported title is followed for new seasons and releases.</p>
          <div class="btn-pair"><button class="primary" style="margin:0" data-a="trakt-go">Import ${traktPreview.summary.total}</button><button class="ghost-btn" data-a="trakt-cancel">Cancel</button></div>`
        : `<p class="author">Bring in your watched history, what you're partway through, and your Trakt lists. Use the zip from trakt.tv: Settings › Data › Export.</p>
          <button class="ghost-btn" style="border-style:solid" data-a="trakt-pick">Choose Trakt export file</button>`}</div>

    <a class="link-row" href="#/about">About and credits <span>›</span></a>`;

  return {
    top: '<h2>Me</h2>', body,
    after: () => {
      $('#name')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') actions['save-name'](); });
      $('#region').addEventListener('change', (e) => { store.saveSettings({ region: e.target.value.trim().toUpperCase() || 'US' }); T.clearProviderCache(); toast('Region saved'); redraw(); });
      $('#save-tmdb')?.addEventListener('click', () => { store.saveSettings({ tmdbKey: $('#tmdbKey').value.trim() }); T.clearProviderCache(); toast('Saved'); redraw(); });
      $('#save-gcid')?.addEventListener('click', () => { store.saveSettings({ googleClientId: $('#gcid').value.trim() }); toast('Saved'); redraw(); });
    },
  };
}

function renderAbout() {
  return {
    top: '<button class="icon-btn" data-a="back">‹ Me</button><h2>About</h2>',
    body: `
    <div class="card"><h3>Movie &amp; Show Tracker</h3><p class="author" style="margin:0">Version ${APP_VERSION}. A personal tracker for movies and shows.</p></div>
    <div class="card"><h3>Data from TMDB</h3>
      <div class="credit"><a href="https://www.themoviedb.org" target="_blank" rel="noopener"><img alt="The Movie Database (TMDB)"
        src="https://www.themoviedb.org/assets/2/v4/logos/v2/blue_short-8e7b30f73a4020692ccca9c88bafe5dcb6f8a62a4c6bc55cd9ba82bb2cd95f6c.svg"
        onerror="this.replaceWith(Object.assign(document.createElement('b'),{textContent:'TMDB'}))"></a>
      <div><p>This product uses the TMDB API but is not endorsed or certified by TMDB.</p><p class="author" style="margin:0">Movie and show details, images and release dates come from The Movie Database.</p></div></div></div>
    <div class="card"><h3>Streaming info from JustWatch</h3>
      <p>Where-to-watch information is provided by <a href="https://www.justwatch.com" target="_blank" rel="noopener">JustWatch</a>, delivered through TMDB's watch provider data.</p>
      <p class="author" style="margin:0">Availability changes often and can differ by region.</p></div>
    <div class="card"><h3>Your data</h3><p class="author" style="margin:0">Your lists live on this device. If you connect the shared list, a copy is kept on your own S: drive through Home Assistant. If you sign in with Google, a copy is kept in a hidden app folder in your own Google Drive that only this app can see. Nothing is sent anywhere else.</p></div>`,
  };
}

// ---------- startup ----------
store.on('library', () => { sync.scheduleSync(); renderNav(); if (['library', 'home', 'lists', 'list', 'services', 'service'].includes(current.name)) redraw(); });
store.on('updates', () => { renderNav(); if (['home', 'alerts', 'library'].includes(current.name)) redraw(); });
store.on('sync', (st) => { const line = $id('sync-line'); if (line) line.textContent = syncLine(st); });

async function startup() {
  // The Live TV guide was removed: drop its saved picks and cached schedule.
  try { localStorage.removeItem('wt.livetv'); } catch { /* ignore */ }
  if ('liveServices' in store.getSettings() || 'liveFeed' in store.getSettings()) store.removeSettings(['liveServices', 'liveFeed']);
  applyTheme(currentTheme());
  matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyTheme(currentTheme()));
  // The app opens on Overview, except after a refresh (pull down to refresh, or an update reload): then it stays
  // on the screen that was open, with the same scroll spot.
  let updating = false;
  try { updating = sessionStorage.getItem('wt.updReload') === '1'; sessionStorage.removeItem('wt.updReload'); } catch { /* ignore */ }
  let refreshed = false;
  try { refreshed = performance.getEntriesByType('navigation')[0]?.type === 'reload'; } catch { /* ignore */ }
  if (!refreshed && performance.navigation) refreshed = performance.navigation.type === 1;
  if (!updating && !refreshed && location.hash !== '#/home') history.replaceState(null, '', '#/home');
  const hubBack = Hub.takeReturn();
  await route();
  await sync.initHA();
  if (hubBack) {
    try { await Hub.finish(hubBack); await sync.syncNow(); toast('Connected. Your lists are shared now.'); } catch (e) { toast(`Couldn't connect: ${e.message}`, 5000); }
    redraw();
  }
  const googleBack = sync.takeRedirectResult();
  if (googleBack === 'ok') {
    try { await sync.syncNow(); toast('Signed in. Your lists are backed up.'); } catch (e) { toast(`Sync failed: ${e.message}`, 4000); }
    redraw();
  } else if (googleBack) {
    toast('Google sign-in did not finish. Try again.', 4000);
  } else if (sync.isSignedIn() && sync.hasValidToken()) {
    try { await sync.syncNow(); } catch (e) { console.warn('Sync failed', e); }
  } else if (sync.isSignedIn()) sync.preload();
  if (store.getSettings().tmdbKey) {
    const needsInfo = store.listItems().some((i) => i.type === 'tv' && i.followed && store.getShowInfo(i.id)?.last === undefined);
    // Pull down to refresh reloads the page, so a reload does the full check the old Refresh button did.
    try { await checkUpdates({ force: needsInfo || refreshed }); } catch (e) { console.warn('Update check failed', e); }
  }
}
window.addEventListener('online', () => { if (sync.isSignedIn()) sync.syncNow().catch(() => {}); });
// Coming back after 30 minutes or more away also starts on Overview (phones keep the app open in the background).
let hiddenAt = 0;
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); sync.flushSync(); return; }
  if (hiddenAt && Date.now() - hiddenAt > 30 * 60e3 && location.hash !== '#/home') location.hash = '#/home';
  hiddenAt = 0;
  if (sync.isSignedIn() && sync.hasValidToken()) sync.syncNow().catch(() => {});
  if (store.getSettings().tmdbKey) checkUpdates().catch(() => {});
});
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW failed', e)));
  // Phones keep the app open in the background, so look for a new version each time it comes back.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') navigator.serviceWorker.getRegistration().then((r) => r?.update()).catch(() => {});
  });
  // When a new version takes over, reload once so the new screens show up right away.
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (hadController && !reloaded) { reloaded = true; try { sessionStorage.setItem('wt.updReload', '1'); } catch { /* ignore */ } location.reload(); } });
}
startup();
