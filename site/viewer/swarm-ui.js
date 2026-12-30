// Browsing a room never constructs the legacy workspace client. Its callbacks
// can only be installed by the separate, confirmed two-way sync action.
import { backend, isBrowserWorkerMode, listLocalCollections, localCollection, mountedCopy, mountLocalCollection, unmountLocalCollection } from './backend.js';
import { applyFrame, state, showToast } from './state.js';
import { hexToBytes, getBrowserWasmVerifier } from './wasm-client.js';
import { parseRoomSlugFromLocation } from './pointer-utils.js';
import { drawOverlay, renderBreadcrumbs, renderInspector, renderMintList, renderPopulatedBasesAndResources, setContainerStack } from './ui.js';

const el = id => document.getElementById(id);
const size = n => n >= 1048576 ? `${(n / 1048576).toFixed(2)} MiB` : `${Math.ceil(n / 1024)} KiB`;
const total = headers => size(headers.reduce((sum, h) => sum + h.bytes, 0));
const count = (n, label) => `${n} ${label}${n === 1 ? '' : 's'}`;
const notice = 'WebRTC may expose your IP to peers and public signaling relays.';
let room, workspace, source, catalog, transfer, starting = false;
let headers = [], localChoices = [], leftCatalog = false;
const grants = new Map();
const copies = () => catalog?.swarmItems() ?? [];
const selected = () => headers.find(h => h.id === el('swarmPick').value);

function error(err) {
  if (err?.name === 'AbortError') return;
  el('swarmErr').textContent = err.message || String(err);
  showToast(el('swarmErr').textContent, 4500);
}
function action(id, fn) {
  el(id).onclick = async () => {
    el('swarmErr').textContent = '';
    try { await fn(); } catch (err) { error(err); }
  };
}
function settings() {
  const name = el('swarmRoomInput').value.trim().toLowerCase() || 'commons';
  if (!/^[a-z0-9._:/-]{1,64}$/.test(name)) throw new Error('Use letters, numbers or . _ : / - in room names.');
  const relays = [...new Set(el('swarmRelaysInput').value.split(/[\s,]+/).filter(Boolean))];
  if (!relays.length || relays.length > 8 || relays.some(u => !/^wss?:\/\//.test(u) || !URL.canParse(u) || new URL(u).hash)) {
    throw new Error('Enter one to eight WebSocket relay addresses.');
  }
  return { room: name, relays };
}
function position() {
  const panel = el('swarmPanel');
  const rect = el('hudSwarmBtn').getBoundingClientRect();
  panel.style.left = `${Math.max(10, Math.min(innerWidth - panel.offsetWidth - 10, rect.right - panel.offsetWidth))}px`;
  panel.style.top = `${rect.bottom + 7}px`;
  panel.style.maxHeight = `${innerHeight - rect.bottom - 17}px`;
}
function showPanel() {
  el('swarmPanel').showPopover();
  position();
}
const availableCopy = h => catalog?.verified(h) ?? mountedCopy(h);
function renderAvailability() {
  const online = room.openRelays > 0;
  const available = h => availableCopy(h) || (online && room.providers(h).length > 0);
  const item = selected();
  const fresh = newHeaders().length;
  let message;
  if (room.connecting) message = 'Connecting to relays…';
  else if (!online) message = 'No relay connected. Retry or disconnect to change relays. Tab copies still work.';
  else if (headers.length) message = `${count(headers.length, 'item')} · ${total(headers)} · Offers do not guarantee a live peer.`;
  else if (fresh) message = `${count(fresh, 'new item')} available to mount.`;
  else if (grants.size) message = 'No other items offered yet. Keep this tab open while sharing.';
  else message = 'No offers yet. Open a supported collection in Sources, then choose Share.';
  el('swarmInventory').textContent = message;
  el('swarmRetry').hidden = online || room.connecting;
  el('swarmRefresh').hidden = !fresh || !online;
  el('swarmRefresh').disabled = Boolean(transfer);
  el('swarmPick').parentElement.hidden = el('swarmOpen').parentElement.hidden = !item;
  el('swarmCache').parentElement.hidden = !item;
  el('swarmPick').disabled = Boolean(transfer);
  el('swarmShare').disabled = el('swarmReseed').disabled = !online;
  el('swarmOpen').disabled = el('swarmSave').disabled = Boolean(transfer) || !item || !available(item);
  const allAvailable = headers.every(available);
  el('swarmFolder').disabled = Boolean(transfer) || !item || !allAvailable;
  const detail = el('swarmItemStatus');
  detail.hidden = !item;
  if (!item) return;
  const status = catalog.verified(item) ? 'Verified in this tab. No download needed.'
    : mountedCopy(item) ? 'Available here · Mounted local file. No download needed.'
    : !online ? 'Reconnect to fetch this item.'
    : !available(item) ? 'No current offer for this item. Wait for a peer to share it again.'
    : 'Fetch only this item with Open or Save.';
  detail.textContent = status + (!allAvailable && !el('swarmFolder').hidden ? ' Save all requires every item to be available.' : '');
}
function render() {
  const status = workspace?.getStatus();
  const active = Boolean(room || workspace);
  const open = room?.openRelays ?? status?.openRelayCount ?? 0;
  const sharing = Boolean(workspace || grants.size);
  const mode = workspace ? 'Two-way sync' : room ? (sharing ? 'Sharing' : 'Listen') : 'Off';
  const button = el('hudSwarmBtn');
  const connection = !active ? 'Off' : room && !open ? (room.connecting ? 'Connecting…' : 'Offline') : `${open}R`;
  button.textContent = `Swarm ${sharing ? '↑ ' : ''}${transfer ? `↓ ${transfer.pct}%` : connection}`;
  button.toggleAttribute('data-sharing', sharing);
  button.title = `${mode} · Room and sharing`;
  el('swarmStatusBadge').textContent = mode;
  el('swarmStatusKv').textContent = active ? `${mode} · ${room?.room ?? status.room} · ${count(open, 'relay')} · ${count(room?.connections ?? status.connectedPeerCount, 'peer link')}${workspace ? ` · +${status.receivedMints} mints · ${status.publishedDrops} published` : ''}` : 'Off · Nothing shared';
  el('swarmToggleBtn').textContent = active ? 'Disconnect' : 'Browse room';
  el('swarmToggleBtn').disabled = starting;
  el('swarmRoomInput').disabled = el('swarmRelaysInput').disabled = el('swarmWorkspace').disabled = active || starting;
  el('swarmWorkspaceTools').hidden = !workspace;
  el('swarmAvailable').hidden = el('swarmSharing').hidden = !room;
  el('swarmTransfer').hidden = !transfer;
  if (!room) return;
  const cached = copies();
  el('swarmRefresh').textContent = leftCatalog && !catalog ? 'Mount offers' : 'Include new offers';
  const items = el('swarmPick');
  const previous = items.value;
  items.replaceChildren(...headers.map(h => new Option(`${h.title} · ${size(h.bytes)} · ${count(room.providers(h).length, 'offer')}`, h.id)));
  if (headers.some(h => h.id === previous)) items.value = previous;
  renderAvailability();
  el('swarmCache').textContent = `In tab: ${cached.length} · ${total(cached.map(i => i.header))}`;
  el('swarmClear').disabled = Boolean(transfer) || !cached.length;
  el('swarmShared').replaceChildren(...[...grants.values()].map(({ item }) => {
    const row = document.createElement('div'), label = document.createElement('span'), stop = document.createElement('button');
    row.className = 'swarm-line';
    label.textContent = `${item.header.title} · ${size(item.header.bytes)}`;
    stop.className = 'btn'; stop.textContent = 'Stop';
    stop.onclick = () => revoke(g => g.item === item);
    row.append(label, stop);
    return row;
  }));
  if (!grants.size) el('swarmShared').textContent = 'Nothing shared. Your files stay private.';
  const local = el('swarmLocal');
  const choice = local.value;
  localChoices = [];
  for (const name of listLocalCollections()) {
    const collection = localCollection(name);
    if (collection === catalog || !collection.swarmItems) continue;
    try {
      const items = collection.swarmItems().filter(i => !grants.has(i.header.sha256));
      if (items.length > 1) localChoices.push({ name, items, label: `${name} · all ${items.length}` });
      for (const item of items) localChoices.push({ name, items: [item], label: item.header.title });
    } catch (err) { el('swarmErr').textContent = err.message; }
  }
  local.replaceChildren(...localChoices.map(c => new Option(c.label, `${c.name}:${c.items.length}:${c.items[0].header.sha256}`)));
  if (localChoices.some((_, i) => local.options[i].value === choice)) local.value = choice;
  local.parentElement.hidden = !localChoices.length;
  el('swarmReseed').hidden = !cached.some(i => !grants.has(i.header.sha256));
}

function share(choice) {
  if (!choice?.items.length || !room) return;
  const { name, items, label } = choice;
  if (!window.confirm(`Share ${label} (${total(items.map(i => i.header))}) in “${room.room}”? Public relays may keep these headers. Peers can request the selected contents. ${notice} Only share material you have permission to distribute.`)) return;
  const next = new Map(grants);
  for (const item of items) next.set(item.header.sha256, { item, name });
  room.setSharing([...next.values()].map(g => g.item));
  for (const [key, grant] of next) grants.set(key, grant);
  render();
}
function revoke(matches) {
  let changed = false;
  for (const [key, grant] of grants) if (matches(grant)) { grants.delete(key); changed = true; }
  if (changed) room?.setSharing([...grants.values()].map(g => g.item));
  render();
}
function newHeaders() {
  const seen = new Set(headers.map(h => h.id));
  return room.offers.filter(h => !seen.has(h.id) && seen.add(h.id));
}
async function refreshSky(leaving = false) {
  await setContainerStack(leaving ? [] : state.baseSpecs, 'force', { resetFlight: leaving, skipVisitEmit: true });
}
async function mountOffers(clear = false) {
  const session = room;
  const next = clear ? headers : [...headers, ...newHeaders()];
  if (!session || !next.length || transfer) return;
  const name = `${source.label} · ${session.room}`;
  if (localCollection(name) && localCollection(name) !== catalog) throw new Error('Collection name already in use.');
  const mounted = await source.mount(next, h => fetchForReader(session, h), state.workspaceContainers, name, clear ? undefined : catalog, mountedCopy);
  if (room !== session || transfer) return;
  if (clear) revoke(g => g.name === name);
  leftCatalog = false;
  headers = next;
  catalog = mounted;
  mountLocalCollection(mounted);
  render();
  await refreshSky();
}
function changed() {
  if (!room) return;
  render();
  if (!catalog && room.offers.length && !leftCatalog) void mountOffers().catch(error);
}
function disconnect() {
  const old = room, sync = workspace, previous = catalog;
  room = workspace = catalog = null;
  transfer?.controller.abort();
  grants.clear(); headers = []; localChoices = []; leftCatalog = false;
  el('swarmAutoPublishChk').checked = false;
  old?.stop(); sync?.stop();
  if (previous && localCollection(previous.name) === previous) {
    unmountLocalCollection(previous.name);
    void refreshSky(state.baseSpecs[0]?.label === previous.name).catch(error);
  }
  for (const id of ['swarmPick', 'swarmLocal', 'swarmShared']) el(id).replaceChildren();
  render();
}
async function start(twoWay) {
  if (starting || workspace || room) return;
  const opts = settings();
  const active = state.dagSummary?.activeWorkspace;
  if (twoWay && !window.confirm(`Two-way sync “${active}” (${state.dagSummary?.activeMintCount ?? 0} mints) with public room “${opts.room}”? This exposes the head and spectrum, serves the full workspace history and future mints, and merges peer and relay updates automatically. ${notice}`)) return;
  starting = true;
  render();
  try {
    const mod = await import(new URL(window.__AESA_CONFIG__.swarmUrl, location.href).href);
    if (twoWay) {
      if (active !== state.dagSummary?.activeWorkspace) throw new Error('Workspace changed.');
      workspace = workspaceClient(mod, active);
      workspace.start({ ...opts, mode: 'workspace' });
    } else {
      source = (await import('./sky-inquiry.js')).roomSource;
      el('swarmSourceHint').textContent = source.sharingHint;
      room = new mod.ItemRoom(opts.room, opts.relays, { validate: source.validate, changed });
    }
  } catch (err) { disconnect(); throw err; }
  finally { starting = false; render(); }
}

async function runTransfer(session, task) {
  if (session !== room || !session) throw new Error('Room closed.');
  if (transfer) throw new Error('Another transfer is running.');
  const job = { controller: new AbortController(), pct: 0 };
  transfer = job;
  render();
  try { return await task(job); }
  finally {
    transfer = null;
    render();
  }
}
async function request(job, h, prefix = '') {
  const signal = job.controller.signal;
  signal.throwIfAborted();
  const cached = availableCopy(h);
  if (cached) return cached.read();
  if (!job.reader && !job.approved.has(h)) throw new Error('Local copy no longer available. Choose Save again to fetch it.');
  const progress = loaded => {
    job.pct = Math.floor(100 * loaded / h.bytes);
    el('swarmProgress').textContent = `${prefix}${h.title} · ${size(loaded)} / ${size(h.bytes)}`;
    el('hudSwarmBtn').textContent = `Swarm ${grants.size ? '↑ ' : ''}↓ ${job.pct}%`;
    if (job.reader) window.dispatchEvent(new CustomEvent('aesa:item-progress', { detail: {
      id: h.id, label: h.title, loaded, total: h.bytes, cancel: () => job.controller.abort(),
    } }));
  };
  progress(0);
  return room.fetchItem(h, signal, progress);
}
async function fetchForReader(session, h) {
  if (session !== room || !session.openRelays) throw new Error('Open Swarm and reconnect to the room before fetching this item.');
  if (!session.providers(h).length) throw new Error('No current offers. Retry when a peer shares this item.');
  if (!window.confirm(`Fetch ${h.title} (${size(h.bytes)}) from “${session.room}” into this tab? ${notice} Use Swarm → Save as to keep a file.`)) throw new Error('Download canceled.');
  return runTransfer(session, job => { job.reader = true; return request(job, h); });
}

// Picker calls must happen in the click task. No network fallback after a
// canceled picker. A folder job verifies and commits one portable item at a
// time, never pushing the batch through IndexedDB or the tab's reading cache.
function initDownloads() {
  const picker = typeof window.showSaveFilePicker === 'function';
  el('swarmFolder').hidden = typeof window.showDirectoryPicker !== 'function';
  if (!picker) el('readerSaveItem').textContent = el('swarmSave').textContent = 'Download';
  window.addEventListener('aesa:save-item', ({ detail }) => {
    const h = headers.find(h => h.id === detail.id && h.sha256 === detail.sha256);
    if (h && room) void saveItems([h], false).catch(error);
  });
  action('swarmSave', () => saveItems([selected()], false));
  action('swarmFolder', () => saveItems(headers.slice(), true));

  async function saveItems(items, batch) {
    const session = room;
    const filename = h => `aesa-${h.title.replace(/[^a-z0-9_-]+/gi, '-').slice(0, 64)}-${h.sha256.slice(0, 12)}${source.extension}`;
    const missing = items.filter(h => !availableCopy(h));
    if (missing.length && !session.openRelays) throw new Error('Open Swarm and reconnect to the room before fetching missing items.');
    if (missing.some(h => !session.providers(h).length)) throw new Error('Some items have no current offers. Select an available item instead.');
    if (missing.length && !window.confirm(`Fetch ${batch ? `${missing.length} items` : missing[0].title} (${total(missing)}) from “${session.room}” for disk only? ${notice}`)) return;
    await runTransfer(session, async job => {
      job.approved = new Set(missing);
      const signal = job.controller.signal;
      el('swarmProgress').textContent = 'Choose a destination…';
      const folder = batch ? await window.showDirectoryPicker({ mode: 'readwrite', id: 'aesa-room' }) : null;
      const target = !batch && picker ? await window.showSaveFilePicker({ suggestedName: filename(items[0]), id: 'aesa-room',
        types: [{ description: 'Sources file', accept: { [source.mime]: [source.extension] } }] }) : null;
      let saved = 0;
      try {
        // Check before spending bandwidth, then check again before creation.
        async function ensureFree(name) {
          try { await folder.getFileHandle(name); throw new Error(`${name} already exists. Choose an empty folder.`); }
          catch (err) { if (err.name !== 'NotFoundError') throw err; }
        }
        if (folder) for (const h of items) await ensureFree(filename(h));
        for (const h of items) {
          signal.throwIfAborted();
          const name = filename(h);
          const bytes = await request(job, h, batch ? `${saved + 1}/${items.length} · ` : '');
          const data = await source.portable(h, bytes);
          signal.throwIfAborted();
          let file = target;
          if (folder) {
            await ensureFree(name);
            signal.throwIfAborted();
            file = await folder.getFileHandle(name, { create: true });
          }
          if (file) {
            const writer = await file.createWritable({ mode: 'exclusive' });
            try {
              signal.throwIfAborted();
              await writer.write(data);
              signal.throwIfAborted();
              await writer.close();
            } catch (err) { await writer.abort().catch(() => {}); throw err; }
          } else {
            const { downloadSky } = await import('./sky-inquiry.js');
            signal.throwIfAborted();
            downloadSky(data, source.mime, name);
          }
          saved++;
        }
      } catch (err) {
        if (saved) throw new Error(`${saved} of ${items.length} saved. ${err.message}`);
        throw err;
      }
      showToast(`${folder || target ? `Saved ${saved}` : 'Download requested'} · Reopen through Sources.`);
    });
  }
}

function workspaceClient(mod, active) {
  const current = () => workspace === client && state.dagSummary?.activeWorkspace === active;
  const options = label => ({ note: `Swarm: ${label}`, baseSpecs: state.baseSpecs,
    timelineModulus: state.lensModulus.toString(), timelineResidue: state.lensResidue.toString() });
  function apply(res) {
    if (current()) {
      state.dagSummary = res.dag;
      if (applyFrame(res.frame)) {
        renderBreadcrumbs(); renderMintList(); renderPopulatedBasesAndResources(); renderInspector(); drawOverlay();
      }
    }
    return res.imported;
  }
  const client = new mod.AesaBrowserSwarm({
    getLocalState: () => ({ headCid: state.dagSummary?.headCid ?? null,
      mintCount: state.dagSummary?.activeMintCount ?? 0, spectrum: state.dagSummary?.activeSpectrum ?? null }),
    exportLocalCar: async () => {
      const out = await backend.dagExportCar({ includeMedia: false });
      return current() && out.workspace === active ? out.bytes : null;
    },
    exportRecentWiresHex: async () => {
      const out = await backend.dagExportWires(64);
      return current() ? out.wiresHex : [];
    },
    importVerifiedCar: async (bytes, label) => {
      if (!current()) throw new Error('Workspace closed.');
      return apply(await backend.dagImportCar(bytes, options(label)));
    },
    importVerifiedWires: async (wires, label) => {
      const verifier = await getBrowserWasmVerifier().catch(() => null);
      if (!current()) throw new Error('Workspace closed.');
      const valid = verifier ? wires.filter(hex => {
        try { const result = verifier.verifyMintWire(hexToBytes(hex), { Q: 1n, r: 0n }); return result.ok && result.consistent; }
        catch { return false; }
      }) : wires;
      const res = valid.length ? apply(await backend.importWires(valid, options(label))) : { importedMints: 0, rejectedMints: 0 };
      return { importedMints: res.importedMints, rejectedMints: res.rejectedMints + wires.length - valid.length };
    },
    onStatus: render,
  });
  return client;
}
export function notifySwarmLocalMint(wiresHex) {
  if (!workspace || !Array.isArray(wiresHex) || !wiresHex.length) return;
  void workspace.announceLocalUpdate({ wiresHex, publishDeadDrop: el('swarmAutoPublishChk').checked }).catch(error);
}

export function initSwarmControls() {
  if (!isBrowserWorkerMode) return;
  const panel = el('swarmPanel');
  panel.addEventListener('keydown', e => e.stopPropagation());
  panel.ontoggle = () => {
    el('hudSwarmBtn').setAttribute('aria-expanded', String(panel.matches(':popover-open')));
    if (panel.matches(':popover-open')) { render(); position(); }
  };
  window.addEventListener('resize', position);
  el('hudSwarmBtn').setAttribute('popovertarget', panel.id);
  action('swarmSettingsBtn', showPanel);
  action('swarmToggleBtn', () => room || workspace ? disconnect() : start(false));
  action('swarmWorkspace', () => start(true));
  action('swarmCopyLinkBtn', async () => {
    const url = new URL(location.pathname, location.origin);
    url.searchParams.set('room', settings().room);
    try { await navigator.clipboard.writeText(url.href); showToast('Room link copied. Opening it does not connect.'); }
    catch { showToast(url.href, 7000); }
  });
  action('swarmPublishBtn', async () => {
    if (!workspace || !window.confirm(`Publish workspace data to public relays in “${workspace.getStatus().room}”? Copies may persist after disconnect.`)) return;
    const sent = await workspace.publishDeadDrop();
    showToast(`Sent to ${sent} relays.`);
  });
  el('swarmAutoPublishChk').onchange = e => {
    if (e.target.checked && (!workspace || !window.confirm('Publish future mints to public relays until disconnect? Copies may persist.'))) e.target.checked = false;
  };
  action('swarmRetry', () => { room.retryRelays(); render(); });
  el('swarmPick').onchange = renderAvailability;
  action('swarmRefresh', () => mountOffers());
  action('swarmClear', () => mountOffers(true));
  action('swarmShare', () => share(localChoices[el('swarmLocal').selectedIndex]));
  action('swarmReseed', () => {
    const items = copies().filter(i => !grants.has(i.header.sha256));
    share({ name: catalog.name, items, label: items.map(i => i.header.title).join(', ') });
  });
  action('swarmOpen', () => {
    const ref = catalog.search('', { documentId: selected().id })[0].ref;
    panel.hidePopover();
    window.dispatchEvent(new CustomEvent('aesa:open-document', { detail: ref }));
  });
  action('swarmCancel', () => transfer?.controller.abort());
  initDownloads();
  window.addEventListener('aesa:workspace-changing', () => { if (workspace) disconnect(); });
  window.addEventListener('aesa:collection-mounted', render);
  window.addEventListener('aesa:collection-removed', ({ detail: name }) => {
    const replacedRoom = catalog?.name === name && localCollection(name) === catalog;
    if (catalog?.name === name && !replacedRoom) {
      transfer?.controller.abort(); catalog = null; headers = []; leftCatalog = true;
    }
    if (!replacedRoom) revoke(g => g.name === name);
  });
  window.addEventListener('aesa:item-loaded', render);
  window.addEventListener('pagehide', disconnect);
  render();
  const slug = parseRoomSlugFromLocation(location.search, location.hash);
  if (slug) { el('swarmRoomInput').value = slug; showPanel(); }
}
