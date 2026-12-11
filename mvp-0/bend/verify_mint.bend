import Base
import ./bignat.bend as BN
import ./word.bend as W
import ./phi.bend as Phi
import ./prufer.bend as Prufer
import ./primes.bend as Primes
import ./lavaurs.bend as Lavaurs
import ./codec.bend as Codec

# End-to-End Pure Bend 2 Verifier for Æsahættr v0.4 (`RECORD_VERSION = 4`) Mint Molecules!
#
# Given raw `serializeMint(mint)` wire bytes and a Prüfer `TimelineBall` polarizer:
#   1. Decodes the v4 Mint wire format (version, LEB128 p, kind, bases, modelWord)
#   2. Verifies `Primes.is_prime(p)` (12-base deterministic MR < 2^81 + Strong Lucas Baillie-PSW >= 2^81)
#   3. Verifies EVERY tuning alphabet `(B0, B1)` in `bases` is a genuine Lavaurs characteristic root pair!
#   4. Recomputes protocol-pinned `L = Phi.default_cell_bits(p)` and `cellIndex = Phi_L(p)`
#   5. Converts `modelWord` to exact rational `num / den` and checks O(L) model-frame
#      groove containment (`cellIndex / 2^L <= num / den < (or <= if tuned) (cellIndex + 1) / 2^L`)
#   6. Checks Prüfer polarizer membership `inTimeline = Prufer.in_ball(p, timeline)`
#   7. Computes exact matched prefix depth `L*(p, modelWord)` (0 extra wire bytes!)
#   8. Computes Bombieri-Vinogradov advisory check `withinBVRegime`
#
# Zero `@unsafe`, zero floats, zero external deps.

type VerifyReport is Data:
  VErr{code: U32}
  VOk{
    p: +List<U32>,
    cell_bits: Nat,
    cell_index: +List<U32>,
    is_prime: Bool,
    bases_valid: Bool,
    in_groove: Bool,
    in_timeline: Bool,
    consistent: Bool,
    matched_depth: Nat,
    within_bv: Bool,
  }

# ============================================================
# Exact Rational Evaluation of ExtWord `.pre(per)`:
#   theta = (u * (2^n - 1) + v) / (2^m * (2^n - 1))
# where m = |pre|, n = |per|.
# ============================================================

def Verify.pow2(n: Nat) -> +List<U32>:
  BN.BN.shln(n, BN.BN.one())

# Exact O(L) model-frame groove containment matching `modelWordInGrooveCell`:
#   left  = cellIndex * den
#   mid   = num * 2^L
#   right = (cellIndex + 1) * den
#   closed_upper ? (left <= mid && mid <= right) : (left <= mid && mid < right)
def Verify.bounds_ok(+left: +List<U32>, +mid: +List<U32>, +right: +List<U32>, closed_upper: Bool) -> Bool:
  match closed_upper:
    case True{}:
      (BN.BN.is_le(left, mid) && BN.BN.is_le(mid, right))
    case False{}:
      (BN.BN.is_le(left, mid) && BN.BN.is_lt(mid, right))

def Verify.model_word_in_groove(
  +cell_index: +List<U32>,
  cell_bits: Nat,
  model_word: W.ExtWord,
  closed_upper: Bool,
) -> Bool:
  match model_word:
    case W.EWord{+pre, +per}:
      m = List.length(&2, Bool, pre)
      n = List.length(&2, Bool, per)
      u = BN.BN.from_bits_msb(pre)
      v = BN.BN.from_bits_msb(per)
      two_m = Verify.pow2(m)
      +den_per = BN.BN.sub(Verify.pow2(n), BN.BN.one())
      num = BN.BN.add(BN.BN.mul(u, den_per), v)
      +den = BN.BN.mul(two_m, den_per)
      two_L = Verify.pow2(cell_bits)
      left = BN.BN.mul(cell_index, den)
      mid = BN.BN.mul(num, two_L)
      right = BN.BN.mul(BN.BN.add(cell_index, BN.BN.one()), den)
      Verify.bounds_ok(left, mid, right, closed_upper)

# ============================================================
# Exact Matched Prefix Depth L*(p, modelWord) up to max_bits (default 32)
# Matches `matchedPrefixDepth` in core/time/phi.ts
# ============================================================

def Verify.word_bit_at_list(idx: Nat, xs: +List<Bool>) -> Bool:
  match idx xs:
    case 0n Con{b, _}:
      b
    case 1n+p Con{_, t}:
      Verify.word_bit_at_list(p, t)
    case _ Nil{}:
      False{}

def Verify.word_bit_at.pick(
  i: Nat,
  pre_len: Nat,
  per_len: Nat,
  pre: +List<Bool>,
  per: +List<Bool>,
  in_pre: Bool,
) -> Bool:
  match in_pre:
    case True{}:
      Verify.word_bit_at_list(i, pre)
    case False{}:
      Verify.word_bit_at_list(Nat.mod(Nat.sub(i, pre_len), per_len), per)

def Verify.word_bit_at(+i: Nat, w: W.ExtWord) -> Bool:
  match w:
    case W.EWord{+pre, +per}:
      +pre_len = List.length(&2, Bool, pre)
      per_len = List.length(&2, Bool, per)
      Verify.word_bit_at.pick(i, pre_len, per_len, pre, per, Nat.is_lt(i, pre_len))

def Verify.bool_eq(a: Bool, b: Bool) -> Bool:
  match a b:
    case True{} True{}:
      True{}
    case False{} False{}:
      True{}
    case _ _:
      False{}

def Verify.inc_if(d: Nat, same: Bool) -> Nat:
  match same:
    case True{}:
      1n+d
    case False{}:
      d

def Verify.matched_depth.go(
  rem: Nat,
  active: Bool,
  +i: Nat,
  +m: +List<U32>,
  +w: W.ExtWord,
  depth: Nat,
) -> Nat:
  match rem:
    case 0n:
      depth
    case 1n+p:
      match active:
        case False{}:
          depth
        case True{}:
          p_bit = BN.BN.is_odd(m)
          w_bit = Verify.word_bit_at(i, w)
          +same = Verify.bool_eq(p_bit, w_bit)
          Verify.matched_depth.go(p, same, 1n+i, BN.BN.shr1(m), w, Verify.inc_if(depth, same))

def Verify.m_of_p.if(p: +List<U32>, is_two: Bool) -> +List<U32>:
  match is_two:
    case True{}:
      BN.BN.zero()
    case False{}:
      BN.BN.shr1(BN.BN.sub(p, BN.BN.one()))

def Verify.matched_prefix_depth(+p: +List<U32>, w: W.ExtWord, max_bits: Nat) -> Nat:
  m = Verify.m_of_p.if(p, BN.BN.is_two(p))
  Verify.matched_depth.go(max_bits, True{}, 0n, m, w, 0n)

# ============================================================
# End-to-End Wire Mint Verifier
# ============================================================

def Verify.all_bases_valid(bases: +List<W.Alphabet>) -> Bool:
  match bases:
    case Nil{}:
      True{}
    case Con{alpha, rest}:
      match alpha:
        case W.Alpha{b0, b1}:
          (Lavaurs.Lavaurs.is_valid_root_pair(b0, b1) && Verify.all_bases_valid(rest))

def Verify.has_bases(bases: +List<W.Alphabet>) -> Bool:
  match bases:
    case Nil{}:
      False{}
    case Con{_, _}:
      True{}

def Verify.timeline_modulus(timeline: Prufer.TimelineBall) -> +List<U32>:
  match timeline:
    case Prufer.Ball{tq, _}:
      tq

def Verify.check_decoded(dm: Codec.DecodedMint, +timeline: Prufer.TimelineBall) -> VerifyReport:
  match dm:
    case Codec.DMint{+p, _, +bases, +mw}:
      +is_p = Primes.Primes.is_prime(p)
      +b_ok = Verify.all_bases_valid(bases)
      +cell_bits = Phi.Phi.default_cell_bits(p)
      +cell_idx = Phi.Phi.bitrev_cell_index(p, cell_bits)
      closed_upper = Verify.has_bases(bases)
      +in_g = Verify.model_word_in_groove(cell_idx, cell_bits, mw, closed_upper)
      +in_t = Prufer.Prufer.in_ball(p, timeline)
      consistent = (is_p && b_ok && in_g && in_t)
      depth = Verify.matched_prefix_depth(p, mw, 32n)
      bv = Phi.Phi.is_within_bv_regime(p, cell_bits, Verify.timeline_modulus(timeline))
      VOk{p, cell_bits, cell_idx, is_p, b_ok, in_g, in_t, consistent, depth, bv}

def Verify.verify_mint_wire.res(
  res: Result<&2, &2, U32, Codec.DecodedMint>,
  timeline: Prufer.TimelineBall,
) -> VerifyReport:
  match res:
    case Fail{code}:
      VErr{code}
    case Done{dm}:
      Verify.check_decoded(dm, timeline)

def Verify.verify_mint_wire(wire_bytes: +List<U32>, timeline: Prufer.TimelineBall) -> VerifyReport:
  Verify.verify_mint_wire.res(Codec.Codec.decode_mint(wire_bytes), timeline)

def Verify.verify_mint_wire_root(wire_bytes: +List<U32>) -> VerifyReport:
  Verify.verify_mint_wire(wire_bytes, Prufer.Prufer.root_timeline())

# ============================================================
# End-to-End Wire Invite Verifier (`serializeInvite`)
# ============================================================

def Verify.verify_invite_wire.res(res: Result<&2, &2, U32, Codec.DecodedInvite>) -> VerifyReport:
  match res:
    case Fail{code}:
      VErr{code}
    case Done{inv}:
      match inv:
        case Codec.DInvite{timeline, dm}:
          Verify.check_decoded(dm, timeline)

def Verify.verify_invite_wire(wire_bytes: +List<U32>) -> VerifyReport:
  Verify.verify_invite_wire.res(Codec.Codec.decode_invite(wire_bytes))

# ============================================================
# End-to-End Anchor-Relative Mint Verifier (`serializeRelativeMint`)
# ============================================================

def Verify.verify_rel_wire.delta(
  p: +List<U32>,
  kind: U32,
  mw: W.ExtWord,
  timeline: Prufer.TimelineBall,
  res: Result<&2, &2, U32, +List<W.Alphabet>>,
) -> VerifyReport:
  match res:
    case Fail{code}:
      VErr{code}
    case Done{full_bases}:
      Verify.check_decoded(Codec.DMint{p, kind, full_bases, mw}, timeline)

def Verify.verify_rel_wire.res(
  anchor: +List<W.Alphabet>,
  timeline: Prufer.TimelineBall,
  res: Result<&2, &2, U32, Codec.DecodedRelativeMint>,
) -> VerifyReport:
  match res:
    case Fail{code}:
      VErr{code}
    case Done{rm}:
      match rm:
        case Codec.DRelMint{p, kind, pop_n, push_bases, mw}:
          Verify.verify_rel_wire.delta(
            p,
            kind,
            mw,
            timeline,
            Codec.Codec.apply_base_delta(anchor, pop_n, push_bases),
          )

def Verify.verify_relative_mint_wire(
  wire_bytes: +List<U32>,
  anchor: +List<W.Alphabet>,
  timeline: Prufer.TimelineBall,
) -> VerifyReport:
  Verify.verify_rel_wire.res(anchor, timeline, Codec.Codec.decode_relative_mint(wire_bytes))

# ============================================================
# Parallel Batch Verifier (Fork-Join Binary Tree Reduction!)
# Splits a batch of raw wire molecules into a balanced binary tree so
# Bend's native C / CUDA / Metal runtime evaluates all molecules concurrently!
# ============================================================

type WireTree is Data:
  WEmpty{}
  WLeaf{wire: +List<U32>}
  WNode{left: WireTree, right: WireTree}

type BatchStats is Data:
  BStats{
    total: U32,
    valid: U32,
    invalid: U32,
    decode_err: U32,
  }

def Verify.stats_from_report(r: VerifyReport) -> BatchStats:
  match r:
    case VErr{_}:
      BStats{1, 0, 0, 1}
    case VOk{_, _, _, _, _, _, _, consistent, _, _}:
      match consistent:
        case True{}:
          BStats{1, 1, 0, 0}
        case False{}:
          BStats{1, 0, 1, 0}

def Verify.merge_stats(a: BatchStats, b: BatchStats) -> BatchStats:
  match a b:
    case BStats{t1, v1, i1, e1} BStats{t2, v2, i2, e2}:
      BStats{(t1 + t2 : U32), (v1 + v2 : U32), (i1 + i2 : U32), (e1 + e2 : U32)}

def Verify.verify_tree(t: WireTree, +timeline: Prufer.TimelineBall) -> BatchStats:
  match t:
    case WEmpty{}:
      BStats{0, 0, 0, 0}
    case WLeaf{wire}:
      Verify.stats_from_report(Verify.verify_mint_wire(wire, timeline))
    case WNode{l, r}:
      # Pure fork-join parallelism in Bend's interaction-net runtime!
      sl = Verify.verify_tree(l, timeline)
      sr = Verify.verify_tree(r, timeline)
      Verify.merge_stats(sl, sr)

# Bottom-up balanced binary tree builder: O(N log N) without mutual recursion.
def Verify.pair_up(ts: +List<WireTree>) -> +List<WireTree>:
  match ts:
    case Nil{}:
      Nil{}
    case Con{a, Nil{}}:
      Con{a, Nil{}}
    case Con{a, Con{b, rest}}:
      Con{WNode{a, b}, Verify.pair_up(rest)}

def Verify.wrap_leaves(xs: +List<+List<U32>>) -> +List<WireTree>:
  match xs:
    case Nil{}:
      Nil{}
    case Con{x, rest}:
      Con{WLeaf{x}, Verify.wrap_leaves(rest)}

def Verify.reduce_trees(fuel: Nat, ts: +List<WireTree>) -> WireTree:
  match fuel:
    case 0n:
      match ts:
        case Nil{}:
          WEmpty{}
        case Con{t, _}:
          t
    case 1n+p:
      match ts:
        case Nil{}:
          WEmpty{}
        case Con{t, Nil{}}:
          t
        case Con{a, Con{b, rest}}:
          Verify.reduce_trees(p, Verify.pair_up(Con{a, Con{b, rest}}))

def Verify.build_tree(+xs: +List<+List<U32>>) -> WireTree:
  n = List.length(&2, +List<U32>, xs)
  Verify.reduce_trees(n, Verify.wrap_leaves(xs))

def Verify.verify_batch_wire(wires: +List<+List<U32>>, timeline: Prufer.TimelineBall) -> BatchStats:
  Verify.verify_tree(Verify.build_tree(wires), timeline)

# ============================================================
# Formal Theorem: Empty Batch Produces Zero Stats (Kernel-Checked)
# ============================================================

law Verify.verify_empty_batch:
  for timeline: Prufer.TimelineBall
  {Verify.verify_batch_wire(Nil{}, timeline) == BStats{0, 0, 0, 0} : BatchStats}

def Verify.verify_empty_batch(timeline):
  {==}
