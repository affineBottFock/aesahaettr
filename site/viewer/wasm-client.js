/**
 * Zero-dependency browser WebAssembly loader for `aesa-verifier.wasm`.
 *
 * Instantiates the formally checked Bend 2 -> wasm32 verifier with LITERALLY
 * ZERO imports (`imports: {}`, verifiable via `WebAssembly.Module.imports(mod)`).
 * Runs completely client-side with zero server trust.
 */

function encodeBigNatLimbsLE(n) {
  const bi = typeof n === "bigint" ? n : BigInt(n);
  if (bi < 0n) throw new RangeError("BigNat must be non-negative");
  const limbs = [];
  let x = bi;
  while (x > 0n) {
    limbs.push(Number(x & 0xffffn));
    x >>= 16n;
  }
  return Uint16Array.from(limbs);
}

function decodeBigNatLimbs(u32View, offset, count) {
  let acc = 0n;
  for (let i = count - 1; i >= 0; i--) {
    acc = (acc << 16n) | BigInt(u32View[offset + i]);
  }
  return acc;
}

function writeLimbsToBytes(dst, byteOffset, limbs) {
  for (let i = 0; i < limbs.length; i++) {
    const v = limbs[i];
    dst[byteOffset + i * 2] = v & 0xff;
    dst[byteOffset + i * 2 + 1] = (v >>> 8) & 0xff;
  }
  return byteOffset + limbs.length * 2;
}

export function hexToBytes(hex) {
  const clean = String(hex || "").trim().replace(/^0x/i, "").replace(/\s+/g, "");
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error("Invalid hex wire string");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export async function sha256Hex(bytes) {
  if (globalThis.crypto && globalThis.crypto.subtle) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
    return bytesToHex(new Uint8Array(digest));
  }
  return null;
}

export class BrowserAesaWasmVerifier {
  constructor(instance, meta) {
    this._ex = instance.exports;
    this._inPtr = this._ex.wasm_in_ptr();
    this._outPtr = this._ex.wasm_out_ptr();
    this.meta = meta;
  }

  static async loadFromUrl(url = "/wasm/aesa-verifier.wasm") {
    const t0 = performance.now();
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Failed to fetch WASM (${res.status} ${res.statusText}) from ${url}`);
    }
    const buf = await res.arrayBuffer();
    const bytes = new Uint8Array(buf);
    const mod = await WebAssembly.compile(bytes);
    const imports = WebAssembly.Module.imports(mod);
    const exportsList = WebAssembly.Module.exports(mod);
    const inst = await WebAssembly.instantiate(mod, {});
    const sha256 = await sha256Hex(bytes);
    const loadMs = performance.now() - t0;

    return new BrowserAesaWasmVerifier(inst, {
      url,
      byteLength: bytes.byteLength,
      sha256,
      importCount: imports.length,
      exportNames: exportsList.map((e) => e.name),
      loadMs,
    });
  }

  get memoryBytes() {
    return this._ex.memory.buffer.byteLength;
  }

  get lastError() {
    return this._ex.wasm_last_error();
  }

  verifyMintWire(wire, timeline = { Q: 1n, r: 0n }) {
    const qLimbs = encodeBigNatLimbsLE(timeline.Q ?? 1n);
    const rLimbs = encodeBigNatLimbsLE(timeline.r ?? 0n);
    const totalIn = wire.length + (qLimbs.length + rLimbs.length) * 2;
    if (totalIn > 262144) {
      throw new RangeError(`Input exceeds 256 KiB scratch buffer (${totalIn} bytes)`);
    }
    const memU8 = new Uint8Array(this._ex.memory.buffer);
    memU8.set(wire, this._inPtr);
    let pos = this._inPtr + wire.length;
    pos = writeLimbsToBytes(memU8, pos, qLimbs);
    writeLimbsToBytes(memU8, pos, rLimbs);

    const t0 = performance.now();
    this._ex.wasm_verify_mint(wire.length, qLimbs.length, rLimbs.length);
    const dtMs = performance.now() - t0;
    const report = this._readReport();
    return { ...report, dtMs };
  }

  verifyInviteWire(wire) {
    if (wire.length > 262144) {
      throw new RangeError(`Invite exceeds 256 KiB scratch buffer (${wire.length} bytes)`);
    }
    const memU8 = new Uint8Array(this._ex.memory.buffer);
    memU8.set(wire, this._inPtr);
    const t0 = performance.now();
    this._ex.wasm_verify_invite(wire.length);
    const dtMs = performance.now() - t0;
    const report = this._readReport();
    return { ...report, dtMs };
  }

  verifyBatchWire(wires, timeline = { Q: 1n, r: 0n }) {
    const qLimbs = encodeBigNatLimbsLE(timeline.Q ?? 1n);
    const rLimbs = encodeBigNatLimbsLE(timeline.r ?? 0n);
    let batchBytes = 0;
    for (const w of wires) batchBytes += 2 + w.length;
    const totalIn = batchBytes + (qLimbs.length + rLimbs.length) * 2;

    const t0 = performance.now();
    if (totalIn > 262144) {
      let total = 0;
      let valid = 0;
      let invalid = 0;
      let decodeErr = 0;
      const maxBatch = 262144 - (qLimbs.length + rLimbs.length) * 2;
      let chunk = [];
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
      return { total, valid, invalid, decodeErr, dtMs: performance.now() - t0 };
    }

    const memU8 = new Uint8Array(this._ex.memory.buffer);
    let pos = this._inPtr;
    for (const w of wires) {
      memU8[pos] = w.length & 0xff;
      memU8[pos + 1] = (w.length >>> 8) & 0xff;
      memU8.set(w, pos + 2);
      pos += 2 + w.length;
    }
    pos = writeLimbsToBytes(memU8, pos, qLimbs);
    writeLimbsToBytes(memU8, pos, rLimbs);

    const ok = this._ex.wasm_verify_batch(batchBytes, qLimbs.length, rLimbs.length);
    const dtMs = performance.now() - t0;
    if (ok === 0) {
      throw new Error(`WASM batch verifier failed (errorCode=${this._ex.wasm_last_error()})`);
    }
    const out = new Uint32Array(this._ex.memory.buffer, this._outPtr, 4);
    return {
      total: out[0],
      valid: out[1],
      invalid: out[2],
      decodeErr: out[3],
      dtMs,
    };
  }

  _readReport() {
    const out = new Uint32Array(this._ex.memory.buffer, this._outPtr, 64);
    if (out[0] === 0) {
      return { ok: false, errorCode: out[1] };
    }
    const pLen = out[9];
    const cLen = out[10];
    return {
      ok: true,
      cellBits: out[1],
      isPrime: out[2] === 1,
      basesValid: out[3] === 1,
      inGroove: out[4] === 1,
      inTimeline: out[5] === 1,
      consistent: out[6] === 1,
      matchedPrefixDepth: out[7],
      withinBVRegime: out[8] === 1,
      p: decodeBigNatLimbs(out, 11, pLen),
      cellIndex: decodeBigNatLimbs(out, 11 + pLen, cLen),
    };
  }
}

import { wasmAssetUrl } from "./backend.js";

let cachedPromise = null;

export function getBrowserWasmVerifier(url = wasmAssetUrl) {
  if (!cachedPromise) {
    cachedPromise = BrowserAesaWasmVerifier.loadFromUrl(url).catch((err) => {
      cachedPromise = null;
      throw err;
    });
  }
  return cachedPromise;
}
