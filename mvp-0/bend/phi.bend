import Base
import ./bignat.bend as BN

# Half-dimension binding Φ v2 (`bitrev-dyadic`) in pure Bend 2.
# Matches core/time/phi.ts byte-for-byte with zero floats.

# ============================================================
# Protocol-pinned Bombieri-Vinogradov default cell width:
#   defaultCellBits(p) = clamp(bitLength(p) >> 2, 4, 12)
# ============================================================

def Phi.clamp_nat(+x: Nat, +lo: Nat, +hi: Nat) -> Nat:
  Nat.min(Nat.max(x, lo), hi)

def Phi.default_cell_bits(p: +List<U32>) -> Nat:
  raw = Nat.div(BN.BN.bit_len(p), 4n)
  Phi.clamp_nat(raw, 4n, 12n)

# ============================================================
# Exact 2-adic bit-reversal Φ_L(p) = rev_L((p - 1) >> 1)
#   - p = 2 (Genesis tick) -> 0
#   - odd prime p >= 3     -> reverseLowBits((p - 1) >> 1, L)
# ============================================================

def Phi.rev_low_bits.go(bits: Nat, +v: +List<U32>, acc: +List<U32>) -> +List<U32>:
  match bits:
    case 0n:
      acc
    case 1n+p:
      low_bit = BN.BN.is_odd(v)
      Phi.rev_low_bits.go(p, BN.BN.shr1(v), BN.BN.shl1_bit(acc, low_bit))

def Phi.reverse_low_bits(val: +List<U32>, bits: Nat) -> +List<U32>:
  Phi.rev_low_bits.go(bits, val, BN.BN.zero())

def Phi.bitrev_cell_index.if(+p: +List<U32>, cell_bits: Nat, is_genesis: Bool) -> +List<U32>:
  match is_genesis:
    case True{}:
      BN.BN.zero()
    case False{}:
      m = BN.BN.shr1(BN.BN.sub(p, BN.BN.one()))
      Phi.reverse_low_bits(m, cell_bits)

def Phi.bitrev_cell_index(+p: +List<U32>, cell_bits: Nat) -> +List<U32>:
  Phi.bitrev_cell_index.if(p, cell_bits, BN.BN.is_two(p))

# Extract exact L-bit MSB-first prefix of a cell index (zero-padded to L bits)
def Phi.index_to_bits_lsb(bits: Nat, +val: +List<U32>) -> +List<Bool>:
  match bits:
    case 0n:
      Nil{}
    case 1n+p:
      Con{BN.BN.is_odd(val), Phi.index_to_bits_lsb(p, BN.BN.shr1(val))}

def Phi.index_to_bits_msb(bits: Nat, val: +List<U32>) -> +List<Bool>:
  BN.BN.rev_bits(Phi.index_to_bits_lsb(bits, val))

# ============================================================
# Advisory BV Regime Check: Q^2 * 2^{2*(L+1)} <= p
# ============================================================

def Phi.is_within_bv_regime(p: +List<U32>, cell_bits: Nat, timeline_modulus: +List<U32>) -> Bool:
  +q = BN.BN.shln(1n+cell_bits, timeline_modulus)
  q2 = BN.BN.mul(q, q)
  BN.BN.is_le(q2, p)

# ============================================================
# Formal Theorems (Kernel-Checked)
# ============================================================

# Theorem 1: Reversing 0 bits of any value yields 0.
law Phi.reverse_zero_bits:
  for val: +List<U32>
  {Phi.reverse_low_bits(val, 0n) == Nil{} : +List<U32>}

def Phi.reverse_zero_bits(val):
  {==}

# Theorem 2: Genesis tick p = 2 maps to cell index 0 for every cell width L.
law Phi.genesis_is_zero:
  for cell_bits: Nat
  {Phi.bitrev_cell_index(Con{2, Nil{}}, cell_bits) == Nil{} : +List<U32>}

def Phi.genesis_is_zero(cell_bits):
  {==}

# Theorem 3: Exact bit-reversal on any fixed-width bit list is involutive.
law Phi.bitrev_list_involutive:
  for bits: +List<Bool>
  {BN.BN.rev_bits(BN.BN.rev_bits(bits)) == bits : +List<Bool>}

def Phi.bitrev_list_involutive(bits):
  BN.BN.rev_bits_involutive(bits)
