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
      if (!msg || typeof msg.id !== "number") return;
      const entry = pending.get(msg.id);
      if (!entry) return;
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

function workerCall(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++rpcSeq;
    pending.set(id, { resolve, reject });
    getWorker().postMessage({ id, method, params });
  });
}

async function httpJson(url, opts = undefined) {
  const res = await fetch(url, opts);
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data;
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

  async dagExportCar() {
    if (isBrowserWorkerMode) {
      return workerCall("dag-export-car");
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
};
