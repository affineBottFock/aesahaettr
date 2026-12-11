import Base

# Arbitrary-precision unsigned integer (BigNat) in little-endian base 2^16.
# Canonical representation: no trailing zero limbs (zero is Nil{}).
# Every limb x satisfies 0 <= x < 65536, so x * y + carry < 2^32 (overflow-free in U32!).

# ============================================================
# Normalization & Basic Constructors
# ============================================================

def BN.zero() -> +List<U32>:
  Nil{}

def BN.one() -> +List<U32>:
  Con{1, Nil{}}

def BN.cons_nz.zero(limb: U32, is_z: Bool) -> +List<U32>:
  match is_z:
    case True{}:
      Nil{}
    case False{}:
      Con{limb, Nil{}}

def BN.cons_nz(+limb: U32, rest: +List<U32>) -> +List<U32>:
  match rest:
    case Nil{}:
      BN.cons_nz.zero(limb, U32.is_zero(limb))
    case Con{h, t}:
      Con{limb, Con{h, t}}

def BN.norm(xs: +List<U32>) -> +List<U32>:
  match xs:
    case Nil{}:
      Nil{}
    case Con{h, t}:
      BN.cons_nz(h, BN.norm(t))

def BN.from_u32(+n: U32) -> +List<U32>:
  lo = (n .&. 65535 : U32)
  hi = (n >> 16n : U32)
  BN.cons_nz(lo, BN.cons_nz(hi, Nil{}))

def BN.to_u32(xs: +List<U32>) -> U32:
  match xs:
    case Nil{}:
      0
    case Con{lo, rest}:
      match rest:
        case Nil{}:
          lo
        case Con{hi, _}:
          ((hi << 16n : U32) .|. lo : U32)

def BN.is_zero(xs: +List<U32>) -> Bool:
  match xs:
    case Nil{}:
      True{}
    case Con{_, _}:
      False{}

def BN.is_even(xs: +List<U32>) -> Bool:
  match xs:
    case Nil{}:
      True{}
    case Con{h, _}:
      U32.is_even(h)

def BN.is_odd(xs: +List<U32>) -> Bool:
  Bool.not(BN.is_even(xs))

def BN.is_one(xs: +List<U32>) -> Bool:
  match xs:
    case Nil{}:
      False{}
    case Con{h, t}:
      match t:
        case Nil{}:
          U32.is_eq(h, 1)
        case Con{_, _}:
          False{}

def BN.is_two(xs: +List<U32>) -> Bool:
  match xs:
    case Nil{}:
      False{}
    case Con{h, t}:
      match t:
        case Nil{}:
          U32.is_eq(h, 2)
        case Con{_, _}:
          False{}

# ============================================================
# Comparison & Equality (canonical BigNat)
# ============================================================

def BN.cmp_pick(c: Cmp, acc: Cmp) -> Cmp:
  match c:
    case EQ{}:
      acc
    case LT{}:
      LT{}
    case GT{}:
      GT{}

def BN.cmp_rev(a: +List<U32>, b: +List<U32>, acc: Cmp) -> Cmp:
  match a b:
    case Nil{} Nil{}:
      acc
    case Nil{} Con{_, _}:
      LT{}
    case Con{_, _} Nil{}:
      GT{}
    case Con{ah, at} Con{bh, bt}:
      BN.cmp_rev(at, bt, BN.cmp_pick(U32.cmp(ah, bh), acc))

def BN.cmp(a: +List<U32>, b: +List<U32>) -> Cmp:
  BN.cmp_rev(a, b, EQ{})

def BN.cmp_is_eq(c: Cmp) -> Bool:
  match c:
    case EQ{}:
      True{}
    case LT{}:
      False{}
    case GT{}:
      False{}

def BN.cmp_is_lt(c: Cmp) -> Bool:
  match c:
    case LT{}:
      True{}
    case EQ{}:
      False{}
    case GT{}:
      False{}

def BN.cmp_is_le(c: Cmp) -> Bool:
  match c:
    case GT{}:
      False{}
    case LT{}:
      True{}
    case EQ{}:
      True{}

def BN.cmp_is_ge(c: Cmp) -> Bool:
  match c:
    case LT{}:
      False{}
    case EQ{}:
      True{}
    case GT{}:
      True{}

def BN.is_eq(a: +List<U32>, b: +List<U32>) -> Bool:
  BN.cmp_is_eq(BN.cmp(a, b))

def BN.is_lt(a: +List<U32>, b: +List<U32>) -> Bool:
  BN.cmp_is_lt(BN.cmp(a, b))

def BN.is_le(a: +List<U32>, b: +List<U32>) -> Bool:
  BN.cmp_is_le(BN.cmp(a, b))

def BN.is_ge(a: +List<U32>, b: +List<U32>) -> Bool:
  BN.cmp_is_ge(BN.cmp(a, b))

# ============================================================
# Addition & Truncating Subtraction
# ============================================================

def BN.add_carry(a: +List<U32>, b: +List<U32>, +c: U32) -> +List<U32>:
  match a b:
    case Nil{} Nil{}:
      BN.cons_nz(c, Nil{})
    case Nil{} Con{bh, bt}:
      +s = (bh + c : U32)
      Con{(s .&. 65535 : U32), BN.add_carry(Nil{}, bt, (s >> 16n : U32))}
    case Con{ah, at} Nil{}:
      +s = (ah + c : U32)
      Con{(s .&. 65535 : U32), BN.add_carry(at, Nil{}, (s >> 16n : U32))}
    case Con{ah, at} Con{bh, bt}:
      +s = ((ah + bh : U32) + c : U32)
      Con{(s .&. 65535 : U32), BN.add_carry(at, bt, (s >> 16n : U32))}

def BN.add(a: +List<U32>, b: +List<U32>) -> +List<U32>:
  BN.add_carry(a, b, 0)

def BN.sub_limb_val(+ah: U32, +need: U32, under: Bool) -> U32:
  match under:
    case True{}:
      ((65536 + ah : U32) - need : U32)
    case False{}:
      (ah - need : U32)

def BN.sub_limb_borrow(under: Bool) -> U32:
  match under:
    case True{}:
      1
    case False{}:
      0

def BN.sub_borrow(a: +List<U32>, b: +List<U32>, borrow: U32) -> +List<U32>:
  match a b:
    case Nil{} _:
      Nil{}
    case Con{+ah, at} Nil{}:
      +need = borrow
      +under = U32.is_lt(ah, need)
      limb = BN.sub_limb_val(ah, need, under)
      next_b = BN.sub_limb_borrow(under)
      BN.cons_nz(limb, BN.sub_borrow(at, Nil{}, next_b))
    case Con{+ah, at} Con{bh, bt}:
      +need = (bh + borrow : U32)
      +under = U32.is_lt(ah, need)
      limb = BN.sub_limb_val(ah, need, under)
      next_b = BN.sub_limb_borrow(under)
      BN.cons_nz(limb, BN.sub_borrow(at, bt, next_b))

def BN.sub(a: +List<U32>, b: +List<U32>) -> +List<U32>:
  BN.sub_borrow(a, b, 0)

# ============================================================
# Multiplication (schoolbook in base 2^16 — exact in U32)
# ============================================================

def BN.mul_limb(a: +List<U32>, +k: U32, +carry: U32) -> +List<U32>:
  match a:
    case Nil{}:
      BN.cons_nz(carry, Nil{})
    case Con{ah, at}:
      +prod = ((ah * k : U32) + carry : U32)
      lo = (prod .&. 65535 : U32)
      hi = (prod >> 16n : U32)
      BN.cons_nz(lo, BN.mul_limb(at, k, hi))

def BN.mul(a: +List<U32>, +b: +List<U32>) -> +List<U32>:
  match a:
    case Nil{}:
      Nil{}
    case Con{ah, at}:
      part = BN.mul_limb(b, ah, 0)
      rest = BN.mul(at, b)
      BN.add(part, BN.cons_nz(0, rest))

# ============================================================
# Bit Operations: shl1, shr1, bit_len, to_bits_msb, from_bits_msb
# ============================================================

def BN.shl1_carry(a: +List<U32>, carry: U32) -> +List<U32>:
  match a:
    case Nil{}:
      BN.cons_nz(carry, Nil{})
    case Con{ah, at}:
      +v = ((ah << 1n : U32) .|. carry : U32)
      Con{(v .&. 65535 : U32), BN.shl1_carry(at, (v >> 16n : U32))}

def BN.shl1(a: +List<U32>) -> +List<U32>:
  BN.shl1_carry(a, 0)

def BN.shl1_bit(a: +List<U32>, bit: Bool) -> +List<U32>:
  match bit:
    case False{}:
      BN.shl1_carry(a, 0)
    case True{}:
      BN.shl1_carry(a, 1)

def BN.shr1.fin(+ah: U32, pair: +List<U32> & U32) -> +List<U32> & U32:
  match pair:
    case (rest, hi_bit):
      limb = ((ah >> 1n : U32) .|. (hi_bit << 15n : U32) : U32)
      (BN.cons_nz(limb, rest), (ah .&. 1 : U32))

def BN.shr1.go(a: +List<U32>) -> +List<U32> & U32:
  match a:
    case Nil{}:
      (Nil{}, 0)
    case Con{ah, at}:
      BN.shr1.fin(ah, BN.shr1.go(at))

def BN.fst_bn(pair: +List<U32> & U32) -> +List<U32>:
  match pair:
    case (res, _):
      res

def BN.shr1(a: +List<U32>) -> +List<U32>:
  BN.fst_bn(BN.shr1.go(a))

def BN.shrn(n: Nat, a: +List<U32>) -> +List<U32>:
  match n:
    case 0n:
      a
    case 1n+p:
      BN.shrn(p, BN.shr1(a))

def BN.shln(n: Nat, a: +List<U32>) -> +List<U32>:
  match n:
    case 0n:
      a
    case 1n+p:
      BN.shln(p, BN.shl1(a))

def BN.u32_bit_len.if(x: U32, is_z: Bool) -> Nat:
  match is_z:
    case True{}:
      0n
    case False{}:
      1n+U32.log2(x)

def BN.u32_bit_len(+x: U32) -> Nat:
  BN.u32_bit_len.if(x, U32.is_zero(x))

def BN.bit_len.go(xs: +List<U32>, acc: Nat) -> Nat:
  match xs:
    case Nil{}:
      acc
    case Con{h, t}:
      match t:
        case Nil{}:
          Nat.add(acc, BN.u32_bit_len(h))
        case Con{h2, t2}:
          BN.bit_len.go(Con{h2, t2}, Nat.add(acc, 16n))

def BN.bit_len(xs: +List<U32>) -> Nat:
  BN.bit_len.go(xs, 0n)

# Extract exact LSB-first bits of a 16-bit limb (k bits, k <= 16)
def BN.limb_bits_lsb(k: Nat, +x: U32) -> +List<Bool>:
  match k:
    case 0n:
      Nil{}
    case 1n+p:
      b = U32.is_ne((x .&. 1 : U32), 0)
      Con{b, BN.limb_bits_lsb(p, (x >> 1n : U32))}

# Extract exact LSB-first bits of a BigNat (no trailing zeros; 0 -> Nil{})
def BN.to_bits_lsb(xs: +List<U32>) -> +List<Bool>:
  match xs:
    case Nil{}:
      Nil{}
    case Con{+h, t}:
      match t:
        case Nil{}:
          BN.limb_bits_lsb(BN.u32_bit_len(h), h)
        case Con{h2, t2}:
          List.append(&2, Bool, BN.limb_bits_lsb(16n, h), BN.to_bits_lsb(Con{h2, t2}))

def BN.rev_bits.go(xs: +List<Bool>, acc: +List<Bool>) -> +List<Bool>:
  match xs:
    case Nil{}:
      acc
    case Con{h, t}:
      BN.rev_bits.go(t, Con{h, acc})

def BN.rev_bits(xs: +List<Bool>) -> +List<Bool>:
  BN.rev_bits.go(xs, Nil{})

# MSB-first bits of a BigNat (0 -> Nil{})
def BN.to_bits_msb(xs: +List<U32>) -> +List<Bool>:
  BN.rev_bits(BN.to_bits_lsb(xs))

# Reconstruct a BigNat from MSB-first bits
def BN.from_bits_msb.go(bits: +List<Bool>, acc: +List<U32>) -> +List<U32>:
  match bits:
    case Nil{}:
      acc
    case Con{b, t}:
      BN.from_bits_msb.go(t, BN.shl1_bit(acc, b))

def BN.from_bits_msb(bits: +List<Bool>) -> +List<U32>:
  BN.from_bits_msb.go(bits, Nil{})

# ============================================================
# Exact Binary Long Division: divmod(a, b) -> (q, r)
# Terminates structurally on MSB-first bits of `a`!
# ============================================================

def BN.divmod.q(q: +List<U32>, ge: Bool) -> +List<U32>:
  match ge:
    case True{}:
      BN.shl1_bit(q, True{})
    case False{}:
      BN.shl1_bit(q, False{})

def BN.divmod.r(d: +List<U32>, r2: +List<U32>, ge: Bool) -> +List<U32>:
  match ge:
    case True{}:
      BN.sub(r2, d)
    case False{}:
      r2

def BN.divmod.go(
  bits: +List<Bool>,
  +d: +List<U32>,
  q: +List<U32>,
  r: +List<U32>,
) -> +List<U32> & +List<U32>:
  match bits:
    case Nil{}:
      (q, r)
    case Con{b, rest}:
      +r2 = BN.shl1_bit(r, b)
      +ge = BN.is_ge(r2, d)
      BN.divmod.go(rest, d, BN.divmod.q(q, ge), BN.divmod.r(d, r2, ge))

def BN.divmod(a: +List<U32>, +b: +List<U32>) -> +List<U32> & +List<U32>:
  match b:
    case Nil{}:
      (Nil{}, a)
    case Con{bh, bt}:
      BN.divmod.go(BN.to_bits_msb(a), Con{bh, bt}, Nil{}, Nil{})

def BN.pair_fst(p: +List<U32> & +List<U32>) -> +List<U32>:
  match p:
    case (q, _):
      q

def BN.pair_snd(p: +List<U32> & +List<U32>) -> +List<U32>:
  match p:
    case (_, r):
      r

def BN.div(a: +List<U32>, b: +List<U32>) -> +List<U32>:
  BN.pair_fst(BN.divmod(a, b))

def BN.mod(a: +List<U32>, b: +List<U32>) -> +List<U32>:
  BN.pair_snd(BN.divmod(a, b))

# ============================================================
# Modular Exponentiation: (base ^ exp) mod m
# Terminates structurally on MSB-first bits of `exp`!
# ============================================================

def BN.mod_pow.pick(
  base: +List<U32>,
  m: +List<U32>,
  sq: +List<U32>,
  bit: Bool,
) -> +List<U32>:
  match bit:
    case True{}:
      BN.mod(BN.mul(sq, base), m)
    case False{}:
      sq

def BN.mod_pow.go(
  bits: +List<Bool>,
  +base: +List<U32>,
  +m: +List<U32>,
  +acc: +List<U32>,
) -> +List<U32>:
  match bits:
    case Nil{}:
      acc
    case Con{b, rest}:
      sq = BN.mod(BN.mul(acc, acc), m)
      next_acc = BN.mod_pow.pick(base, m, sq, b)
      BN.mod_pow.go(rest, base, m, next_acc)

def BN.mod_pow.if(base: +List<U32>, exp: +List<U32>, +m: +List<U32>, one_m: Bool) -> +List<U32>:
  match one_m:
    case True{}:
      Nil{}
    case False{}:
      BN.mod_pow.go(BN.to_bits_msb(exp), BN.mod(base, m), m, BN.one())

def BN.mod_pow(base: +List<U32>, exp: +List<U32>, +m: +List<U32>) -> +List<U32>:
  BN.mod_pow.if(base, exp, m, BN.is_one(m))

# ============================================================
# Euclidean GCD (fuel-bounded for total termination)
# ============================================================

def BN.gcd.go(fuel: Nat, a: +List<U32>, +b: +List<U32>) -> +List<U32>:
  match fuel:
    case 0n:
      a
    case 1n+p:
      match b:
        case Nil{}:
          a
        case Con{bh, bt}:
          BN.gcd.go(p, Con{bh, bt}, BN.mod(a, Con{bh, bt}))

def BN.gcd(+a: +List<U32>, +b: +List<U32>) -> +List<U32>:
  # Lame's bound: Euclidean GCD takes <= 2 * (bit_len(a) + bit_len(b)) + 4 steps
  fuel = Nat.add(Nat.double(Nat.add(BN.bit_len(a), BN.bit_len(b))), 4n)
  BN.gcd.go(fuel, a, b)

# ============================================================
# Kernel-Checked Algebraic Laws!
# ============================================================

law List.append_assoc_bool:
  for xs: +List<Bool>
  for ys: +List<Bool>
  for zs: +List<Bool>
  {List.append(&2, Bool, List.append(&2, Bool, xs, ys), zs) == List.append(&2, Bool, xs, List.append(&2, Bool, ys, zs)) : +List<Bool>}

def List.append_assoc_bool(xs, ys, zs):
  match xs:
    case Nil{}:
      {==}
    case Con{h, t}:
      ih = List.append_assoc_bool(t, ys, zs)
      Equal.cong(+List<Bool>, +List<Bool>, r => Con{h, r},
        List.append(&2, Bool, List.append(&2, Bool, t, ys), zs),
        List.append(&2, Bool, t, List.append(&2, Bool, ys, zs)), ih)

law List.append_nil_right_bool:
  for xs: +List<Bool>
  {List.append(&2, Bool, xs, Nil{}) == xs : +List<Bool>}

def List.append_nil_right_bool(xs):
  match xs:
    case Nil{}:
      {==}
    case Con{h, t}:
      ih = List.append_nil_right_bool(t)
      Equal.cong(+List<Bool>, +List<Bool>, r => Con{h, r},
        List.append(&2, Bool, t, Nil{}), t, ih)

law BN.rev_bits_go_inv:
  for xs: +List<Bool>
  for acc: +List<Bool>
  {BN.rev_bits(BN.rev_bits.go(xs, acc)) == BN.rev_bits.go(acc, xs) : +List<Bool>}

def BN.rev_bits_go_inv(xs, acc):
  match xs:
    case Nil{}:
      {==}
    case Con{h, t}:
      BN.rev_bits_go_inv(t, Con{h, acc})

# Theorem: Bit-reversal on any bit vector is strictly involutive: rev(rev(xs)) == xs.
law BN.rev_bits_involutive:
  for xs: +List<Bool>
  {BN.rev_bits(BN.rev_bits(xs)) == xs : +List<Bool>}

def BN.rev_bits_involutive(xs):
  BN.rev_bits_go_inv(xs, Nil{})

# Theorem: BigNat multiplication by zero on the left is identically zero.
law BN.mul_zero_left:
  for +b: +List<U32>
  {BN.mul(Nil{}, b) == Nil{} : +List<U32>}

def BN.mul_zero_left(b):
  {==}

# Theorem: BigNat subtraction from zero is identically zero.
law BN.sub_zero_left:
  for b: +List<U32>
  {BN.sub(Nil{}, b) == Nil{} : +List<U32>}

def BN.sub_zero_left(b):
  {==}
