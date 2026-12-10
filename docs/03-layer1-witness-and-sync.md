# 03 — Layer-1 Witness DAG, Wave Digests & Multimedia Indirection

*Companion to `PAPER.md` §4 and `mvp-0/storage/` / `mvp-0/userland/`.*

Layer 0 (`core/`) guarantees **mathematical immutability** (a molecule's groove proof is a timeless arithmetic fact). Layer 1 (`mvp-0/storage/` + `mvp-0/userland/`) supplies **historical immutability**, persistence, gossip summaries, and arbitrary multimedia payloads — without adding a single byte of identity, hash, or `prev` pointer to `core/`.

**Scope of this release:** the witness *protocol* (atomic batched CIDv1 blockstore, signed snapshots, incremental `?since=` delta export/import, media chunk replication, spectral headers, equivocation proofs, optional Bearer auth + CORS + `--host`, and `#userLand` AEAD payload encryption) is implemented and verified end-to-end. Wide-area discovery (IPFS / libp2p mesh) remains Future Work (`PAPER.md` §6).

---

## 1. Content-Addressed IPLD Store & Causal Witness DAG (`storage/dag.ts`)

Every object on disk (`.aesa-store/blocks/<cid>.bin`) is written via crash-safe atomic write-temp-then-rename and addressed by deterministic **CIDv1 base32** (`storage/cid.ts`):
- `CODEC_RAW` (`0x55`, `bafkrei...`) — exact lossless `core/` v4 wire molecules and media payload chunks.
- `CODEC_DAG_JSON` (`0x0129`, `baguqee...`) — canonical JCS-ordered causal `WitnessSnapshot` blocks and `MediaManifest` blocks.
- Multi-mint operations (`mintCut`, `importBundle`, `absorbPeerSnapshot`, `withIndexBatch` / `putMintBatch`) track membership in O(1) memory sets and flush `heads.json` atomically once per batch.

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
- **Causal pinning:** Observing and importing a peer's snapshot $S_A$ appends `CID(S_A)` into the local `prevCIDs` (`trigger: "witness-absorb"`), locking $S_A$ inside the observer's causal lightcone.
- **Offline equivocation detection (`detectEquivocation`):** If an author keypair signs two snapshot tips $S_1, S_2$ where neither descends from the other along `prevCIDs`, any peer inspecting the merged DAG immediately extracts a self-contained cryptographic **equivocation proof** (`EquivocationProof`) — achieving tamper-evident history with **zero global blockchain or wall-clock consensus**.
- **Non-destructive workspaces:** Starting fresh switches to a new workspace head (`switchWorkspace`), leaving all previously stored CID blocks immutable on disk.

---

## 2. Post-Quantum Envelopes, `CutProfile` v1 & AEAD Vaults (`userland/`)

Authorship, cutting policy, and payload confidentiality are strictly optional and decoupled from `core/`:
- **Pluggable signatures (`userland/envelope.ts`):** native Node 24 `node:crypto` support for `ed25519`, NIST FIPS 204 `ml-dsa-44` / `ml-dsa-65`, and FIPS 205 `slh-dsa-sha2-128s`. All algorithms sign the exact same canonical snapshot payload; `core/` v4 bytes never change.
- **Deterministic cutting (`userland/cut.ts`):** `CutProfile` v1 presets (`aesa-cut-v1-default` token, `grapheme`, `grapheme-branching`, `explode`, `line`, `atom`, `media`) content-addressed via `dag-json` `cutProfileCid` with zero silent truncation.
- **Zero-dependency AEAD encryption (`userland/crypto.ts`):** self-describing `AENC` v1 ciphertext envelopes using `AES-256-GCM` with either a raw 256-bit vault key (34 B overhead) or a `scrypt`-derived passphrase + 16 B random salt (50 B overhead) plus optional AAD. Blind peers replicate and verify `core/` grooves & witness signatures without seeing plaintext.

---

## 3. Particle / Wave Duality: Compact DFT Wave Headers (`storage/spectrum.ts`)

- **Particle (lossless):** Exact `v4` wire molecules stored as `raw` IPLD blocks.
- **Wave (lossy, $O(1)$ gossip fingerprint):** `computeSpectralDigest(mints)` bins each molecule's model angle in $[0, 1)$ into a 32-bin circular histogram and computes its normalized DFT power spectrum (`harmonics`), nesting-depth profile, and empty-visit fraction.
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
This keeps the resulting `core/` v4 molecule tiny (~53 bytes on wire!) while allowing any peer to deterministically reconstruct the exact `MediaManifest` CIDv1 (`decodeMediaLeafPointer`) and reassemble the full asset byte-for-byte. Incremental `/v1/export?since=` pages automatically bundle referenced `MediaManifest` and chunk blocks (toggleable via `?media=0`) and serve verified bytes on `GET /v1/media/:cid`, so synced peers never receive dangling media pointers.
