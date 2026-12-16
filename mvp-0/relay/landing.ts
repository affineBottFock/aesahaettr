/**
 * Zero-dependency HTML landing page for Blind Witness Relay (`relay/landing.ts`).
 *
 * Served on `GET /` when the client sends `Accept: text/html` (browsers), while
 * keeping `GET /` with `Accept: application/json` (and `GET /relay/info`) pure JSON
 * for CLI/agent callers.
 *
 * Includes an interactive, pure-browser XMR402 Pass Checkout that calls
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
  const tierCards = info.tiers
    .map((t) => {
      const xmr = formatXmr(t.pricePiconero);
      const mb = Math.round(t.quotaBytes / (1024 * 1024));
      const days = Math.round(t.ttlSeconds / 86400);
      return `<label class="tier-card">
        <input type="radio" name="tierId" value="${escapeHtml(t.id)}" ${t.id === "pass-100mb" ? "checked" : ""} />
        <div class="tier-top">
          <span class="tier-name">${escapeHtml(t.label)}</span>
          <span class="tier-price">${escapeHtml(xmr)} XMR</span>
        </div>
        <div class="tier-meta">${mb >= 1024 ? `${(mb / 1024).toFixed(0)} GiB` : `${mb} MiB`} &middot; ${days} days &middot; ${t.priceSats.toLocaleString("en-US")} sats</div>
      </label>`;
    })
    .join("\n");

  const railsBadges = info.paymentRails
    .map((r) => `<span class="badge badge-ok">${escapeHtml(r.toUpperCase())}</span>`)
    .join(" ");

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
  section {
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 1.25rem;
    margin-bottom: 1.25rem;
  }
  h2 { margin: 0 0 .75rem; font-size: 1.05rem; text-transform: uppercase; letter-spacing: .06em; color: var(--muted); }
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
    <p class="sub">Zero-KYC, zero-plaintext encrypted folder &amp; Obsidian vault sync paid via Monero <code>XMR402</code>.</p>
    <div class="badges">
      ${railsBadges}
      <span class="badge badge-ok">BLIND MODE: ${info.blindMode ? "ENFORCED (AENC AES-256-GCM ONLY)" : "OPTIONAL"}</span>
      <span class="badge">CORE v${escapeHtml(info.coreVersion)}</span>
      <span class="badge">ACTIVE VAULTS: ${info.vaultCount}</span>
      <span class="badge badge-xmr">VIEW-ONLY WALLET</span>
    </div>
  </header>

  <section>
    <h2>1. Buy an Anonymous Vault Pass</h2>
    <div class="grid">
      ${tierCards}
    </div>
    <div class="row">
      <input id="vaultId" type="text" placeholder="opaque-vault-id (4-64 chars: a-z A-Z 0-9 _ -)" />
      <button type="button" class="secondary" id="genVault">Random ID</button>
      <button type="button" id="buyBtn">Generate XMR Subaddress</button>
    </div>

    <div id="checkout" class="hidden">
      <div class="status" id="statusLine">Waiting for payment...</div>
      <pre id="payBox"></pre>
      <div class="row" style="margin-top:.65rem;">
        <button type="button" class="secondary" id="copyAddr">Copy Subaddress</button>
        <button type="button" class="secondary" id="copyUri">Copy monero: URI</button>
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

# 2. Buy a pass directly from your terminal (prints subaddress &amp; polls until paid)
aesa buy-pass --relay <span id="originA"></span> --vault my_vault --tier pass-100mb --poll --out ~/.aesa-pass

# 3. Sync your Obsidian / Markdown folder across devices (blind AES-256-GCM ciphertext)
aesa watch ~/Notes --relay <span id="originB"></span> --vault my_vault --auth-file ~/.aesa-pass --key-file ~/.aesa-vault.key</code></pre>
  </section>

  <section>
    <h2>3. Cryptographic Guarantees</h2>
    <ul class="props">
      <li><strong>Blind-by-default (HTTP 422 on plaintext):</strong> Every pushed leaf and media chunk is checked for the <code>AENC</code> AEAD ciphertext header before hitting disk.</li>
      <li><strong>Tamper-evident Witness DAG + Equivocation Detection:</strong> Replicates incremental CAR v1 deltas with signed causal witness receipts and detects split-brain forks automatically.</li>
      <li><strong>Unlinkable Subaddresses + View-Only RPC:</strong> Every pass generates a fresh Monero subaddress on a view-only wallet; the spend key never touches this server.</li>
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

  let activeChallenge = null;
  let pollTimer = null;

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

  document.getElementById("copyAddr").onclick = (e) => activeChallenge && copyText(activeChallenge.subaddress || "", e.target);
  document.getElementById("copyUri").onclick = (e) => activeChallenge && copyText(activeChallenge.moneroUri || "", e.target);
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
        statusLine.textContent = "Confirmed (txid " + data.txid + ")!";
        statusLine.className = "status ok";
        passBox.textContent = data.authorization;
        passResult.classList.remove("hidden");
        return;
      }
      if (res.status === 202) {
        const pool = data.poolPiconero && data.poolPiconero !== "0" ? " (in mempool, waiting confirmations...)" : "";
        statusLine.textContent = "Waiting for XMR... received=" + (data.receivedPiconero || "0") + "/" + (data.requiredPiconero || "?") + " piconero, conf=" + (data.confirmations || 0) + "/" + (data.minConfirmations || 1) + pool;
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
        body: JSON.stringify({ vaultId, rail: "xmr402", tierId })
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || ("HTTP " + res.status));
      activeChallenge = data;
      const xmr = (Number(data.amountPiconero || 0) / 1e12).toFixed(6).replace(/\\.?0+$/, "");
      payBox.textContent =
        "Vault ID   : " + data.vaultId + "\\n" +
        "Tier       : " + data.tier.label + "\\n" +
        "Amount     : " + xmr + " XMR (" + data.amountPiconero + " piconero)\\n" +
        "Subaddress : " + (data.subaddress || "(none)") + "\\n" +
        "Monero URI : " + (data.moneroUri || "(none)") + "\\n" +
        "Expires    : " + data.expiresAt;
      checkout.classList.remove("hidden");
      statusLine.className = "status";
      statusLine.textContent = "Subaddress generated. Send exact amount; polling every 5s...";
      if (pollTimer) clearInterval(pollTimer);
      pollTimer = setInterval(pollOnce, 5000);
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
