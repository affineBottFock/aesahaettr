/**
 * Prüfer Temporal Topology (`Ẑ_odd`) — Milestone 7 (v0.4).
 *
 * Canonical splitting of the profinite integers:
 *   Ẑ = lim_n Z/nZ  ≅  Z_2  ×  ∏_{q >= 3 odd prime} Z_q  =  Z_2 × Ẑ_odd.
 *
 *   - Z_2 (mod 2^{L+1}) belongs strictly to the spatial groove map Φ_L(p) = rev_L((p-1)/2).
 *   - Ẑ_odd (odd modulus Q >= 1) belongs strictly to orthogonal temporal branches:
 *       TimelineBall U(r, Q) = { p ∈ P : p ≡ r (mod Q) },  gcd(r, Q) = 1.
 *
 * Because gcd(Q, 2^{L+1}) = 1 for every odd Q, temporal lenses and spatial grooves are
 * 100% algebraically orthogonal by the Chinese Remainder Theorem (CRT):
 *   - Same-prime distinct residues are strictly disjoint forks (zero shared ticks).
 *   - Coprime moduli intersect infinitely often via CRT (synchronous meeting channels).
 *   - Divisibility Q_1 | Q_2 gives exact hierarchical nesting and natural time dilation.
 *   - Raw Mint molecules `|p, a⟩` carry NO timeline tag; an observer applies the Prüfer
 *     polarizer `Π_{Q, r}` (`p % Q === r`) locally in O(1) pure bigint math.
 *
 * Pure bigint only — zero floats, zero external dependencies.
 */

/**
 * A clopen ball `U(r, Q) = { p ∈ P : p ≡ r (mod Q) }` in the odd profinite integers `Ẑ_odd`.
 * In Bra-Ket notation: the temporal polarizer lens `⟨Q, r|` (operator `Π_{Q, r}`).
 */
export type TimelineBall = {
  /** Odd modulus Q >= 1n (`1n` = `#0Timeline`, all primes). */
  readonly modulus: bigint;
  /** Canonical unit residue `0n <= r < Q` with `gcd(r, Q) === 1n` (`0n` when `Q === 1n`). */
  readonly residue: bigint;
};

/** Root `#0Timeline` = full prime axis `U(0, 1)`. */
export const ROOT_TIMELINE: TimelineBall = {
  modulus: 1n,
  residue: 0n,
};

/** Pure-bigint Euclidean GCD (non-negative). */
export function bigintGcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) {
    const t = x % y;
    x = y;
    y = t;
  }
  return x;
}

/**
 * Extended Euclidean algorithm: returns `{ g, x, y }` with `a*x + b*y === g >= 0n`.
 */
export function extendedGcd(
  a: bigint,
  b: bigint,
): { readonly g: bigint; readonly x: bigint; readonly y: bigint } {
  let oldR = a;
  let r = b;
  let oldS = 1n;
  let s = 0n;
  let oldT = 0n;
  let t = 1n;
  while (r !== 0n) {
    const q = oldR / r;
    const nextR = oldR - q * r;
    oldR = r;
    r = nextR;
    const nextS = oldS - q * s;
    oldS = s;
    s = nextS;
    const nextT = oldT - q * t;
    oldT = t;
    t = nextT;
  }
  if (oldR < 0n) {
    return { g: -oldR, x: -oldS, y: -oldT };
  }
  return { g: oldR, x: oldS, y: oldT };
}

/** Modular inverse of `a` modulo `m > 0n` (throws if `gcd(a, m) !== 1n`). */
export function modInverse(a: bigint, m: bigint): bigint {
  if (m <= 0n) throw new Error(`modulus must be positive (got ${m})`);
  if (m === 1n) return 0n;
  const { g, x } = extendedGcd(((a % m) + m) % m, m);
  if (g !== 1n) {
    throw new Error(`${a} is not invertible modulo ${m} (gcd = ${g})`);
  }
  return ((x % m) + m) % m;
}

/** Validate all invariants of a Prüfer `TimelineBall` (`Q >= 1n` odd, `0 <= r < Q`, `gcd(r, Q) === 1n`). */
export function assertValidTimelineBall(ball: TimelineBall): void {
  if (typeof ball.modulus !== "bigint" || typeof ball.residue !== "bigint") {
    throw new Error("TimelineBall modulus and residue must be bigints");
  }
  if (ball.modulus < 1n) {
    throw new Error(`TimelineBall modulus must be >= 1 (got ${ball.modulus})`);
  }
  if ((ball.modulus & 1n) === 0n) {
    throw new Error(
      `TimelineBall modulus must be odd (orthogonal to Z_2 spatial groove; got ${ball.modulus})`,
    );
  }
  if (ball.residue < 0n || ball.residue >= ball.modulus) {
    throw new Error(
      `TimelineBall residue ${ball.residue} out of canonical range [0, ${ball.modulus - 1n}]`,
    );
  }
  if (ball.modulus === 1n) {
    if (ball.residue !== 0n) {
      throw new Error("ROOT_TIMELINE (modulus 1) must have residue 0");
    }
    return;
  }
  if (bigintGcd(ball.residue, ball.modulus) !== 1n) {
    throw new Error(
      `TimelineBall residue ${ball.residue} is not coprime to modulus ${ball.modulus} (contains at most finitely many primes)`,
    );
  }
}

/**
 * Construct a canonical Prüfer `TimelineBall U(r, Q)` in `Ẑ_odd`.
 * Reduces `residue` modulo `modulus` into `[0, Q-1]` and enforces odd `Q >= 1n` and `gcd(r, Q) === 1n`.
 */
export function createTimelineBall(modulus: bigint, residue: bigint): TimelineBall {
  if (typeof modulus !== "bigint" || typeof residue !== "bigint") {
    throw new Error("TimelineBall modulus and residue must be bigints");
  }
  if (modulus < 1n) {
    throw new Error(`TimelineBall modulus must be >= 1 (got ${modulus})`);
  }
  const r = ((residue % modulus) + modulus) % modulus;
  const ball: TimelineBall = { modulus, residue: r };
  assertValidTimelineBall(ball);
  return ball;
}

export function timelineBallsEqual(a: TimelineBall, b: TimelineBall): boolean {
  return a.modulus === b.modulus && a.residue === b.residue;
}

/**
 * Prüfer polarizer operator `Π_{Q, r}(p)`:
 * true iff prime tick `p` lies in `U(r, Q)` (`p ≡ r (mod Q)`).
 * For `ROOT_TIMELINE` (`Q = 1, r = 0`), every `p >= 2n` matches.
 */
export function inTimelineBall(p: bigint, ball: TimelineBall): boolean {
  if (ball.modulus === 1n) return true;
  return ((p % ball.modulus) + ball.modulus) % ball.modulus === ball.residue;
}

/**
 * Containment in the Prüfer topology:
 * `child ⊆ parent` iff `parent.modulus | child.modulus` and `child.residue ≡ parent.residue (mod parent.modulus)`.
 */
export function isSubTimeline(child: TimelineBall, parent: TimelineBall): boolean {
  assertValidTimelineBall(child);
  assertValidTimelineBall(parent);
  if (parent.modulus === 1n) return true;
  return (
    child.modulus % parent.modulus === 0n &&
    child.residue % parent.modulus === parent.residue
  );
}

/**
 * Zoom IN temporally: refine `parent = U(r, Q)` by multiplying modulus by an odd factor `oddFactor >= 3n`.
 * `branchStep` selects which lifted residue `r + k * Q (mod Q * oddFactor)` to pick (skipping non-coprime residues
 * automatically if `subResidue` is not explicitly provided).
 */
export function refineTimeline(
  parent: TimelineBall,
  oddFactor: bigint,
  opts: { readonly residue?: bigint; readonly branchIndex?: number } = {},
): TimelineBall {
  assertValidTimelineBall(parent);
  if (oddFactor < 3n || (oddFactor & 1n) === 0n) {
    throw new Error(`oddFactor must be an odd integer >= 3 (got ${oddFactor})`);
  }
  const nextMod = parent.modulus * oddFactor;
  if (opts.residue !== undefined) {
    const child = createTimelineBall(nextMod, opts.residue);
    if (!isSubTimeline(child, parent)) {
      throw new Error(
        `explicit residue ${opts.residue} is not congruent to parent residue ${parent.residue} (mod ${parent.modulus})`,
      );
    }
    return child;
  }
  const targetIdx = opts.branchIndex ?? 0;
  if (!Number.isSafeInteger(targetIdx) || targetIdx < 0) {
    throw new Error(`branchIndex must be a non-negative integer (got ${targetIdx})`);
  }
  let seen = 0;
  for (let k = 0n; k < oddFactor; k++) {
    const cand = parent.residue + k * parent.modulus;
    if (bigintGcd(cand, nextMod) === 1n) {
      if (seen === targetIdx) {
        return createTimelineBall(nextMod, cand);
      }
      seen++;
    }
  }
  throw new Error(
    `branchIndex ${targetIdx} out of range for oddFactor ${oddFactor} (only ${seen} valid unit lifts)`,
  );
}

/**
 * Zoom OUT temporally: coarsen `ball = U(r, Q)` by dividing `Q` by an odd divisor `oddDivisor | Q`.
 */
export function coarsenTimeline(ball: TimelineBall, oddDivisor: bigint): TimelineBall {
  assertValidTimelineBall(ball);
  if (oddDivisor < 1n || ball.modulus % oddDivisor !== 0n) {
    throw new Error(`oddDivisor ${oddDivisor} does not divide modulus ${ball.modulus}`);
  }
  const nextMod = ball.modulus / oddDivisor;
  return createTimelineBall(nextMod, ball.residue % nextMod);
}

/**
 * Exact CRT intersection of two Prüfer timelines `U(r_a, Q_a) ∩ U(r_b, Q_b)`:
 *   - Returns `null` if `r_a ≢ r_b (mod gcd(Q_a, Q_b))` (strictly disjoint forks — zero shared ticks!).
 *   - Returns the unique merged meeting channel `U(r_ab, lcm(Q_a, Q_b))` otherwise
 *     (guaranteed infinitely many meeting primes by Dirichlet's theorem!).
 */
export function intersectTimelines(a: TimelineBall, b: TimelineBall): TimelineBall | null {
  assertValidTimelineBall(a);
  assertValidTimelineBall(b);
  if (a.modulus === 1n) return b;
  if (b.modulus === 1n) return a;

  const g = bigintGcd(a.modulus, b.modulus);
  if (a.residue % g !== b.residue % g) {
    return null;
  }

  const qa = a.modulus / g;
  const qb = b.modulus / g;
  const lcm = qa * b.modulus;
  // Solve: a.residue + k * a.modulus ≡ b.residue (mod b.modulus)
  // Divide through by g: k * qa ≡ (b.residue - a.residue)/g (mod qb)
  const rhs = ((b.residue - a.residue) / g % qb + qb) % qb;
  const invQa = modInverse(qa, qb);
  const k = (rhs * invQa) % qb;
  const rMerged = (a.residue + k * a.modulus) % lcm;
  return createTimelineBall(lcm, rMerged);
}

/**
 * Exact CRT coupling of an odd-modulus Prüfer timeline `U(r, Q)` with a `Z_2` spatial groove
 * congruence `p ≡ dyadicResidue (mod 2^{cellBits + 1})`.
 *
 * Always solvable because `gcd(Q, 2^{cellBits + 1}) === 1n` for every odd `Q`.
 */
export function combineWithDyadicGroove(
  ball: TimelineBall,
  dyadicResidue: bigint,
  cellBits: number,
): { readonly residue: bigint; readonly modulus: bigint } {
  assertValidTimelineBall(ball);
  const m2 = 1n << BigInt(cellBits + 1);
  const r2 = ((dyadicResidue % m2) + m2) % m2;
  if (ball.modulus === 1n) {
    return { residue: r2, modulus: m2 };
  }
  // Solve: x ≡ r2 (mod m2) and x ≡ ball.residue (mod Q)
  // x = r2 + k * m2  =>  k * m2 ≡ ball.residue - r2 (mod Q)
  const q = ball.modulus;
  const rhs = ((ball.residue - r2) % q + q) % q;
  const invM2 = modInverse(m2 % q, q);
  const k = (rhs * invM2) % q;
  const combinedMod = q * m2;
  const combinedRes = (r2 + k * m2) % combinedMod;
  return { residue: combinedRes, modulus: combinedMod };
}

/**
 * Prüfer factorial-resonance depth between two prime ticks `p1` and `p2`:
 * returns the largest `k >= 0` (capped at `maxK`) such that `k! | |p1 - p2|`.
 * Larger `k` means `p1` and `p2` are closer in the non-archimedean Prüfer topology
 * (sharing every spatial groove and temporal congruence up to modulus `k!`).
 */
export function pruferResonanceDepth(p1: bigint, p2: bigint, maxK = 64): number {
  const diff = p1 >= p2 ? p1 - p2 : p2 - p1;
  if (diff === 0n) return maxK;
  let fact = 1n;
  let k = 0;
  for (let next = 1; next <= maxK; next++) {
    fact *= BigInt(next);
    if (diff % fact !== 0n) break;
    k = next;
  }
  return k;
}

/** Concise human-readable label for a `TimelineBall` (Bra-Ket style: `⟨1,0|` = `#0`). */
export function formatTimelineBall(ball: TimelineBall): string {
  if (ball.modulus === 1n) return "#0 (Q=1)";
  return `p≡${ball.residue}(mod ${ball.modulus})`;
}
