// Local landings are the only producer. Neither a directory scan nor an import
// may enqueue a write. Capture the snapshot and permission session together.
export function skyOutbox(panel, signal, encode) {
  const enable = panel.querySelector('#writeSky');
  const retry = panel.querySelector('#retrySky');
  const status = panel.querySelector('#writeStatus');
  const unsaved = new Set(), received = new Set();
  let folder, session, latest, queue = Promise.resolve();

  function report(message = '') {
    retry.hidden = !session || !unsaved.size;
    status.textContent = [message, unsaved.size ? `${unsaved.size} local note(s) not confirmed on disk` : '',
      received.size ? `${received.size} tab note(s) not confirmed on disk` : ''].filter(Boolean).join(' · ');
  }
  function toggle(active) {
    session = active ? { folder } : null;
    enable.setAttribute('aria-pressed', String(active));
    enable.textContent = active ? 'Stop auto-save' : 'Auto-save on land';
    report();
  }
  function attach(value) {
    folder = value;
    enable.hidden = !folder;
    enable.disabled = false;
    toggle(false);
  }
  enable.onclick = async () => {
    if (session) return toggle(false);
    const selected = folder;
    enable.disabled = true;
    try {
      const grant = await selected.requestPermission({ mode:'readwrite' });
      if (folder !== selected || signal.aborted) return;
      if (grant !== 'granted') throw new Error('Write permission declined');
      toggle(true);
    } catch (err) {
      if (folder === selected) report(`${err.message}. Still watching read-only.`);
    } finally { if (folder === selected) enable.disabled = false; }
  };
  function confirmed(ids) {
    let changed = false;
    for (const id of ids) if (unsaved.delete(id) || received.delete(id)) changed = true;
    if (changed) report('Saved');
  }
  function enqueue({ snapshot, cid }) {
    const token = session;
    const active = () => token && session === token && !signal.aborted;
    report('Saving…');
    retry.hidden = true;
    queue = queue.then(async () => {
      if (!active() || !snapshot.inquiryCids.some(id => unsaved.has(id))) return;
      const bytes = await encode(snapshot);
      if (!active()) return;
      // No shared counter and no replacing another participant’s file.
      const name = `exchange-${cid.slice(-12)}-${crypto.randomUUID()}.car`;
      try {
        await token.folder.getFileHandle(name);
        throw new Error('File already exists');
      } catch (err) { if (err.name !== 'NotFoundError') throw err; }
      if (!active()) return;
      const file = await token.folder.getFileHandle(name, { create:true });
      if (!active()) return;
      const writer = await file.createWritable({ mode:'exclusive' });
      try {
        if (!active()) return await writer.abort();
        await writer.write(bytes);
        if (!active()) return await writer.abort();
        await writer.close();
      } catch (err) {
        await writer.abort().catch(() => {});
        throw err;
      }
      if (active()) confirmed(snapshot.inquiryCids);
    }).catch(err => {
      if (active()) report(`Save failed: ${err.message}. Retry or use Save CAR.`);
    });
    return queue;
  }
  retry.onclick = () => enqueue(latest);
  return {
    attach, confirmed,
    received(id) { received.add(id); report(); },
    get dirty() { return unsaved.size > 0 || received.size > 0; },
    landed(snapshot, cid) {
      unsaved.add(cid);
      latest = { snapshot, cid };
      if (session) return enqueue(latest);
      report('Use Save CAR to share');
    },
  };
}
