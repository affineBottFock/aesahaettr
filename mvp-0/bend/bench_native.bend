import Base
import ./bignat.bend as BN

# Native parallel benchmark harness for Bend 2 BigNat & modular exponentiation
# Compile: bend bend/bench_native.bend -o bend/.build/bench_native

def make_p64() -> +List<U32>:
  # 18446744073709551557 = 2^64 - 59 (largest 64-bit prime)
  # Base 2^16 limbs (little-endian): [65477, 65535, 65535, 65535]
  Con{65477, Con{65535, Con{65535, Con{65535, Nil{}}}}}

def fermat_check(base: U32) -> U32:
  +p = make_p64()
  pm1 = BN.BN.sub(p, BN.BN.one())
  res = BN.BN.mod_pow(BN.BN.from_u32(base), pm1, p)
  BN.BN.to_u32(res)

def par_fermat(+depth: Nat, +base: U32) -> U32:
  match depth:
    case 0n:
      fermat_check(base)
    case 1n+d:
      a b = par_fermat(d, base) par_fermat(d, (base + 1 : U32))
      (a + b : U32)

def main() -> IO(Unit):
  # 2^6 = 64 parallel 64-bit modular exponentiations (2^(p-1) mod p)
  total = par_fermat(6n, 2)
  IO.print("64x parallel 64-bit Fermat checks sum = " ++ U32.show(total) ++ " (expected 64)\n")
