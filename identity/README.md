# Identity (public)

**Subject:** ABF (`affineBottFock`)  
**Project:** Æsahættr — https://aesahaettr.com  
**Repo:** https://github.com/affineBottFock/aesahaettr

## Verify

From the repository root (Node.js ≥ 24):

```bash
node mvp-0/scripts/seal-identity.mjs --verify
```

`seal-identity.mjs` without `--verify` creates a new seal and refuses if `identity/` is already populated (override: `-f` / `--force`).

## Layout

| Path | Meaning |
| --- | --- |
| `abf-ed25519.spki.pem` | ABF identity public key (Ed25519) |
| `abf-ml-dsa-65.spki.pem` | ABF identity public key (ML-DSA-65) |
| `abf-fingerprints.json` | SPKI SHA-256 fingerprints + project binding |
| `statements/authorship.txt` | Signed authorship claim |
| `statements/authorship.*.sig` | Detached signatures (Ed25519 + ML-DSA-65) |
| `statements/coin-commitment-v1.*` | Optional defensive reservation only — not a token product (see docs) |

Full explanation: [`docs/05-identity-and-commitments.md`](../docs/05-identity-and-commitments.md).

This directory contains public keys and signatures only.
