/**
 * Dual-runtime viewer backend adapter (`view/backend.js`).
 *
 * Automatically selects between:
 *   - **HTTP Backend** (local Node `npm run view` server at `/api/*`), OR
 *   - **Browser Web Worker Backend** (static web hosting e.g. `aesahaettr.com`, running
 *     Layer-0 `core/` v0.4 + `numerics/` + IndexedDB IPLD Witness DAG + `aesa-verifier.wasm`
 *     entirely in-browser with zero server trust).
 *
 * Selection rule:
 *   Set `window.__AESA_CONFIG__ = { mode: "worker", workerUrl: "./aesa-worker.js", wasmUrl: "./aesa-verifier.wasm", genesisUrl: "./genesis.car" }`
 *   in static HTML pages. When absent, defaults to HTTP mode against the local Node viewer server.
 */

const cfg = (typeof window !== "undefined" && window.__AESA_CONFIG__) || {};
export const isBrowserWorkerMode = cfg.mode === "worker";
export const wasmAssetUrl = cfg.wasmUrl || "/wasm/aesa-verifier.wasm";
export const genesisCarUrl = cfg.genesisUrl !== undefined ? cfg.genesisUrl : "./genesis.car";

let workerInstance = null;
let rpcSeq = 0;
const pending = new Map();
const mediaBlobUrlCache = new Map();

function getWorker() {
  if (!workerInstance) {
    const url = cfg.workerUrl || "./aesa-worker.js";
    workerInstance = new Worker(url, { type: "module" });
    workerInstance.addEventListener("message", (ev) => {
      const msg = ev.data;
      if (!msg) return;
      if (msg.type === "civic-progress") {
        window.dispatchEvent(new CustomEvent("aesa:civic-progress", { detail: msg }));
        return;
      }
      if (typeof msg.id !== "number") return;
      const entry = pending.get(msg.id);
      if (!entry) return;
      if (msg.type === 'sky-progress') {
        entry.progress?.(msg.data);
        return;
      }
      pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg.data);
      } else {
        entry.reject(new Error(msg.error || "Worker RPC error"));
      }
    });
    workerInstance.addEventListener("error", (ev) => {
      const err = new Error(ev.message || "Web Worker crashed");
      for (const entry of pending.values()) entry.reject(err);
      pending.clear();
    });
  }
  return workerInstance;
}

// Tab-local documents carry read functions, so compose them after transport,
// including frames returned inside import, sync and pin responses.
const localMounts = new Map();
export function mountLocalCollection(collection) {
  const { name } = collection;
  const replaced = localMounts.has(name);
  localMounts.set(name, collection);
  if (replaced) notifyRemoved(name);
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('aesa:collection-mounted', { detail: name }));
}
export function unmountLocalCollection(name) {
  if (!localMounts.delete(name)) return false;
  notifyRemoved(name);
  return true;
}
function notifyRemoved(name) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('aesa:collection-removed', { detail: name }));
}
export function localCollection(name) {
  return localMounts.get(name);
}
export function listLocalCollections() {
  return [...localMounts.keys()];
}
// Look up the current mount at read time. Do not retain a borrowed copy in a room.
export function mountedCopy(header) {
  for (const collection of localMounts.values()) {
    const copy = collection.localCopy?.(header);
    if (copy) return copy;
  }
}
// References and page text stay on this side of both transports.
export function searchLocalCollections(q, options) {
  const hits = [...localMounts.values()].flatMap(collection => {
    if (options?.collection && collection.name !== options.collection) return [];
    try {
      return collection.search?.(q, options) ?? [];
    } catch (error) {
      if (!options?.onError) throw error;
      options.onError(collection.name);
      return [];
    }
  });
  if (options?.collection || options?.scope) return hits;
  const unique = new Map();
  for (const hit of hits) {
    const key = hit.ref?.contentKey ?? hit;
    const prior = unique.get(key);
    if (!prior) { unique.set(key, hit); continue; }
    const sources = [...(prior.sources ?? [prior.ref.collection]), hit.ref.collection];
    const preferLocal = prior.ref.roomItem && !hit.ref.roomItem;
    unique.set(key, { ...(preferLocal ? hit : prior), sources });
  }
  return [...unique.values()];
}

async function withLocalCollections(data) {
  if (!localMounts.size) return data;
  const frame = data?.frame?.portals ? data.frame : data;
  if (!frame?.portals || !frame.enrichedSpecs) return data;
  let current = { ...frame, enrichedActiveBases: frame.enrichedSpecs };
  for (const { mount } of localMounts.values()) current = await mount(current);
  const { enrichedActiveBases, ...fields } = current;
  const result = { ...fields, enrichedSpecs: enrichedActiveBases };
  return frame === data ? result : { ...data, frame: result };
}

function workerCall(method, params = {}, progress) {
  return new Promise((resolve, reject) => {
    const id = ++rpcSeq;
    pending.set(id, { resolve, reject, progress });
    if (method === 'dag-workspace' || method === 'dag-reset') window.dispatchEvent(new Event('aesa:workspace-changing'));
    getWorker().postMessage({ id, method, params });
  }).then(withLocalCollections);
}

async function httpJson(url, opts = undefined) {
  const res = await fetch(url, opts);
  const data = await res.json();
  if (!res.ok) {
    throw Object.assign(new Error(data?.error || `HTTP ${res.status}`), { status: res.status });
  }
  return withLocalCollections(data);
}

/**
 * Resolve a media manifest's playable/previewable URL.
 * In HTTP mode returns `/api/media/<cid>`; in browser-worker mode reconstructs
 * the verified bytes from IndexedDB and caches an object `blob:` URL.
 */
export async function resolveMediaContentUrl(manifestCid) {
  if (!isBrowserWorkerMode) {
    return `/api/media/${encodeURIComponent(manifestCid)}`;
  }
  if (mediaBlobUrlCache.has(manifestCid)) {
    return mediaBlobUrlCache.get(manifestCid);
  }
  const res = await workerCall("get-media", { manifestCid });
  const blob = new Blob([res.bytes], { type: res.mimeType || "application/octet-stream" });
  const url = URL.createObjectURL(blob);
  mediaBlobUrlCache.set(manifestCid, url);
  return url;
}

// One speculative read at a time. The reader can claim it while in flight
// or shortly after completion. Failed guesses never suppress a real retry.
let warmAct = null;
export function prefetchCivicAct(id) {
  if (warmAct?.pending || (warmAct?.id === id && performance.now() < warmAct.until)) return;
  const entry = { id, pending:true, promise:backend.civicAct(id) };
  warmAct = entry;
  entry.promise.then(() => {
    entry.pending = false;
    entry.until = performance.now() + 30000;
  }, () => {
    if (warmAct === entry) warmAct = null;
  });
}

export function readCivicAct(id) {
  if (warmAct?.id !== id || (!warmAct.pending && performance.now() >= warmAct.until)) return backend.civicAct(id);
  const { promise } = warmAct;
  warmAct = null;
  return promise;
}

export const backend = {
  isWorker: isBrowserWorkerMode,

  async init() {
    if (isBrowserWorkerMode) {
      return workerCall("init", { genesisUrl: genesisCarUrl });
    }
    return httpJson("/api/init");
  },

  async groove(params) {
    if (isBrowserWorkerMode) {
      return workerCall("groove", params);
    }
    const qs = new URLSearchParams({
      p: String(params.p),
      cellBits: String(params.cellBits ?? "auto"),
      bases: JSON.stringify(params.bases || []),
      coordSpace: params.coordSpace || "auto",
    });
    return httpJson(`/api/groove?${qs.toString()}`);
  },

  async frame(body) {
    if (isBrowserWorkerMode) {
      return workerCall("frame", body);
    }
    return httpJson("/api/frame", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  },

  async mint(body) {
    if (isBrowserWorkerMode) {
      return workerCall("mint", body);
    }
    return httpJson("/api/mint", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  },

  async mintSequence(body) {
    if (isBrowserWorkerMode) {
      return workerCall("mint-sequence", body);
    }
    return httpJson("/api/mint-sequence", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  },

  async visit(body) {
    if (isBrowserWorkerMode) {
      return workerCall("visit", body);
    }
    return httpJson("/api/visit", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  },

  async ingestFile(body) {
    if (isBrowserWorkerMode) {
      return workerCall("ingest-file", body);
    }
    return httpJson("/api/ingest/file", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  },

  async ingestSources({ urls, files }, progress) {
    if (isBrowserWorkerMode) return workerCall('ingest-urls', { urls, files }, progress);
    const encoded = files.map(({ name, bytes }) => {
      let text = '';
      for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
      return { name, dataBase64: btoa(text) };
    });
    const res = await fetch('/api/ingest/urls', {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/x-ndjson' },
      body: JSON.stringify({ urls, files: encoded }),
    });
    if (!res.ok) throw new Error((await res.json()).error || `HTTP ${res.status}`);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let partial = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error('Stream ended before the batch was sealed');
      const rows = (partial + value).split('\n');
      partial = rows.pop();
      for (const row of rows) {
        const data = JSON.parse(row);
        if (data.error) throw new Error(data.error);
        if (data.rootCid) return data;
        progress(data);
      }
    }
  },

  async skyCar(rootCid) {
    if (isBrowserWorkerMode) return workerCall('sky-car', { rootCid });
    const res = await fetch(`/api/ingest/urls/car?root=${encodeURIComponent(rootCid)}`);
    if (!res.ok) throw new Error((await res.json()).error || `HTTP ${res.status}`);
    return res.arrayBuffer();
  },

  async ingestUrl(body) {
    if (isBrowserWorkerMode) {
      return workerCall("ingest-url", body);
    }
    return httpJson("/api/ingest/url", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  },

  async mintRays(cid) {
    if (isBrowserWorkerMode) {
      return workerCall("mint-rays", { cid });
    }
    return httpJson(`/api/mint/${encodeURIComponent(cid)}/rays`);
  },

  async localMinibrot(body) {
    if (isBrowserWorkerMode) {
      return workerCall("local-minibrot", body);
    }
    return httpJson("/api/local-minibrot", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  },

  async allocateNamedBase(body) {
    if (isBrowserWorkerMode) {
      return workerCall("allocate-named-base", body);
    }
    return httpJson("/api/allocate-named-base", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  },

  async perturbTile(body) {
    if (isBrowserWorkerMode) {
      return workerCall("perturb-tile", body);
    }
    return httpJson("/api/perturb-tile", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  },

  async dagSummary() {
    if (isBrowserWorkerMode) {
      return workerCall("dag-summary");
    }
    return httpJson("/api/dag/summary");
  },

  async dagExport() {
    if (isBrowserWorkerMode) {
      return workerCall("dag-export");
    }
    return httpJson("/api/dag/export");
  },

  async dagExportCar({ includeMedia = true } = {}) {
    if (isBrowserWorkerMode) {
      return workerCall("dag-export-car", { includeMedia });
    }
    const res = await fetch("/api/dag/export");
    const bundle = await res.json();
    if (!res.ok) throw new Error(bundle?.error || "Export failed");
    return { workspace: bundle.workspace || "default", jsonBundle: bundle };
  },

  async dagExportWires(limit = 64) {
    if (isBrowserWorkerMode) {
      return workerCall("dag-export-wires", { limit });
    }
    return { wiresHex: [], total: 0 };
  },

  async dagImportCar(bytes, extra = {}) {
    if (isBrowserWorkerMode) {
      return workerCall("dag-import-car", { bytes, ...extra });
    }
    throw new Error("Drop .car import directly into browser mode or use `aesa import-car` on Node CLI.");
  },

  async importWires(wiresHex, extra = {}) {
    if (isBrowserWorkerMode) {
      return workerCall("import-wires", { wiresHex, ...extra });
    }
    return { imported: { importedMints: 0, rejectedMints: 0 } };
  },

  async importWire(wireHex) {
    if (isBrowserWorkerMode) {
      return workerCall("import-wire", { wireHex });
    }
    return null;
  },

  async dagWorkspace(name) {
    if (isBrowserWorkerMode) {
      return workerCall("dag-workspace", { name });
    }
    return httpJson("/api/dag/workspace", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name }),
    });
  },

  async dagReset(reloadGenesis = false) {
    if (isBrowserWorkerMode) {
      return workerCall("dag-reset", { reloadGenesis });
    }
    throw new Error("Local sky reset is available in browser IndexedDB mode; on Node switch workspaces.");
  },

  async dagSyncPull(body) {
    if (isBrowserWorkerMode) {
      return workerCall("dag-sync-pull", body);
    }
    return httpJson("/api/dag/sync-pull", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  },

  async dagBrokerDiscover(body) {
    if (isBrowserWorkerMode) {
      return workerCall("dag-broker-discover", body);
    }
    return httpJson("/api/dag/broker-discover", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  },

  // ── Civic Legislation Atlas API ──────────────────────────────────────────
  async civicStatus() {
    if (isBrowserWorkerMode) return workerCall("civic-status");
    return httpJson("/api/civic/status");
  },

  async civicLoadAtlas(manifestUrl) {
    if (isBrowserWorkerMode) return workerCall("civic-load-atlas", { manifestUrl });
    return httpJson("/api/civic/status");
  },

  async civicSearchMounted(params) {
    if (isBrowserWorkerMode) return workerCall('civic-search-mounted', params);
    return httpJson('/api/civic/search-mounted', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(params),
    });
  },

  async civicSearch(params = {}) {
    if (isBrowserWorkerMode) return workerCall("civic-search", params);
    const qs = new URLSearchParams();
    if (params.q !== undefined) qs.set("q", String(params.q));
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.xmlOnly) qs.set("xmlOnly", "1");
    if (params.type) qs.set("type", String(params.type));
    if (params.yearMin !== undefined) qs.set("yearMin", String(params.yearMin));
    if (params.yearMax !== undefined) qs.set("yearMax", String(params.yearMax));
    return httpJson(`/api/civic/search?${qs.toString()}`);
  },

  async civicFulltext(params = {}) {
    if (isBrowserWorkerMode) return workerCall("civic-fulltext", params);
    const qs = new URLSearchParams();
    if (params.q !== undefined) qs.set("q", String(params.q));
    if (params.limit !== undefined) qs.set("limit", String(params.limit));
    if (params.type) qs.set('type', String(params.type));
    if (params.year !== undefined && params.year !== null && params.year !== "") {
      qs.set("year", String(params.year));
    }
    if (Array.isArray(params.slices) && params.slices.length > 0) {
      qs.set("slices", params.slices.join(","));
    }
    return httpJson(`/api/civic/fulltext?${qs.toString()}`);
  },

  async civicAct(id) {
    if (isBrowserWorkerMode) return workerCall("civic-act", { id });
    return httpJson(`/api/civic/act?id=${encodeURIComponent(id)}`);
  },

  async civicSection(params = {}) {
    if (isBrowserWorkerMode) return workerCall("civic-section", params);
    const qs = new URLSearchParams();
    if (params.uri) qs.set("uri", params.uri);
    if (params.cid) qs.set("cid", params.cid);
    if (params.sliceId) qs.set("sliceId", params.sliceId);
    return httpJson(`/api/civic/section?${qs.toString()}`);
  },

  async civicReceipt(uri) {
    if (isBrowserWorkerMode) return workerCall("civic-receipt", { uri });
    const res = await fetch(`/api/civic/receipt?uri=${encodeURIComponent(uri)}`);
    if (!res.ok) {
      let msg = `Receipt failed (${res.status})`;
      try {
        const j = await res.json();
        if (j?.error) msg = j.error;
      } catch { /* ignore */ }
      throw new Error(msg);
    }
    const bytes = new Uint8Array(await res.arrayBuffer());
    return {
      filename: `${uri.replace(/[^a-zA-Z0-9_-]+/g, "_")}.receipt.car`,
      rootSnapshotCid: res.headers.get("x-aesa-root-cid") || "",
      actMintCid: res.headers.get("x-aesa-mint-cid") || "",
      sectionBlockCid: res.headers.get("x-aesa-section-cid") || "",
      bytes,
    };
  },

  async civicPinAct(idPath) {
    if (isBrowserWorkerMode) return workerCall("civic-pin-act", { idPath });
    return httpJson("/api/civic/pin-act", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ idPath }),
    });
  },
};
