#!/usr/bin/env node
/**
 * Milestone 3 empirical benchmark & visual data generator (runs OUTSIDE core/).
 *
 * Compares all 4 pure-bigint Φ candidates side-by-side:
 *   - ln-v1         ({ ln(p_n) / 2π })   [baseline in core/time]
 *   - weyl-phi      ({ φ^-1 * p_n })     [quadratic-irrational prime rotation]
 *   - bitrev-dyadic (rev((p_n - 1)/2))   [pure dyadic + AP-stepped inversion]
 *   - farey         (Stern-Brocot)       [exploratory, δ = 0 native]
 *
 * Emits:
 *   1. Crisp console summary (uniformity χ², wake coverage, findEraNear latency, scaling, throughput)
 *   2. `scripts/phi-viz-data.js` (loaded by `scripts/phi-viz.html` — works directly via file:// with zero server/deps!)
 *
 * Usage:
 *   npm run probe
 *   node --experimental-strip-types scripts/phi-probe.mjs
 */

import { writeFile } from "node:fs/promises";
import { performance } from "node:perf_hooks";
import { join } from "node:path";

import {
  ensurePrimes,
  nthPrime,
} from "../core/time/index.ts";
import {
  ZERO_DELTA,
  legacyV1DefaultCellBits as defaultCellBits,
} from "./legacy-v1.mjs";
import {
  PHI_CANDIDATES,
  bitrevInvertAP,
  prefixToIndex,
  primeOrdinalLookup,
} from "./phi-candidates.mjs";
import {
  buildBranchPresets,
  buildMacroCell,
  buildWakeCatalog,
  resolveExactMicro,
  resolvePerceptualMicro,
} from "./lightcone.mjs";

const SCRIPTS_DIR = new URL(".", import.meta.url).pathname;

function computeUniformity(candidate, nStart, count, L, delta = ZERO_DELTA) {
  const numBins = 1 << L;
  const bins = new Array(numBins).fill(0);
  for (let i = 0; i < count; i++) {
    const n = BigInt(nStart + i);
    const p = nthPrime(n);
    const idx = Number(candidate.cellIndex(n, p, L, delta));
    bins[idx]++;
  }
  const mean = count / numBins;
  let chi2 = 0;
  let entropy = 0;
  let min = Infinity;
  let max = -Infinity;
  let emptyBins = 0;
  for (const b of bins) {
    chi2 += ((b - mean) ** 2) / mean;
    if (b < min) min = b;
    if (b > max) max = b;
    if (b === 0) emptyBins++;
    if (b > 0) {
      const prob = b / count;
      entropy -= prob * Math.log2(prob);
    }
  }
  return {
    nStart,
    count,
    L,
    numBins,
    bins,
    mean,
    min,
    max,
    emptyBins,
    chi2: Number(chi2.toFixed(2)),
    entropy: Number(entropy.toFixed(3)),
    maxEntropy: L,
  };
}

function computeWakeCoverage(candidate, nStart, count, L, wakeCatalog) {
  const hitContained = new Set();
  const hitHome = new Set();
  const byPeriod = {};
  for (let i = 0; i < count; i++) {
    const n = BigInt(nStart + i);
    const cell = buildMacroCell(candidate, n, L, [], ZERO_DELTA);
    const micro = resolvePerceptualMicro(cell, wakeCatalog, 8);
    if (micro.homeWake) {
      hitHome.add(micro.homeWake.id);
      byPeriod[micro.homeWake.period] = (byPeriod[micro.homeWake.period] ?? 0) + 1;
    }
    if (micro.lowestContainedWake) {
      hitContained.add(micro.lowestContainedWake.id);
    }
  }
  return {
    distinctHomeWakes: hitHome.size,
    distinctLowestContained: hitContained.size,
    homeHitsByPeriod: byPeriod,
  };
}

function percentile(sorted, p) {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function benchmarkByteTipInversion(candidate, startN, L, maxScan, mode = "linear") {
  const hits = [];
  const misses = [];
  const tipTicks = new Array(256).fill(-1);
  let totalOrdinalMs = 0;

  const t0 = performance.now();
  for (let b = 0; b < 256; b++) {
    const prefix = b.toString(2).padStart(8, "0") + "1";
    const effL = Math.min(L, prefix.length);
    if (mode === "ap" && candidate.id === "bitrev-dyadic") {
      const targetIdx = prefixToIndex(prefix.slice(0, effL));
      const res = bitrevInvertAP(targetIdx, effL, BigInt(startN), maxScan, ZERO_DELTA);
      if (res) {
        hits.push(res.primalityTests);
        tipTicks[b] = res.primalityTests;
        // Honestly time ordinal lookup n = π(p) when p is moderate
        if (res.prime <= 500000n) {
          const ot0 = performance.now();
          primeOrdinalLookup(res.prime, BigInt(startN));
          totalOrdinalMs += performance.now() - ot0;
        }
      } else {
        misses.push(b);
      }
    } else {
      const res = candidate.findNear(prefix, effL, BigInt(startN), maxScan, ZERO_DELTA);
      if (res) {
        hits.push(res.ticksScanned);
        tipTicks[b] = res.ticksScanned;
      } else {
        misses.push(b);
      }
    }
  }
  const elapsedMs = performance.now() - t0;
  const sorted = [...hits].sort((a, b) => a - b);
  const avg = hits.length > 0 ? hits.reduce((a, b) => a + b, 0) / hits.length : Infinity;
  return {
    candidateId: candidate.id,
    mode,
    startN,
    L,
    hits: hits.length,
    misses: misses.length,
    avgSteps: Number.isFinite(avg) ? Number(avg.toFixed(1)) : null,
    p50Steps: sorted.length ? percentile(sorted, 50) : null,
    p95Steps: sorted.length ? percentile(sorted, 95) : null,
    maxSteps: sorted.length ? sorted[sorted.length - 1] : null,
    elapsedMs: Number(elapsedMs.toFixed(2)),
    ordinalLookupMs: Number(totalOrdinalMs.toFixed(2)),
    tipTicks,
  };
}

function benchmarkSteppedInversion(candidate, startN, maxScan) {
  const hits = [];
  let misses = 0;
  const t0 = performance.now();
  for (let b = 0; b < 256; b++) {
    const prefix = b.toString(2).padStart(8, "0") + "1";
    let found = null;
    for (let k = 0; k < maxScan; k++) {
      const n = BigInt(startN + k);
      const L = defaultCellBits(n);
      const targetIdx = prefixToIndex(prefix.slice(0, L));
      const p = nthPrime(n);
      if (candidate.cellIndex(n, p, L, ZERO_DELTA) === targetIdx) {
        found = k + 1;
        break;
      }
    }
    if (found !== null) hits.push(found);
    else misses++;
  }
  const elapsedMs = performance.now() - t0;
  const sorted = [...hits].sort((a, b) => a - b);
  const avg = hits.length > 0 ? hits.reduce((a, b) => a + b, 0) / hits.length : Infinity;
  return {
    candidateId: candidate.id,
    startN,
    hits: hits.length,
    misses,
    avgSteps: Number.isFinite(avg) ? Number(avg.toFixed(1)) : null,
    p95Steps: sorted.length ? percentile(sorted, 95) : null,
    maxSteps: sorted.length ? sorted[sorted.length - 1] : null,
    elapsedMs: Number(elapsedMs.toFixed(2)),
  };
}

function benchmarkScalingCurve(Ls = [4, 6, 8, 10, 12], sampleTargets = 32, startN = 1000) {
  // Deterministic evenly-spaced targets across [0, 2^L)
  const out = [];
  for (const L of Ls) {
    const numBins = 1 << L;
    const step = Math.max(1, Math.floor(numBins / sampleTargets));
    const targets = [];
    for (let i = 0; i < sampleTargets; i++) {
      const idx = (i * step + Math.floor(step / 2)) % numBins;
      targets.push(idx.toString(2).padStart(L, "0"));
    }

    const row = { L, numBins, results: {} };

    // 1. weyl-phi linear scan (cap at min(2^(L+3), 65536))
    const weyl = PHI_CANDIDATES.find((c) => c.id === "weyl-phi");
    const maxScan = Math.min(Math.max(1 << (L + 3), 256), 40000);
    {
      const t0 = performance.now();
      let sumSteps = 0;
      let maxSteps = 0;
      let hitCount = 0;
      for (const prefix of targets) {
        const res = weyl.findNear(prefix, L, BigInt(startN), maxScan, ZERO_DELTA);
        if (res) {
          hitCount++;
          sumSteps += res.ticksScanned;
          if (res.ticksScanned > maxSteps) maxSteps = res.ticksScanned;
        }
      }
      const ms = performance.now() - t0;
      row.results["weyl-linear"] = {
        hits: hitCount,
        total: targets.length,
        avgSteps: hitCount ? Number((sumSteps / hitCount).toFixed(1)) : null,
        maxSteps,
        msPerQuery: Number((ms / targets.length).toFixed(3)),
      };
    }

    // 2. bitrev-dyadic linear scan
    const bitrev = PHI_CANDIDATES.find((c) => c.id === "bitrev-dyadic");
    {
      const t0 = performance.now();
      let sumSteps = 0;
      let maxSteps = 0;
      let hitCount = 0;
      for (const prefix of targets) {
        const res = bitrev.findNear(prefix, L, BigInt(startN), maxScan, ZERO_DELTA);
        if (res) {
          hitCount++;
          sumSteps += res.ticksScanned;
          if (res.ticksScanned > maxSteps) maxSteps = res.ticksScanned;
        }
      }
      const ms = performance.now() - t0;
      row.results["bitrev-linear"] = {
        hits: hitCount,
        total: targets.length,
        avgSteps: hitCount ? Number((sumSteps / hitCount).toFixed(1)) : null,
        maxSteps,
        msPerQuery: Number((ms / targets.length).toFixed(3)),
      };
    }

    // 3. bitrev-dyadic AP-stepped inversion (O(ln p) primality tests, independent of 2^L!)
    {
      const t0 = performance.now();
      let sumTests = 0;
      let maxTests = 0;
      let hitCount = 0;
      let maxPrimeFound = 0n;
      let ordinalMs = 0;
      let ordinalResolved = 0;
      for (const prefix of targets) {
        const targetIdx = prefixToIndex(prefix);
        const res = bitrevInvertAP(targetIdx, L, BigInt(startN), 2000, ZERO_DELTA);
        if (res) {
          hitCount++;
          sumTests += res.primalityTests;
          if (res.primalityTests > maxTests) maxTests = res.primalityTests;
          if (res.prime > maxPrimeFound) maxPrimeFound = res.prime;
          // Measure ordinal lookup cost when p <= 1_000_000 (keeps sieve bounded)
          if (res.prime <= 1000000n) {
            const ot0 = performance.now();
            primeOrdinalLookup(res.prime, BigInt(startN));
            ordinalMs += performance.now() - ot0;
            ordinalResolved++;
          }
        }
      }
      const ms = performance.now() - t0;
      row.results["bitrev-ap"] = {
        hits: hitCount,
        total: targets.length,
        avgSteps: hitCount ? Number((sumTests / hitCount).toFixed(1)) : null,
        maxSteps: maxTests,
        msPerQuery: Number((ms / targets.length).toFixed(3)),
        maxPrimeFound: maxPrimeFound.toString(),
        ordinalResolved,
        avgOrdinalMs: ordinalResolved ? Number((ordinalMs / ordinalResolved).toFixed(3)) : null,
      };
    }

    // 4. ln-v1 linear scan (capped tighter since ivLnBigInt is slow + crawls)
    const lnV1 = PHI_CANDIDATES.find((c) => c.id === "ln-v1");
    {
      const lnCap = Math.min(maxScan, 1500);
      const t0 = performance.now();
      let sumSteps = 0;
      let maxSteps = 0;
      let hitCount = 0;
      for (const prefix of targets) {
        const res = lnV1.findNear(prefix, L, BigInt(startN), lnCap, ZERO_DELTA);
        if (res) {
          hitCount++;
          sumSteps += res.ticksScanned;
          if (res.ticksScanned > maxSteps) maxSteps = res.ticksScanned;
        }
      }
      const ms = performance.now() - t0;
      row.results["ln-v1-linear"] = {
        hits: hitCount,
        total: targets.length,
        cap: lnCap,
        avgSteps: hitCount ? Number((sumSteps / hitCount).toFixed(1)) : null,
        maxSteps,
        msPerQuery: Number((ms / targets.length).toFixed(3)),
      };
    }

    out.push(row);
  }
  return out;
}

function benchmarkForwardThroughput(count = 1000, L = 6) {
  const out = {};
  for (const cand of PHI_CANDIDATES) {
    const t0 = performance.now();
    let checksum = 0n;
    for (let n = 1; n <= count; n++) {
      const p = nthPrime(n);
      checksum ^= cand.cellIndex(BigInt(n), p, L, ZERO_DELTA);
    }
    const ms = performance.now() - t0;
    out[cand.id] = {
      count,
      L,
      totalMs: Number(ms.toFixed(2)),
      usPerEval: Number(((ms * 1000) / count).toFixed(1)),
      checksum: checksum.toString(),
    };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Precompute interactive workbench data bundle (n = 1..2000 for all 4 schemes)
// ---------------------------------------------------------------------------

function buildVizBundle(wakeCatalog, benchmarks) {
  const MAX_N = 2000;
  ensurePrimes(MAX_N);

  const primes = [];
  for (let n = 1; n <= MAX_N; n++) {
    primes.push(Number(nthPrime(n)));
  }

  // Raw float angles θ_n at δ = 0 for fast interactive wheel / histogram / δ-shift in browser
  // (plus exact 16-bit prefix integer for bitrev/weyl/ln/farey).
  const candidateSeries = {};
  for (const cand of PHI_CANDIDATES) {
    const angles = new Array(MAX_N);
    for (let n = 1; n <= MAX_N; n++) {
      const p = nthPrime(n);
      // Round to 6 decimals to keep phi-viz-data.js compact (~100 KB total)
      angles[n - 1] = Number(cand.approxAngle(BigInt(n), p, ZERO_DELTA).toFixed(6));
    }
    candidateSeries[cand.id] = {
      id: cand.id,
      label: cand.label,
      shortLabel: cand.shortLabel,
      color: cand.color,
      supportsDeltaNatively: cand.supportsDeltaNatively,
      note: cand.note,
      angles,
    };
  }

  // Serialized wakes (period 2..6 for crisp circle/zoom overlay)
  const wakes = wakeCatalog
    .filter((w) => w.period <= 6)
    .map((w) => ({
      id: w.id,
      period: w.period,
      loStr: w.loStr,
      hiStr: w.hiStr,
      loFloat: Number(w.loFloat.toFixed(6)),
      hiFloat: Number(w.hiFloat.toFixed(6)),
      internalAddress: w.internalAddress,
    }));

  // Branch presets with tuned cell samples & exact vs perceptual micro-resolution
  const branchPresets = buildBranchPresets().map((bp) => {
    // Precompute exact tuned mapping of all 64 L=6 model cells so the browser Lightcone Inspector
    // shows exact tuned intervals [lo, hi] + perceptual & exact micro landmarks with zero approximation!
    const tunedCellsL4 = [];
    for (let k = 0; k < 16; k++) {
      const prefix = k.toString(2).padStart(4, "0");
      const fakeCand = { id: "preset", cellIndex: () => BigInt(k) };
      const cell = buildMacroCell(fakeCand, 1n, 4, bp.bases, ZERO_DELTA);
      const perc = resolvePerceptualMicro(cell, wakeCatalog, 10);
      const exact = resolveExactMicro(cell, 6);
      tunedCellsL4.push({
        cellIndex: k,
        prefix,
        loFloat: Number(cell.loFloat.toFixed(6)),
        hiFloat: Number(cell.hiFloat.toFixed(6)),
        midFloat: Number(cell.midFloat.toFixed(6)),
        homeWake: perc.homeWake
          ? {
              period: perc.homeWake.period,
              loStr: perc.homeWake.loStr,
              hiStr: perc.homeWake.hiStr,
              internalAddress: perc.homeWake.internalAddress,
            }
          : null,
        lowestContainedWake: perc.lowestContainedWake
          ? {
              period: perc.lowestContainedWake.period,
              loStr: perc.lowestContainedWake.loStr,
              hiStr: perc.lowestContainedWake.hiStr,
              loFloat: Number(perc.lowestContainedWake.loFloat.toFixed(6)),
              hiFloat: Number(perc.lowestContainedWake.hiFloat.toFixed(6)),
              internalAddress: perc.lowestContainedWake.internalAddress,
            }
          : null,
        containedCount: perc.containedWakes.length,
        containedPreview: perc.containedWakes.slice(0, 6).map((w) => ({
          period: w.period,
          loStr: w.loStr,
          hiStr: w.hiStr,
          loFloat: Number(w.loFloat.toFixed(6)),
          hiFloat: Number(w.hiFloat.toFixed(6)),
          internalAddress: w.internalAddress,
        })),
        midpointKneading: perc.midpointKneading,
        midpointInternalPeriods: perc.midpointInternalPeriods,
        exactTotalBytes: exact.totalMatchingBytes,
        exactExamples: exact.examples.map((e) => ({
          label: e.label,
          angleFloat: Number(e.angleFloat.toFixed(6)),
          mateCount: e.mateCount,
          wireBytes: e.wireBytes,
          flatBits: e.flatBits,
        })),
      });
    }
    return {
      id: bp.id,
      label: bp.label,
      baseCount: bp.bases.length,
      basesText:
        bp.bases.length === 0
          ? "[] (untuned #0Timeline)"
          : bp.bases.map((b) => `{0↦${b.B0}, 1↦${b.B1}}`).join(" ∘ "),
      wakeInterval: bp.wakeInterval,
      tunedCellsL4,
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    maxN: MAX_N,
    primes,
    candidates: candidateSeries,
    wakes,
    branches: branchPresets,
    benchmarks,
  };
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

console.log("=== Æsahættr — Multi-Φ Empirical Probe ===\n");

ensurePrimes(60000);
const wakeCatalog = buildWakeCatalog(7);
console.log(`Loaded wake catalog through period 7 (${wakeCatalog.length} Lavaurs root pairs).\n`);

// 1. Uniformity
console.log("1. Bin Uniformity (δ = 0)");
const uniformity = {
  shallowL4: {},
  shallowL6: {},
  deepL4: {},
  deepL6: {},
};
for (const cand of PHI_CANDIDATES) {
  uniformity.shallowL4[cand.id] = computeUniformity(cand, 1, 500, 4);
  uniformity.shallowL6[cand.id] = computeUniformity(cand, 1, 500, 6);
  uniformity.deepL4[cand.id] = computeUniformity(cand, 1000, 500, 4);
  uniformity.deepL6[cand.id] = computeUniformity(cand, 1000, 500, 6);
}
for (const [winName, table] of [
  ["n=1..500, L=4 (16 bins, mean=31.3)", uniformity.shallowL4],
  ["n=1000..1499, L=4 (16 bins, mean=31.3)", uniformity.deepL4],
  ["n=1000..1499, L=6 (64 bins, mean=7.8)", uniformity.deepL6],
]) {
  console.log(`  [${winName}]`);
  for (const cand of PHI_CANDIDATES) {
    const r = table[cand.id];
    console.log(
      `    ${cand.shortLabel.padEnd(14)} min=${String(r.min).padStart(3)}  max=${String(r.max).padStart(3)}  empty=${String(r.emptyBins).padStart(2)}  chi2=${String(r.chi2).padStart(7)}  H=${r.entropy}/${r.maxEntropy}`,
    );
  }
}

// 2. Wake coverage
console.log("\n2. Mandelbrot Wake Coverage (n = 1..500, L = 4, wakes through period 7)");
const wakeCoverage = {};
for (const cand of PHI_CANDIDATES) {
  const wc = computeWakeCoverage(cand, 1, 500, 4, wakeCatalog);
  wakeCoverage[cand.id] = wc;
  console.log(
    `  ${cand.shortLabel.padEnd(14)} distinct home wakes=${wc.distinctHomeWakes}  distinct lowest-contained=${wc.distinctLowestContained}  byPeriod=${JSON.stringify(wc.homeHitsByPeriod)}`,
  );
}

// 3. Inverse-search (all 256 byte tips)
console.log("\n3. Inverse-Search Latency — All 256 Byte Tips (fixed L = 4 & L = 6, plus stepped defaultCellBits)");
const byteInversion = {
  shallowL4: {},
  deepL4: {},
  deepL6: {},
  deepStepped: {},
};
for (const cand of PHI_CANDIDATES) {
  byteInversion.shallowL4[cand.id] = benchmarkByteTipInversion(cand, 1, 4, 2000, "linear");
  byteInversion.deepL4[cand.id] = benchmarkByteTipInversion(cand, 1000, 4, 2000, "linear");
  byteInversion.deepL6[cand.id] = benchmarkByteTipInversion(cand, 1000, 6, 4000, "linear");
  byteInversion.deepStepped[cand.id] = benchmarkSteppedInversion(cand, 1000, 2000);
}
const bitrevCand = PHI_CANDIDATES.find((c) => c.id === "bitrev-dyadic");
byteInversion.shallowL4["bitrev-ap"] = benchmarkByteTipInversion(bitrevCand, 1, 4, 2000, "ap");
byteInversion.deepL4["bitrev-ap"] = benchmarkByteTipInversion(bitrevCand, 1000, 4, 2000, "ap");
byteInversion.deepL6["bitrev-ap"] = benchmarkByteTipInversion(bitrevCand, 1000, 6, 2000, "ap");

for (const [label, bucket] of [
  ["start n=1,    L=4 (16 cells)", byteInversion.shallowL4],
  ["start n=1000, L=4 (16 cells)", byteInversion.deepL4],
  ["start n=1000, L=6 (64 cells)", byteInversion.deepL6],
]) {
  console.log(`  [${label}]`);
  for (const [k, r] of Object.entries(bucket)) {
    console.log(
      `    ${k.padEnd(14)} hits=${String(r.hits).padStart(3)}/256  avg=${String(r.avgSteps ?? "-").padStart(6)}  p95=${String(r.p95Steps ?? "-").padStart(5)}  max=${String(r.maxSteps ?? "-").padStart(5)}  time=${r.elapsedMs}ms`,
    );
  }
}
console.log("  [start n=1000, stepped defaultCellBits(n)]");
for (const [k, r] of Object.entries(byteInversion.deepStepped)) {
  console.log(
    `    ${k.padEnd(14)} hits=${String(r.hits).padStart(3)}/256  avg=${String(r.avgSteps ?? "-").padStart(6)}  p95=${String(r.p95Steps ?? "-").padStart(5)}  max=${String(r.maxSteps ?? "-").padStart(5)}  time=${r.elapsedMs}ms`,
  );
}

// 4. Scaling curve across L = 4, 6, 8, 10, 12
console.log("\n4. Inversion Scaling Curve across L = 4, 6, 8, 10, 12 (start n = 1000, 32 targets each)");
const scalingCurve = benchmarkScalingCurve([4, 6, 8, 10, 12], 32, 1000);
for (const row of scalingCurve) {
  const wl = row.results["weyl-linear"];
  const bl = row.results["bitrev-linear"];
  const ba = row.results["bitrev-ap"];
  const ln = row.results["ln-v1-linear"];
  console.log(
    `  L=${String(row.L).padStart(2)} (${String(row.numBins).padStart(4)} bins) | weyl-lin=${String(wl.avgSteps ?? "-").padStart(7)} (${wl.msPerQuery}ms) | bitrev-lin=${String(bl.avgSteps ?? "-").padStart(7)} (${bl.msPerQuery}ms) | bitrev-AP=${String(ba.avgSteps ?? "-").padStart(5)} MR-tests (${ba.msPerQuery}ms, π(p)=${ba.avgOrdinalMs ?? "n/a"}ms) | ln-v1=${ln.hits}/${ln.total} hits`,
  );
}

// 5. Raw forward throughput
console.log("\n5. Raw Forward Throughput (1,000 evaluations at L = 6)");
const throughput = benchmarkForwardThroughput(1000, 6);
for (const cand of PHI_CANDIDATES) {
  const t = throughput[cand.id];
  console.log(`  ${cand.shortLabel.padEnd(14)} ${t.totalMs} ms total  (${t.usPerEval} µs/eval)`);
}

// 6. Emit workbench data bundle
const benchmarks = {
  uniformity,
  wakeCoverage,
  byteInversion: {
    shallowL4: byteInversion.shallowL4,
    deepL4: byteInversion.deepL4,
    deepL6: byteInversion.deepL6,
    deepStepped: byteInversion.deepStepped,
  },
  scalingCurve,
  throughput,
};

const vizBundle = buildVizBundle(wakeCatalog, benchmarks);
const outJsPath = join(SCRIPTS_DIR, "phi-viz-data.js");
await writeFile(
  outJsPath,
  `// Auto-generated by scripts/phi-probe.mjs — do not edit by hand.\nwindow.AESA_PHI_VIZ = ${JSON.stringify(vizBundle)};\n`,
  "utf8",
);
console.log(`\nWrote visual workbench dataset -> ${outJsPath}`);
console.log(`Open ${join(SCRIPTS_DIR, "phi-viz.html")} in any browser to inspect visually.`);
