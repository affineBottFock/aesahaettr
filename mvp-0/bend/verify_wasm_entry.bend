import Base
import ./bignat.bend as BN
import ./prufer.bend as Prufer
import ./verify_mint.bend as Verify

# Single-WASM Universal Verifier Entrypoint!
# Compiles via `bend verify_wasm_entry.bend -o .build/verify_wasm_raw.c`
# and then via `scripts/build-wasm.mjs` into a standalone zero-dependency
# `aesa-verifier.wasm` binary (`clang --target=wasm32 -mtail-call -O3`)!
#
# Exposes a uniform dispatcher covering:
#   mode = 0 : Verify.verify_mint_wire(wireBytes, Ball{Q, r})
#   mode = 1 : Verify.verify_invite_wire(wireBytes)
#   mode = 2 : Verify.verify_batch_wire(wires, Ball{Q, r}) -> BatchStats

type WasmOut is Data:
  WReport{report: Verify.VerifyReport}
  WBatch{stats: Verify.BatchStats}

def Wasm.dispatch.if(
  is_mint: Bool,
  wire: +List<U32>,
  timeline: Prufer.TimelineBall,
) -> WasmOut:
  match is_mint:
    case True{}:
      WReport{Verify.Verify.verify_mint_wire(wire, timeline)}
    case False{}:
      WReport{Verify.Verify.verify_invite_wire(wire)}

def Wasm.dispatch(
  mode: U32,
  wire: +List<U32>,
  timeline: Prufer.TimelineBall,
) -> WasmOut:
  Wasm.dispatch.if(U32.is_zero(mode), wire, timeline)

def Wasm.keep_live.if(
  is_batch: Bool,
  mode: U32,
  wire: +List<U32>,
  wires: +List<+List<U32>>,
  timeline: Prufer.TimelineBall,
) -> WasmOut:
  match is_batch:
    case True{}:
      WBatch{Verify.Verify.verify_batch_wire(wires, timeline)}
    case False{}:
      Wasm.dispatch(mode, wire, timeline)

def Wasm.keep_live(
  +mode: U32,
  wire: +List<U32>,
  wires: +List<+List<U32>>,
  timeline: Prufer.TimelineBall,
) -> WasmOut:
  Wasm.keep_live.if(U32.is_eq(mode, 2), mode, wire, wires, timeline)

def main() -> WasmOut:
  Wasm.keep_live(
    0,
    [4, 5, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 1, 64, 0],
    [[4, 5, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 1, 64, 0]],
    Prufer.Prufer.root_timeline(),
  )
