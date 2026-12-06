# 03 — Layer-1 Witness DAG, Wave Digests & Multimedia Indirection

*Companion to `PAPER.md` §4 and `mvp-0/storage/` / `mvp-0/userland/`.*

Layer 0 (`core/`) guarantees **mathematical immutability** (a molecule's groove proof is a timeless arithmetic fact). Layer 1 (`mvp-0/storage/` + `mvp-0/userland/`) supplies **historical immutability**, persistence, gossip summaries, and arbitrary multimedia payloads — without adding a single byte of identity, hash, or `prev` pointer to `core/`.

**Scope of this release:** the witness *protocol* (CID blocks, signed snapshots, export/import, spectral headers, equivocation proofs) is implemented and covered by the 2-node localhost HTTP suite. Servers bind to `127.0.0.1` with no auth; WAN / IPFS / libp2p transport is Future Work (`PAPER.md` §6).

---

## 1. Content-Addressed IPLD Store & Causal Witness DAG (`storage/dag.ts`)

Every object on disk (`.aesa-store/blocks/<cid>.bin`) is addressed by deterministic **CIDv1 base32** (`storage/cid.ts`):
- `CODEC_RAW` (`0x55`, `bafkrei...`) — exact lossless `core/` v4 wire molecules and media payload chunks.
- `CODEC_DAG_JSON` (`0x0129`, `baguqee...`) — canonical JCS-ordered causal `WitnessSnapshot` blocks and `MediaManifest` blocks.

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

## 2. Post-Quantum `#userLand` Envelopes (`userland/envelope.ts`)

Authorship is strictly optional and decoupled from `core/`. `userland/envelope.ts` supports pluggable signature algorithms natively via Node 24 `node:crypto`:
- Classical: `ed25519`
- NIST Post-Quantum: `ml-dsa-44`, `ml-dsa-65` (FIPS 204), `slh-dsa-sha2-128s` (FIPS 205)

All algorithms sign the exact same canonical snapshot payload; `core/` v4 bytes never change.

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
This keeps the resulting `core/` v4 molecule tiny (~53 bytes on wire!) while allowing any peer to deterministically reconstruct the exact `MediaManifest` CIDv1 (`decodeMediaLeafPointer`) and reassemble the full asset byte-for-byte.
