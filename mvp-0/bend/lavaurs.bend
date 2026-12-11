import Base
import ./bignat.bend as BN

# Lavaurs Characteristic Root Pair Validator in pure Bend 2.
# Exact O(n^2) mathematical parity with `isValidRootPair(B0, B1)` in
# `core/combinatorics/index.ts` (Milnor / Schleicher / Lavaurs theorem):
#
#   Given binary bit lists B0, B1 (MSB-first, length n >= 2):
#     1. |B0| == |B1| == n >= 2, both primitive (not a strict repetition of a divisor).
#     2. Let a = int(B0) / (2^n - 1), b = int(B1) / (2^n - 1) on the common denominator D = 2^n - 1:
#          0 < a < b < D, and 2 * (b - a) < D  (arc length < 1/2).
#     3. Identical period-n kneading sequence against the moving critical partition {θ/2, (θ+1)/2}.
#        Exact common-denominator check: for x in [0, D-1], x in (θ/2, (θ+1)/2) iff
#          θ < 2x < θ + D  (zero fractions, zero GCDs!).
#     4. No orbit iterate 2^k a or 2^k b (k = 0..n-1) enters the open characteristic arc (a, b).
#     5. Orbit chords (2^k a, 2^k b) are pairwise non-crossing on R/Z, and (a, b) has the
#        unique minimal short-arc length in its orbit (up to endpoint swap for satellites).
#
# Also includes a fast integer-bit doubling mod (2^n - 1): doubling k/(2^n - 1) mod 1 is simply
# a 1-bit cyclic left rotation of the n-bit word (or equivalently 2*k if 2*k < D else 2*k - D)!

# ============================================================
# Bit-List Primitives
# ============================================================

def Lavaurs.len(xs: +List<Bool>) -> Nat:
  match xs:
    case Nil{}:
      0n
    case Con{_, t}:
      1n+Lavaurs.len(t)

def Lavaurs.bool_eq(a: Bool, b: Bool) -> Bool:
  match a b:
    case True{} True{}:
      True{}
    case False{} False{}:
      True{}
    case _ _:
      False{}

def Lavaurs.bits_eq(xs: +List<Bool>, ys: +List<Bool>) -> Bool:
  match xs ys:
    case Nil{} Nil{}:
      True{}
    case Con{a, at} Con{b, bt}:
      (Lavaurs.bool_eq(a, b) && Lavaurs.bits_eq(at, bt))
    case _ _:
      False{}

# Cyclic shift left by 1 bit: [b0, b1, ..., b_{n-1}] -> [b1, ..., b_{n-1}, b0]
def Lavaurs.snoc(xs: +List<Bool>, x: Bool) -> +List<Bool>:
  match xs:
    case Nil{}:
      Con{x, Nil{}}
    case Con{h, t}:
      Con{h, Lavaurs.snoc(t, x)}

def Lavaurs.rot1(xs: +List<Bool>) -> +List<Bool>:
  match xs:
    case Nil{}:
      Nil{}
    case Con{h, t}:
      Lavaurs.snoc(t, h)

# Primitive bit-string test: a string s of length n is primitive iff
# no proper cyclic rotation rot^k(s) for 1 <= k <= n - 1 equals s!
# Single self-recursive function (no mutual recursion).
def Lavaurs.is_primitive.go(
  steps: Nat,
  alive: Bool,
  +orig: +List<Bool>,
  cur: +List<Bool>,
) -> Bool:
  match steps:
    case 0n:
      alive
    case 1n+p:
      match alive:
        case False{}:
          False{}
        case True{}:
          +next = Lavaurs.rot1(cur)
          Lavaurs.is_primitive.go(p, Bool.not(Lavaurs.bits_eq(orig, next)), orig, next)

def Lavaurs.is_primitive(+xs: +List<Bool>) -> Bool:
  n = Lavaurs.len(xs)
  Lavaurs.is_primitive.go(Nat.sub(n, 1n), True{}, xs, xs)

# ============================================================
# Common-Denominator Angle Arithmetic mod D = 2^n - 1
# ============================================================

# Double numerator x in [0, D-1] modulo D = 2^n - 1:
# 2*x < D ? 2*x : 2*x - D
def Lavaurs.dbl_mod_d.if(x2: +List<U32>, d: +List<U32>, ge: Bool) -> +List<U32>:
  match ge:
    case True{}:
      BN.BN.sub(x2, d)
    case False{}:
      x2

def Lavaurs.dbl_mod_d(x: +List<U32>, +d: +List<U32>) -> +List<U32>:
  +x2 = BN.BN.shl1(x)
  Lavaurs.dbl_mod_d.if(x2, d, BN.BN.is_ge(x2, d))

# Build orbit [x, 2x mod D, 4x mod D, ..., 2^{n-1} x mod D] of length `steps`
def Lavaurs.build_orbit(
  steps: Nat,
  +cur: +List<U32>,
  +d: +List<U32>,
) -> +List<+List<U32>>:
  match steps:
    case 0n:
      Nil{}
    case 1n+p:
      next = Lavaurs.dbl_mod_d(cur, d)
      Con{cur, Lavaurs.build_orbit(p, next, d)}

# Kneading bit for iterate x against partition {theta/2, (theta+D)/2}:
#   theta < 2*x < theta + D
def Lavaurs.knead_bit(
  x: +List<U32>,
  +theta: +List<U32>,
  theta_plus_d: +List<U32>,
) -> Bool:
  +x2 = BN.BN.shl1(x)
  (BN.BN.is_lt(theta, x2) && BN.BN.is_lt(x2, theta_plus_d))

# Check whether two orbits oa, ob (of length n) have identical period-n kneading sequences
# (comparing the first n-1 iterates; slot n-1 is always '*').
def Lavaurs.knead_eq.go(
  steps: Nat,
  oa: +List<+List<U32>>,
  ob: +List<+List<U32>>,
  +a: +List<U32>,
  +a_pd: +List<U32>,
  +b: +List<U32>,
  +b_pd: +List<U32>,
) -> Bool:
  match steps:
    case 0n:
      True{}
    case 1n+p:
      match oa ob:
        case Con{xa, ra} Con{xb, rb}:
          ba = Lavaurs.knead_bit(xa, a, a_pd)
          bb = Lavaurs.knead_bit(xb, b, b_pd)
          (Lavaurs.bool_eq(ba, bb) && Lavaurs.knead_eq.go(p, ra, rb, a, a_pd, b, b_pd))
        case _ _:
          False{}

# ============================================================
# Characteristic Arc & Orbit Chord Geometry on Common Denominator D
# ============================================================

# Strictly between: lo < t < hi
def Lavaurs.strictly_between(lo: +List<U32>, hi: +List<U32>, +t: +List<U32>) -> Bool:
  (BN.BN.is_lt(lo, t) && BN.BN.is_lt(t, hi))

# True iff no element of xs lies strictly in (a, b)
def Lavaurs.none_in_open_arc(
  xs: +List<+List<U32>>,
  +a: +List<U32>,
  +b: +List<U32>,
) -> Bool:
  match xs:
    case Nil{}:
      True{}
    case Con{x, rest}:
      (Bool.not(Lavaurs.strictly_between(a, b, x)) && Lavaurs.none_in_open_arc(rest, a, b))

# Absolute difference |x - y|
def Lavaurs.abs_diff.if(x: +List<U32>, y: +List<U32>, ge: Bool) -> +List<U32>:
  match ge:
    case True{}:
      BN.BN.sub(x, y)
    case False{}:
      BN.BN.sub(y, x)

def Lavaurs.abs_diff(+x: +List<U32>, +y: +List<U32>) -> +List<U32>:
  Lavaurs.abs_diff.if(x, y, BN.BN.is_ge(x, y))

# Short arc length min(|x - y|, D - |x - y|)
def Lavaurs.min_bn.if(u: +List<U32>, v: +List<U32>, le: Bool) -> +List<U32>:
  match le:
    case True{}:
      u
    case False{}:
      v

def Lavaurs.min_bn(+u: +List<U32>, +v: +List<U32>) -> +List<U32>:
  Lavaurs.min_bn.if(u, v, BN.BN.is_le(u, v))

def Lavaurs.short_arc_len(x: +List<U32>, y: +List<U32>, d: +List<U32>) -> +List<U32>:
  +diff = Lavaurs.abs_diff(x, y)
  comp = BN.BN.sub(d, diff)
  Lavaurs.min_bn(diff, comp)

# Order a chord pair (x, y) into (min, max)
type Chord is Data:
  MkChord{lo: +List<U32>, hi: +List<U32>}

def Lavaurs.order_chord.if(x: +List<U32>, y: +List<U32>, lt: Bool) -> Chord:
  match lt:
    case True{}:
      MkChord{x, y}
    case False{}:
      MkChord{y, x}

def Lavaurs.order_chord(+x: +List<U32>, +y: +List<U32>) -> Chord:
  Lavaurs.order_chord.if(x, y, BN.BN.is_lt(x, y))

# Unordered chords (a, b) and (c, d) cross iff they share no endpoints and
# strictly_between(x1, x2, y1) != strictly_between(x1, x2, y2).
def Lavaurs.chords_cross.ordered(c1: Chord, c2: Chord) -> Bool:
  match c1 c2:
    case MkChord{+x1, +x2} MkChord{+y1, +y2}:
      shared = (
        BN.BN.is_eq(x1, y1)
        || BN.BN.is_eq(x1, y2)
        || BN.BN.is_eq(x2, y1)
        || BN.BN.is_eq(x2, y2)
      )
      b1 = Lavaurs.strictly_between(x1, x2, y1)
      b2 = Lavaurs.strictly_between(x1, x2, y2)
      (Bool.not(shared) && Bool.not(Lavaurs.bool_eq(b1, b2)))

def Lavaurs.chords_cross(
  a: +List<U32>,
  b: +List<U32>,
  c: +List<U32>,
  d: +List<U32>,
) -> Bool:
  Lavaurs.chords_cross.ordered(Lavaurs.order_chord(a, b), Lavaurs.order_chord(c, d))

# Zip two orbits into a list of Chords (preserving original (oa[i], ob[i]) endpoints)
def Lavaurs.zip_chords(oa: +List<+List<U32>>, ob: +List<+List<U32>>) -> +List<Chord>:
  match oa ob:
    case Con{xa, ra} Con{xb, rb}:
      Con{MkChord{xa, xb}, Lavaurs.zip_chords(ra, rb)}
    case _ _:
      Nil{}

# Check chord c does not cross any chord in cs
def Lavaurs.no_cross_against.go(
  +x1: +List<U32>,
  +x2: +List<U32>,
  cs: +List<Chord>,
) -> Bool:
  match cs:
    case Nil{}:
      True{}
    case Con{ch, rest}:
      match ch:
        case MkChord{y1, y2}:
          (Bool.not(Lavaurs.chords_cross(x1, x2, y1, y2)) && Lavaurs.no_cross_against.go(x1, x2, rest))

def Lavaurs.no_cross_against(c: Chord, cs: +List<Chord>) -> Bool:
  match c:
    case MkChord{x1, x2}:
      Lavaurs.no_cross_against.go(x1, x2, cs)

# Pairwise non-crossing check across all chords in list
def Lavaurs.pairwise_non_crossing(cs: +List<Chord>) -> Bool:
  match cs:
    case Nil{}:
      True{}
    case Con{c, +rest}:
      (Lavaurs.no_cross_against(c, rest) && Lavaurs.pairwise_non_crossing(rest))

# Minimal characteristic length check on tail chords (i = 1 .. n-1):
#   li > char_len  OR  (li == char_len AND same unordered endpoints {a, b})
def Lavaurs.check_min_chord.cmp(
  +xi: +List<U32>,
  +yi: +List<U32>,
  +a: +List<U32>,
  +b: +List<U32>,
  c: Cmp,
) -> Bool:
  match c:
    case LT{}:
      False{}
    case GT{}:
      True{}
    case EQ{}:
      same_dir = (BN.BN.is_eq(xi, a) && BN.BN.is_eq(yi, b))
      swapped = (BN.BN.is_eq(xi, b) && BN.BN.is_eq(yi, a))
      (same_dir || swapped)

def Lavaurs.check_min_tail(
  cs: +List<Chord>,
  +a: +List<U32>,
  +b: +List<U32>,
  +d: +List<U32>,
  +char_len: +List<U32>,
) -> Bool:
  match cs:
    case Nil{}:
      True{}
    case Con{ch, rest}:
      match ch:
        case MkChord{+xi, +yi}:
          li = Lavaurs.short_arc_len(xi, yi, d)
          ok = Lavaurs.check_min_chord.cmp(xi, yi, a, b, BN.BN.cmp(li, char_len))
          (ok && Lavaurs.check_min_tail(rest, a, b, d, char_len))

def Lavaurs.tail_chords(cs: +List<Chord>) -> +List<Chord>:
  match cs:
    case Nil{}:
      Nil{}
    case Con{_, rest}:
      rest

# ============================================================
# Top-Level Validator: Lavaurs.is_valid_root_pair(b0, b1)
# ============================================================

def Lavaurs.validate_orbits(
  +n: Nat,
  +a: +List<U32>,
  +b: +List<U32>,
  +d: +List<U32>,
) -> Bool:
  +oa = Lavaurs.build_orbit(n, a, d)
  +ob = Lavaurs.build_orbit(n, b, d)
  knead_ok = Lavaurs.knead_eq.go(
    Nat.sub(n, 1n),
    oa,
    ob,
    a,
    BN.BN.add(a, d),
    b,
    BN.BN.add(b, d),
  )
  arc_ok = (Lavaurs.none_in_open_arc(oa, a, b) && Lavaurs.none_in_open_arc(ob, a, b))
  +chords = Lavaurs.zip_chords(oa, ob)
  cross_ok = Lavaurs.pairwise_non_crossing(chords)
  char_len = Lavaurs.short_arc_len(a, b, d)
  min_ok = Lavaurs.check_min_tail(Lavaurs.tail_chords(chords), a, b, d, char_len)
  (knead_ok && arc_ok && cross_ok && min_ok)

def Lavaurs.validate_ab(
  +n: Nat,
  +a: +List<U32>,
  +b: +List<U32>,
  +d: +List<U32>,
  basic_ok: Bool,
) -> Bool:
  match basic_ok:
    case False{}:
      False{}
    case True{}:
      Lavaurs.validate_orbits(n, a, b, d)

def Lavaurs.validate_prim(
  +n: Nat,
  b0: +List<Bool>,
  b1: +List<Bool>,
  prim_ok: Bool,
) -> Bool:
  match prim_ok:
    case False{}:
      False{}
    case True{}:
      +d = BN.BN.sub(BN.BN.shln(n, BN.BN.one()), BN.BN.one())
      +a = BN.BN.from_bits_msb(b0)
      +b = BN.BN.from_bits_msb(b1)
      # 0 < a < b < d and 2*(b - a) < d
      lt_ok = (BN.BN.is_lt(BN.BN.zero(), a) && BN.BN.is_lt(a, b) && BN.BN.is_lt(b, d))
      half_ok = BN.BN.is_lt(BN.BN.shl1(BN.BN.sub(b, a)), d)
      Lavaurs.validate_ab(n, a, b, d, (lt_ok && half_ok))

def Lavaurs.validate_len(
  +n: Nat,
  +b0: +List<Bool>,
  +b1: +List<Bool>,
  len_ok: Bool,
) -> Bool:
  match len_ok:
    case False{}:
      False{}
    case True{}:
      prim_ok = (Lavaurs.is_primitive(b0) && Lavaurs.is_primitive(b1))
      Lavaurs.validate_prim(n, b0, b1, prim_ok)

def Lavaurs.is_valid_root_pair(+b0: +List<Bool>, +b1: +List<Bool>) -> Bool:
  +n0 = Lavaurs.len(b0)
  n1 = Lavaurs.len(b1)
  len_ok = (Nat.is_eq(n0, n1) && Nat.is_ge(n0, 2n))
  Lavaurs.validate_len(n0, b0, b1, len_ok)

# ============================================================
# Formal Theorems (Kernel-Checked)
# ============================================================

# Theorem 1: The basilica period-2 root pair (01, 10) = (1/3, 2/3) is a valid Lavaurs root pair.
law Lavaurs.basilica_valid:
  {Lavaurs.is_valid_root_pair([False{}, True{}], [True{}, False{}]) == True{} : Bool}

def Lavaurs.basilica_valid():
  {==}

# Theorem 2: Reversed basilica pair (10, 01) is rejected (a >= b).
law Lavaurs.basilica_reversed_invalid:
  {Lavaurs.is_valid_root_pair([True{}, False{}], [False{}, True{}]) == False{} : Bool}

def Lavaurs.basilica_reversed_invalid():
  {==}

# Theorem 3: Non-primitive period-4 repetition (0101, 1010) is rejected.
law Lavaurs.non_primitive_rejected:
  {Lavaurs.is_valid_root_pair([False{}, True{}, False{}, True{}], [True{}, False{}, True{}, False{}]) == False{} : Bool}

def Lavaurs.non_primitive_rejected():
  {==}

# Theorem 4: Rabbit period-3 root pair (001, 010) = (1/7, 2/7) is valid.
law Lavaurs.rabbit_valid:
  {Lavaurs.is_valid_root_pair([False{}, False{}, True{}], [False{}, True{}, False{}]) == True{} : Bool}

def Lavaurs.rabbit_valid():
  {==}

# Theorem 5: Airplane period-3 root pair (011, 100) = (3/7, 4/7) is valid.
law Lavaurs.airplane_valid:
  {Lavaurs.is_valid_root_pair([False{}, True{}, True{}], [True{}, False{}, False{}]) == True{} : Bool}

def Lavaurs.airplane_valid():
  {==}

# Theorem 6: Bogus cross-wake period-3 pair (001, 011) = (1/7, 3/7) is rejected!
law Lavaurs.bogus_p3_rejected:
  {Lavaurs.is_valid_root_pair([False{}, False{}, True{}], [False{}, True{}, True{}]) == False{} : Bool}

def Lavaurs.bogus_p3_rejected():
  {==}
