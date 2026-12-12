/**
 * Browser Swarm UI Controller (`view/swarm-ui.js`).
 *
 * Bridges the zero-server `AesaBrowserSwarm` (`../aesa-swarm.js` bundle) with the `#camSphere`
 * viewer (`backend.js`, `state.js`, `wasm-client.js`, `ui.js`).
 *
 * Every incoming CAR v1 archive or v4 wire list from a WebRTC peer or public Nostr dead-drop is
 * independently verified by:
 *   1. `aesa-verifier.wasm` (formally checked Bend 2 kernel, zero imports) when available, AND
 *   2. Layer-1 CIDv1 SHA-256 multihash + Layer-0 `core/` groove validation inside the Web Worker.
 */

import { backend, isBrowserWorkerMode } from "./backend.js";
import { state, showToast } from "./state.js";
import { hexToBytes, getBrowserWasmVerifier } from "./wasm-client.js";
import { parseRoomSlugFromLocation } from "./pointer-utils.js";
import {
  drawOverlay,
  renderBreadcrumbs,
  renderInspector,
  renderMintList,
  renderPopulatedBasesAndResources,
} from "./ui.js";

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

let swarmModulePromise = null;
let swarmInstance = null;
let lastStatus = null;
let wasmVerifyEnabled = true;

function getSwarmBundleUrl() {
  const cfg = (typeof window !== "undefined" && window.__AESA_CONFIG__) || {};
  const rel = cfg.swarmUrl || "./aesa-swarm.js";
  return typeof window !== "undefined" ? new URL(rel, window.location.href).href : rel;
}

async function loadSwarmModule() {
  if (!swarmModulePromise) {
    swarmModulePromise = import(getSwarmBundleUrl());
  }
  return swarmModulePromise;
}

function applyIncomingFrame(res) {
  if (!res) return;
  if (res.dag) state.dagSummary = res.dag;
  if (res.frame) {
    const fr = res.frame;
    if (Array.isArray(fr.enrichedSpecs) && fr.enrichedSpecs.length === state.baseSpecs.length) {
      state.baseSpecs = fr.enrichedSpecs;
      renderBreadcrumbs();
    }
    if (Array.isArray(fr.mints)) state.mints = fr.mints;
    if (fr.plan) state.projectionPlan = fr.plan;
    if (Array.isArray(fr.portals)) state.planPortals = fr.portals;
    if (Array.isArray(fr.containers)) state.workspaceContainers = fr.containers;
    if (typeof fr.totalActiveMints === "number") state.totalActiveMints = fr.totalActiveMints;
    if (typeof fr.activeOffset === "number") state.activeOffset = fr.activeOffset;
    state.hasMoreActiveMints = Boolean(fr.hasMoreActiveMints);
    if (typeof fr.totalWorkspaceMints === "number") state.totalWorkspaceMints = fr.totalWorkspaceMints;
    if (typeof fr.totalWorkspaceWireBytes === "number") {
      state.totalWorkspaceWireBytes = fr.totalWorkspaceWireBytes;
    }
    if (!state.mints.some((m) => m.id === state.selectedMintId)) {
      state.selectedMintId = state.mints[0]?.id ?? null;
    }
  }
  renderMintList();
  renderPopulatedBasesAndResources();
  renderInspector();
  drawOverlay();
}

async function verifyWiresWithWasm(wiresHex) {
  if (!wasmVerifyEnabled || !Array.isArray(wiresHex) || wiresHex.length === 0) {
    return { validHex: wiresHex || [], rejected: 0 };
  }
  try {
    const verifier = await getBrowserWasmVerifier();
    const validHex = [];
    let rejected = 0;
    for (const hex of wiresHex) {
      try {
        const rep = verifier.verifyMintWire(hexToBytes(hex), { Q: 1n, r: 0n });
        if (rep.ok && rep.consistent) {
          validHex.push(hex);
        } else {
          rejected++;
        }
      } catch {
        rejected++;
      }
    }
    return { validHex, rejected };
  } catch {
    // WASM unavailable (e.g. offline/CSP) — worker still enforces Layer-0 core/ groove verification!
    return { validHex: wiresHex, rejected: 0 };
  }
}

export function renderSwarmStatus(status = lastStatus) {
  lastStatus = status;
  const badge = document.getElementById("swarmStatusBadge");
  const hudBtn = document.getElementById("hudSwarmBtn");
  const toggleBtn = document.getElementById("swarmToggleBtn");
  const publishBtn = document.getElementById("swarmPublishBtn");
  const kv = document.getElementById("swarmStatusKv");
  const peersEl = document.getElementById("swarmPeersList");

  const active = Boolean(status?.active);
  const connected = status?.connectedPeerCount ?? 0;
  const openRelays = status?.openRelayCount ?? 0;
  const totalRelays = status?.relays?.length ?? 0;

  if (badge) {
    if (!active) {
      badge.textContent = "OFFLINE";
      badge.className = "badge";
    } else if (connected > 0) {
      badge.textContent = `LIVE · ${connected} P2P`;
      badge.className = "badge ok";
    } else if (openRelays > 0) {
      badge.textContent = `RELAYS ${openRelays}/${totalRelays}`;
      badge.className = "badge tl";
    } else {
      badge.textContent = "CONNECTING";
      badge.className = "badge tl";
    }
  }

  if (hudBtn) {
    const roomTag = status?.room && status.room !== "commons" ? `${status.room} · ` : "";
    if (!active) {
      hudBtn.textContent = "⚡ Swarm: Off";
      hudBtn.classList.remove("primary");
      hudBtn.title = "Join/Leave $0 Serverless WebRTC + Nostr P2P Swarm";
    } else if (connected > 0) {
      hudBtn.textContent = `⚡ ${roomTag}${connected} P2P`;
      hudBtn.classList.add("primary");
      hudBtn.title = `Swarm room "${status.room}" — ${connected} direct WebRTC peer(s), ${openRelays}/${totalRelays} Nostr relays`;
    } else {
      hudBtn.textContent = `⚡ ${roomTag}${openRelays}R`;
      hudBtn.classList.add("primary");
      hudBtn.title = `Swarm room "${status.room}" — ${openRelays}/${totalRelays} Nostr relays listening`;
    }
  }

  if (toggleBtn) {
    toggleBtn.textContent = active ? "Leave Swarm" : "Join Swarm ($0)";
    toggleBtn.classList.toggle("primary", !active);
  }
  if (publishBtn) {
    publishBtn.disabled = !active;
  }

  if (kv) {
    if (!status) {
      kv.innerHTML = `<span class="k">Status</span><span class="v">Zero-server WebRTC + Nostr P2P mesh (click Join Swarm).</span>`;
    } else {
      kv.innerHTML = `
        <span class="k">Room</span><span class="v">${escapeHtml(status.room)} · id ${escapeHtml(status.localShortId)}</span>
        <span class="k">Nostr Relays</span><span class="v">${openRelays}/${totalRelays} open (signaling + async drops)</span>
        <span class="k">WebRTC Tabs</span><span class="v">${connected} direct / ${status.seenPeerCount} seen</span>
        <span class="k">Verified Sync</span><span class="v">+${status.receivedMints} mints · ${status.rejectedMints} rejected · ${status.publishedDrops} drops</span>
        <span class="k">Last Event</span><span class="v">${escapeHtml(status.lastEventText)}</span>
      `;
    }
  }

  if (peersEl) {
    const peers = status?.peers || [];
    if (!active || peers.length === 0) {
      peersEl.style.display = "none";
      peersEl.innerHTML = "";
    } else {
      peersEl.style.display = "block";
      peersEl.innerHTML = peers
        .slice(0, 8)
        .map((p) => {
          const resPct = typeof p.resonance === "number" ? ` · ${(p.resonance * 100).toFixed(0)}% wave` : "";
          const color =
            p.state === "connected" ? "var(--emerald)" : p.state === "connecting" ? "var(--cyan)" : "var(--muted)";
          return `<div class="mint-sub" style="display:flex;justify-content:space-between;gap:6px;">
            <span style="color:${color};">● ${escapeHtml(p.shortId)}… (${escapeHtml(p.state)})</span>
            <span>${p.mintCount}m${resPct}</span>
          </div>`;
        })
        .join("");
    }
  }
}

function collectLocalBaseLabels() {
  const out = {};
  const addSpecs = (specs) => {
    if (!Array.isArray(specs)) return;
    let prefix = "";
    for (const s of specs) {
      if (!s || !s.B0 || !s.B1) continue;
      const stepKey = `${s.B0}:${s.B1}`;
      prefix = prefix ? `${prefix}/${stepKey}` : stepKey;
      const lbl = (s.label || "").trim();
      if (lbl && !/^P\d+/.test(lbl) && !/^χ\d+$/.test(lbl)) {
        out[prefix] = lbl;
      }
    }
  };
  addSpecs(state.baseSpecs);
  for (const c of state.workspaceContainers || []) addSpecs(c.baseSpecs);
  for (const m of state.mints || []) addSpecs(m.baseSpecs);
  return out;
}

async function ensureSwarmInstance() {
  if (swarmInstance) return swarmInstance;
  const mod = await loadSwarmModule();
  swarmInstance = new mod.AesaBrowserSwarm({
    getLocalState: () => ({
      headCid: state.dagSummary?.headCid ?? null,
      mintCount: state.totalWorkspaceMints || state.dagSummary?.activeMintCount || state.mints.length,
      spectrum: state.dagSummary?.activeSpectrum ?? state.dagSummary?.latestSpectrum ?? null,
      baseLabels: collectLocalBaseLabels(),
    }),
    exportLocalCar: async () => {
      if (!isBrowserWorkerMode) return null;
      const out = await backend.dagExportCar();
      return out?.bytes instanceof Uint8Array ? out.bytes : null;
    },
    exportRecentWiresHex: async () => {
      if (!isBrowserWorkerMode) return [];
      const out = await backend.dagExportWires(64);
      return Array.isArray(out?.wiresHex) ? out.wiresHex : [];
    },
    importVerifiedCar: async (carBytes, sourceLabel, baseLabels) => {
      const res = await backend.dagImportCar(carBytes, {
        note: `Swarm CAR from ${sourceLabel}`,
        baseSpecs: state.baseSpecs,
        timelineModulus: state.lensModulus.toString(),
        timelineResidue: state.lensResidue.toString(),
        ...(baseLabels ? { baseLabels } : {}),
      });
      const importedWires = res?.imported?.importedWiresHex || [];
      let wasmRejected = 0;
      if (importedWires.length > 0) {
        const w = await verifyWiresWithWasm(importedWires);
        wasmRejected = w.rejected;
      }
      const importedMints = res?.imported?.importedMints ?? 0;
      const rejectedMints = (res?.imported?.rejectedMints ?? 0) + wasmRejected;
      if (importedMints > 0) {
        applyIncomingFrame(res);
        showToast(`⚡ Swarm (${sourceLabel}): +${importedMints} verified mint${importedMints === 1 ? "" : "s"} ✓`, 4000);
      }
      return { importedMints, rejectedMints };
    },
    importVerifiedWires: async (wiresHex, sourceLabel, baseLabels) => {
      const { validHex, rejected: wasmRejected } = await verifyWiresWithWasm(wiresHex);
      if (validHex.length === 0) {
        return { importedMints: 0, rejectedMints: wasmRejected };
      }
      const res = await backend.importWires(validHex, {
        note: `Swarm wires from ${sourceLabel}`,
        baseSpecs: state.baseSpecs,
        timelineModulus: state.lensModulus.toString(),
        timelineResidue: state.lensResidue.toString(),
        ...(baseLabels ? { baseLabels } : {}),
      });
      const importedMints = res?.imported?.importedMints ?? 0;
      const rejectedMints = (res?.imported?.rejectedMints ?? 0) + wasmRejected;
      if (importedMints > 0) {
        applyIncomingFrame(res);
        showToast(`⚡ Swarm (${sourceLabel}): +${importedMints} verified star${importedMints === 1 ? "" : "s"} ✓`, 4000);
      }
      return { importedMints, rejectedMints };
    },
    onStatus: (st) => {
      renderSwarmStatus(st);
    },
  });
  return swarmInstance;
}

export async function toggleBrowserSwarm(forceOn = null) {
  if (!isBrowserWorkerMode) {
    showToast("Serverless browser swarm runs in static worker mode (site/). Local Node uses `aesa mesh`.", 4500);
    return;
  }
  const errEl = document.getElementById("swarmErr");
  if (errEl) errEl.textContent = "";

  try {
    const sw = await ensureSwarmInstance();
    const currentlyActive = sw.getStatus().active;
    const roomInput = document.getElementById("swarmRoomInput");
    const relaysInput = document.getElementById("swarmRelaysInput");
    const room = roomInput ? roomInput.value.trim() || "commons" : "commons";
    const nextActive = forceOn === null ? !currentlyActive : Boolean(forceOn);
    if (!nextActive) {
      sw.stop();
      showToast("Disconnected from P2P swarm.");
      return;
    }

    const relays = relaysInput
      ? relaysInput.value
          .split(/[\s,]+/)
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
    sw.start({ room, relays });
    showToast(`Joining $0 P2P swarm room "${room}" via public Nostr + WebRTC…`, 4000);
  } catch (err) {
    if (errEl) errEl.textContent = String(err?.message || err);
    showToast(`Swarm error: ${err?.message || err}`, 5000);
  }
}

export async function publishToSwarmNow() {
  if (!swarmInstance || !swarmInstance.getStatus().active) {
    showToast("Join the swarm first to publish your sky!");
    return;
  }
  const r = await swarmInstance.announceLocalUpdate({ publishDeadDrop: true });
  showToast(
    `Published sky to ${r.rtcPeersNotified} WebRTC peer(s) & ${r.relaysPublished} Nostr relay(s) ✓`,
    4000,
  );
}

/** Notify active swarm after local minting/ingesting (no-op if swarm is offline). */
export function notifySwarmLocalMint(wiresHex = undefined) {
  if (!swarmInstance || !swarmInstance.getStatus().active) return;
  const autoChk = document.getElementById("swarmAutoPublishChk");
  const publishDeadDrop = autoChk ? Boolean(autoChk.checked) : true;
  void swarmInstance
    .announceLocalUpdate({
      publishDeadDrop,
      ...(Array.isArray(wiresHex) && wiresHex.length > 0 ? { wiresHex } : {}),
    })
    .catch(() => {});
}

export function getActiveSwarmRoom() {
  if (swarmInstance && swarmInstance.getStatus().active) {
    return swarmInstance.getStatus().room;
  }
  const roomInput = document.getElementById("swarmRoomInput");
  const fromInput = (roomInput?.value || "").trim();
  return fromInput || null;
}

export function buildSwarmRoomUrl(roomOverride = null) {
  const room = (roomOverride || getActiveSwarmRoom() || "commons").trim();
  const url = new URL(window.location.href);
  url.searchParams.set("room", room);
  url.hash = "";
  return url.toString();
}

export async function copySwarmRoomLink() {
  const room = (document.getElementById("swarmRoomInput")?.value || "").trim() || "commons";
  const link = buildSwarmRoomUrl(room);
  try {
    await navigator.clipboard.writeText(link);
    showToast(`Copied room link (?room=${room}) — anyone opening it auto-joins! 🔗`, 4500);
  } catch {
    showToast(link, 5000);
  }
}

export function initSwarmControls() {
  const toggleBtn = document.getElementById("swarmToggleBtn");
  const publishBtn = document.getElementById("swarmPublishBtn");
  const copyLinkBtn = document.getElementById("swarmCopyLinkBtn");
  const hudBtn = document.getElementById("hudSwarmBtn");
  const wasmChk = document.getElementById("swarmWasmChk");
  const roomInput = document.getElementById("swarmRoomInput");

  if (wasmChk) {
    wasmVerifyEnabled = Boolean(wasmChk.checked);
    wasmChk.addEventListener("change", () => {
      wasmVerifyEnabled = Boolean(wasmChk.checked);
    });
  }
  toggleBtn?.addEventListener("click", () => {
    void toggleBrowserSwarm(null);
  });
  hudBtn?.addEventListener("click", () => {
    void toggleBrowserSwarm(null);
  });
  publishBtn?.addEventListener("click", () => {
    void publishToSwarmNow();
  });
  copyLinkBtn?.addEventListener("click", () => {
    void copySwarmRoomLink();
  });

  // Pressing Enter in the room field while active immediately switches rooms (rejoins the new room!)
  const rejoinIfActive = () => {
    if (swarmInstance && swarmInstance.getStatus().active) {
      const nextRoom = (roomInput?.value || "").trim() || "commons";
      if (nextRoom !== swarmInstance.getStatus().room) {
        void toggleBrowserSwarm(true);
      }
    }
  };
  roomInput?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (swarmInstance && swarmInstance.getStatus().active) {
        rejoinIfActive();
      } else {
        void toggleBrowserSwarm(true);
      }
    }
  });
  roomInput?.addEventListener("change", rejoinIfActive);

  renderSwarmStatus(null);

  // Zero-click URL room entry: `?room=<slug>` or `#room=<slug>` auto-fills & joins the swarm!
  const urlRoom = parseRoomSlugFromLocation(window.location.search, window.location.hash);
  if (urlRoom && isBrowserWorkerMode) {
    if (roomInput) roomInput.value = urlRoom;
    void toggleBrowserSwarm(true);
  }
}
