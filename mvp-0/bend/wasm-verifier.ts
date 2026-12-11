/**
 * Zero-dependency WebAssembly verifier loader for `aesa-verifier.wasm`.
 *
 * Works identically in:
 *   - Any browser (offline, file://, Service Worker, Web Worker, zero server)
 *   - Node.js / Deno / Bun
 *
 * The WASM binary has:
 *   - ZERO external imports (`WebAssembly.Module.imports(mod).length === 0`)
 *   - ZERO libc / ZERO WASI / ZERO Emscripten glue
 *   - Compiled directly from formally verified Bend 2 (`bend/*.bend`)
 */

export interface WasmVerifyReportOk {
  readonly ok: true;
  readonly p: bigint;
  readonly cellBits: number;
  readonly cellIndex: bigint;
  readonly isPrime: boolean;
  readonly basesValid: boolean;
  readonly inGroove: boolean;
  readonly inTimeline: boolean;
  readonly consistent: boolean;
  readonly matchedPrefixDepth: number;
  readonly withinBVRegime: boolean;
}

export interface WasmVerifyReportErr {
  readonly ok: false;
  readonly errorCode: number;
}

export type WasmVerifyReport = WasmVerifyReportOk | WasmVerifyReportErr;

export interface WasmBatchStats {
  readonly total: number;
  readonly valid: number;
  readonly invalid: number;
  readonly decodeErr: number;
}

export interface WasmTimelineBall {
  readonly Q: bigint;
  readonly r: bigint;
}

export const WASM_ROOT_TIMELINE: WasmTimelineBall = { Q: 1n, r: 0n };

export type WasmBytes = Uint8Array | ArrayBuffer;

interface WasmMemoryLike {
  readonly buffer: ArrayBuffer;
}

interface RawWasmExports {
  memory: WasmMemoryLike;
  wasm_in_ptr(): number;
  wasm_out_ptr(): number;
  wasm_last_error(): number;
  wasm_verify_mint(wireLen: number, qLimbs: number, rLimbs: number): number;
  wasm_verify_invite(wireLen: number): number;
  wasm_verify_batch(batchBytes: number, qLimbs: number, rLimbs: number): number;
}

interface WasmModuleLike {}
interface WasmInstanceLike {
  readonly exports: RawWasmExports;
}

interface WasmNamespaceLike {
  Module: {
    new (bytes: WasmBytes): WasmModuleLike;
    imports(mod: WasmModuleLike): ReadonlyArray<{ module: string; name: string; kind: string }>;
    exports(mod: WasmModuleLike): ReadonlyArray<{ name: string; kind: string }>;
  };
  Instance: new (mod: WasmModuleLike, imports?: Record<string, unknown>) => WasmInstanceLike;
  instantiate(
    bytes: WasmBytes,
    imports?: Record<string, unknown>,
  ): Promise<{ module: WasmModuleLike; instance: WasmInstanceLike }>;
}

const WASM = (globalThis as unknown as { WebAssembly: WasmNamespaceLike }).WebAssembly;

function encodeBigNatLimbsLE(n: bigint): Uint16Array {
  if (n < 0n) throw new RangeError("BigNat must be non-negative");
  const limbs: number[] = [];
  let x = n;
  while (x > 0n) {
    limbs.push(Number(x & 0xffffn));
    x >>= 16n;
  }
  return Uint16Array.from(limbs);
}

function decodeBigNatLimbs(u32View: Uint32Array, offset: number, count: number): bigint {
  let acc = 0n;
  for (let i = count - 1; i >= 0; i--) {
    acc = (acc << 16n) | BigInt(u32View[offset + i]!);
  }
  return acc;
}

function writeLimbsToBytes(dst: Uint8Array, byteOffset: number, limbs: Uint16Array): number {
  for (let i = 0; i < limbs.length; i++) {
    const v = limbs[i]!;
    dst[byteOffset + i * 2] = v & 0xff;
    dst[byteOffset + i * 2 + 1] = (v >>> 8) & 0xff;
  }
  return byteOffset + limbs.length * 2;
}

export class AesaWasmVerifier {
  readonly #ex: RawWasmExports;
  readonly #inPtr: number;
  readonly #outPtr: number;

  private constructor(instance: WasmInstanceLike) {
    const ex = instance.exports;
    this.#ex = ex;
    this.#inPtr = ex.wasm_in_ptr();
    this.#outPtr = ex.wasm_out_ptr();
  }

  /** Inspect raw module imports/exports without requiring DOM lib types. */
  static inspectModule(wasmBytes: WasmBytes): {
    readonly imports: ReadonlyArray<{ module: string; name: string; kind: string }>;
    readonly exports: ReadonlyArray<{ name: string; kind: string }>;
  } {
    const mod = new WASM.Module(wasmBytes);
    return {
      imports: WASM.Module.imports(mod),
      exports: WASM.Module.exports(mod),
    };
  }

  /**
   * Instantiate synchronously from raw `.wasm` bytes (Uint8Array / ArrayBuffer).
   */
  static fromBytesSync(wasmBytes: WasmBytes): AesaWasmVerifier {
    const mod = new WASM.Module(wasmBytes);
    const inst = new WASM.Instance(mod, {});
    return new AesaWasmVerifier(inst);
  }

  /**
   * Instantiate asynchronously from raw `.wasm` bytes.
   */
  static async fromBytes(wasmBytes: WasmBytes): Promise<AesaWasmVerifier> {
    const { instance } = await WASM.instantiate(wasmBytes, {});
    return new AesaWasmVerifier(instance);
  }

  /** Current WebAssembly linear memory footprint in bytes. */
  get memoryBytes(): number {
    return this.#ex.memory.buffer.byteLength;
  }

  /** Last internal runtime error code (0 = clean). */
  get lastError(): number {
    return this.#ex.wasm_last_error();
  }

  /** Verify a single v4 `serializeMint` wire byte array against a timeline ball. */
  verifyMintWire(
    wire: Uint8Array,
    timeline: WasmTimelineBall = WASM_ROOT_TIMELINE,
  ): WasmVerifyReport {
    const qLimbs = encodeBigNatLimbsLE(timeline.Q);
    const rLimbs = encodeBigNatLimbsLE(timeline.r);
    const totalIn = wire.length + (qLimbs.length + rLimbs.length) * 2;
    if (totalIn > 262144) {
      throw new RangeError(`Input exceeds 256 KiB scratch buffer (${totalIn} bytes)`);
    }

    const memU8 = new Uint8Array(this.#ex.memory.buffer);
    memU8.set(wire, this.#inPtr);
    let pos = this.#inPtr + wire.length;
    pos = writeLimbsToBytes(memU8, pos, qLimbs);
    writeLimbsToBytes(memU8, pos, rLimbs);

    this.#ex.wasm_verify_mint(wire.length, qLimbs.length, rLimbs.length);
    return this.#readReport();
  }

  /** Verify a single v4 `serializeInvite` wire byte array. */
  verifyInviteWire(wire: Uint8Array): WasmVerifyReport {
    if (wire.length > 262144) {
      throw new RangeError(`Invite exceeds 256 KiB scratch buffer (${wire.length} bytes)`);
    }
    const memU8 = new Uint8Array(this.#ex.memory.buffer);
    memU8.set(wire, this.#inPtr);
    this.#ex.wasm_verify_invite(wire.length);
    return this.#readReport();
  }

  /**
   * Verify a batch of v4 `serializeMint` wire byte arrays in one WASM call!
   * Frames each wire as `[len: u16 LE][bytes...]` into zero-copy linear memory.
   */
  verifyBatchWire(
    wires: readonly Uint8Array[],
    timeline: WasmTimelineBall = WASM_ROOT_TIMELINE,
  ): WasmBatchStats {
    const qLimbs = encodeBigNatLimbsLE(timeline.Q);
    const rLimbs = encodeBigNatLimbsLE(timeline.r);
    let batchBytes = 0;
    for (const w of wires) batchBytes += 2 + w.length;
    const totalIn = batchBytes + (qLimbs.length + rLimbs.length) * 2;
    if (totalIn > 262144) {
      // Automatically chunk large batches cleanly so callers never hit buffer limits!
      let total = 0;
      let valid = 0;
      let invalid = 0;
      let decodeErr = 0;
      const maxBatch = 262144 - (qLimbs.length + rLimbs.length) * 2;
      let chunk: Uint8Array[] = [];
      let chunkBytes = 0;
      for (const w of wires) {
        if (chunk.length > 0 && (chunkBytes + 2 + w.length > maxBatch || chunk.length >= 2048)) {
          const s = this.verifyBatchWire(chunk, timeline);
          total += s.total;
          valid += s.valid;
          invalid += s.invalid;
          decodeErr += s.decodeErr;
          chunk = [];
          chunkBytes = 0;
        }
        chunk.push(w);
        chunkBytes += 2 + w.length;
      }
      if (chunk.length > 0) {
        const s = this.verifyBatchWire(chunk, timeline);
        total += s.total;
        valid += s.valid;
        invalid += s.invalid;
        decodeErr += s.decodeErr;
      }
      return { total, valid, invalid, decodeErr };
    }

    const memU8 = new Uint8Array(this.#ex.memory.buffer);
    let pos = this.#inPtr;
    for (const w of wires) {
      memU8[pos] = w.length & 0xff;
      memU8[pos + 1] = (w.length >>> 8) & 0xff;
      memU8.set(w, pos + 2);
      pos += 2 + w.length;
    }
    pos = writeLimbsToBytes(memU8, pos, qLimbs);
    writeLimbsToBytes(memU8, pos, rLimbs);

    const ok = this.#ex.wasm_verify_batch(batchBytes, qLimbs.length, rLimbs.length);
    if (ok === 0) {
      throw new Error(`WASM batch verifier failed (errorCode=${this.#ex.wasm_last_error()})`);
    }
    // Re-read view AFTER call in case WASM grew linear memory!
    const out = new Uint32Array(this.#ex.memory.buffer, this.#outPtr, 4);
    return {
      total: out[0]!,
      valid: out[1]!,
      invalid: out[2]!,
      decodeErr: out[3]!,
    };
  }

  #readReport(): WasmVerifyReport {
    // Re-read view AFTER call in case WASM grew linear memory!
    const out = new Uint32Array(this.#ex.memory.buffer, this.#outPtr, 64);
    if (out[0] === 0) {
      return { ok: false, errorCode: out[1]! };
    }
    const pLen = out[9]!;
    const cLen = out[10]!;
    return {
      ok: true,
      cellBits: out[1]!,
      isPrime: out[2] === 1,
      basesValid: out[3] === 1,
      inGroove: out[4] === 1,
      inTimeline: out[5] === 1,
      consistent: out[6] === 1,
      matchedPrefixDepth: out[7]!,
      withinBVRegime: out[8] === 1,
      p: decodeBigNatLimbs(out, 11, pLen),
      cellIndex: decodeBigNatLimbs(out, 11 + pLen, cLen),
    };
  }
}
