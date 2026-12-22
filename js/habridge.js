/* Talks to the "app-bridge-card" in a Home Assistant dashboard, which saves to and loads from S:\AppBackups.
   Only answers from the Home Assistant page that holds this app count. */
export const HA = (() => {
  const inFrame = (() => { try { return window.top !== window; } catch { return true; } })();
  const okOrigin = (o) => { try { const h = new URL(o).hostname; return /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|127\.)/.test(h) || /(^|\.)(homeassistant\.local|ts\.net|ui\.nabu\.casa)$/.test(h) || h === "homeassistant"; } catch { return false; } };
  let origin = null, seq = 0, ready = null;
  const waiting = {};
  window.addEventListener("message", (e) => {
    const m = e.data;
    if (e.source !== window.parent || !okOrigin(e.origin) || !m || m.bridge !== "ha-app" || !waiting[m.id]) return;
    origin = e.origin;
    const w = waiting[m.id]; delete waiting[m.id]; clearTimeout(w.t);
    m.ok ? w.ok(m) : w.bad(new Error(m.error || "Home Assistant couldn't do that."));
  });
  function ask(op, extra = {}, ms = 30000) {
    if (!inFrame) return Promise.reject(new Error("Not inside Home Assistant"));
    if (op !== "hello" && !origin) return Promise.reject(new Error("Home Assistant isn't connected"));
    const id = "r" + (++seq) + "-" + Date.now();
    return new Promise((ok, bad) => {
      waiting[id] = { ok, bad, t: setTimeout(() => { delete waiting[id]; bad(new Error("Home Assistant didn't answer. Is the office PC on?")); }, ms) };
      window.parent.postMessage({ bridge: "ha-app", id, op, ...extra }, op === "hello" ? "*" : origin);
    });
  }
  return {
    /* true when running inside the Home Assistant card */
    ready() { return ready ||= inFrame ? ask("hello", {}, 2500).then(() => true, () => false) : Promise.resolve(false); },
    /* the address Home Assistant is open at, once it has answered */
    origin: () => origin || "",
    /* the saved text, or null if nothing is saved yet */
    async load() { return (await ask("load")).data; },
    async save(text) { await ask("save", { data: text }, 120000); },
  };
})();
