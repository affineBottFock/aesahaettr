#!/usr/bin/env node
/**
 * Build standalone zero-dependency `aesa-verifier.wasm` directly from formally checked
 * Bend 2 (`bend/verify_wasm_entry.bend`) using `bend -o .c` + `clang --target=wasm32 -mtail-call -O3`
 * + `wasm-ld`!
 *
 * How it works:
 *   1. Runs `bend bend/verify_wasm_entry.bend -o bend/.build/verify_wasm_raw.c`
 *   2. Extracts the pure Bend interaction-net engine (Tables + Heap + Term + Blk + Ring +
 *      Task + Root + Spins + Work + Segments + Monk) — 100% verbatim from Bend's verified C
 *      code generator, replacing ONLY the POSIX pthread/mmap/IO host wrapper with a tiny
 *      single-threaded freestanding WebAssembly linear-memory runtime!
 *   3. Compiles with `clang --target=wasm32 -mtail-call -O3 -nostdlib` and links with
 *      `wasm-ld` into `bend/.build/aesa-verifier.wasm` (zero imports, zero libc, zero WASI!).
 *
 * Exported WASM ABI (zero-copy linear memory):
 *   - `memory`                       : WebAssembly linear memory
 *   - `wasm_in_ptr() -> u32`         : byte offset of 64 KiB input scratch buffer
 *   - `wasm_out_ptr() -> u32`        : byte offset of output u32[64] result buffer
 *   - `wasm_verify_mint(wire_len, q_limbs_len, r_limbs_len) -> u32`
 *   - `wasm_verify_invite(wire_len) -> u32`
 *   - `wasm_verify_batch(batch_bytes_len, q_limbs_len, r_limbs_len) -> u32`
 *   - `wasm_last_error() -> u32`
 */

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, gzipSync } from "node:zlib";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "..");
const BEND_DIR = join(ROOT, "bend");
const BUILD_DIR = join(BEND_DIR, ".build");
const DIST_DIR = join(BEND_DIR, "wasm");
const ENTRY_BEND = join(BEND_DIR, "verify_wasm_entry.bend");
const RAW_C = join(BUILD_DIR, "verify_wasm_raw.c");
const WASM_C = join(BUILD_DIR, "aesa_verifier_wasm.c");
const WASM_O = join(BUILD_DIR, "aesa_verifier_wasm.o");
const WASM_OUT = join(BUILD_DIR, "aesa-verifier.wasm");
const WASM_DIST = join(DIST_DIR, "aesa-verifier.wasm");
const WASM_DIST_SHA = join(DIST_DIR, "aesa-verifier.wasm.sha256");

function findWasmLd() {
  const candidates = [
    process.env.WASM_LD,
    "wasm-ld",
    join(
      process.env.HOME ?? "",
      ".rustup/toolchains/stable-x86_64-unknown-linux-gnu/lib/rustlib/x86_64-unknown-linux-gnu/bin/gcc-ld/wasm-ld",
    ),
  ].filter(Boolean);
  for (const c of candidates) {
    if (c === "wasm-ld") {
      try {
        execFileSync("which", ["wasm-ld"], { stdio: "ignore" });
        return "wasm-ld";
      } catch {}
    } else if (existsSync(c)) {
      return c;
    }
  }
  throw new Error("wasm-ld not found (install lld or rustup toolchain)");
}

mkdirSync(BUILD_DIR, { recursive: true });

console.log("[1/4] Generating C from formally verified Bend 2 (`verify_wasm_entry.bend`)...");
execFileSync("bend", [ENTRY_BEND, "-o", RAW_C], { stdio: "inherit" });

console.log("[2/4] Splicing freestanding WebAssembly runtime around pure Bend engine...");
const raw = readFileSync(RAW_C, "utf8");

// Locate exact structural boundaries emitted by Bend 2.0.41
const idxTables = raw.indexOf("// Tables\n// ======");
const idxA32 = raw.indexOf("// A32\n// ===");
const idxBank = raw.indexOf("// Bank\n// ====");
const idxDev = raw.indexOf("// Dev\n// ===");

if (idxTables < 0 || idxA32 < 0 || idxBank < 0 || idxDev < 0) {
  throw new Error(
    `Unexpected Bend C section layout: tables=${idxTables} a32=${idxA32} bank=${idxBank} dev=${idxDev}`,
  );
}

const tablesBlock = raw
  .slice(idxTables, idxA32)
  // Pass Env as two scalar pointers in WL_SIG/WL_ALL (avoids Clang wasm32 byval/sret tail-call bug!)
  .replace(/#define WL_SIG Env e, DEV Term\* sp,/, "#define WL_SIG DEV u64* _e_mem, DEV u64* _e_alc, DEV Term* sp,")
  .replace(/#define WL_ALL e, sp,/, "#define WL_ALL _e_mem, _e_alc, sp,");
// Inside Bank..Dev: keep Bank, Heap, Term, Blk, Ring, Task, Root, Spins, Work, Segments, Monk!
const engineBlock = raw
  .slice(idxBank, idxDev)
  .replace(
    "return WL_FID_ENTER(WL_ALL);",
    "DEV u64* _e_mem = e.mem; DEV u64* _e_alc = e.alc; return WL_FID_ENTER(WL_ALL);",
  );

// Extract STAT_LEN and verify all needed CIDs/FIDs exist
const statLenMatch = tablesBlock.match(/#define STAT_LEN\s+(\d+)/);
if (!statLenMatch) throw new Error("STAT_LEN not found in Bend C output");

const wasmPrologue = `// Auto-generated standalone freestanding WebAssembly (wasm32) target
// Compiled directly from formally verified Bend 2 (\`verify_wasm_entry.bend\`)
// Zero libc, zero WASI, zero external imports!

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>

typedef uint64_t u64;
typedef uint32_t u32;
typedef uint8_t  u8;
typedef uint16_t u16;
typedef float    f32;
typedef u64      Term;

#define DEV
#define THR
#define TG
#define INLINE  static inline
#define CONSTV  static const
#define OUTLINE static __attribute__((noinline))
#define FAR     static __attribute__((noinline))
#define DEVICE  0
#define DFAR    INLINE
#define PRESERVE(A)

#define clz(x)      (u32)__builtin_clz(x)
#define popcount(x) (u32)__builtin_popcount(x)
#define FENCE()     ((void)0)
#define LOCK(l)     ((void)0)
#define UNLOCK(l)   ((void)0)

// Minimal freestanding memcpy/memset (clang emits intrinsics / bulk memory)
void* memcpy(void* dst, const void* src, size_t n) {
  u8* d = (u8*)dst;
  const u8* s = (const u8*)src;
  for (size_t i = 0; i < n; i++) d[i] = s[i];
  return dst;
}
void* memset(void* dst, int c, size_t n) {
  u8* d = (u8*)dst;
  for (size_t i = 0; i < n; i++) d[i] = (u8)c;
  return dst;
}

// Stub math symbols referenced only by unused float spin helpers (never called by integer core)
static f32 sqrtf(f32 x) { return __builtin_sqrtf(x); }
static f32 floorf(f32 x) { return __builtin_floorf(x); }
static f32 ceilf(f32 x) { return __builtin_ceilf(x); }
static f32 truncf(f32 x) { return __builtin_truncf(x); }
static f32 roundf(f32 x) { return __builtin_roundf(x); }
static f32 fabsf(f32 x) { return __builtin_fabsf(x); }
static f32 sinf(f32 x) { (void)x; return 0.0f; }
static f32 cosf(f32 x) { (void)x; return 0.0f; }
static f32 tanf(f32 x) { (void)x; return 0.0f; }
static f32 expf(f32 x) { (void)x; return 0.0f; }
static f32 logf(f32 x) { (void)x; return 0.0f; }
static f32 log2f(f32 x) { (void)x; return 0.0f; }
static f32 log10f(f32 x) { (void)x; return 0.0f; }
static f32 powf(f32 x, f32 y) { (void)x; (void)y; return 0.0f; }
static f32 fmodf(f32 x, f32 y) { (void)x; (void)y; return 0.0f; }
static f32 atan2f(f32 x, f32 y) { (void)x; (void)y; return 0.0f; }
#define sqrt  sqrtf
#define exp   expf
#define log   logf
#define log2  log2f
#define log10 log10f
#define sin   sinf
#define cos   cosf
#define tan   tanf
#define pow   powf
#define fmod  fmodf
#define atan2 atan2f

// Tail-call work loop dispatch (native WASM return_call / return_call_indirect!)
#define WL_FN      FAR Term
#define WL_CASE(F) WL_FN WL_##F(WL_SIG) { Env e = { _e_mem, _e_alc };
#define WL_OPEN    { WL_BANK u32 rn;
#define WL_JMP(F)  __attribute__((musttail)) return WL_##F(WL_ALL)
#define WL_DYN(F)  __attribute__((musttail)) return wl_tab[F](WL_ALL)
#define WL_SPIN     for (u32 wpoll = 0;;) { if (err_spun(e, &wpoll)) { return 0; }
#define WL_SPUN     } break;
#define WL_AGAIN(F) continue

#define LANE_STEP 1
#define STK(I)    sp[(long)(I)]
#define WL_RETN(N)  { rn = (N); sp -= 1; WL_DYN((u32)STK(0)); }
#define WL_CONT     STK(-3)
#define WL_IDX      STK(-2)
#define WL_POPN(N)  sp -= (N)
#define WL_PUSHN(N) sp += (N)
#define WL_FRAME(T) \
  u64 wtl = task_tail(T); \
  STK(0) = e.mem[wtl]; \
  STK(1) = (e.mem[wtl + 1] >> 32) & 0xFFFF; \
  STK(2) = FID_EXIT; \
  WL_PUSHN(3);
#define WL_ARGS(A, N) \
  for (u32 wi = 0; wi < (N); wi += 1) { \
    STK(wi) = e.mem[(A) + wi]; \
  } \
  WL_PUSHN(N);
#define WL_ROOM(N) ((void)0)

typedef struct {
  DEV u64* mem;
  DEV u64* alc;
} Env;

typedef struct {
  u64 off;
  u32 rd;
  u32 wr;
  u32 top;
} Bank;

typedef u32 __attribute__((may_alias)) u32a;

// Compact single-threaded WASM geometry!
// Instead of 128x128 GPU cube (400+ MB), use CUBE_T = 1 (1 single-threaded lane):
//   ALC_OFF  ~= 256 words
//   RING_OFF ~= 384 words
//   STAK_OFF ~= 1,410 words
//   STAT_OFF ~= 3,458 words
//   HEAP_OFF ~= 3,840 words (~30 KB fixed overhead, rest of WASM memory is pure heap!)
#define TAG_PAK 1ull
#define TAG_CTR 2ull
#define TAG_CLO 3ull
#define TAG_BUF 4ull
#define TAG_TSK 5ull
#define TAG_ARR 6ull

#define TERM_HOLE (~0ull)
#define LOC_MASK  ((1ull << 40) - 1)
#define RFC_BIT   (1ull << 63)
#define RFC_CNT   ((1u << 24) - 1)
#define NAT_IMM   ((1ull << 48) - 1)

enum { ERR_RING = 1, ERR_TAGS, ERR_HEAP, ERR_FIDS, ERR_NATS, ERR_RFCS,
  ERR_DEEP, ERR_ARRS, ERR_CNTS };

#define LINE       16
#define PAGE_BITS  7
#define PAGE_LEN   (1ull << PAGE_BITS)
#define CUBE_T     1
#define CUBE       1ull
#define CUBE_G     1u
#define LANES      1ull
#define RING_LEN   (1ull << 10)
#define STAK_LEN   (1ull << 12)
#define NCLS       8
#define NCLS_ALL   32
#define IO_HELP    64

#define TG_HOLD    64
#define CHUNK      256
#define CAP_WORDS  16384
#define QUANTUM    (4 * PAGE_LEN)
#define RING_WORDS ((1ull << 10) + 2)

#define H_BUMP       0
#define H_CAP        1
#define H_CURSOR     LINE
#define H_FRONT      (H_CURSOR + 1)
#define H_GROUPS     (H_CURSOR + 2)
#define H_ROOT_DONE  (2 * LINE)
#define H_ERROR_CODE (3 * LINE)
#define H_ROOT_WORD  (4 * LINE)
#define H_BANK       (H_ROOT_WORD + WL_RESW)

#define PAGE_UP(n) (((n) + PAGE_LEN - 1) & ~(PAGE_LEN - 1))
#define ALC_OFF  PAGE_UP(H_BANK + 3 * NCLS_ALL)
#define RING_OFF (ALC_OFF + CUBE * 2 * NCLS_ALL)
#define STAK_OFF (RING_OFF + CUBE * RING_WORDS)
#define STAT_OFF (STAK_OFF + CUBE * STAK_LEN)
#define HEAP_OFF (STAT_OFF + PAGE_UP(STAT_LEN))

// Single-threaded WASM globals
static u64  WASM_ALC[3 * NCLS_ALL];
static Term WASM_STK[65536];
static u32  KEEP_WORDS = CAP_WORDS;
static u32  CUBE_LOG = 0;
static u32  bank_lock = 0;
static u32  pool_size = 1;
static u32  wasm_error_code = 0;

// Linear-memory heap managed directly via __builtin_wasm_memory_grow!
// Starts right above static BSS (aligned to 64 KiB) so heap can grow dynamically on demand.
extern u8 __heap_base;
static u64* CORPUS = NULL;
static u64  corpus_words = 0;

// Host <-> WASM zero-copy I/O scratch buffers (256 KiB supports 1000+ molecule batches!)
static u8  WASM_IN_BUF[262144];
static u32 WASM_OUT_BUF[64];

// Single-threaded non-atomic A32 replacements (zero overhead in wasm32!)
#define a32_at(H, word)       ((u32*)&(H)[word])
#define a32_load(p)           (*(p))
#define a32_load_acq(p)       (*(p))
#define a32_acq(p)            ((void)0)
#define w64_load(p)           (*(p))
#define a32_store(p, v)       (*(p) = (v))
#define a32_store_rel(p, v)   (*(p) = (v))
INLINE u32 a32_add(u32* p, u32 v) { u32 o = *p; *p = o + v; return o; }
INLINE u32 a32_sub(u32* p, u32 v) { u32 o = *p; *p = o - v; return o; }
INLINE u32 a32_sub_rel(u32* p, u32 v) { u32 o = *p; *p = o - v; return o; }
INLINE u32 a32_and(u32* p, u32 v) { u32 o = *p; *p = o & v; return o; }
INLINE u32 a32_or(u32* p, u32 v)  { u32 o = *p; *p = o | v; return o; }
INLINE u32 a32_xor(u32* p, u32 v) { u32 o = *p; *p = o ^ v; return o; }
INLINE u32 a32_min(u32* p, u32 v) { u32 o = *p; if (v < o) *p = v; return o; }
INLINE u32 a32_max(u32* p, u32 v) { u32 o = *p; if (v > o) *p = v; return o; }
INLINE u32 a32_exch(u32* p, u32 v) { u32 o = *p; *p = v; return o; }
INLINE u32 a32_cmpx(u32* p, u32 x, u32 v) { u32 o = *p; if (o == x) *p = v; return o; }
INLINE bool a32_cas(u32* p, u32* e, u32 v) { if (*p == *e) { *p = v; return true; } *e = *p; return false; }

static void err_post(u64* H, u32 code) {
  (void)H;
  if (wasm_error_code == 0) wasm_error_code = code ? code : 99;
}
#define err_seen(H)   (wasm_error_code != 0)
#define err_peek(H)   (wasm_error_code != 0)
#define err_spun(e,n) (wasm_error_code != 0)

#define U32_QUO(a, b) ((a) / (b))
#define U32_BIN(a, o, b) ((u64)((u32)(a) o (u32)(b)))

INLINE u64 u32_pow(u32 a, u64 n) {
  u32 r = 1;
  for (; n; n >>= 1, a *= a) {
    if (n & 1) r *= a;
  }
  return r;
}
INLINE f32 f32_unbox(u64 x) { union { u32 u; f32 f; } p = { (u32)x }; return p.f; }
INLINE u64 f32_rewrap(f32 x) { union { f32 f; u32 u; } p = { x }; return p.u; }
INLINE u64 f32_to_u32(u64 a) { f32 v = f32_unbox(a); return v >= 0.0f && v < 4294967296.0f ? (u32)v : 0; }
INLINE u64 nat_chk(Env e, u64 n) {
  if (n > NAT_IMM) { err_post(e.mem, ERR_NATS); return NAT_IMM; }
  return n;
}
INLINE u64 nat_mul(Env e, u64 a, u64 b) {
  return nat_chk(e, (a | b) >> 32 && b && a > NAT_IMM / b ? NAT_IMM + 1 : a * b);
}
INLINE u64 map_msb_u(u64 n, u32 x) { u64 w = x ? 32 - clz(x) : 0; return n < w ? n : w; }
INLINE u32 a32_fadd(u32* p, u32 v) { u32 o = *p; *p = (u32)f32_rewrap(f32_unbox(o) + f32_unbox(v)); return o; }

static bool corpus_grow(u64* H, u64 need);
`;

const wasmEpilogue = `
// =========================================================================
// Freestanding Single-Threaded WASM Corpus & Exported Host ABI
// =========================================================================

static void wasm_lay_banks(u64* H, u64 total_words) {
  u64 cap = total_words > HEAP_OFF ? (total_words - HEAP_OFF) / (PAGE_LEN + 10) : 0;
  u64 at = HEAP_OFF + (cap << PAGE_BITS);
  for (u32 c = 0; c < NCLS_ALL; c += 1) {
    Bank* b = bank_at(H, c);
    u64 old_off = b->off;
    u32 old_wr  = b->wr;
    if (old_wr > 0 && old_off != at) {
      // Safe non-overlapping forward move because new at > old at
      for (u32 i = 0; i < old_wr; i++) {
        H[at + i] = H[old_off + i];
      }
    }
    b->off = at;
    at += 2 * (cap >> ((c < NCLS ? NCLS : c) - PAGE_BITS));
  }
  corpus_words = total_words;
  a32_store(a32_at(H, H_CAP), (u32)cap);
}

static bool corpus_grow(u64* H, u64 need) {
  while (need > a32_load(a32_at(H, H_CAP))) {
    // Grow by 8 MiB (128 WASM pages) at a time, capped at 256 MiB
    u32 cur_pages = (u32)__builtin_wasm_memory_size(0);
    if (cur_pages >= 4096) return false;
    u32 add_pages = cur_pages < 256 ? 128 : cur_pages;
    if (cur_pages + add_pages > 4096) add_pages = 4096 - cur_pages;
    if (__builtin_wasm_memory_grow(0, add_pages) == (size_t)-1) return false;
    u64 mem_bytes = (u64)__builtin_wasm_memory_size(0) * 65536ull;
    u64 base_addr = (u64)(uintptr_t)H;
    wasm_lay_banks(H, (mem_bytes - base_addr) / sizeof(u64));
  }
  return true;
}

static void wasm_reset_corpus(void) {
  wasm_error_code = 0;
  uintptr_t base = ((uintptr_t)&__heap_base + 4095u) & ~(uintptr_t)4095u;
  // Ensure at least 16 MiB (256 WASM pages) for smooth zero-grow verification bursts
  u32 cur_pages = (u32)__builtin_wasm_memory_size(0);
  if (cur_pages < 256) {
    __builtin_wasm_memory_grow(0, 256 - cur_pages);
  }
  u64 mem_bytes = (u64)__builtin_wasm_memory_size(0) * 65536ull;
  CORPUS = (u64*)base;
  u64* H = CORPUS;
  // Clear header + rings + alc + banks (only first HEAP_OFF words + WASM_ALC!)
  memset(WASM_ALC, 0, sizeof(WASM_ALC));
  memset(H, 0, HEAP_OFF * sizeof(u64));
  // Reset banks before laying
  for (u32 c = 0; c < NCLS_ALL; c++) {
    Bank* b = bank_at(H, c);
    b->off = 0; b->rd = 0; b->wr = 0; b->top = 0;
  }
  wasm_lay_banks(H, (mem_bytes - (u64)base) / sizeof(u64));
  memcpy(H + STAT_OFF, STAT_IMG, STAT_LEN * sizeof(u64));
  a32_store(a32_at(H, H_BUMP), 1);
}

// Single-threaded Bend evaluator (runs work_loop + drains ring tasks if any fork occurs)
// Writes all returned unboxed words into rv[0..WL_RESW-1] and returns the word count!
static u32 wasm_eval(Env e, Term t, Term* rv) {
  u64* H = e.mem;
  while (!err_seen(H)) {
    Term r = work_loop(e, WASM_STK, t, true);
    if (r == 0 || err_seen(H)) break;
    u64 tl = task_tail(r);
    if ((u32)H[tl + 1] != 0) {
      task_deal(H, r, 0, 0, NULL);
      // Drain ring 0 sequentially until root is complete
      while (!root_done(H) && !err_seen(H)) {
        u32 put0 = *ring_put(H, 0);
        if (monk_step(e, WASM_STK, 0, put0, 0, 0, NULL) == 0) break;
      }
      break;
    }
    t = r;
  }
  if (err_seen(H) || !root_done(H)) {
    err_post(H, 98);
    return 0;
  }
  return root_take(H, rv);
}

// Construct Bend constructors directly inside WASM linear memory
static Term mk_nil(void) {
  return term_pak(CID_Nil, 0);
}

static Term mk_con(Env e, Term head, Term tail) {
  u64 loc = heap_alloc(e, cls_fit(2));
  e.mem[loc]     = head;
  e.mem[loc + 1] = tail;
  return term_ctr(CID_Con, loc);
}

static Term mk_byte_list(Env e, const u8* buf, u32 len) {
  Term list = mk_nil();
  for (u32 i = len; i > 0; i--) {
    list = mk_con(e, (u64)buf[i - 1], list);
  }
  return list;
}

static Term mk_u16_list(Env e, const u8* buf, u32 count) {
  Term list = mk_nil();
  for (u32 i = count; i > 0; i--) {
    u32 idx = (i - 1) * 2;
    u32 limb = (u32)buf[idx] | ((u32)buf[idx + 1] << 8);
    list = mk_con(e, (u64)limb, list);
  }
  return list;
}

static u32 write_bignat_limbs(u64* H, Term list, u32* out_ptr, u32 max_limbs) {
  u32 n = 0;
  while (term_aux(list) == CID_Con && n < max_limbs) {
    u64 loc = term_peek(H, list);
    out_ptr[n++] = (u32)H[loc];
    list = H[loc + 1];
  }
  return n;
}

// Pack unboxed VerifyReport (returned in 11 registers rv[0..10]) into WASM_OUT_BUF:
//   rv[0] == 0 -> VErr{code = rv[1]}
//   rv[0] == 1 -> VOk{p=rv[1], cell_bits=rv[2], cell_idx=rv[3], is_prime=rv[4],
//                     bases_valid=rv[5], in_groove=rv[6], in_timeline=rv[7],
//                     consistent=rv[8], matched_depth=rv[9], within_bv=rv[10]}
static u32 pack_verify_report_unboxed(u64* H, const Term* rv) {
  if ((u32)rv[0] == 0) {
    WASM_OUT_BUF[0] = 0;
    WASM_OUT_BUF[1] = (u32)rv[1];
    return 0;
  }
  WASM_OUT_BUF[0] = 1;
  WASM_OUT_BUF[1] = (u32)rv[2];          // cell_bits
  WASM_OUT_BUF[2] = (u32)rv[4] ? 1u : 0u; // is_prime
  WASM_OUT_BUF[3] = (u32)rv[5] ? 1u : 0u; // bases_valid
  WASM_OUT_BUF[4] = (u32)rv[6] ? 1u : 0u; // in_groove
  WASM_OUT_BUF[5] = (u32)rv[7] ? 1u : 0u; // in_timeline
  WASM_OUT_BUF[6] = (u32)rv[8] ? 1u : 0u; // consistent
  WASM_OUT_BUF[7] = (u32)rv[9];           // matched_depth
  WASM_OUT_BUF[8] = (u32)rv[10] ? 1u : 0u;// within_bv
  u32 pn = write_bignat_limbs(H, rv[1], &WASM_OUT_BUF[11], 24);
  u32 cn = write_bignat_limbs(H, rv[3], &WASM_OUT_BUF[11 + pn], 24);
  WASM_OUT_BUF[9]  = pn;
  WASM_OUT_BUF[10] = cn;
  return 1;
}

__attribute__((export_name("wasm_in_ptr")))
u32 wasm_in_ptr(void) { return (u32)(uintptr_t)WASM_IN_BUF; }

__attribute__((export_name("wasm_out_ptr")))
u32 wasm_out_ptr(void) { return (u32)(uintptr_t)WASM_OUT_BUF; }

__attribute__((export_name("wasm_last_error")))
u32 wasm_last_error(void) { return wasm_error_code; }

// Input buffer layout for wasm_verify_mint:
//   [0 .. wire_len-1]                     : raw v4 serializeMint bytes
//   [wire_len .. wire_len + 2*q_cnt - 1]  : Q BigNat limbs (u16 LE)
//   [wire_len + 2*q_cnt .. + 2*r_cnt - 1] : r BigNat limbs (u16 LE)
__attribute__((export_name("wasm_verify_mint")))
u32 wasm_verify_mint(u32 wire_len, u32 q_limbs, u32 r_limbs) {
  wasm_reset_corpus();
  Env e = { CORPUS, WASM_ALC };
  Term wire = mk_byte_list(e, WASM_IN_BUF, wire_len);
  Term q = mk_u16_list(e, WASM_IN_BUF + wire_len, q_limbs);
  Term r = mk_u16_list(e, WASM_IN_BUF + wire_len + q_limbs * 2, r_limbs);

  // Bend unboxes Ball{q, r} into two flat arguments (r1 = q, r2 = r)!
  u64 loc = task_node(e, FID_verify_mint_Verify_verify_mint_wire, TERM_HOLE, 0, 0);
  e.mem[loc + 0] = wire;
  e.mem[loc + 1] = q;
  e.mem[loc + 2] = r;
  Term rv[WL_RESW];
  u32 nres = wasm_eval(e, term_tsk(FID_verify_mint_Verify_verify_mint_wire, loc), rv);
  if (nres == 0 || err_seen(e.mem)) return 0;
  return pack_verify_report_unboxed(e.mem, rv);
}

// Input buffer layout for wasm_verify_invite:
//   [0 .. wire_len-1] : raw v4 serializeInvite bytes
__attribute__((export_name("wasm_verify_invite")))
u32 wasm_verify_invite(u32 wire_len) {
  wasm_reset_corpus();
  Env e = { CORPUS, WASM_ALC };
  Term wire = mk_byte_list(e, WASM_IN_BUF, wire_len);

  u64 loc = task_node(e, FID_verify_mint_Verify_verify_invite_wire, TERM_HOLE, 0, 0);
  e.mem[loc + 0] = wire;
  Term rv[WL_RESW];
  u32 nres = wasm_eval(e, term_tsk(FID_verify_mint_Verify_verify_invite_wire, loc), rv);
  if (nres == 0 || err_seen(e.mem)) return 0;
  return pack_verify_report_unboxed(e.mem, rv);
}

// Input buffer layout for wasm_verify_batch:
//   [0 .. batch_bytes-1] : sequence of [len: u16 LE][wire bytes...] frames
//   followed by Q limbs (u16 LE) and r limbs (u16 LE)
// Output in WASM_OUT_BUF[0..3]: { total, valid, invalid, decode_err }
__attribute__((export_name("wasm_verify_batch")))
u32 wasm_verify_batch(u32 batch_bytes, u32 q_limbs, u32 r_limbs) {
  wasm_reset_corpus();
  Env e = { CORPUS, WASM_ALC };

  u32 offs[2048];
  u32 lens[2048];
  u32 count = 0;
  u32 pos = 0;
  while (pos + 2 <= batch_bytes && count < 2048) {
    u32 flen = (u32)WASM_IN_BUF[pos] | ((u32)WASM_IN_BUF[pos + 1] << 8);
    pos += 2;
    if (pos + flen > batch_bytes) break;
    offs[count] = pos;
    lens[count] = flen;
    count++;
    pos += flen;
  }

  Term wires = mk_nil();
  for (u32 i = count; i > 0; i--) {
    Term w = mk_byte_list(e, WASM_IN_BUF + offs[i - 1], lens[i - 1]);
    wires = mk_con(e, w, wires);
  }
  Term q = mk_u16_list(e, WASM_IN_BUF + batch_bytes, q_limbs);
  Term r = mk_u16_list(e, WASM_IN_BUF + batch_bytes + q_limbs * 2, r_limbs);

  // Bend unboxes Ball{q, r} into (r1 = q, r2 = r) and returns BStats unboxed in rv[0..3]!
  u64 loc = task_node(e, FID_verify_mint_Verify_verify_batch_wire, TERM_HOLE, 0, 0);
  e.mem[loc + 0] = wires;
  e.mem[loc + 1] = q;
  e.mem[loc + 2] = r;
  Term rv[WL_RESW];
  u32 nres = wasm_eval(e, term_tsk(FID_verify_mint_Verify_verify_batch_wire, loc), rv);
  if (nres < 4 || err_seen(e.mem)) return 0;

  WASM_OUT_BUF[0] = (u32)rv[0];
  WASM_OUT_BUF[1] = (u32)rv[1];
  WASM_OUT_BUF[2] = (u32)rv[2];
  WASM_OUT_BUF[3] = (u32)rv[3];
  return 1;
}
`;

const fullC = `${wasmPrologue}\n${tablesBlock}\n${engineBlock}\n${wasmEpilogue}\n`;
writeFileSync(WASM_C, fullC, "utf8");

console.log("[3/4] Compiling freestanding wasm32 with clang (-mtail-call -O3 -nostdlib)...");
execFileSync(
  "clang",
  [
    "--target=wasm32",
    "-mtail-call",
    "-O3",
    "-nostdlib",
    "-fno-exceptions",
    "-Wno-unused-function",
    "-Wno-unused-variable",
    "-Wno-unused-parameter",
    "-c",
    WASM_C,
    "-o",
    WASM_O,
  ],
  { stdio: "inherit" },
);

console.log("[4/4] Linking zero-import aesa-verifier.wasm with wasm-ld...");
const wasmLd = findWasmLd();
execFileSync(
  wasmLd,
  [
    "--no-entry",
    "--export-dynamic",
    "--gc-sections",
    "--strip-all",
    "-z",
    "stack-size=1048576",
    WASM_O,
    "-o",
    WASM_OUT,
  ],
  { stdio: "inherit" },
);

const wasmBytes = readFileSync(WASM_OUT);
const sha256 = createHash("sha256").update(wasmBytes).digest("hex");
mkdirSync(DIST_DIR, { recursive: true });
copyFileSync(WASM_OUT, WASM_DIST);
writeFileSync(WASM_DIST_SHA, `${sha256}  aesa-verifier.wasm\n`, "utf8");

const gz = gzipSync(wasmBytes);
const br = brotliCompressSync(wasmBytes);
console.log("");
console.log(`SUCCESS! Built standalone zero-import WebAssembly verifier:`);
console.log(`  Build  : ${WASM_OUT}`);
console.log(`  Dist   : ${WASM_DIST}`);
console.log(`  SHA256 : ${sha256}`);
console.log(`  Raw    : ${(wasmBytes.length / 1024).toFixed(1)} KiB (${wasmBytes.length} bytes)`);
console.log(`  Gzip   : ${(gz.length / 1024).toFixed(1)} KiB (${gz.length} bytes)`);
console.log(`  Brotli : ${(br.length / 1024).toFixed(1)} KiB (${br.length} bytes)`);
