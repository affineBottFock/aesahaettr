#!/usr/bin/env bash
# Chronoscope — Fresh-checkout offline §1–§4 showcase (zero network, zero backend).
#
# Runs the entire verifiable inquiry & selective re-evaluation loop end-to-end:
#   §1  Raw comparison + separate versioned normalized reading (HRA §11, HRA §6, withheld Scotland §57)
#   §2  Agent A single-shard discovery (`reciprocal-delta-v1` on `ukpga-1998` only)
#   §3  Agent B multi-shard resolution + deduplicated CAR export (`ukpga-1998`, `ukpga-2018`, `uksi-2011`)
#   §3  Agent C offline verification & replay (ZERO atlas access!) + delta transfer replay
#   §4  Corpus Two (`repo-aesa` capability graph) + Observer-owned selective re-evaluation
#       (relevant -> prompts only 1 affected capability; duplicate/unrelated -> 0; contradictory -> preserves history)
#
# Run from the package directory (e.g. `mvp-0/`):
#   ./scripts/demo-chronoscope-offline.sh

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
MVP_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
PKG_DIR="$(basename "${MVP_DIR}")"
FIXTURE="${MVP_DIR}/fixtures/chronoscope-uk-mini"
WORK_DIR="$(mktemp -d "${TMPDIR:-/tmp}/chronoscope-demo-XXXXXX")"
trap 'rm -rf "${WORK_DIR}"' EXIT

cd "${MVP_DIR}"

echo "=== §1. Section comparison controls on offline fixture ==="
echo "--- HRA §11 (formatting-only control) ---"
node scripts/query-uk.mjs compare "ukpga/1998/42#section-11" \
  --atlas "${FIXTURE}/ukpga" --normalize

echo "--- HRA §6 (omission-marker control) ---"
node scripts/query-uk.mjs compare "ukpga/1998/42#section-6" \
  --atlas "${FIXTURE}/ukpga" --normalize

echo "--- Scotland §57 (withheld enacted input -> incomplete, never inferred deletion) ---"
node scripts/query-uk.mjs compare "ukpga/1998/46#section-57" \
  --atlas "${FIXTURE}/ukpga" --withhold-from --normalize

echo ""
echo "=== §2. Agent A — Single-shard discovery on ukpga-1998 only ==="
node scripts/probe-parallels.mjs \
  --atlas "${FIXTURE}/ukpga" \
  --slice ukpga-1998 \
  --inquiries-out "${WORK_DIR}/agent-a-inquiries.jsonl" \
  --summary-only

echo ""
echo "=== §3a. Agent B — Multi-shard resolution + deduplicated CAR export ==="
node scripts/resolve-inquiry.mjs resolve \
  --atlas "${FIXTURE}" \
  --inquiry "${WORK_DIR}/agent-a-inquiries.jsonl" \
  --subject-uri "ukpga/1998/46#section-57" \
  --out-car "${WORK_DIR}/evidence.car" \
  --out-recipe "${WORK_DIR}/evidence.recipe.json"

echo ""
echo "=== §3b. Agent C — Offline verification & replay (ZERO atlas access) ==="
node scripts/resolve-inquiry.mjs replay \
  --car "${WORK_DIR}/evidence.car" \
  --recipe "${WORK_DIR}/evidence.recipe.json" \
  --roots "${FIXTURE}/pinned-roots.json" \
  --inquiry "${WORK_DIR}/agent-a-inquiries.jsonl" \
  --subject-uri "ukpga/1998/46#section-57"

echo ""
echo "=== §3c. Agent C — Delta transfer replay (C already holds Scotland §57 blocks) ==="
node scripts/query-uk.mjs receipt "ukpga/1998/46#section-57" \
  --atlas "${FIXTURE}/ukpga" \
  --variant enacted \
  --out "${WORK_DIR}/c-local.car" \
  --json > /dev/null

node scripts/resolve-inquiry.mjs resolve \
  --atlas "${FIXTURE}" \
  --inquiry "${WORK_DIR}/agent-a-inquiries.jsonl" \
  --subject-uri "ukpga/1998/46#section-57" \
  --have-car "${WORK_DIR}/c-local.car" \
  --out-delta-car "${WORK_DIR}/evidence-delta.car" \
  --out-recipe "${WORK_DIR}/evidence-delta.recipe.json"

node scripts/resolve-inquiry.mjs replay \
  --car "${WORK_DIR}/evidence-delta.car" \
  --local-car "${WORK_DIR}/c-local.car" \
  --recipe "${WORK_DIR}/evidence-delta.recipe.json" \
  --roots "${FIXTURE}/pinned-roots.json" \
  --inquiry "${WORK_DIR}/agent-a-inquiries.jsonl" \
  --subject-uri "ukpga/1998/46#section-57"

echo ""
echo "=== §4a. Corpus Two — Repository capability graph (starting with 0a) ==="
node scripts/chronoscope-repo.mjs graph cap:0a-graph --strict

echo ""
echo "=== §4b. Observer-owned selective re-evaluation (relevant / duplicate / unrelated / contradictory) ==="
LEDGER="${WORK_DIR}/observer-ledger.json"
node scripts/chronoscope-repo.mjs seed-ledger --ledger "${LEDGER}" --strict
node scripts/chronoscope-repo.mjs observe --ledger "${LEDGER}" \
  --subject "repo:file:${PKG_DIR}/civic/compare.ts" \
  --cid "bafkrei_demo_compare_v2" \
  --summary "Simulated edit to compare.ts"
node scripts/chronoscope-repo.mjs observe --ledger "${LEDGER}" \
  --subject "repo:file:${PKG_DIR}/civic/compare.ts" \
  --cid "bafkrei_demo_compare_v2" \
  --summary "Duplicate replay of same compare.ts observation"
node scripts/chronoscope-repo.mjs observe --ledger "${LEDGER}" \
  --subject "repo:file:${PKG_DIR}/UNTRACKED.md" \
  --cid "bafkrei_demo_unrelated" \
  --summary "Unrelated file change"
node scripts/chronoscope-repo.mjs observe --ledger "${LEDGER}" \
  --subject "repo:file:${PKG_DIR}/civic/compare.ts" \
  --cid "bafkrei_demo_compare_refuted" \
  --status refuted \
  --contradicts "bafkrei_demo_compare_v2" \
  --summary "Regression check refuted compare.ts v2 (historical conclusions preserved)"

echo ""
echo "OK: offline Chronoscope §1-§4 demo passed end-to-end."
