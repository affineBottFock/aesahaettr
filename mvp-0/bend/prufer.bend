import Base
import ./bignat.bend as BN

# Prüfer Temporal Topology (`Ẑ_odd`) in pure Bend 2.
# Matches core/time/prufer.ts:
#   TimelineBall U(r, Q) = { p in P : p ≡ r (mod Q) }, odd Q >= 1, gcd(r, Q) = 1.

type TimelineBall is Data:
  Ball{modulus: +List<U32>, residue: +List<U32>}

def Prufer.root_timeline() -> TimelineBall:
  Ball{BN.BN.one(), BN.BN.zero()}

def Prufer.is_valid_ball.check(+q: +List<U32>, +r: +List<U32>) -> Bool:
  odd_ok = BN.BN.is_odd(q)
  lt_ok = BN.BN.is_lt(r, q)
  coprime_ok = BN.BN.is_one(BN.BN.gcd(r, q))
  (odd_ok && lt_ok && coprime_ok)

def Prufer.is_valid_ball.one(+q: +List<U32>, +r: +List<U32>, is_one: Bool) -> Bool:
  match is_one:
    case True{}:
      BN.BN.is_zero(r)
    case False{}:
      Prufer.is_valid_ball.check(q, r)

def Prufer.is_valid_ball(ball: TimelineBall) -> Bool:
  match ball:
    case Ball{+q, +r}:
      Prufer.is_valid_ball.one(q, r, BN.BN.is_one(q))

# ============================================================
# Prüfer Polarizer Operator Π_{Q, r}(p): p ≡ r (mod Q)
# ============================================================

def Prufer.in_ball.if(p: +List<U32>, q: +List<U32>, r: +List<U32>, is_one: Bool) -> Bool:
  match is_one:
    case True{}:
      True{}
    case False{}:
      BN.BN.is_eq(BN.BN.mod(p, q), r)

def Prufer.in_ball(p: +List<U32>, ball: TimelineBall) -> Bool:
  match ball:
    case Ball{+q, r}:
      Prufer.in_ball.if(p, q, r, BN.BN.is_one(q))

# Filter a stream of prime ticks through polarizer Π_{Q, r}
def Prufer.cons_if(h: +List<U32>, rest: +List<+List<U32>>, keep: Bool) -> +List<+List<U32>>:
  match keep:
    case True{}:
      Con{h, rest}
    case False{}:
      rest

def Prufer.polarize(+ball: TimelineBall, xs: +List<+List<U32>>) -> +List<+List<U32>>:
  match xs:
    case Nil{}:
      Nil{}
    case Con{+h, t}:
      Prufer.cons_if(h, Prufer.polarize(ball, t), Prufer.in_ball(h, ball))

# ============================================================
# Sub-timeline Containment: child ⊆ parent
# ============================================================

def Prufer.is_sub_timeline.if(
  cq: +List<U32>,
  cr: +List<U32>,
  +pq: +List<U32>,
  pr: +List<U32>,
  parent_one: Bool,
) -> Bool:
  match parent_one:
    case True{}:
      True{}
    case False{}:
      div_ok = BN.BN.is_zero(BN.BN.mod(cq, pq))
      res_ok = BN.BN.is_eq(BN.BN.mod(cr, pq), pr)
      (div_ok && res_ok)

def Prufer.is_sub_timeline(child: TimelineBall, parent: TimelineBall) -> Bool:
  match child parent:
    case Ball{cq, cr} Ball{+pq, pr}:
      Prufer.is_sub_timeline.if(cq, cr, pq, pr, BN.BN.is_one(pq))

# ============================================================
# Extended Euclidean Modular Inverse (unsigned sign-tracked)
# Returns inv such that (a * inv) mod m == 1 (when gcd(a, m) == 1)
# ============================================================

type SignedBN is Data:
  Pos{val: +List<U32>}
  Neg{val: +List<U32>}

def SBN.sub_pos(+a: +List<U32>, +b: +List<U32>, ge: Bool) -> SignedBN:
  match ge:
    case True{}:
      Pos{BN.BN.sub(a, b)}
    case False{}:
      Neg{BN.BN.sub(b, a)}

def SBN.sub(x: SignedBN, y: SignedBN) -> SignedBN:
  match x y:
    case Pos{+a} Pos{+b}:
      SBN.sub_pos(a, b, BN.BN.is_ge(a, b))
    case Pos{a} Neg{b}:
      Pos{BN.BN.add(a, b)}
    case Neg{a} Pos{b}:
      Neg{BN.BN.add(a, b)}
    case Neg{+a} Neg{+b}:
      SBN.sub_pos(b, a, BN.BN.is_ge(b, a))

def SBN.mul_pos(q: +List<U32>, s: SignedBN) -> SignedBN:
  match s:
    case Pos{v}:
      Pos{BN.BN.mul(q, v)}
    case Neg{v}:
      Neg{BN.BN.mul(q, v)}

def SBN.mod_pos.neg(rem: +List<U32>, m: +List<U32>, is_z: Bool) -> +List<U32>:
  match is_z:
    case True{}:
      BN.BN.zero()
    case False{}:
      BN.BN.sub(m, rem)

def SBN.mod_pos(s: SignedBN, +m: +List<U32>) -> +List<U32>:
  match s:
    case Pos{v}:
      BN.BN.mod(v, m)
    case Neg{v}:
      +rem = BN.BN.mod(v, m)
      SBN.mod_pos.neg(rem, m, BN.BN.is_zero(rem))

def Prufer.egcd.go(
  fuel: Nat,
  +old_r: +List<U32>,
  +r: +List<U32>,
  old_s: SignedBN,
  +s: SignedBN,
) -> +List<U32> & SignedBN:
  match fuel:
    case 0n:
      (old_r, old_s)
    case 1n+p:
      match r:
        case Nil{}:
          (old_r, old_s)
        case Con{rh, rt}:
          +rv = {Con{rh, rt} : +List<U32>}
          q = BN.BN.div(old_r, rv)
          next_r = BN.BN.mod(old_r, rv)
          next_s = SBN.sub(old_s, SBN.mul_pos(q, s))
          Prufer.egcd.go(p, rv, next_r, s, next_s)

def Prufer.mod_inverse.check(s: SignedBN, m: +List<U32>, ok: Bool) -> Maybe<&2, +List<U32>>:
  match ok:
    case True{}:
      Some{SBN.mod_pos(s, m)}
    case False{}:
      None{}

def Prufer.mod_inverse.fin(res: +List<U32> & SignedBN, +m: +List<U32>) -> Maybe<&2, +List<U32>>:
  match res:
    case (g, s):
      Prufer.mod_inverse.check(s, m, BN.BN.is_one(g))

def Prufer.mod_inverse(a: +List<U32>, +m: +List<U32>) -> Maybe<&2, +List<U32>>:
  +a_mod = BN.BN.mod(a, m)
  fuel = Nat.add(Nat.double(Nat.add(BN.BN.bit_len(a_mod), BN.BN.bit_len(m))), 6n)
  Prufer.mod_inverse.fin(Prufer.egcd.go(fuel, a_mod, m, Pos{BN.BN.one()}, Pos{BN.BN.zero()}), m)

# ============================================================
# Exact CRT Intersection: U(r_a, Q_a) ∩ U(r_b, Q_b)
# Returns None{} iff disjoint; Some{Ball{lcm, r_merged}} otherwise!
# ============================================================

def Prufer.intersect.rhs(
  ar: +List<U32>,
  br: +List<U32>,
  g: +List<U32>,
  +qb: +List<U32>,
  ge: Bool,
) -> +List<U32>:
  match ge:
    case True{}:
      BN.BN.mod(BN.BN.div(BN.BN.sub(br, ar), g), qb)
    case False{}:
      +d = BN.BN.mod(BN.BN.div(BN.BN.sub(ar, br), g), qb)
      SBN.mod_pos.neg(d, qb, BN.BN.is_zero(d))

def Prufer.intersect.with_inv(
  aq: +List<U32>,
  ar: +List<U32>,
  qb: +List<U32>,
  +lcm: +List<U32>,
  rhs: +List<U32>,
  inv_opt: Maybe<&2, +List<U32>>,
) -> Maybe<&2, TimelineBall>:
  match inv_opt:
    case None{}:
      None{}
    case Some{inv_qa}:
      k = BN.BN.mod(BN.BN.mul(rhs, inv_qa), qb)
      r_merged = BN.BN.mod(BN.BN.add(ar, BN.BN.mul(k, aq)), lcm)
      Some{Ball{lcm, r_merged}}

def Prufer.intersect.solve(
  +qa: +List<U32>,
  +qb: +List<U32>,
  +aq: +List<U32>,
  +ar: +List<U32>,
  +bq: +List<U32>,
  +br: +List<U32>,
  +g: +List<U32>,
) -> Maybe<&2, TimelineBall>:
  +lcm = BN.BN.mul(qa, bq)
  rhs = Prufer.intersect.rhs(ar, br, g, qb, BN.BN.is_ge(br, ar))
  Prufer.intersect.with_inv(aq, ar, qb, lcm, rhs, Prufer.mod_inverse(qa, qb))

def Prufer.intersect.compat(
  +aq: +List<U32>,
  +ar: +List<U32>,
  +bq: +List<U32>,
  +br: +List<U32>,
  +g: +List<U32>,
  ok: Bool,
) -> Maybe<&2, TimelineBall>:
  match ok:
    case False{}:
      None{}
    case True{}:
      qa = BN.BN.div(aq, g)
      qb = BN.BN.div(bq, g)
      Prufer.intersect.solve(qa, qb, aq, ar, bq, br, g)

def Prufer.intersect(a: TimelineBall, b: TimelineBall) -> Maybe<&2, TimelineBall>:
  match a b:
    case Ball{+aq, +ar} Ball{+bq, +br}:
      +g = BN.BN.gcd(aq, bq)
      compat = BN.BN.is_eq(BN.BN.mod(ar, g), BN.BN.mod(br, g))
      Prufer.intersect.compat(aq, ar, bq, br, g, compat)

# ============================================================
# Formal Theorems (Kernel-Checked)
# ============================================================

# Theorem 1: Root #0Timeline U(0, 1) accepts every tick p.
law Prufer.root_accepts_all:
  for p: +List<U32>
  {Prufer.in_ball(p, Prufer.root_timeline()) == True{} : Bool}

def Prufer.root_accepts_all(p):
  {==}

# Theorem 2: Polarizer operator Π_{Q, r} is strictly idempotent on any tick stream!
#   polarize(ball, polarize(ball, xs)) == polarize(ball, xs)
def Prufer.polarize_cons_idem(
  +ball: TimelineBall,
  +h: +List<U32>,
  +rest: +List<+List<U32>>,
  keep: Bool,
  eq_keep: {Prufer.in_ball(h, ball) == keep : Bool},
  ih: {Prufer.polarize(ball, rest) == rest : +List<+List<U32>>},
) -> {Prufer.polarize(ball, Prufer.cons_if(h, rest, keep)) == Prufer.cons_if(h, rest, keep) : +List<+List<U32>>}:
  match keep:
    case False{}:
      ih
    case True{}:
      %Equal.sym(Bool, Prufer.in_ball(h, ball), True{}, eq_keep) : {Prufer.cons_if(h, Prufer.polarize(ball, rest), _) == Con{h, rest} : +List<+List<U32>>}
      Equal.cong(+List<+List<U32>>, +List<+List<U32>>, r => Con{h, r},
        Prufer.polarize(ball, rest), rest, ih)

law Prufer.polarize_idempotent:
  for +ball: TimelineBall
  for xs: +List<+List<U32>>
  {Prufer.polarize(ball, Prufer.polarize(ball, xs)) == Prufer.polarize(ball, xs) : +List<+List<U32>>}

def Prufer.polarize_idempotent(ball, xs):
  match xs:
    case Nil{}:
      {==}
    case Con{+h, +t}:
      Prufer.polarize_cons_idem(
        ball, h, Prufer.polarize(ball, t), Prufer.in_ball(h, ball), {==},
        Prufer.polarize_idempotent(ball, t))
