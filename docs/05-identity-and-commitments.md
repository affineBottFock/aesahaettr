# 05 — Authorship Identity

Æsahættr's Layer 0 is identity-free by design. Separately, this repository publishes a **public, offline-verifiable authorship anchor** so that ABF can prove control of the project even if GitHub, the domain, or a mirror is compromised or renamed.

Published material is under [`identity/`](../identity/) (SPKI public keys and detached signatures only).

---

## 1. Authorship / identity proof

| Artifact | Purpose |
| --- | --- |
| `identity/abf-ed25519.spki.pem` | Classical ABF identity public key |
| `identity/abf-ml-dsa-65.spki.pem` | Post-quantum ABF identity public key (FIPS 204) |
| `identity/abf-fingerprints.json` | SHA-256 fingerprints of both SPKI DERs + project binding |
| `identity/statements/authorship.txt` | Human-readable claim of authorship |
| `identity/statements/authorship.ed25519.sig` | Detached Ed25519 signature over the raw UTF-8 bytes of `authorship.txt` |
| `identity/statements/authorship.ml-dsa-65.sig` | Detached ML-DSA-65 signature over the same bytes |

**Verify:**

```bash
node mvp-0/scripts/seal-identity.mjs --verify
```

Or manually with OpenSSL / Node: verify each detached signature over the exact file bytes of `authorship.txt` using the corresponding SPKI public key.

Anyone claiming to be ABF can be challenged to sign a fresh nonce under these keys. A future key rotation is valid only if the successor public key is certified by signatures from **both** current identity keys (classical + PQ).

These keys do **not** mint Layer-0 molecules. `core/` remains identity-free; signatures live strictly in `#userLand` / release policy.

---

## 2. Appendix — defensive name reservation (not a product)

Æsahættr is **not** a token launch. There is no planned ICO, IPO, or speculative asset roadmap.

Because open projects sometimes get freeloaded by third parties minting an “official” coin under the same name, `identity/statements/` also contains a **quiet, blind SHA-256 commitment** (`coin-commitment-v1.json`, signed via `commitment-v1.txt`). It reserves the ability for ABF to prove later that a particular mint/treasury keypair was committed *if* any official cryptographic asset is ever needed. Genesis material remains sealed until then; most readers can ignore this appendix entirely.

If a reveal is published:

```bash
node mvp-0/scripts/seal-identity.mjs --verify --reveal /path/to/coin-genesis-v1.sealed.json
```

Success requires ABF signatures over `commitment-v1.txt` **and** `SHA-256(reveal) === digest`. A later commitment may supersede v1 only if signed by the ABF identity keys and it references this digest.

---

## 3. Scope notes

- **Hosting compromise ≠ key compromise.** Mirrors of `identity/` (domain, IPFS, paper appendix, independent archives) still verify against the same public keys.
- **Key loss.** Loss of ABF identity private keys stops *new* signed statements; historical signatures remain valid.
- **Sealer behavior.** `seal-identity.mjs` without `--verify` creates a new seal. If `identity/` is already populated, creation is refused unless `-f` / `--force` is passed. Routine checks use `--verify`.
