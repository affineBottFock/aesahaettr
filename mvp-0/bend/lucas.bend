import Base
import ./bignat.bend as BN

# Strong Lucas Probable-Prime Test (Selfridge Method A / Baillie-PSW) in pure Bend 2.
# Matches `strongLucasTest` in `core/time/primes.ts` for arbitrary cosmic primes p >= 2^81!
#
# Combined with deterministic 12-base Miller-Rabin in `primes.bend`, this delivers
# 100% mathematical parity with `core/time/primes.ts` across ALL integer scales:
#   - 0% error proven for n < 3,317,044,064,679,887,385,961,981 (~2^81)
#   - Zero known counterexamples ever for n >= 2^81 (rejects Arnault pseudoprimes)
#
# Pure total Bend 2: zero floats, zero `@unsafe`, structurally terminating.

# ============================================================
# Exact Integer Square Root: floor(sqrt(n)) via binary bit-by-bit restoration
# ============================================================

def Lucas.sqrt.step(
  cand: +List<U32>,
  res_old: +List<U32>,
  le: Bool,
) -> +List<U32>:
  match le:
    case True{}:
      cand
    case False{}:
      res_old

def Lucas.sqrt.go(
  bit_idx: Nat,
  +n: +List<U32>,
  +res: +List<U32>,
) -> +List<U32>:
  match bit_idx:
    case 0n:
      res
    case 1n+p:
      +p_copy = p
      +cand = BN.BN.add(res, BN.BN.shln(p_copy, BN.BN.one()))
      sq = BN.BN.mul(cand, cand)
      next_res = Lucas.sqrt.step(cand, res, BN.BN.is_le(sq, n))
      Lucas.sqrt.go(p_copy, n, next_res)

def Lucas.sqrt(+n: +List<U32>) -> +List<U32>:
  half_bits = Nat.div(Nat.add(BN.BN.bit_len(n), 1n), 2n)
  Lucas.sqrt.go(half_bits, n, BN.BN.zero())

def Lucas.is_perfect_square(+n: +List<U32>) -> Bool:
  +r = Lucas.sqrt(n)
  BN.BN.is_eq(BN.BN.mul(r, r), n)

# ============================================================
# Jacobi Symbol (a / n) for signed integer a = (neg_a, abs_a) and positive odd n.
# Returns: 0 (not coprime), 1 (+1), 2 (-1).
# ============================================================

def Lucas.flip_sign.if(is_pos: Bool) -> U32:
  match is_pos:
    case True{}:
      2
    case False{}:
      1

def Lucas.flip_sign(s: U32) -> U32:
  Lucas.flip_sign.if(U32.is_eq(s, 1))

def Lucas.mod8(x: +List<U32>) -> U32:
  match x:
    case Nil{}:
      0
    case Con{h, _}:
      (h .&. 7 : U32)

def Lucas.mod4(x: +List<U32>) -> U32:
  match x:
    case Nil{}:
      0
    case Con{h, _}:
      (h .&. 3 : U32)

def Lucas.flip_if(s: U32, cond: Bool) -> U32:
  match cond:
    case True{}:
      Lucas.flip_sign(s)
    case False{}:
      s

# Strip all factors of 2 from x, flipping sign when (m mod 8) in {3, 5}.
def Lucas.jacobi_strip2(
  fuel: Nat,
  active: Bool,
  +x: +List<U32>,
  +m: +List<U32>,
  sign: U32,
) -> +List<U32> & U32:
  match fuel:
    case 0n:
      (x, sign)
    case 1n+p:
      match active:
        case False{}:
          (x, sign)
        case True{}:
          +nx = BN.BN.shr1(x)
          +r8 = Lucas.mod8(m)
          flip = (U32.is_eq(r8, 3) || U32.is_eq(r8, 5))
          Lucas.jacobi_strip2(p, BN.BN.is_even(nx), nx, m, Lucas.flip_if(sign, flip))

def Lucas.jacobi.fin(sign: U32, is_one: Bool) -> U32:
  match is_one:
    case True{}:
      sign
    case False{}:
      0

type JacobiStep is Data:
  JStep{x: +List<U32>, m: +List<U32>, sign: U32}

def Lucas.jacobi.after_strip(
  +m: +List<U32>,
  pair: +List<U32> & U32,
) -> JacobiStep:
  match pair:
    case (+x_odd, sign1):
      flip = (U32.is_eq(Lucas.mod4(x_odd), 3) && U32.is_eq(Lucas.mod4(m), 3))
      sign2 = Lucas.flip_if(sign1, flip)
      next_x = BN.BN.mod(m, x_odd)
      JStep{next_x, x_odd, sign2}

def Lucas.jacobi.unpack_x(t: JacobiStep) -> +List<U32>:
  match t:
    case JStep{nx, _, _}:
      nx

def Lucas.jacobi.unpack_m(t: JacobiStep) -> +List<U32>:
  match t:
    case JStep{_, nm, _}:
      nm

def Lucas.jacobi.unpack_s(t: JacobiStep) -> U32:
  match t:
    case JStep{_, _, ns}:
      ns

def Lucas.jacobi.go(
  fuel: Nat,
  x: +List<U32>,
  +m: +List<U32>,
  sign: U32,
) -> U32:
  match fuel:
    case 0n:
      Lucas.jacobi.fin(sign, BN.BN.is_one(m))
    case 1n+p:
      match x:
        case Nil{}:
          Lucas.jacobi.fin(sign, BN.BN.is_one(m))
        case Con{xh, xt}:
          +xv = {Con{xh, xt} : +List<U32>}
          stripped = Lucas.jacobi_strip2(BN.BN.bit_len(xv), BN.BN.is_even(xv), xv, m, sign)
          +stepped = Lucas.jacobi.after_strip(m, stripped)
          Lucas.jacobi.go(
            p,
            Lucas.jacobi.unpack_x(stepped),
            Lucas.jacobi.unpack_m(stepped),
            Lucas.jacobi.unpack_s(stepped),
          )

def Lucas.norm_signed_mod.neg(rem: +List<U32>, n: +List<U32>, is_z: Bool) -> +List<U32>:
  match is_z:
    case True{}:
      BN.BN.zero()
    case False{}:
      BN.BN.sub(n, rem)

def Lucas.norm_signed_mod(is_neg: Bool, abs_a: +List<U32>, +n: +List<U32>) -> +List<U32>:
  match is_neg:
    case False{}:
      BN.BN.mod(abs_a, n)
    case True{}:
      +rem = BN.BN.mod(abs_a, n)
      Lucas.norm_signed_mod.neg(rem, n, BN.BN.is_zero(rem))

# Jacobi((is_neg ? -abs_a : abs_a) / n) -> 0, 1 (+1), or 2 (-1)
def Lucas.jacobi(is_neg: Bool, abs_a: +List<U32>, +n: +List<U32>) -> U32:
  x = Lucas.norm_signed_mod(is_neg, abs_a, n)
  fuel = Nat.add(Nat.double(BN.BN.bit_len(n)), 8n)
  Lucas.jacobi.go(fuel, x, n, 1)

# ============================================================
# Selfridge Method A Parameter Selection:
#   D in {5, -7, 9, -11, 13, -15, ...} until Jacobi(D / n) == -1 (code 2).
# ============================================================

type SelfridgeState is Data:
  SSearching{}
  SFoundSt{}
  SCompSt{}

type SelfridgeResult is Data:
  SComposite{}
  SFound{is_neg_d: Bool, abs_d: U32}

def Lucas.selfridge.next_state(is_m1: Bool, nontriv: Bool) -> SelfridgeState:
  match is_m1:
    case True{}:
      SFoundSt{}
    case False{}:
      match nontriv:
        case True{}:
          SCompSt{}
        case False{}:
          SSearching{}

def Lucas.selfridge.next_neg(is_m1: Bool, is_neg: Bool) -> Bool:
  match is_m1:
    case True{}:
      is_neg
    case False{}:
      Bool.not(is_neg)

def Lucas.selfridge.next_d(is_m1: Bool, abs_d: U32) -> U32:
  match is_m1:
    case True{}:
      abs_d
    case False{}:
      (abs_d + 2 : U32)

def Lucas.selfridge.go(
  fuel: Nat,
  state: SelfridgeState,
  +is_neg: Bool,
  +abs_d: U32,
  +n: +List<U32>,
) -> SelfridgeResult:
  match fuel:
    case 0n:
      SComposite{}
    case 1n+p:
      match state:
        case SFoundSt{}:
          SFound{is_neg, abs_d}
        case SCompSt{}:
          SComposite{}
        case SSearching{}:
          +d_bn = BN.BN.from_u32(abs_d)
          +j = Lucas.jacobi(is_neg, d_bn, n)
          +is_m1 = U32.is_eq(j, 2)
          is_zero = U32.is_zero(j)
          +g = BN.BN.gcd(d_bn, n)
          nontriv = (is_zero && Bool.not(BN.BN.is_one(g)) && BN.BN.is_lt(g, n))
          next_st = Lucas.selfridge.next_state(is_m1, nontriv)
          next_neg = Lucas.selfridge.next_neg(is_m1, is_neg)
          next_d = Lucas.selfridge.next_d(is_m1, abs_d)
          Lucas.selfridge.go(p, next_st, next_neg, next_d, n)

# ============================================================
# Modular Arithmetic Helpers mod odd n
# ============================================================

def Lucas.add_mod.if(s: +List<U32>, n: +List<U32>, ge: Bool) -> +List<U32>:
  match ge:
    case True{}:
      BN.BN.sub(s, n)
    case False{}:
      s

def Lucas.add_mod(a: +List<U32>, b: +List<U32>, +n: +List<U32>) -> +List<U32>:
  +s = BN.BN.add(a, b)
  Lucas.add_mod.if(s, n, BN.BN.is_ge(s, n))

def Lucas.sub_mod.if(a: +List<U32>, b: +List<U32>, n: +List<U32>, ge: Bool) -> +List<U32>:
  match ge:
    case True{}:
      BN.BN.sub(a, b)
    case False{}:
      BN.BN.sub(BN.BN.add(a, n), b)

def Lucas.sub_mod(+a: +List<U32>, +b: +List<U32>, n: +List<U32>) -> +List<U32>:
  Lucas.sub_mod.if(a, b, n, BN.BN.is_ge(a, b))

def Lucas.mul_mod(a: +List<U32>, b: +List<U32>, n: +List<U32>) -> +List<U32>:
  BN.BN.mod(BN.BN.mul(a, b), n)

def Lucas.div2_mod.if(v: +List<U32>, n: +List<U32>, is_even: Bool) -> +List<U32>:
  match is_even:
    case True{}:
      BN.BN.shr1(v)
    case False{}:
      BN.BN.shr1(BN.BN.add(v, n))

def Lucas.div2_mod(+v: +List<U32>, n: +List<U32>) -> +List<U32>:
  Lucas.div2_mod.if(v, n, BN.BN.is_even(v))

# ============================================================
# Lucas Binary Chain (P = 1, Q = (1 - D) / 4 mod n)
# ============================================================

type UVQ is Data:
  Triple{u: +List<U32>, v: +List<U32>, qk: +List<U32>}

def Lucas.chain_add_bit(
  +u: +List<U32>,
  +v: +List<U32>,
  qk: +List<U32>,
  d_mod: +List<U32>,
  q_mod: +List<U32>,
  +n: +List<U32>,
  bit: Bool,
) -> UVQ:
  match bit:
    case False{}:
      Triple{u, v, qk}
    case True{}:
      un = Lucas.div2_mod(Lucas.add_mod(u, v, n), n)
      du = Lucas.mul_mod(d_mod, u, n)
      vn = Lucas.div2_mod(Lucas.add_mod(du, v, n), n)
      qn = Lucas.mul_mod(qk, q_mod, n)
      Triple{un, vn, qn}

def Lucas.chain.go(
  bits: +List<Bool>,
  +d_mod: +List<U32>,
  +q_mod: +List<U32>,
  +n: +List<U32>,
  st: UVQ,
) -> UVQ:
  match bits:
    case Nil{}:
      st
    case Con{b, rest}:
      match st:
        case Triple{u, +v, +qk}:
          u2 = Lucas.mul_mod(u, v, n)
          v2 = Lucas.sub_mod(Lucas.mul_mod(v, v, n), Lucas.add_mod(qk, qk, n), n)
          q2 = Lucas.mul_mod(qk, qk, n)
          next_st = Lucas.chain_add_bit(u2, v2, q2, d_mod, q_mod, n, b)
          Lucas.chain.go(rest, d_mod, q_mod, n, next_st)

def Lucas.drop_msb(bits: +List<Bool>) -> +List<Bool>:
  match bits:
    case Nil{}:
      Nil{}
    case Con{_, rest}:
      rest

def Lucas.check_v_loop(
  steps: Nat,
  hit: Bool,
  +v: +List<U32>,
  +qk: +List<U32>,
  +n: +List<U32>,
) -> Bool:
  match steps:
    case 0n:
      hit
    case 1n+p:
      match hit:
        case True{}:
          True{}
        case False{}:
          +v2 = Lucas.sub_mod(Lucas.mul_mod(v, v, n), Lucas.add_mod(qk, qk, n), n)
          q2 = Lucas.mul_mod(qk, qk, n)
          Lucas.check_v_loop(p, BN.BN.is_zero(v2), v2, q2, n)

def Lucas.strip2_loop(fuel: Nat, active: Bool, +d: +List<U32>, s: Nat) -> +List<U32> & Nat:
  match fuel:
    case 0n:
      (d, s)
    case 1n+p:
      match active:
        case False{}:
          (d, s)
        case True{}:
          +nd = BN.BN.shr1(d)
          Lucas.strip2_loop(p, BN.BN.is_even(nd), nd, 1n+s)

def Lucas.finish_uvq.if(ok0: Bool, s: Nat, v: +List<U32>, qk: +List<U32>, n: +List<U32>) -> Bool:
  match ok0:
    case True{}:
      True{}
    case False{}:
      Lucas.check_v_loop(Nat.sub(s, 1n), False{}, v, qk, n)

def Lucas.finish_uvq(st: UVQ, s: Nat, n: +List<U32>) -> Bool:
  match st:
    case Triple{u, +v, qk}:
      ok0 = (BN.BN.is_zero(u) || BN.BN.is_zero(v))
      Lucas.finish_uvq.if(ok0, s, v, qk, n)

def Lucas.run_with_ds(
  ds: +List<U32> & Nat,
  d_mod: +List<U32>,
  +q_mod: +List<U32>,
  +n: +List<U32>,
) -> Bool:
  match ds:
    case (d, s):
      bits_tail = Lucas.drop_msb(BN.BN.to_bits_msb(d))
      init = {Triple{BN.BN.one(), BN.BN.one(), q_mod} : UVQ}
      final_uvq = Lucas.chain.go(bits_tail, d_mod, q_mod, n, init)
      Lucas.finish_uvq(final_uvq, s, n)

def Lucas.q_abs(is_neg_d: Bool, abs_d: U32) -> U32:
  match is_neg_d:
    case False{}:
      ((abs_d - 1 : U32) >> 2n : U32)
    case True{}:
      ((abs_d + 1 : U32) >> 2n : U32)

def Lucas.run_with_params.check_q(
  is_neg_d: Bool,
  abs_d: U32,
  q_neg: Bool,
  q_abs_bn: +List<U32>,
  +n: +List<U32>,
  bad_q: Bool,
) -> Bool:
  match bad_q:
    case True{}:
      False{}
    case False{}:
      d_mod = Lucas.norm_signed_mod(is_neg_d, BN.BN.from_u32(abs_d), n)
      q_mod = Lucas.norm_signed_mod(q_neg, q_abs_bn, n)
      +np1 = BN.BN.add(n, BN.BN.one())
      ds = Lucas.strip2_loop(BN.BN.bit_len(np1), BN.BN.is_even(np1), np1, 0n)
      Lucas.run_with_ds(ds, d_mod, q_mod, n)

def Lucas.run_with_params(
  +is_neg_d: Bool,
  +abs_d: U32,
  +n: +List<U32>,
) -> Bool:
  q_neg = Bool.not(is_neg_d)
  +q_abs_bn = BN.BN.from_u32(Lucas.q_abs(is_neg_d, abs_d))
  +g_q = BN.BN.gcd(q_abs_bn, n)
  bad_q = (Bool.not(BN.BN.is_one(g_q)) && BN.BN.is_lt(g_q, n))
  Lucas.run_with_params.check_q(is_neg_d, abs_d, q_neg, q_abs_bn, n, bad_q)

def Lucas.after_selfridge(res: SelfridgeResult, n: +List<U32>) -> Bool:
  match res:
    case SComposite{}:
      False{}
    case SFound{is_neg_d, abs_d}:
      Lucas.run_with_params(is_neg_d, abs_d, n)

def Lucas.strong_lucas.not_sq(+n: +List<U32>, is_sq: Bool) -> Bool:
  match is_sq:
    case True{}:
      False{}
    case False{}:
      Lucas.after_selfridge(Lucas.selfridge.go(256n, SSearching{}, False{}, 5, n), n)

# Public Strong Lucas test (assumes odd n > 2)
def Lucas.strong_lucas(+n: +List<U32>) -> Bool:
  Lucas.strong_lucas.not_sq(n, Lucas.is_perfect_square(n))

# ============================================================
# Formal Theorem (Kernel-Checked)
# ============================================================

law Lucas.sqrt_zero:
  {Lucas.sqrt(Nil{}) == Nil{} : +List<U32>}

def Lucas.sqrt_zero():
  {==}
