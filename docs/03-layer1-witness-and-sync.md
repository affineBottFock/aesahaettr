# 03 — Layer-1 Witness DAG, Wave Digests & Multimedia Indirection

*Companion to `PAPER.md` §4 and `mvp-0/storage/`, `mvp-0/userland/`, `mvp-0/transport/`, and `mvp-0/relay/`.*

Layer 0 (`core/`) guarantees **mathematical immutability** (a molecule's groove proof is a timeless arithmetic fact). Layer 1 (`mvp-0/storage/` + `mvp-0/userland/`) supplies **historical immutability**, persistence, gossip summaries, and arbitrary multimedia payloads — without adding a single byte of identity, hash, or `prev` pointer to `core/`.

**Scope of this release (`v0.3b`):** the full witness *protocol*, disposable **Cross-Profile Indexer**, zero-trust **Spectral Broker**, standard IPLD **CAR v1** archives, **Kubo / IPFS Gateway bridge**, live **libp2p mesh** (`TCP` + `Noise` + `Yamux` + `GossipSub` + `mDNS` + `/aesa/v1/car-sync/1.0.0` with automatic HTTP fallback), and the multi-tenant **Blind Witness Relay (BWR)** with HTTP `402` (`L402`/`XMR402`) payment rails and encrypted folder sync (`aesa watch`) are implemented and verified end-to-end.

---

## 1. Content-Addressed IPLD Store & Causal Witness DAG (`storage/dag.ts`)

Every object on disk (`.aesa-store/blocks/<cid>.bin`) is written via crash-safe atomic write-temp-then-rename and addressed by deterministic **CIDv1 base32** (`storage/cid.ts`):
- `CODEC_RAW` (`0x55`, `bafkrei...`) — exact lossless `core/` v4 wire molecules and media payload chunks.
- `CODEC_DAG_JSON` (`0x0129`, `baguqee...`) — canonical JCS-ordered causal `WitnessSnapshot` blocks and `MediaManifest` blocks.
- Multi-mint operations (`mintCut`, `importBundle`, `absorbPeerSnapshot`, `withIndexBatch` / `putMintBatch`) track membership in O(1) memory sets and flush `heads.json` atomically once per batch. Running servers stat `heads.json` (`reloadIndexIfChanged`) so concurrent CLI writes against the same store directory are visible immediately without restart.

A `WitnessSnapshot` commits to:
```text
WitnessSnapshot = {
  version:    1,
  trigger:    "mint-close" | "witness-absorb" | "visit-handoff" | "checkpoint",
  workspace:  string,
  createdAt:  ISO-8601,
  prevCIDs:   [CID...],         // own prior head + witnessed peer head CIDs
  mintCIDs:   [CID...],         // raw v4 molecule block CIDs
  spectrum:   SpectralDigest,   // compact wave header
  witnessSig: WitnessEnvelope?  // optional cryptographic signature (#userLand)
}
```

### Cost of Observation & Provable Offline Equivocation
- **Causal pinning:** `importCarV1` normally records a newly witnessed snapshot in a local `witness-absorb` snapshot. Use `pinCausal: false` for catalogue-only import. A missing mint on a reachable snapshot blocks default pinning, not necessarily storage. `requireCompleteMints: true` rejects imports with missing mint references on the supplied snapshots. Missing parents are reported separately: a delta need not include all ancestors. Check `missingMintCids`, `missingPrevCids` and the returned pin rather than treating storage as adoption.
- **Recovery:** On reopening with absent or unreadable JSON in `heads.json`, the store can rebuild a catalogue from available blocks. It infers a head only for a unique surviving tip signed by the local identity in that workspace. Foreign, unsigned and ambiguous histories can be read by CID without automatic adoption. `rebuildIndexFromBlocks()` preserves surviving explicit selections. Deleted local metadata and original preferences are not derivable from the block bytes.
- **Coverage:** `collectReachableMintsWithDiagnostics(rootCid)` reports `missingSnapshotCids` and `missingMintCids` at the observable frontier. Use an explicit known root when checking recovery. `complete` applies to the specified snapshot/mint traversal, not the contents of every linked medium or the entire store. See [conformance and limitations](./08-conformance.md).
- **Offline equivocation detection (`detectEquivocation`):** If an author keypair signs two snapshot tips $`S_1, S_2`$ where neither descends from the other along `prevCIDs`, any peer inspecting the merged DAG immediately extracts a self-contained cryptographic **equivocation proof** (`EquivocationProof`) — achieving tamper-evident history with **zero global blockchain or wall-clock consensus**.
- **Non-destructive workspaces:** Starting fresh switches to a new workspace head (`switchWorkspace`), leaving all previously stored CID blocks immutable on disk.

---

## 2. Post-Quantum Envelopes, `CutProfile` v1 & AEAD Vaults (`userland/`)

Authorship, cutting policy, and payload confidentiality are strictly optional and decoupled from `core/`:
- **Node signatures (`userland/envelope.ts`):** new author and witness keys default to `ml-dsa-87` (NIST FIPS 204, category 5). Node must support the requested algorithm; generation never silently substitutes another. Existing identities, including Ed25519, keep signing with their stored keys. `ml-dsa-44`, `ml-dsa-65`, `slh-dsa-sha2-128s` and `ed25519` remain supported. Verifiers check the declared algorithm against the actual key type. Only untagged legacy userland envelopes imply Ed25519. No change to `core/` v4 bytes or published Ed25519 + ML-DSA-65 identity seals.
- **Browser witnesses:** new Web Crypto keys prefer ML-DSA-87; browsers without that algorithm can use Ed25519. Saved keys take precedence. Signed snapshots use the same domain, canonical body, SPKI and base64 encoding as Node. Without a usable signer the browser omits `witnessSig`. An unsigned snapshot can be structurally valid; require both `signed` and `valid` for signature evidence, and authenticate the full public key separately. A CID or short key ID alone does not establish authorship.
- **Scope:** this changes signatures, not confidentiality, transport or discovery. In particular, libp2p Noise, WebRTC and Nostr signing are not upgraded by a witness key change. Using a FIPS-defined algorithm is not a claim of module validation or system-wide compliance.
- **Deterministic cutting (`userland/cut.ts`):** `CutProfile` v1 presets (`aesa-cut-v1-default` token, `grapheme`, `grapheme-branching`, `explode`, `line`, `atom`, `media`) content-addressed via `dag-json` `cutProfileCid` with zero silent truncation.
- **Zero-dependency AEAD encryption (`userland/crypto.ts`):** self-describing `AENC` v1 ciphertext envelopes using `AES-256-GCM` with either a raw 256-bit vault key (34 B overhead) or a `scrypt`-derived passphrase + 16 B random salt (50 B overhead) plus optional AAD. Blind peers replicate and verify `core/` grooves & witness signatures without seeing plaintext.

---

## 3. Particle / Wave Duality: Compact DFT Wave Headers (`storage/spectrum.ts`)

- **Particle (lossless):** Exact `v4` wire molecules stored as `raw` IPLD blocks.
- **Wave (lossy,** $O(1)$ **gossip fingerprint):** `computeSpectralDigest(mints)` bins each molecule's model angle in $[0, 1)$ into a 32-bin circular histogram and computes its normalized DFT power spectrum (`harmonics`), nesting-depth profile, and empty-visit fraction.
- Two peers compare wave headers via cosine similarity (`spectralSimilarity`) in $O(1)$ before deciding whether to pull full DAG bundles.

---

## 4. Multimedia Payloads via 36-Byte Pointer Indirection (`storage/media.ts`)

To store images, audio, video, binary files, or fetched web snapshots without bloating `core/` molecules or external-angle bit lengths:
1. Bytes are split into deterministic **256 KiB `raw` IPLD chunks**.
2. A canonical `dag-json` `MediaManifest` lists `{ mimeType, filename, byteLength, sha256Hex, chunkCIDs, sourceUrl? }`.
3. A fixed **36-byte deterministic leaf payload** is minted directly into `core/`:
   ```text
   [ 0x41, 0x45, 0x53, 0x41 ("AESA") ] || SHA-256(MediaManifest bytes)
   ```
This keeps the resulting `core/` v4 molecule tiny (~53 bytes on wire!) while allowing any peer to deterministically reconstruct the exact `MediaManifest` CIDv1 (`decodeMediaLeafPointer`) and reassemble the full asset byte-for-byte. Incremental `/v1/export?since=` pages and CAR v1 archives automatically bundle referenced `MediaManifest` and chunk blocks (toggleable via `?media=0`) and serve verified bytes on `GET /v1/media/:cid`, so synced peers never receive dangling media pointers.

---

## 5. Cross-Profile Indexer, Spectral Broker, CAR v1 & Live libp2p Mesh

- **Cross-Profile Indexer (`storage/indexer.ts`):** Disposable sidecar index persisted in `<storeDir>-cache/cross-profile-index.v1.json` (100% rebuildable from the IPLD blockstore via `rebuildFromStore`) mapping `sourceSha256` across distinct `CutProfile` cuts (`token`, `grapheme`, `line`, `atom`, `media`), 2-adic spatial groove cells `(L, cellIndex)`, and odd-prime Prüfer residues `(q, r)`.
- **Spectral Broker (`storage/broker.ts`):** Checks signed beacons and flags concurrent head divergence. `match()` ranks peers without recorded divergence ahead of flagged peers, with spectral similarity and optional Prüfer compatibility for discovery. `excludeDivergent: true` omits flagged candidates. Capacity eviction prefers dropping flagged entries. A ranking is not evidence that a peer holds the requested bytes.
- **Standard IPLD CAR v1 & IPFS Bridge (`storage/car.ts`, `transport/ipfs-bridge.ts`):** Zero-dependency standard CAR v1 encoder/decoder verifying every block's CIDv1 SHA-256 multihash on ingest, interoperable with Kubo (`/api/v0/dag/import`, `/api/v0/dag/export`) and trustless IPFS gateways (`/ipfs/<cid>?format=car`).
- **Live libp2p Mesh (`transport/libp2p-node.ts`):** Uses `TCP` + `Noise` + `Yamux` + `GossipSub` + `mDNS` / `Bootstrap` with topics `/aesa/v1/beacons`, optional Prüfer-lens topics `/aesa/v1/prufer/<Q>/<r>`, and `/aesa/v1/equivocations`. Resonant peers auto-sync CAR v1 deltas over direct Noise-encrypted `/aesa/v1/car-sync/1.0.0` streams (falling back transparently to HTTP `/v1/sync/pull` when needed) and gossip verified `EquivocationProof`s across the mesh.

---

## 6. Blind Witness Relay (BWR) & Encrypted Folder Sync (`relay/`)

A **Blind Witness Relay** (`relay/gateway.ts`, `relay/payment.ts`, `relay/sync.ts`) stores client-encrypted vault data for multi-device delta sync. It can observe metadata such as vault IDs, record sizes and transfer timing:

- **Opaque per-vault isolation:** Each client chooses an opaque `vaultId` (`^[a-zA-Z0-9_-]{4,64}$`, typically derived from a vault key hash — zero email, username, or registration). The relay isolates each vault into its own append-only `WitnessDagStore` under `<rootDir>/vaults/<vaultId>/`, tracking per-vault storage usage, push counts, and equivocation counters in `relay-state.json`.
- **Blind mode (on by default):** CAR and JSON imports check payload framing to catch accidental plaintext uploads (`HTTP 422`). An encrypted media stream starts with `AENC` in its first chunk; continuation chunks are not independent envelopes. Structural records such as visits, centers and media pointers are allowed. A header check does not authenticate the plaintext or prove that arbitrary input is encrypted. Clients must encrypt before upload and authenticate on decryption.
- **Causal witness receipts:** Every accepted push is verified against `core/` v0.4 grooves and causally pinned by the relay's own signing key (`relayHeadCid`, `relayWitnessKeyId`), returning live quota usage and any detected `equivocations`.
- **Zero-KYC HTTP `402` payment rails & storage quotas (`relay/payment.ts`):**
  - Unauthenticated or cross-vault requests receive **`HTTP 402`** with `WWW-Authenticate` challenges for every configured rail:
    - **`L402PaymentRail`** (Bitcoin Lightning): HMAC-bound stateless macaroon binding `(vaultId, tierId, quotaBytes, expMs, paymentHash)`, verified via `Authorization: L402 <macaroon>:<preimage_hex>` where `SHA256(preimage) === paymentHash`. Plugs into LND / CLN / Phoenixd / LNbits via a single `createInvoice` hook.
    - **`Xmr402PaymentRail`** (Monero): signed challenge binding `(vaultId, tierId, subaddress, amountPiconero, expMs)`, verified via `Authorization: XMR402 <challenge>:<txid>:<tx_proof>` through a pluggable `verifyPayment` hook (`monero-wallet-rpc` `check_tx_proof` / `check_tx_key`).
  - Default 30-day storage tiers: `pass-10mb` (2,000 sats / 0.015 XMR), `pass-100mb` (10,000 sats / 0.05 XMR), `pass-1gb` (50,000 sats / 0.25 XMR). Pushes exceeding a vault's quota return **`HTTP 413`**.
  - For local self-hosting and testing, `--admin-token <secret>` authorizes `Authorization: Bearer <secret>` directly and `createLocalPaymentRails()` provides a real cryptographic settlement simulator.
- **Encrypted folder / Obsidian vault sync (`relay/sync.ts`, `aesa watch`):** `BlindVaultSyncClient` walks a local directory, packs each file's `{ relPath, mtimeMs, sha256Hex, deleted? }` + content into an `AENC` AES-256-GCM envelope bound with `aad = vaultId` (inline in a `.w1` leaf for small files, chunked into encrypted `MediaManifest` blocks for large binaries), pushes verified CAR v1 deltas to `/v/<vaultId>/v1/car`, and pulls/decrypts remote deltas cleanly back onto disk. The relay need not possess the client's decryption key.
