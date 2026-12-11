import Base
import ./bignat.bend as BN
import ./prufer.bend as Prufer
import ./verify_mint.bend as Verify

# Standalone Native Parallel Batch Verifier Benchmark Entrypoint!
# Compile to native multi-core C binary:
#   bend verify_batch_native.bend -o .build/verify_batch_native.c
#   clang -O3 -lpthread .build/verify_batch_native.c -o .build/verify_batch_native
# Or run directly via Bend's compiled C runtime!
#
# Builds a balanced fork-join tree of 2^depth real Æsahættr v4 Mint wire molecules
# (both valid prime-tick molecules AND Carmichael/wrong-groove spoofs) and verifies
# every single molecule end-to-end in parallel across all CPU cores (Full Baillie-PSW
# + Lavaurs root-pair check + Φ_L(p) groove + Prüfer polarizer).

# Real serialized v4 Mint wire molecule:
#   p = 1000019 (prime), kind = model-leaf (0), bases = [], word = .1010101010101011(0)
#   Wait: let's use exact canonical valid wire bytes:
#   p = 5: (p-1)/2 = 2 = 0b10 -> L(5) = 8 -> rev_8(2) = 0b01000000 = 64 -> cell [64/256, 65/256)
#   Word: preperiod = 8, period = 1, bits = "01000000" + "0" -> 0.01000000(0) = 64/256 (exact left edge!)
#   Wire bytes:
#     ver = 4
#     varUint(5) = 0x05
#     kind = 0 (model-leaf)
#     basesCount = 0 (u32 BE: 0,0,0,0)
#     preperiod = 8 (u32 BE: 0,0,0,8)
#     period = 1 (u32 BE: 0,0,0,1)
#     wordBits (9 bits: 01000000 0 -> 2 bytes: 0x40, 0x00)
def Native.sample_valid_p5() -> +List<U32>:
  [4, 5, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 1, 64, 0]

# Real serialized v4 nested tuned Mint wire molecule:
#   p = 1009 (varUint: 0xf1, 0x07): (1009-1)/2 = 504 = 0b111111000 -> low 8 bits = 11111000 -> rev_8 = 00011111 = 31
#   bases = [basilica = (01, 10)] -> period=2, B0=0x40, B1=0x80
#   kind = 2 (tuned-leaf), preperiod = 8, period = 1, bits = "00011111" + "0" -> 2 bytes: 0x1f, 0x00
def Native.sample_valid_tuned_p1009() -> +List<U32>:
  [4, 241, 7, 2, 0, 0, 0, 1, 0, 0, 0, 2, 64, 128, 0, 0, 0, 8, 0, 0, 0, 1, 31, 0]

# Spoofed Carmichael tick p = 561 (varUint: 0xb1, 0x04) with valid groove bits -> rejected by primality!
def Native.sample_spoof_carmichael() -> +List<U32>:
  [4, 177, 4, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 1, 64, 0]

# Spoofed Lavaurs base (01, 01) on prime p = 1009 -> rejected by Lavaurs validator!
def Native.sample_spoof_lavaurs() -> +List<U32>:
  [4, 241, 7, 2, 0, 0, 0, 1, 0, 0, 0, 2, 64, 64, 0, 0, 0, 8, 0, 0, 0, 1, 31, 0]

# Build a balanced tree of 2^depth alternating valid/spoof molecules (total = 4 * 2^depth molecules)
def Native.quad_node() -> Verify.WireTree:
  Verify.WNode{
    Verify.WNode{Verify.WLeaf{Native.sample_valid_p5()}, Verify.WLeaf{Native.sample_valid_tuned_p1009()}},
    Verify.WNode{Verify.WLeaf{Native.sample_spoof_carmichael()}, Verify.WLeaf{Native.sample_spoof_lavaurs()}},
  }

def Native.build_bench_tree(depth: Nat) -> Verify.WireTree:
  match depth:
    case 0n:
      Native.quad_node()
    case 1n+p:
      +p_copy = p
      Verify.WNode{Native.build_bench_tree(p_copy), Native.build_bench_tree(p_copy)}

def Native.run_bench(depth: Nat) -> Verify.BatchStats:
  Verify.Verify.verify_tree(Native.build_bench_tree(depth), Prufer.Prufer.root_timeline())

# Kernel-checked theorem: the base 4-molecule quad produces exactly 2 valid, 2 invalid, 0 decode errors!
law Native.quad_verifies_exactly:
  {Native.run_bench(0n) == Verify.BStats{4, 2, 2, 0} : Verify.BatchStats}

def Native.quad_verifies_exactly():
  {==}

# Default native CLI entrypoint: 4 * 2^8 = 1,024 full wire verifications in parallel!
def main() -> Verify.BatchStats:
  Native.run_bench(8n)
