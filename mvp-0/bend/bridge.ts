/**
 * TypeScript <-> Bend 2.0.41 bridge for the formally verified `core/` v0.4 verifier suite:
 *   - `bignat.bend`, `phi.bend`, `prufer.bend`, `word.bend`
 *   - `lucas.bend` (Selfridge Method A Strong Lucas probable-prime test)
 *   - `primes.bend` (12-base deterministic MR < 2^81 + Strong Lucas Baillie-PSW >= 2^81)
 *   - `lavaurs.bend` (O(n^2) Milnor/Schleicher/Lavaurs characteristic root pair validator)
 *   - `codec.bend` (v4 Mint + Invite + Anchor-Relative Mint lossless wire decoders)
 *   - `verify_mint.bend` (Mint + Invite + Relative Mint + Fork-Join Parallel Batch verifiers)
 *
 * Keeps `core/` 100% untouched while enabling direct cross-validation of every
 * wire format and number-theoretic invariant against the formally checked Bend 2 kernel.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const BUILD_DIR = join(HERE, ".build");

type BendList<T> = { $: "Nil" } | { $: "Con"; head: T; tail: BendList<T> };
type BendTimelineBall = { $: "Ball"; modulus: BendList<number>; residue: BendList<number> };
type BendAlphabet = { $: "Alpha"; b0: BendList<boolean>; b1: BendList<boolean> };
type BendExtWord = { $: "EWord"; pre: BendList<boolean>; per: BendList<boolean> };

export function toBendList<T>(items: readonly T[]): BendList<T> {
  let list: BendList<T> = { $: "Nil" };
  for (let i = items.length - 1; i >= 0; i--) {
    list = { $: "Con", head: items[i]!, tail: list };
  }
  return list;
}

export function fromBendList<T>(list: BendList<T>): T[] {
  const out: T[] = [];
  let cur: BendList<T> = list;
  while (cur.$ === "Con") {
    out.push(cur.head);
    cur = cur.tail;
  }
  return out;
}

export function toBendBigNat(n: bigint): BendList<number> {
  if (n < 0n) throw new Error("BigNat requires non-negative bigint");
  const limbs: number[] = [];
  let x = n;
  while (x > 0n) {
    limbs.push(Number(x & 0xffffn));
    x >>= 16n;
  }
  return toBendList(limbs);
}

export function fromBendBigNat(list: BendList<number>): bigint {
  let res = 0n;
  let shift = 0n;
  let cur = list;
  while (cur.$ === "Con") {
    res |= BigInt(cur.head) << shift;
    shift += 16n;
    cur = cur.tail;
  }
  return res;
}

export function toBendBits(bitStr: string): BendList<boolean> {
  const bits: boolean[] = [];
  for (let i = 0; i < bitStr.length; i++) bits.push(bitStr[i] === "1");
  return toBendList(bits);
}

export function fromBendBits(list: BendList<boolean>): string {
  return fromBendList(list)
    .map((b) => (b ? "1" : "0"))
    .join("");
}

export function toBendBytes(bytes: Uint8Array): BendList<number> {
  return toBendList(Array.from(bytes));
}

export function toBendTimelineBall(modulus: bigint, residue: bigint): BendTimelineBall {
  return {
    $: "Ball",
    modulus: toBendBigNat(modulus),
    residue: toBendBigNat(residue),
  };
}

export function toBendAlphabet(B0: string, B1: string): BendAlphabet {
  return { $: "Alpha", b0: toBendBits(B0), b1: toBendBits(B1) };
}

export function toBendExtWord(preBits: string, perBits: string): BendExtWord {
  return { $: "EWord", pre: toBendBits(preBits), per: toBendBits(perBits) };
}

export function isBendInstalled(): boolean {
  try {
    execFileSync("bend", ["version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function newestBendSourceMtimeMs(): number {
  let newest = 0;
  for (const name of readdirSync(HERE)) {
    if (!name.endsWith(".bend")) continue;
    const mtime = statSync(join(HERE, name)).mtimeMs;
    if (mtime > newest) newest = mtime;
  }
  return newest;
}

/**
 * Compile `bend/<name>.bend` to `bend/.build/<name>.mjs` if missing or if any
 * `.bend` source file is newer than the compiled output, then dynamically import it.
 */
export async function loadBendModule(name: string): Promise<Record<string, (...args: any[]) => any>> {
  const srcPath = resolve(HERE, `${name}.bend`);
  const outPath = resolve(BUILD_DIR, `${name}.mjs`);
  mkdirSync(BUILD_DIR, { recursive: true });

  const newestSrc = newestBendSourceMtimeMs();
  const needsBuild = !existsSync(outPath) || newestSrc > statSync(outPath).mtimeMs;

  if (needsBuild) {
    execFileSync("bend", [srcPath, "-o", outPath], { stdio: "pipe" });
  }
  const mod = await import(`${pathToFileURL(outPath).href}?t=${statSync(outPath).mtimeMs}`);
  return mod.default as Record<string, (...args: any[]) => any>;
}

export type BendVerifyResult =
  | { readonly ok: false; readonly errorCode: number }
  | {
      readonly ok: true;
      readonly p: bigint;
      readonly cellBits: number;
      readonly cellIndex: bigint;
      readonly isPrime: boolean;
      readonly basesValid: boolean;
      readonly inGroove: boolean;
      readonly inTimeline: boolean;
      readonly consistent: boolean;
      readonly matchedDepth: number;
      readonly withinBVRegime: boolean;
    };

export type BendBatchStats = {
  readonly total: number;
  readonly valid: number;
  readonly invalid: number;
  readonly decodeErr: number;
};

function decodeReport(raw: any): BendVerifyResult {
  if (raw.$ === "VErr") {
    return { ok: false, errorCode: raw.code };
  }
  return {
    ok: true,
    p: fromBendBigNat(raw.p),
    cellBits: raw.cell_bits,
    cellIndex: fromBendBigNat(raw.cell_index),
    isPrime: Boolean(raw.is_prime),
    basesValid: Boolean(raw.bases_valid),
    inGroove: Boolean(raw.in_groove),
    inTimeline: Boolean(raw.in_timeline),
    consistent: Boolean(raw.consistent),
    matchedDepth: raw.matched_depth,
    withinBVRegime: Boolean(raw.within_bv),
  };
}

export async function verifyMintWireInBend(
  wireBytes: Uint8Array,
  timeline: { readonly modulus: bigint; readonly residue: bigint } = { modulus: 1n, residue: 0n },
): Promise<BendVerifyResult> {
  const B = await loadBendModule("verify_mint");
  const raw = B["Verify.verify_mint_wire"]!(
    toBendBytes(wireBytes),
    toBendTimelineBall(timeline.modulus, timeline.residue),
  );
  return decodeReport(raw);
}

export async function verifyInviteWireInBend(
  wireBytes: Uint8Array,
): Promise<BendVerifyResult> {
  const B = await loadBendModule("verify_mint");
  const raw = B["Verify.verify_invite_wire"]!(toBendBytes(wireBytes));
  return decodeReport(raw);
}

export async function verifyRelativeMintWireInBend(
  wireBytes: Uint8Array,
  anchorBases: readonly { readonly B0: string; readonly B1: string }[],
  timeline: { readonly modulus: bigint; readonly residue: bigint } = { modulus: 1n, residue: 0n },
): Promise<BendVerifyResult> {
  const B = await loadBendModule("verify_mint");
  const raw = B["Verify.verify_relative_mint_wire"]!(
    toBendBytes(wireBytes),
    toBendList(anchorBases.map((a) => toBendAlphabet(a.B0, a.B1))),
    toBendTimelineBall(timeline.modulus, timeline.residue),
  );
  return decodeReport(raw);
}

export async function verifyBatchWireInBend(
  wires: readonly Uint8Array[],
  timeline: { readonly modulus: bigint; readonly residue: bigint } = { modulus: 1n, residue: 0n },
): Promise<BendBatchStats> {
  const B = await loadBendModule("verify_mint");
  const raw = B["Verify.verify_batch_wire"]!(
    toBendList(wires.map(toBendBytes)),
    toBendTimelineBall(timeline.modulus, timeline.residue),
  );
  return {
    total: raw.total,
    valid: raw.valid,
    invalid: raw.invalid,
    decodeErr: raw.decode_err,
  };
}

export async function isValidRootPairInBend(B0: string, B1: string): Promise<boolean> {
  const L = await loadBendModule("lavaurs");
  return Boolean(L["Lavaurs.is_valid_root_pair"]!(toBendBits(B0), toBendBits(B1)));
}

export async function isPrimeInBend(n: bigint): Promise<boolean> {
  const P = await loadBendModule("primes");
  return Boolean(P["Primes.is_prime"]!(toBendBigNat(n)));
}

export async function strongLucasInBend(n: bigint): Promise<boolean> {
  const Lu = await loadBendModule("lucas");
  return Boolean(Lu["Lucas.strong_lucas"]!(toBendBigNat(n)));
}
