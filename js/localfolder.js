/* "This device" backups: save to, and restore from, a folder you choose.
   - Computers (Chrome, Edge): tap Choose folder once. Save writes the backup file into that folder and Restore reads it back.
   - Phones and other browsers: Save asks where to put the file (iPhone: Save to Files, then pick a folder;
     Android and others: the download, where the browser can ask for a folder). Restore opens the file picker in any folder.
   The same file is used in Movie Tracker, Weekly Budget and Book Tracker. */
export function makeLocalFolder({ key, fileName, datedName, framed }) {
  const canPick = () => !framed && typeof window.showDirectoryPicker === 'function';
  const useShare = () => framed || /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent));
  const idb = (mode, fn) => new Promise((ok, bad) => {
    const o = indexedDB.open('backup-folder', 1);
    o.onupgradeneeded = () => o.result.createObjectStore('h');
    o.onerror = () => bad(o.error);
    o.onsuccess = () => { const tx = o.result.transaction('h', mode), r = fn(tx.objectStore('h')); tx.oncomplete = () => ok(r && r.result); tx.onerror = () => bad(tx.error); };
  });
  let dir = null, loaded = null;
  const ready = () => loaded ||= (canPick() ? idb('readonly', (s) => s.get(key)).then((h) => { dir = h || null; }).catch(() => {}) : Promise.resolve());
  async function allowed(h) {
    const o = { mode: 'readwrite' };
    if (await h.queryPermission(o) === 'granted') return true;
    return (await h.requestPermission(o)) === 'granted';
  }
  const noAccess = () => new Error('The app was not allowed to use that folder. Tap Change folder and pick it again.');
  return {
    canPick, ready,
    folderName: () => (dir ? dir.name : ''),
    /* Must run straight from a tap. Returns the folder's name, or '' if cancelled. */
    async choose() {
      try { dir = await window.showDirectoryPicker({ id: key, mode: 'readwrite' }); } catch (e) { if (e.name === 'AbortError') return ''; throw e; }
      await idb('readwrite', (s) => s.put(dir, key)).catch(() => {});
      return dir.name;
    },
    /* Returns where it went ({ where }) or null if cancelled. */
    async save(text) {
      await ready();
      if (dir) {
        if (!(await allowed(dir))) throw noAccess();
        const w = await (await dir.getFileHandle(fileName, { create: true })).createWritable();
        await w.write(text); await w.close();
        return { where: dir.name };
      }
      if (!framed && typeof window.showSaveFilePicker === 'function') {
        try {
          const fh = await window.showSaveFilePicker({ id: key, suggestedName: fileName, types: [{ description: 'Backup file', accept: { 'application/json': ['.json'] } }] });
          const w = await fh.createWritable(); await w.write(text); await w.close();
          return { where: fh.name };
        } catch (e) { if (e.name === 'AbortError') return null; throw e; }
      }
      const file = new File([text], datedName || fileName, { type: 'application/json' });
      if (useShare() && navigator.canShare && navigator.canShare({ files: [file] })) {
        try { await navigator.share({ files: [file] }); return { where: 'share' }; } catch (e) { if (e.name === 'AbortError') return null; }
      }
      const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(file), download: file.name });
      document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      return { where: 'download' };
    },
    /* Returns { name, text }, or nothing if cancelled. */
    async restore() {
      await ready();
      if (dir) {
        if (!(await allowed(dir))) throw noAccess();
        try { const f = await (await dir.getFileHandle(fileName)).getFile(); return { name: f.name, text: await f.text() }; } catch (e) { if (e.name !== 'NotFoundError') throw e; }
      }
      return new Promise((ok) => {
        const inp = Object.assign(document.createElement('input'), { type: 'file', accept: '.json,application/json' });
        inp.onchange = async () => { const f = inp.files && inp.files[0]; ok(f ? { name: f.name, text: await f.text() } : null); };
        inp.click();
      });
    },
  };
}
