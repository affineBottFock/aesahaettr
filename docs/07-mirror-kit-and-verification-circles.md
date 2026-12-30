# 07 — Zero-Server Mirror Kit & Prüfer Verification Circles

*Self-hosting guide, free/paid boundary, and reproducible multi-verifier walkthrough for Æsahættr (`v0.3e`, `core/` v0.4 frozen).*

Æsahættr ships as general-purpose, identity-free MIT math software. The browser universe (`site/`) is **100% static** — zero backend, zero telemetry, zero cookies, zero hosted third-party files. Everything minted in public rooms consists strictly of ~200-byte verifiable pointers, checksums, and mutual witness attestations that anyone can verify locally and mirror anywhere.

---

## 1. Free vs. Optional Paid Boundary

| Layer | Cost / Hosting | What it covers |
| --- | --- | --- |
| **Static Universe & CLI (`site/`, `core/`, `storage/`, `aesa-core.car`)** | **$0 / MIT** (self-host, IPFS, Tor, USB, GitHub Pages) | Pure-integer Layer-0 addressing, zero-import WASM verification, client-side IndexedDB Witness DAG, CAR v1 import/export, `$0` WebRTC + Nostr P2P rooms (`?room=<slug>`), actionable pointer cards, zero-upload local SHA-256 verification, and Base Document Reader (`D`). |
| **Blind Witness Relay (`relay/`, `aesa relay`, `aesa watch`)** | **Self-host free (MIT)** or **optional paid availability** (zero-KYC `L402` Lightning / `XMR402` Monero) | Always-on encrypted vault replication across offline machines, strict `AENC` blind enforcement (`422` on plaintext), per-vault storage quotas (`413`), and continuous causal witness pinning. **Knowledge is never paywalled** — payment covers relay uptime, storage, and bandwidth only. |

---

## 2. Single-Page Mirror Kit (Mirror `site/` in 1 Command)

The entire static bundle in `site/` (~2.0 MiB uncompressed, including `site/index.html`, `site/chronoscope.html`, `site/theatre.html`, `site/verify.html`, the 251 KiB zero-import `aesa-verifier.wasm`, the 183 KiB self-hosting `aesa-core.car` kernel quine, the Web Worker, and the `$0` WebRTC/Nostr swarm client) runs offline or from any static file server.

### Rebuild `site/` from source (optional)
```bash
cd mvp-0
npm install
npm run mint:self     # re-mints core/ into site/aesa-core.car + SHA-256 round-trip check
npm run build:site    # bundles worker, swarm, viewer, WASM & quine into ../site/
```

### Mirror anywhere (pick one)

**IPFS (content-addressed, zero origin server):**
```bash
ipfs add -r --cid-version=1 site/
# Open https://<root-cid>.ipfs.dweb.link/ or http://127.0.0.1:8080/ipfs/<root-cid>/
```

**Local / LAN / USB / static HTTP server:**
```bash
python3 -m http.server 8080 --directory site
# or: npx serve site
# Open http://127.0.0.1:8080/?room=my-room
```
*(Even on non-HTTPS origins like LAN IPs or `.onion` addresses where `crypto.subtle` is absent, both CID derivation and zero-upload SHA-256 verification fall back automatically to pure-JS FIPS 180-4 SHA-256.)*

**Tor `.onion` hidden service:**
1. Serve `site/` on localhost only (e.g. `127.0.0.1:8080` via `nginx`, `caddy`, or `python3 -m http.server --bind 127.0.0.1 8080 --directory site`).
2. Add to `/etc/tor/torrc` and reload Tor:
   ```text
   HiddenServiceDir /var/lib/tor/aesa-mirror/
   HiddenServicePort 80 127.0.0.1:8080
   ```
3. For local verification, share `http://<your-address>.onion/?atlas=off` and exchange `.car` archives offline. Leave Swarm off. The default atlas and public relays use external services; WebRTC can reveal network addresses.

### Verify the self-hosting kernel quine independently
Anyone holding `site/aesa-core.car` (183 KiB) can recover the exact 13-file `core/` kernel without GitHub:
```bash
cd mvp-0
node --experimental-strip-types scripts/mint-self.mjs --extract /tmp/aesa-extracted-core
```
Or drag-and-drop `site/aesa-core.car` onto any `#camSphere` mirror, enter `Root M → aesahaettr`, and press **`D`** to read and download every module straight from its Mandelbrot portal.

---

## 3. Prüfer Verification Circles (Reproducible Walkthrough)

Because Layer-0 molecules carry **no owner ID and no timeline tag on wire**, independent verifiers can attest release checksums along **orthogonal Prüfer lenses** $U(r, Q) = \{p \in \mathbb{P} : p \equiv r \pmod Q\}$ and intersect their views via the Chinese Remainder Theorem (CRT) — without electing a central registry or "approved list" operator.

### Step 1 — Two independent verifiers attest a `SHA256SUMS` manifest
Verifier A watches lens $\langle 3, 1\rvert$ ($p \equiv 1 \pmod 3$). Verifier B independently watches coprime lens $\langle 5, 2\rvert$ ($p \equiv 2 \pmod 5$).

```bash
cd mvp-0
mkdir -p /tmp/aesa-circle
cat <<'EOF' > /tmp/aesa-circle/SHA256SUMS
e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  empty-release-v1.tar.gz
a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a  sha3-test-vector.bin
EOF

# Verifier A mints along Prüfer lens <3, 1|
npm run --silent aesa -- cut --file /tmp/aesa-circle/SHA256SUMS \
  --profile aesa-cut-v1-line --modulus 3 --residue 1 \
  --base 01:10:releases --store /tmp/aesa-circle/verifier-a

# Verifier B independently mints along coprime lens <5, 2|
npm run --silent aesa -- cut --file /tmp/aesa-circle/SHA256SUMS \
  --profile aesa-cut-v1-line --modulus 5 --residue 2 \
  --base 01:10:releases --store /tmp/aesa-circle/verifier-b
```

### Step 2 — CRT Meeting Channel ⟨15, 7| = ⟨3, 1| ∩ ⟨5, 2|
Any prime $p \equiv 7 \pmod{15}$ satisfies **both** $p \equiv 1 \pmod 3$ and $p \equiv 2 \pmod 5$ simultaneously. Minting a corroborated checksum pointer on $\langle 15, 7\rvert$ makes it visible through Verifier A's lens, Verifier B's lens, and their strict CRT intersection — with zero extra bytes on wire:

```bash
# Mint a corroborated pointer on the CRT intersection <15, 7|
npm run --silent aesa -- mint \
  "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  empty-release-v1.tar.gz" \
  --modulus 15 --residue 7 --base 01:10:releases --store /tmp/aesa-circle/verifier-a

# Exchange standard IPLD CAR v1 (over USB, IPFS, Nostr, HTTP, or WebRTC)
npm run --silent aesa -- export --format car --out /tmp/aesa-circle/a.car --store /tmp/aesa-circle/verifier-a
npm run --silent aesa -- import /tmp/aesa-circle/a.car --store /tmp/aesa-circle/verifier-b

# Query only the CRT intersection <15, 7| (returns the corroborated molecule with p ≡ 7 mod 15)
npm run --silent aesa -- query --modulus 15 --residue 7 --store /tmp/aesa-circle/verifier-b
```

### Step 3 — Offline Equivocation Proof if a Mirror Silently Rewrites History
If a compromised mirror tries to fork its signed witness history to swap a release checksum for a poisoned hash, any offline observer who previously pinned the honest head detects the fork immediately on CAR import (`exit code 2` + cryptographic `EquivocationProof`):

```bash
# 1. Mirror mints legitimate release v1, then snapshots state before a hypothetical compromise
npm run --silent aesa -- mint "sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855  release-v1.tar.gz" \
  --modulus 3 --residue 1 --base 01:10:releases --store /tmp/aesa-circle/mirror-legit
cp -r /tmp/aesa-circle/mirror-legit /tmp/aesa-circle/mirror-fork

# 2. Honest branch publishes release v2; observer imports & pins it
npm run --silent aesa -- mint "sha256:a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a  release-v2.tar.gz" \
  --modulus 3 --residue 1 --base 01:10:releases --store /tmp/aesa-circle/mirror-legit
npm run --silent aesa -- export --format car --out /tmp/aesa-circle/legit.car --store /tmp/aesa-circle/mirror-legit
npm run --silent aesa -- import /tmp/aesa-circle/legit.car --store /tmp/aesa-circle/observer

# 3. Compromised mirror forks from v1 with a poisoned release v2 checksum
npm run --silent aesa -- mint "sha256:deadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeefdeadbeef  release-v2.tar.gz" \
  --modulus 3 --residue 1 --base 01:10:releases --store /tmp/aesa-circle/mirror-fork
npm run --silent aesa -- export --format car --out /tmp/aesa-circle/fork.car --store /tmp/aesa-circle/mirror-fork

# 4. Observer imports the forked CAR -> emits EquivocationProof & exits with code 2!
npm run --silent aesa -- import /tmp/aesa-circle/fork.car --store /tmp/aesa-circle/observer
echo "exit=$?"   # -> exit=2, JSON contains authorKeyId, headA, headB, commonAncestors

# Clean up
rm -rf /tmp/aesa-circle
```

### Browser workflow (`aesahaettr.com` or any static mirror)
1. Open `https://aesahaettr.com/?room=oss-index` (or your mirror URL). The room is prefilled, not connected. For this exercise use a fresh workspace containing only material intended for public exchange.
2. Drop a `SHA256SUMS` or `manifest.json` file onto `#camSphere` (or hold `Shift` while dropping any local file to mint a `sha256:` pointer without the payload).
3. Use **Copy room link** to invite another verifier. For live pointer exchange, both participants must explicitly choose **Relays and workspace sync → Start two-way sync…**. This shares the whole active workspace history and future mints, merges peer updates, and can expose network addresses. Use **Disconnect** when done. **Browse room** is for [selective book sharing](./06-viewer-status.md#share-one-book-on-the-static-site), not pointer sync.
4. Click any witnessed `sha256:` star → click **`Verify Local File`** to hash a downloaded artifact client-side (zero upload) and check **`✓ SHA-256 MATCH`** alongside independent zero-import **`aesa-verifier.wasm`** verification.
5. Export **`.car`** at any time for offline archival, or wire a private Blind Witness Relay (`aesa relay` + `aesa watch`) when you need always-on encrypted availability across machines.
