import Base
import ./bignat.bend as BN
import ./lucas.bend as Lucas

# Full Baillie-PSW + Deterministic 12-Base Miller-Rabin Primality Test on BigNat in pure Bend 2.
# Exact parity with `isPrime` in `core/time/primes.ts`:
#   1. Trial division + 12-base Miller-Rabin ({2,3,5,7,11,13,17,19,23,29,31,37}):
#      proven 0% error for all n < 3,317,044,064,679,887,385,961,981 (~2^81, Sorenson & Webster 2017).
#   2. For n >= 3,317,044,064,679,887,385,961,981: Strong Lucas Probable-Prime Test
#      (Selfridge Method A) -> full Baillie-PSW with zero known counterexamples at any scale.

def Primes.witnesses() -> +List<U32>:
  [2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37]

# Strip factors of 2 from x -> (odd_d, s) such that x = odd_d * 2^s.
# Single non-mutual loop structurally decreasing on `fuel`.
def Primes.strip2.loop(fuel: Nat, active: Bool, +d: +List<U32>, s: Nat) -> +List<U32> & Nat:
  match fuel:
    case 0n:
      (d, s)
    case 1n+p:
      match active:
        case False{}:
          (d, s)
        case True{}:
          +nd = BN.BN.shr1(d)
          Primes.strip2.loop(p, BN.BN.is_even(nd), nd, 1n+s)

def Primes.strip2(+x: +List<U32>) -> +List<U32> & Nat:
  Primes.strip2.loop(BN.BN.bit_len(x), BN.BN.is_even(x), x, 0n)

# Trial division against small witness primes:
#   Returns 0 = composite, 1 = definitely prime (n equals a witness), 2 = pass to MR.
def Primes.trial_one.div(rem_zero: Bool) -> U32:
  match rem_zero:
    case True{}:
      0
    case False{}:
      2

def Primes.trial_one.eq(+n: +List<U32>, +w: +List<U32>, is_eq: Bool) -> U32:
  match is_eq:
    case True{}:
      1
    case False{}:
      Primes.trial_one.div(BN.BN.is_zero(BN.BN.mod(n, w)))

def Primes.trial.go(ws: +List<U32>, undecided: Bool, status: U32, +n: +List<U32>) -> U32:
  match ws:
    case Nil{}:
      status
    case Con{w, rest}:
      match undecided:
        case False{}:
          status
        case True{}:
          +wb = BN.BN.from_u32(w)
          +st = Primes.trial_one.eq(n, wb, BN.BN.is_eq(n, wb))
          Primes.trial.go(rest, U32.is_eq(st, 2), st, n)

def Primes.trial(n: +List<U32>) -> U32:
  Primes.trial.go(Primes.witnesses(), True{}, 2, n)

# Square loop for Miller-Rabin: check if x^(2^r) ≡ n - 1 (mod n) for some 1 <= r < s.
def Primes.mr_square(
  steps: Nat,
  found: Bool,
  +x: +List<U32>,
  +n: +List<U32>,
  +nm1: +List<U32>,
) -> Bool:
  match steps:
    case 0n:
      found
    case 1n+p:
      match found:
        case True{}:
          True{}
        case False{}:
          +x2 = BN.BN.mod(BN.BN.mul(x, x), n)
          Primes.mr_square(p, BN.BN.is_eq(x2, nm1), x2, n, nm1)

def Primes.mr_witness.after_pow(
  x: +List<U32>,
  n: +List<U32>,
  nm1: +List<U32>,
  s: Nat,
  trivial: Bool,
) -> Bool:
  match trivial:
    case True{}:
      True{}
    case False{}:
      Primes.mr_square(Nat.sub(s, 1n), False{}, x, n, nm1)

def Primes.mr_witness.run(
  a_bn: +List<U32>,
  +n: +List<U32>,
  +nm1: +List<U32>,
  d: +List<U32>,
  s: Nat,
  skip: Bool,
) -> Bool:
  match skip:
    case True{}:
      True{}
    case False{}:
      +x = BN.BN.mod_pow(a_bn, d, n)
      trivial = (BN.BN.is_one(x) || BN.BN.is_eq(x, nm1))
      Primes.mr_witness.after_pow(x, n, nm1, s, trivial)

def Primes.mr_witness(
  a: U32,
  +n: +List<U32>,
  +nm1: +List<U32>,
  d: +List<U32>,
  s: Nat,
) -> Bool:
  +a_bn = BN.BN.from_u32(a)
  Primes.mr_witness.run(a_bn, n, nm1, d, s, BN.BN.is_ge(a_bn, n))

def Primes.mr_all(
  ws: +List<U32>,
  alive: Bool,
  +n: +List<U32>,
  +nm1: +List<U32>,
  +d: +List<U32>,
  +s: Nat,
) -> Bool:
  match ws:
    case Nil{}:
      alive
    case Con{w, rest}:
      match alive:
        case False{}:
          False{}
        case True{}:
          ok = Primes.mr_witness(w, n, nm1, d, s)
          Primes.mr_all(rest, ok, n, nm1, d, s)

# Sorenson & Webster (2017) deterministic threshold: 3,317,044,064,679,887,385,961,981
# Base-2^16 limbs (little-endian): [42493, 9232, 50610, 20909, 48745, 2]
def Primes.mr_det_bound() -> +List<U32>:
  [42493, 9232, 50610, 20909, 48745, 2]

def Primes.is_prime.after_mr_check_lucas(n: +List<U32>, needs_lucas: Bool) -> Bool:
  match needs_lucas:
    case False{}:
      True{}
    case True{}:
      Lucas.Lucas.strong_lucas(n)

def Primes.is_prime.after_mr(+n: +List<U32>, mr_ok: Bool) -> Bool:
  match mr_ok:
    case False{}:
      False{}
    case True{}:
      Primes.is_prime.after_mr_check_lucas(n, BN.BN.is_ge(n, Primes.mr_det_bound()))

def Primes.is_prime.mr(
  +n: +List<U32>,
  +nm1: +List<U32>,
  ds: +List<U32> & Nat,
) -> Bool:
  match ds:
    case (d, s):
      mr_ok = Primes.mr_all(Primes.witnesses(), True{}, n, nm1, d, s)
      Primes.is_prime.after_mr(n, mr_ok)

def Primes.is_prime.after_trial_eq2(+n: +List<U32>, is_2: Bool) -> Bool:
  match is_2:
    case False{}:
      False{}
    case True{}:
      +nm1 = BN.BN.sub(n, BN.BN.one())
      Primes.is_prime.mr(n, nm1, Primes.strip2(nm1))

def Primes.is_prime.after_trial_eq1(+n: +List<U32>, st: U32, is_1: Bool) -> Bool:
  match is_1:
    case True{}:
      True{}
    case False{}:
      Primes.is_prime.after_trial_eq2(n, U32.is_eq(st, 2))

def Primes.is_prime.after_trial(+n: +List<U32>, +st: U32) -> Bool:
  Primes.is_prime.after_trial_eq1(n, st, U32.is_eq(st, 1))

def Primes.is_prime.ge2(+n: +List<U32>, ge2: Bool) -> Bool:
  match ge2:
    case False{}:
      False{}
    case True{}:
      Primes.is_prime.after_trial(n, Primes.trial(n))

def Primes.is_prime(+n: +List<U32>) -> Bool:
  Primes.is_prime.ge2(n, BN.BN.is_ge(n, BN.BN.from_u32(2)))

# ============================================================
# Formal Theorems (Kernel-Checked)
# ============================================================

law Primes.zero_not_prime:
  {Primes.is_prime(Nil{}) == False{} : Bool}

def Primes.zero_not_prime():
  {==}

law Primes.one_not_prime:
  {Primes.is_prime(Con{1, Nil{}}) == False{} : Bool}

def Primes.one_not_prime():
  {==}

law Primes.two_is_prime:
  {Primes.is_prime(Con{2, Nil{}}) == True{} : Bool}

def Primes.two_is_prime():
  {==}
