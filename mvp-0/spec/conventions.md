# Conventions (v0.4)

Chosen once for the network; stored as a **version** on every standalone record (or hoisted once per batch/session envelope). Core decodes with the version it is given and never guesses. Public companions: `spec/laws.md`, `docs/01-core-spacetime.md`, `PAPER.md`.

## Version table

| Version | Meaning |
| --- | --- |
| `0` | Milestone 1: word-only wire format. Standard orientation, MSB-first bits, UTF-8 byte payloads. |
| `1` | Milestone 2 (superseded): factorized `base · word` address wire form (`ADDRESS_VERSION = 1`), provisional `ln(p_n)/(2π)` `Φ` v1, ordinal tick `n`, observer `δ`. |
| `2` | Milestone 4 (superseded): `Φ` v2 (`bitrev-dyadic`), direct prime tick `p`, `δ ≡ 0`, 0-byte `L(p)`, validated Lavaurs alphabets, coupled `timeline === place.bases`. |
| `3` | Milestone 6 (superseded): decoupled opaque `TimelineId = bigint` on `Mint` / `Invite`, groove verified against `place.bases`. |
| `4` | Milestone 7 (v0.4, current): **identity-free `Mint` molecules** `|p, a⟩` (zero timeline/owner tag on wire), **Prüfer `TimelineBall` (`Q, r`)** lenses on handshake `Invite`s, and **anchor-relative `O(1)` delta mint framing (`0x84`)**. `ADDRESS_VERSION = 1` and `PHI_VERSION = 2` remain unchanged. |

## Orientation (version 0, 1, 2, 3, 4)

- Symbol `0` = half-open arc `[0, 1/2)`.
- Symbol `1` = half-open arc `[1/2, 1)`.
- Global mirror (swap `i` ↔ `−i`) complements every bit; fixed globally by version, never a per-mint choice.

## Bit order and text

- Within a byte: **MSB first** (bit 7 is the first angle digit of that byte).
- Multi-byte payloads: bytes in ascending index order.
- Text payloads that become bits: **UTF-8**, then the byte rule above.
- Multi-byte integers on wire: big-endian `u32`, canonical unsigned LEB128 `varUint` (no redundant trailing `0x00` bytes) for arbitrary `bigint` values (prime tick `p`, Prüfer modulus `Q`, residue `r`, relative delta counts).

## Canonical word & factorized address wire form

- A place is a rational external angle in `[0, 1)`, stored as a binary word `.u(v)` in **reduced normal form** (`core/word`).
- **Model leaves** (untuned dyadics): store the terminated expansion `.w1(0)` (not `.w0(1)`).
- **Factorized wire form (`ADDRESS_VERSION = 1`, unchanged from M2):**
  - Wire stores `bases: Alphabet[]` (area-code tuning chain) + `modelWord: Word` (short word before substitution).
  - Expansion (`tune` through `bases`) and twin/root `mates` are derived lazily in memory (never eagerly flattened).
  - **Address equality:** factorized-first equality with exact lazy bit-stream cross-base equivalence.
- **Word bytes (`serializeWord`, v0):**
  `version:u8 (0)`, `preperiod:u32`, `period:u32`, `ceil((preperiod+period)/8)` bytes MSB-first, zero-padded right (non-zero padding bits rejected on decode).
- **Alphabet bytes:**
  `period:u32`, `ceil(period/8)` bytes for `B0`, `ceil(period/8)` bytes for `B1`.
  - **Wire validation:** `readBasePath` / `alphabetFromRootPair` MUST verify `isValidRootPair(B0, B1)`.
- **BasePath bytes (`bases`):**
  `count:u32`, followed by `count` validated `Alphabet` entries (`count = 0` ⇒ untuned root $M$).
- **Factorized Address bytes (`ADDRESS_VERSION = 1`):**
  `version:u8 (1)`, `kind:u8` (`0=model-leaf, 1=center, 2=tuned-leaf`), `BasePath` (`bases`), `Word` (`modelWord`, without nested version byte).

## Half-dimension & Prüfer conventions (version 4)

- **Tick `p`:** prime integer `p ≥ 2n`, encoded as canonical unsigned LEB128 `varUint`. Rejected at create/deserialize/verify if `!isPrimeBigInt(p)`.
- **Observer section `δ`:** absent (`δ ≡ 0` identically).
- **Binding `Φ`** (v2, `bitrev-dyadic`, $`\mathbb{Z}_2`$ factor):
  - `p = 2`: `cellIndex = 0n` (Genesis tick, prefix `"0".repeat(L)`).
  - Odd prime `p ≥ 3`: `cellIndex = rev_L((p − 1) >> 1) ∈ [0, 2^L − 1]`.
  - **Cell width schedule `L(p)` (protocol-pinned, 0 wire bytes):**
    `defaultCellBits(p) = clamp(bitLength(p) >> 2, 4, 12)`.
- **Prüfer `TimelineBall` wire encoding** ($`\widehat{\mathbb{Z}}_{\text{odd}}`$ factor):
  - `ROOT_TIMELINE` (`Q = 1, r = 0`): single byte `varUint(1n)` (`0x01`), residue omitted.
  - Non-root `U(r, Q)` (odd `Q ≥ 3n`, `0 < r < Q`, `gcd(r, Q) = 1`): `varUint(Q)`, `varUint(r)`.
- **Standalone Mint wire form (`RECORD_VERSION = 4`, identity-free):**
  `version:u8 (4)`, `varUint(p)`, `FactorizedAddressBody` (`place`, without nested address version byte).
- **Anchor-Relative Mint wire form (`RELATIVE_MINT_TAG = 0x84`, `O(1)` bytes at arbitrary depth):**
  `tag:u8 (0x84)`, `varUint(p)`, `kind:u8`, `varUint(popCount)`, `varUint(pushCount)`, `[varUint(period), B0_bits, B1_bits] * pushCount`, `Word` (`modelWord`).
- **Handshake Invite wire form (`RECORD_VERSION = 4`):**
  `version:u8 (4)`, `TimelineBall(Q, r?)`, `varUint(p)`, `FactorizedAddressBody` (`place`, without nested address version byte).
