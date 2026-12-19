/**
 * Chronoscope §4 — Corpus Two: Repository Capability-to-Test Adapter
 * (`chronoscope/repo-corpus.ts`).
 *
 * Connects the four concrete layers inside THIS repository:
 *   1. Documented capability (`CHRONOSCOPE.md` capability anchors)
 *   2. Implementation module (`<pkgDir>/civic/*.ts`, `<pkgDir>/chronoscope/*.ts`)
 *   3. CLI observation (`<pkgDir>/scripts/*.mjs`, `<pkgDir>/scripts/*.sh`)
 *   4. Regression test (`<pkgDir>/tests/vectors/*.test.ts`)
 *
 * Portable across both the public repository layout (`mvp-0/`) and arbitrary
 * local package directory names by resolving the active package directory
 * relative to `repoRoot`.
 *
 * Built deterministically from exact file bytes (content-addressed via raw CIDv1)
 * and literal import / path references — zero LLM, zero network, zero hidden state.
 * Also supports converting any capability chain into an `ObserverConclusionV1`
 * premise set so a change in an implementation file, CLI script, or doc item
 * prompts ONLY the affected capability conclusions!
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, normalize, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  CODEC_DAG_JSON,
  CODEC_RAW,
  canonicalJson,
  cidV1BytesFromDigest,
  encodeCidV1String,
  sha256Sync,
} from "../storage/cid-codec.ts";
import type {
  CorpusAdapterV1,
  CorpusEdgeV1,
  CorpusGraphReportV1,
  CorpusNodeKind,
  CorpusNodeV1,
  CorpusSearchHitV1,
  CorpusSearchResultV1,
} from "./adapter.ts";
import type { PremiseRef } from "./observer.ts";

export const REPO_CORPUS_ID = "repo-aesa" as const;
export const REPO_SNAPSHOT_TYPE = "aesa-chronoscope-repo-snapshot-v1" as const;

export interface CapabilityChainSpec {
  readonly id: string;
  readonly title: string;
  /** Markdown document containing the documented capability (relative to repoRoot). */
  readonly docPath: string;
  /** Literal substring expected in `docPath` to witness the documented capability. */
  readonly docAnchor: string;
  /** Implementation module paths relative to repoRoot. */
  readonly implementations: readonly string[];
  /** CLI scripts relative to repoRoot. */
  readonly cliScripts: readonly string[];
  /** Regression test files relative to repoRoot. */
  readonly regressionTests: readonly string[];
  /** Optional CLI command description for human/agent replay. */
  readonly cliCommand?: string;
}

const MODULE_PKG_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * Detect the package subdirectory (`mvp-0` in public releases, the active
 * package directory hosting this module, `.` if `chronoscope/` lives at the
 * root, or the first direct child directory containing `chronoscope/repo-corpus.ts`)
 * for a given `repoRoot`.
 */
export function detectRepoPackageDir(repoRoot: string): string {
  const absRoot = resolve(repoRoot);
  if (existsSync(join(absRoot, "mvp-0", "chronoscope", "repo-corpus.ts"))) {
    return "mvp-0";
  }
  const relFromRoot = relative(absRoot, MODULE_PKG_DIR).replace(/\\/g, "/");
  if (
    relFromRoot &&
    relFromRoot !== "." &&
    !relFromRoot.startsWith("..") &&
    !isAbsolute(relFromRoot) &&
    existsSync(join(absRoot, relFromRoot, "chronoscope", "repo-corpus.ts"))
  ) {
    return relFromRoot;
  }
  if (existsSync(join(absRoot, "chronoscope", "repo-corpus.ts"))) {
    return ".";
  }
  try {
    const entries = readdirSync(absRoot, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.name.startsWith(".") && e.name !== "node_modules")
      .map((e) => e.name)
      .sort();
    for (const dir of entries) {
      if (existsSync(join(absRoot, dir, "chronoscope", "repo-corpus.ts"))) {
        return dir;
      }
    }
  } catch {
    // Fall through to default when repoRoot is unreadable or does not exist yet.
  }
  return "mvp-0";
}

function joinPkgPath(pkgDir: string, rel: string): string {
  return pkgDir === "." ? rel : `${pkgDir}/${rel}`;
}

/**
 * Build the default Chronoscope capability chains (`0a`–`4`) anchored in
 * public `CHRONOSCOPE.md` and rooted at `pkgDir` (defaults to `mvp-0`).
 */
export function buildDefaultChronoscopeCapabilities(
  pkgDir = "mvp-0",
): readonly CapabilityChainSpec[] {
  const p = (rel: string) => joinPkgPath(pkgDir, rel);
  return [
    {
      id: "cap:0a-graph",
      title: "0a · Graph — Split graph hydration & CID check without silent empty answers",
      docPath: "CHRONOSCOPE.md",
      docAnchor: "`cap:0a-graph`",
      implementations: [p("civic/atlas-reader.ts")],
      cliScripts: [p("scripts/query-uk.mjs")],
      regressionTests: [p("tests/vectors/uk-atlas-reader.test.ts")],
      cliCommand: "node scripts/query-uk.mjs graph ukpga/1998/42 --limit 1 --json",
    },
    {
      id: "cap:0c-versions",
      title: "0c · Versions — Revised + enacted single-hop resolution without substitution",
      docPath: "CHRONOSCOPE.md",
      docAnchor: "`cap:0c-versions`",
      implementations: [p("civic/versions.ts"), p("civic/atlas-reader.ts")],
      cliScripts: [p("scripts/query-uk.mjs")],
      regressionTests: [p("tests/vectors/uk-atlas-reader.test.ts")],
      cliCommand: "node scripts/query-uk.mjs section ukpga/1998/46#section-57 --variant enacted --json",
    },
    {
      id: "cap:0d-receipt",
      title: "0d · Receipt — Offline single-section verification against caller-pinned root",
      docPath: "CHRONOSCOPE.md",
      docAnchor: "`cap:0d-receipt`",
      implementations: [p("civic/receipt.ts"), p("civic/atlas-reader.ts")],
      cliScripts: [p("scripts/query-uk.mjs")],
      regressionTests: [p("tests/vectors/uk-atlas-reader.test.ts")],
      cliCommand: "node scripts/query-uk.mjs verify <receipt.car> <uri> --root <cid> --json",
    },
    {
      id: "cap:1-compare",
      title: "1 · Raw before/after comparison + separate versioned normalized reading",
      docPath: "CHRONOSCOPE.md",
      docAnchor: "`cap:1-compare`",
      implementations: [p("civic/compare.ts"), p("civic/atlas-reader.ts")],
      cliScripts: [p("scripts/query-uk.mjs")],
      regressionTests: [p("tests/vectors/uk-atlas-compare.test.ts")],
      cliCommand: "node scripts/query-uk.mjs compare ukpga/1998/42#section-11 --normalize --json",
    },
    {
      id: "cap:2-reciprocal-delta",
      title: "2 · Frozen reciprocal-delta-v1 JSONL probe & non-executing inquiries",
      docPath: "CHRONOSCOPE.md",
      docAnchor: "`cap:2-reciprocal-delta`",
      implementations: [p("civic/reciprocal-delta.ts")],
      cliScripts: [p("scripts/probe-parallels.mjs")],
      regressionTests: [p("tests/vectors/uk-reciprocal-delta.test.ts")],
      cliCommand: "node scripts/probe-parallels.mjs --slice ukpga-1998 --summary-only",
    },
    {
      id: "cap:3-evidence-package",
      title: "3 · Multi-shard inquiry resolution, deduplicated CAR export & offline replay",
      docPath: "CHRONOSCOPE.md",
      docAnchor: "`cap:3-evidence-package`",
      implementations: [p("civic/evidence-package.ts")],
      cliScripts: [p("scripts/resolve-inquiry.mjs"), p("scripts/demo-chronoscope-offline.sh")],
      regressionTests: [p("tests/vectors/uk-evidence-package.test.ts")],
      cliCommand: "./scripts/demo-chronoscope-offline.sh",
    },
    {
      id: "cap:4-observer-ledger",
      title: "4 · Observer-owned premise -> dependent selective re-evaluation & repo corpus",
      docPath: "CHRONOSCOPE.md",
      docAnchor: "`cap:4-observer-ledger`",
      implementations: [
        p("chronoscope/observer.ts"),
        p("chronoscope/adapter.ts"),
        p("chronoscope/repo-corpus.ts"),
      ],
      cliScripts: [p("scripts/chronoscope-repo.mjs")],
      regressionTests: [p("tests/vectors/chronoscope-observer.test.ts")],
      cliCommand: "node scripts/chronoscope-repo.mjs graph cap:0a-graph --json",
    },
  ];
}

/**
 * Default Chronoscope capabilities (`0a`–`4`) using public `mvp-0` paths.
 * `RepoCorpusAdapter.scanRepository(repoRoot)` automatically detects the
 * active package subdirectory when no custom capability list is supplied.
 */
export const DEFAULT_CHRONOSCOPE_CAPABILITIES: readonly CapabilityChainSpec[] =
  buildDefaultChronoscopeCapabilities("mvp-0");

function computeRawCid(bytes: Uint8Array): string {
  return encodeCidV1String(cidV1BytesFromDigest(sha256Sync(bytes), CODEC_RAW));
}

function computeDagJsonCid(value: unknown): string {
  const bytes = new TextEncoder().encode(canonicalJson(value));
  return encodeCidV1String(cidV1BytesFromDigest(sha256Sync(bytes), CODEC_DAG_JSON));
}

function tokenizeQuery(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 2);
}

/**
 * Extract relative JS/TS import specifiers and referenced script filenames from a source file.
 */
function extractStaticReferences(
  repoRoot: string,
  fileRelPath: string,
  content: string,
  pkgDir: string,
): Array<{ readonly targetRelPath: string; readonly evidence: string }> {
  const refs: Array<{ readonly targetRelPath: string; readonly evidence: string }> = [];
  const fileDir = dirname(resolve(repoRoot, fileRelPath));
  const seen = new Set<string>();

  // 1. Static ES import / export from "..."
  const importRe = /\b(?:import|export)\s+(?:[^'"]*?\s+from\s+)?["'](\.[^"']+)["']/g;
  for (const m of content.matchAll(importRe)) {
    const spec = m[1]!;
    const resolvedAbs = resolve(fileDir, spec);
    const rel = normalize(relative(repoRoot, resolvedAbs)).replace(/\\/g, "/");
    if (!seen.has(rel)) {
      seen.add(rel);
      refs.push({ targetRelPath: rel, evidence: `import "${spec}"` });
    }
  }

  // 2. new URL("...", import.meta.url) — used by CLI vector tests to spawn real scripts!
  const urlRe = /new\s+URL\(\s*["'](\.[^"']+)["']\s*,\s*import\.meta\.url\s*\)/g;
  for (const m of content.matchAll(urlRe)) {
    const spec = m[1]!;
    const resolvedAbs = resolve(fileDir, spec);
    const rel = normalize(relative(repoRoot, resolvedAbs)).replace(/\\/g, "/");
    if (!seen.has(rel)) {
      seen.add(rel);
      refs.push({ targetRelPath: rel, evidence: `new URL("${spec}", import.meta.url)` });
    }
  }

  // 3. Direct script mentions inside shell demos (`node scripts/<name>.mjs`)
  const shRe = /\bnode\s+(scripts\/[a-zA-Z0-9._-]+\.(?:mjs|ts|js))/g;
  for (const m of content.matchAll(shRe)) {
    const rel = joinPkgPath(pkgDir, m[1]!);
    if (!seen.has(rel)) {
      seen.add(rel);
      refs.push({ targetRelPath: rel, evidence: `shell invokes ${m[1]!}` });
    }
  }

  return refs;
}

export interface RepoCorpusSnapshotV1 {
  readonly version: 1;
  readonly type: typeof REPO_SNAPSHOT_TYPE;
  readonly corpusId: typeof REPO_CORPUS_ID;
  readonly nodes: readonly CorpusNodeV1[];
  readonly edges: readonly CorpusEdgeV1[];
  readonly snapshotCid: string;
}

export class RepoCorpusAdapter implements CorpusAdapterV1 {
  readonly corpusId = REPO_CORPUS_ID;
  readonly snapshotCid: string;
  readonly snapshot: RepoCorpusSnapshotV1;

  private readonly nodeById = new Map<string, CorpusNodeV1>();
  private readonly outboundById = new Map<string, CorpusEdgeV1[]>();
  private readonly inboundById = new Map<string, CorpusEdgeV1[]>();
  private readonly textById = new Map<string, string>();

  private constructor(
    snapshot: RepoCorpusSnapshotV1,
    textById: Map<string, string>,
  ) {
    this.snapshot = snapshot;
    this.snapshotCid = snapshot.snapshotCid;
    this.textById = textById;

    for (const n of snapshot.nodes) {
      this.nodeById.set(n.id, n);
    }
    for (const e of snapshot.edges) {
      let out = this.outboundById.get(e.fromId);
      if (!out) {
        out = [];
        this.outboundById.set(e.fromId, out);
      }
      out.push(e);
      let inc = this.inboundById.get(e.toId);
      if (!inc) {
        inc = [];
        this.inboundById.set(e.toId, inc);
      }
      inc.push(e);
    }
  }

  static scanRepository(
    repoRoot: string,
    capabilities?: readonly CapabilityChainSpec[],
  ): RepoCorpusAdapter {
    const absRoot = resolve(repoRoot);
    const pkgDir = detectRepoPackageDir(absRoot);
    const caps = capabilities ?? buildDefaultChronoscopeCapabilities(pkgDir);
    const nodes = new Map<string, CorpusNodeV1>();
    const edges: CorpusEdgeV1[] = [];
    const edgeKeys = new Set<string>();
    const textById = new Map<string, string>();
    const fileContentCache = new Map<string, { readonly cid: string; readonly text: string } | null>();

    function readRepoFile(relPath: string): { readonly cid: string; readonly text: string } | null {
      const norm = normalize(relPath).replace(/\\/g, "/");
      if (fileContentCache.has(norm)) return fileContentCache.get(norm)!;
      const abs = resolve(absRoot, norm);
      if (!existsSync(abs)) {
        fileContentCache.set(norm, null);
        return null;
      }
      const bytes = readFileSync(abs);
      const entry = {
        cid: computeRawCid(new Uint8Array(bytes)),
        text: bytes.toString("utf8"),
      };
      fileContentCache.set(norm, entry);
      return entry;
    }

    function addEdge(edge: CorpusEdgeV1) {
      const k = `${edge.fromId}|${edge.relation}|${edge.toId}`;
      if (edgeKeys.has(k)) return;
      edgeKeys.add(k);
      edges.push(edge);
    }

    function ensureFileNode(relPath: string, kind: CorpusNodeKind): string {
      const norm = normalize(relPath).replace(/\\/g, "/");
      const id = `file:${norm}`;
      if (nodes.has(id)) return id;
      const loaded = readRepoFile(norm);
      const node: CorpusNodeV1 = {
        id,
        corpusId: REPO_CORPUS_ID,
        kind,
        title: norm,
        path: norm,
        contentCid: loaded ? loaded.cid : null,
        status: loaded ? "witnessed" : "missing",
        metadata: {
          byteLength: loaded ? Buffer.byteLength(loaded.text, "utf8") : 0,
        },
      };
      nodes.set(id, node);
      if (loaded) textById.set(id, `${norm}\n${loaded.text}`);
      return id;
    }

    // Build nodes & edges for every declared capability chain
    for (const cap of caps) {
      const docLoaded = readRepoFile(cap.docPath);
      const anchorFound = Boolean(docLoaded && docLoaded.text.includes(cap.docAnchor));
      const docLineNumber =
        docLoaded && anchorFound
          ? docLoaded.text.slice(0, docLoaded.text.indexOf(cap.docAnchor)).split("\n").length
          : null;

      const capNode: CorpusNodeV1 = {
        id: cap.id,
        corpusId: REPO_CORPUS_ID,
        kind: "doc_capability",
        title: cap.title,
        path: cap.docPath,
        contentCid: docLoaded && anchorFound ? docLoaded.cid : null,
        status: docLoaded && anchorFound ? "witnessed" : "missing",
        metadata: {
          docAnchor: cap.docAnchor,
          anchorFound,
          docLineNumber,
          cliCommand: cap.cliCommand ?? null,
        },
      };
      nodes.set(cap.id, capNode);
      textById.set(
        cap.id,
        `${cap.id} ${cap.title} ${cap.docPath} ${cap.docAnchor} ${cap.cliCommand ?? ""}`,
      );

      for (const implPath of cap.implementations) {
        const implId = ensureFileNode(implPath, "implementation");
        addEdge({
          fromId: cap.id,
          toId: implId,
          relation: "implemented_by",
          evidence: `declared capability "${cap.id}" -> ${implPath}`,
        });
      }

      for (const cliPath of cap.cliScripts) {
        const cliId = ensureFileNode(cliPath, "cli_command");
        addEdge({
          fromId: cap.id,
          toId: cliId,
          relation: "observed_via_cli",
          evidence: cap.cliCommand ?? `CLI script ${cliPath}`,
        });
      }

      for (const testPath of cap.regressionTests) {
        const testId = ensureFileNode(testPath, "regression_test");
        addEdge({
          fromId: cap.id,
          toId: testId,
          relation: "verified_by_test",
          evidence: `regression test ${testPath}`,
        });
      }
    }

    // Automatically discover concrete static edges between CLI scripts, tests, and implementation files
    for (const node of [...nodes.values()]) {
      if (!node.path || node.kind === "doc_capability" || node.status !== "witnessed") continue;
      const loaded = readRepoFile(node.path);
      if (!loaded) continue;
      const refs = extractStaticReferences(absRoot, node.path, loaded.text, pkgDir);
      for (const ref of refs) {
        const targetId = `file:${ref.targetRelPath}`;
        const targetNode = nodes.get(targetId);
        if (!targetNode) continue;
        const relation =
          node.kind === "regression_test" && targetNode.kind === "cli_command"
            ? "exercises_cli"
            : node.kind === "regression_test"
              ? "tests_module"
              : node.kind === "cli_command"
                ? "invokes_module"
                : "imports_module";
        addEdge({
          fromId: node.id,
          toId: targetId,
          relation,
          evidence: ref.evidence,
        });
      }
    }

    const sortedNodes = [...nodes.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
    const sortedEdges = [...edges].sort((a, b) => {
      const ka = `${a.fromId}|${a.relation}|${a.toId}`;
      const kb = `${b.fromId}|${b.relation}|${b.toId}`;
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });

    const unsignedSnap = {
      version: 1 as const,
      type: REPO_SNAPSHOT_TYPE,
      corpusId: REPO_CORPUS_ID,
      nodes: sortedNodes,
      edges: sortedEdges,
    };
    const snapshot: RepoCorpusSnapshotV1 = {
      ...unsignedSnap,
      snapshotCid: computeDagJsonCid(unsignedSnap),
    };

    return new RepoCorpusAdapter(snapshot, textById);
  }

  listNodes(kind?: CorpusNodeKind): readonly CorpusNodeV1[] {
    if (!kind) return this.snapshot.nodes;
    return this.snapshot.nodes.filter((n) => n.kind === kind);
  }

  getNode(id: string): CorpusNodeV1 | null {
    return this.nodeById.get(id) ?? null;
  }

  graph(id: string): CorpusGraphReportV1 {
    const node = this.nodeById.get(id) ?? null;
    const outbound = this.outboundById.get(id) ?? [];
    const inbound = this.inboundById.get(id) ?? [];
    const missingTargets: string[] = [];
    for (const e of outbound) {
      const t = this.nodeById.get(e.toId);
      if (!t || t.status === "missing") missingTargets.push(e.toId);
    }
    return {
      corpusId: this.corpusId,
      snapshotCid: this.snapshotCid,
      focusId: id,
      node,
      outbound,
      inbound,
      missingTargets: [...new Set(missingTargets)].sort(),
    };
  }

  search(query: string, limit = 10): CorpusSearchResultV1 {
    const qTokens = tokenizeQuery(query);
    const hits: CorpusSearchHitV1[] = [];
    if (qTokens.length > 0) {
      for (const node of this.snapshot.nodes) {
        const hay = (this.textById.get(node.id) ?? `${node.id} ${node.title}`).toLowerCase();
        const titleLow = node.title.toLowerCase();
        let score = 0;
        for (const t of qTokens) {
          if (titleLow.includes(t)) score += 3;
          else if (hay.includes(t)) score += 1;
        }
        if (score > 0) {
          hits.push({
            id: node.id,
            kind: node.kind,
            title: node.title,
            score,
            contentCid: node.contentCid,
          });
        }
      }
      hits.sort((a, b) => b.score - a.score || (a.id < b.id ? -1 : 1));
    }
    return {
      corpusId: this.corpusId,
      snapshotCid: this.snapshotCid,
      searchedNodes: this.snapshot.nodes.length,
      totalNodes: this.snapshot.nodes.length,
      hits: hits.slice(0, limit),
    };
  }

  toPremiseRef(id: string): PremiseRef {
    const node = this.nodeById.get(id);
    const kind =
      node?.kind === "cli_command"
        ? "cli_observation"
        : node?.kind === "regression_test"
          ? "test_observation"
          : "repo_artifact";
    return {
      subjectKey: `repo:${id}`,
      kind,
      corpusId: this.corpusId,
      contentCid: node?.contentCid ?? null,
      status: node?.status === "witnessed" ? "witnessed" : "missing",
    };
  }

  /**
   * Collect the complete premise list for a capability conclusion (doc anchor +
   * every linked implementation module, CLI script, and regression test).
   * Enables observer-owned selective re-evaluation: touching one file only
   * prompts the capabilities whose premise list includes that file!
   */
  capabilityPremises(capabilityId: string): readonly PremiseRef[] {
    const g = this.graph(capabilityId);
    if (!g.node) throw new Error(`Unknown capability "${capabilityId}"`);
    const ids = new Set<string>([capabilityId]);
    for (const e of g.outbound) ids.add(e.toId);
    return [...ids].sort().map((id) => this.toPremiseRef(id));
  }
}
