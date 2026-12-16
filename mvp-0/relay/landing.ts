/**
 * Zero-dependency HTML landing page for Blind Witness Relay (`relay/landing.ts`).
 *
 * Served on `GET /` when the client sends `Accept: text/html` (browsers), while
 * keeping `GET /` with `Accept: application/json` (and `GET /relay/info`) pure JSON
 * for CLI/agent callers.
 *
 * Includes an interactive, pure-browser XMR402 & L402 (Lightning) Pass Checkout that calls
 * `POST /relay/challenge` and polls `POST /relay/claim` — zero external JS/CSS/fonts!
 */

import type { RelayTierSpec } from "./payment.ts";

export type RelayLandingModel = {
  readonly service: string;
  readonly version: string;
  readonly coreVersion: string;
  readonly blindMode: boolean;
  readonly publicReads: boolean;
  readonly paymentRails: readonly string[];
  readonly tiers: readonly RelayTierSpec[];
  readonly vaultCount: number;
};

function formatXmr(piconeroStr: string): string {
  const n = BigInt(piconeroStr);
  const whole = n / 1_000_000_000_000n;
  const frac = (n % 1_000_000_000_000n)
    .toString()
    .padStart(12, "0")
    .replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
}

function escapeHtml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function renderRelayLandingHtml(info: RelayLandingModel): string {
  const hasXmr = info.paymentRails.includes("xmr402");
  const hasLn = info.paymentRails.includes("l402");
  const defaultRail = hasXmr ? "xmr402" : hasLn ? "l402" : (info.paymentRails[0] ?? "xmr402");

  const tierCards = info.tiers
    .map((t) => {
      const xmr = formatXmr(t.pricePiconero);
      const mb = Math.round(t.quotaBytes / (1024 * 1024));
      const days = Math.round(t.ttlSeconds / 86400);
      const satsLabel = `${t.priceSats.toLocaleString("en-US")} sats`;
      const primaryPrice = defaultRail === "l402" ? satsLabel : `${xmr} XMR`;
      return `<label class="tier-card" data-xmr="${escapeHtml(xmr)} XMR" data-sats="${escapeHtml(satsLabel)}">
        <input type="radio" name="tierId" value="${escapeHtml(t.id)}" ${t.id === "pass-100mb" ? "checked" : ""} />
        <div class="tier-top">
          <span class="tier-name">${escapeHtml(t.label)}</span>
          <span class="tier-price">${escapeHtml(primaryPrice)}</span>
        </div>
        <div class="tier-meta">${mb >= 1024 ? `${(mb / 1024).toFixed(0)} GiB` : `${mb} MiB`} &middot; ${days} days &middot; ${escapeHtml(satsLabel)} / ${escapeHtml(xmr)} XMR</div>
      </label>`;
    })
    .join("\n");

  const railsBadges = info.paymentRails
    .map((r) => `<span class="badge badge-ok">${escapeHtml(r.toUpperCase())}</span>`)
    .join(" ");

  const railSelector =
    hasXmr && hasLn
      ? `<div class="rail-tabs" role="radiogroup" aria-label="Payment rail">
      <label class="rail-tab">
        <input type="radio" name="rail" value="xmr402" ${defaultRail === "xmr402" ? "checked" : ""} />
        <span>Monero (<code>XMR402</code>)</span>
      </label>
      <label class="rail-tab">
        <input type="radio" name="rail" value="l402" ${defaultRail === "l402" ? "checked" : ""} />
        <span>Lightning (<code>L402</code>)</span>
      </label>
    </div>`
      : `<input type="hidden" name="rail" value="${escapeHtml(defaultRail)}" />`;

  const subtitleRails =
    hasXmr && hasLn
      ? `Monero <code>XMR402</code> or Bitcoin Lightning <code>L402</code>`
      : hasLn
        ? `Bitcoin Lightning <code>L402</code>`
        : `Monero <code>XMR402</code>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Æsahættr Blind Witness Relay</title>
<style>
  :root {
    --bg: #0b0d10;
    --panel: #12161c;
    --border: #232a35;
    --text: #e6ebf2;
    --muted: #8b95a5;
    --accent: #f26822;
    --ln: #f5b942;
    --ok: #38d39f;
    --warn: #f5b942;
    --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0;
    background: var(--bg);
    color: var(--text);
    font: 15px/1.55 system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
    padding: 2rem 1rem 4rem;
  }
  .wrap { max-width: 780px; margin: 0 auto; }
  header { border-bottom: 1px solid var(--border); padding-bottom: 1.25rem; margin-bottom: 1.5rem; }
  h1 { margin: 0 0 .35rem; font-size: 1.65rem; letter-spacing: -0.02em; }
  .sub { color: var(--muted); margin: 0; }
  .badges { display: flex; flex-wrap: wrap; gap: .45rem; margin-top: .85rem; }
  .badge {
    font: 12px/1 var(--mono);
    padding: .35rem .55rem;
    border-radius: 4px;
    border: 1px solid var(--border);
    background: var(--panel);
    color: var(--muted);
  }
  .badge-ok { color: var(--ok); border-color: rgba(56,211,159,.35); }
  .badge-xmr { color: var(--accent); border-color: rgba(242,104,34,.4); }
  .badge-ln { color: var(--ln); border-color: rgba(245,185,66,.4); }
  section {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 1.25rem;
    margin-bottom: 1.25rem;
  }
  h2 { margin: 0 0 .75rem; font-size: 1.05rem; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); }
  .rail-tabs { display: flex; gap: .5rem; margin-bottom: .9rem; flex-wrap: wrap; }
  .rail-tab {
    display: inline-flex;
    align-items: center;
    gap: .4rem;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: .45rem .8rem;
    cursor: pointer;
    background: #0e1217;
    font-size: 13px;
    font-weight: 600;
  }
  .rail-tab input { display: none; }
  .rail-tab:has(input:checked) { border-color: var(--accent); background: rgba(242,104,34,.12); color: var(--text); }
  .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: .75rem; margin-bottom: 1rem; }
  .tier-card {
    display: block;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: .85rem;
    cursor: pointer;
    background: #0e1217;
  }
  .tier-card:has(input:checked) { border-color: var(--accent); background: rgba(242,104,34,.08); }
  .tier-card input { display: none; }
  .tier-top { display: flex; justify-content: space-between; gap: .5rem; font-weight: 600; margin-bottom: .3rem; }
  .tier-price { color: var(--accent); font-family: var(--mono); white-space: nowrap; }
  .tier-meta { font: 12px/1.4 var(--mono); color: var(--muted); }
  .row { display: flex; gap: .6rem; flex-wrap: wrap; align-items: center; }
  input[type=text] {
    flex: 1 1 240px;
    background: #0b0d10;
    border: 1px solid var(--border);
    color: var(--text);
    font: 14px/1.4 var(--mono);
    padding: .6rem .75rem;
    border-radius: 6px;
  }
  button {
    background: var(--accent);
    color: #fff;
    border: 0;
    border-radius: 6px;
    padding: .65rem 1.05rem;
    font-weight: 600;
    cursor: pointer;
  }
  button.secondary { background: #1e2530; color: var(--text); border: 1px solid var(--border); }
  button:disabled { opacity: .55; cursor: default; }
  pre, code {
    font-family: var(--mono);
    font-size: 13px;
  }
  pre {
    background: #090b0e;
    border: 1px solid var(--border);
    border-radius: 6px;
    padding: .85rem;
    overflow-x: auto;
    margin: .6rem 0 0;
    white-space: pre-wrap;
    word-break: break-all;
  }
  .status { margin-top: .85rem; font: 13px/1.5 var(--mono); color: var(--warn); }
  .status.ok { color: var(--ok); }
  .hidden { display: none; }
  ul.props { margin: 0; padding-left: 1.15rem; color: var(--muted); }
  ul.props li { margin: .3rem 0; }
  ul.props strong { color: var(--text); }
</style>
</head>
<body>
<div class="wrap">
  <header>
    <h1>Æsahættr Blind Witness Relay</h1>
    <p class="sub">Zero-KYC, zero-plaintext encrypted folder &amp; Obsidian vault sync paid via ${subtitleRails}.</p>
    <div class="badges">
      ${railsBadges}
      <span class="badge badge-ok">BLIND MODE: ${info.blindMode ? "ENFORCED (AENC AES-256-GCM ONLY)" : "OPTIONAL"}</span>
      <span class="badge">CORE v${escapeHtml(info.coreVersion)}</span>
      <span class="badge">ACTIVE VAULTS: ${info.vaultCount}</span>
      ${hasXmr ? `<span class="badge badge-xmr">VIEW-ONLY XMR WALLET</span>` : ""}
      ${hasLn ? `<span class="badge badge-ln">INSTANT LIGHTNING L402</span>` : ""}
    </div>
  </header>

  <section>
    <h2>1. Buy an Anonymous Vault Pass</h2>
    ${railSelector}
    <div class="grid">
      ${tierCards}
    </div>
    <div class="row">
      <input id="vaultId" type="text" placeholder="opaque-vault-id (4-64 chars: a-z A-Z 0-9 _ -)" />
      <button type="button" class="secondary" id="genVault">Random ID</button>
      <button type="button" id="buyBtn">${defaultRail === "l402" ? "Generate Lightning Invoice" : "Generate XMR Subaddress"}</button>
    </div>

    <div id="checkout" class="hidden">
      <div class="status" id="statusLine">Waiting for payment...</div>
      <pre id="payBox"></pre>
      <div class="row" style="margin-top:.65rem;">
        <button type="button" class="secondary" id="copyPrimary">Copy Address / Invoice</button>
        <button type="button" class="secondary" id="copyUri">Copy Payment URI</button>
        <button type="button" class="secondary" id="checkNow">Check Payment Now</button>
      </div>
    </div>

    <div id="passResult" class="hidden">
      <div class="status ok">Payment confirmed! Save this Bearer pass to <code>~/.aesa-pass</code> (mode 0600):</div>
      <pre id="passBox"></pre>
      <div class="row" style="margin-top:.65rem;">
        <button type="button" id="copyPass">Copy Bearer Pass</button>
      </div>
    </div>
  </section>

  <section>
    <h2>2. CLI Quickstart (No Account, No Email)</h2>
    <pre><code># 1. Generate a client-side encryption key (NEVER leaves your machine)
aesa keygen --out ~/.aesa-vault.key

# 2. Buy a pass directly from your terminal (--rail xmr402 or --rail l402)
aesa buy-pass --relay <span id="originA"></span> --vault my_vault --rail <span id="cliRail">${escapeHtml(defaultRail)}</span> --tier pass-100mb --poll --out ~/.aesa-pass

# 3. Sync your Obsidian / Markdown folder across devices (blind AES-256-GCM ciphertext)
aesa watch ~/Notes --relay <span id="originB"></span> --vault my_vault --auth-file ~/.aesa-pass --key-file ~/.aesa-vault.key</code></pre>
  </section>

  <section>
    <h2>3. Cryptographic Guarantees</h2>
    <ul class="props">
      <li><strong>Blind-by-default (HTTP 422 on plaintext):</strong> Every pushed leaf and media chunk is checked for the <code>AENC</code> AEAD ciphertext header before hitting disk.</li>
      <li><strong>Tamper-evident Witness DAG + Equivocation Detection:</strong> Replicates incremental CAR v1 deltas with signed causal witness receipts and detects split-brain forks automatically.</li>
      <li><strong>Dual Sovereign Rails:</strong> Pay with unlinkable Monero subaddresses (<code>XMR402</code>, view-only wallet) or instant Bitcoin Lightning invoices (<code>L402</code> — works with any LN wallet via <code>/relay/claim</code> or native <code>Authorization: L402 &lt;macaroon&gt;:&lt;preimage&gt;</code>).</li>
      <li><strong>Machine-readable API:</strong> <code>GET /relay/info</code>, <code>POST /relay/challenge</code>, <code>POST /relay/claim</code>, <code>POST /v/&lt;vaultId&gt;/v1/car</code>.</li>
    </ul>
  </section>
</div>
<script>
(() => {
  const origin = window.location.origin;
  document.getElementById("originA").textContent = origin;
  document.getElementById("originB").textContent = origin;

  const vaultInput = document.getElementById("vaultId");
  const genBtn = document.getElementById("genVault");
  const buyBtn = document.getElementById("buyBtn");
  const checkout = document.getElementById("checkout");
  const statusLine = document.getElementById("statusLine");
  const payBox = document.getElementById("payBox");
  const passResult = document.getElementById("passResult");
  const passBox = document.getElementById("passBox");
  const copyPrimaryBtn = document.getElementById("copyPrimary");
  const copyUriBtn = document.getElementById("copyUri");
  const cliRailSpan = document.getElementById("cliRail");

  let activeChallenge = null;
  let pollTimer = null;

  function selectedRail() {
    const checked = document.querySelector('input[name="rail"]:checked');
    if (checked) return checked.value;
    const hidden = document.querySelector('input[name="rail"]');
    return hidden ? hidden.value : "${escapeHtml(defaultRail)}";
  }

  function syncRailUi() {
    const r = selectedRail();
    buyBtn.textContent = r === "l402" ? "Generate Lightning Invoice" : "Generate XMR Subaddress";
    if (cliRailSpan) cliRailSpan.textContent = r;
    document.querySelectorAll(".tier-card").forEach((card) => {
      const priceEl = card.querySelector(".tier-price");
      if (!priceEl) return;
      priceEl.textContent = r === "l402" ? card.getAttribute("data-sats") : card.getAttribute("data-xmr");
    });
  }

  document.querySelectorAll('input[name="rail"]').forEach((el) => {
    el.addEventListener("change", syncRailUi);
  });
  syncRailUi();

  function randomVaultId() {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    return "v_" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  }
  vaultInput.value = randomVaultId();
  genBtn.onclick = () => { vaultInput.value = randomVaultId(); };

  async function copyText(str, btn) {
    try {
      await navigator.clipboard.writeText(str);
      const old = btn.textContent;
      btn.textContent = "Copied!";
      setTimeout(() => { btn.textContent = old; }, 1400);
    } catch {}
  }

  copyPrimaryBtn.onclick = (e) => {
    if (!activeChallenge) return;
    const text = activeChallenge.rail === "l402" ? (activeChallenge.invoice || "") : (activeChallenge.subaddress || "");
    copyText(text, e.target);
  };
  copyUriBtn.onclick = (e) => {
    if (!activeChallenge) return;
    const text = activeChallenge.rail === "l402"
      ? ("lightning:" + (activeChallenge.invoice || ""))
      : (activeChallenge.moneroUri || "");
    copyText(text, e.target);
  };
  document.getElementById("copyPass").onclick = (e) => copyText(passBox.textContent || "", e.target);

  async function pollOnce() {
    if (!activeChallenge || !activeChallenge.macaroon) return;
    try {
      const res = await fetch("/relay/claim", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: activeChallenge.macaroon })
      });
      const data = await res.json();
      if (res.status === 200 && data.paid && data.authorization) {
        clearInterval(pollTimer);
        pollTimer = null;
        const proofLabel = data.rail === "l402" ? ("paymentHash " + (data.paymentHash || "")) : ("txid " + (data.txid || ""));
        statusLine.textContent = "Confirmed (" + proofLabel + ")!";
        statusLine.className = "status ok";
        passBox.textContent = data.authorization;
        passResult.classList.remove("hidden");
        return;
      }
      if (res.status === 202) {
        if (activeChallenge.rail === "l402") {
          statusLine.textContent = "Waiting for Lightning payment... (" + (data.receivedSats || 0) + "/" + (data.requiredSats || "?") + " sats)";
        } else {
          const pool = data.poolPiconero && data.poolPiconero !== "0" ? " (in mempool, waiting confirmations...)" : "";
          statusLine.textContent = "Waiting for XMR... received=" + (data.receivedPiconero || "0") + "/" + (data.requiredPiconero || "?") + " piconero, conf=" + (data.confirmations || 0) + "/" + (data.minConfirmations || 1) + pool;
        }
        return;
      }
      statusLine.textContent = "Claim status (" + res.status + "): " + (data.error || "unknown error");
    } catch (err) {
      statusLine.textContent = "Poll error: " + err.message;
    }
  }

  document.getElementById("checkNow").onclick = pollOnce;

  buyBtn.onclick = async () => {
    const vaultId = vaultInput.value.trim();
    const tierEl = document.querySelector('input[name="tierId"]:checked');
    const tierId = tierEl ? tierEl.value : "pass-100mb";
    const rail = selectedRail();
    if (!/^[a-zA-Z0-9_-]{4,64}$/.test(vaultId)) {
      alert("vaultId must be 4-64 characters: letters, numbers, _ or -");
      return;
    }
    buyBtn.disabled = true;
    passResult.classList.add("hidden");
    try {
      const res = await fetch("/relay/challenge", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ vaultId, rail, tierId })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
      activeChallenge = data;
      if (data.rail === "l402") {
        copyPrimaryBtn.textContent = "Copy BOLT11 Invoice";
        copyUriBtn.textContent = "Copy lightning: URI";
        payBox.textContent =
          "Vault ID     : " + data.vaultId + "\\n" +
          "Tier         : " + data.tier.label + "\\n" +
          "Amount       : " + data.tier.priceSats + " sats\\n" +
          "BOLT11       : " + (data.invoice || "(none)") + "\\n" +
          "Payment Hash : " + (data.paymentHash || "(none)") + "\\n" +
          "Expires      : " + data.expiresAt;
        statusLine.textContent = "Lightning invoice generated. Pay from any LN wallet; polling every 2s...";
      } else {
        copyPrimaryBtn.textContent = "Copy Subaddress";
        copyUriBtn.textContent = "Copy monero: URI";
        const xmr = (Number(data.amountPiconero || 0) / 1e12).toFixed(6).replace(/\\.?0+$/, "");
        payBox.textContent =
          "Vault ID   : " + data.vaultId + "\\n" +
          "Tier       : " + data.tier.label + "\\n" +
          "Amount     : " + xmr + " XMR (" + data.amountPiconero + " piconero)\\n" +
          "Subaddress : " + (data.subaddress || "(none)") + "\\n" +
          "Monero URI : " + (data.moneroUri || "(none)") + "\\n" +
          "Expires    : " + data.expiresAt;
        statusLine.textContent = "Subaddress generated. Send exact amount; polling every 5s...";
      }
      checkout.classList.remove("hidden");
      statusLine.className = "status";
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = setInterval(pollOnce, data.rail === "l402" ? 2000 : 5000);
    } catch (err) {
      alert("Failed to create challenge: " + err.message);
    } finally {
      buyBtn.disabled = false;
    }
  };
})();
</script>
</body>
</html>
`;
}
