#!/usr/bin/env node
/**
 * Check or fix LaTeX math syntax across Markdown files so math renders cleanly
 * in BOTH Obsidian and GitHub Flavored Markdown (GFM).
 *
 * Rules enforced outside fenced code blocks (` ``` ` / `~~~`) and inline code:
 *   1. No `\(` / `\)` or `\[` / `\]` delimiters — use `$ ... $` and `$$ ... $$`
 *      (universally supported by Obsidian, KaTeX, MathJax, and GitHub).
 *   2. Inside inline `$...$` math, no bare `\_` / `_` emphasis collision on GFM
 *      when multiple underscores appear in one line:
 *      - In `prose/` (Obsidian vault): pure `$ ... $` and `$$ ... $$` (Obsidian
 *        does NOT support GitHub's `` $`...`$ `` syntax).
 *      - In public GitHub docs (`README.md`, `PAPER.md`, `CHRONOSCOPE.md`,
 *        `docs/`, `spec/`): warn/fix bare `$...$` containing
 *        multiple `_` on the same line or `_` next to punctuation where GFM's
 *        emphasis parser can eat underscores — or convert `\(`/`\[` to `$`/`$$`
 *        (and wrap tricky GFM inline math in `` $`...`$ `` if `--gfm` is passed).
 *
 * Usage:
 *   node scripts/fix-math-md.mjs --check [paths...]
 *   node scripts/fix-math-md.mjs --fix   [paths...]
 */

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../..");

const SKIP_DIRS = new Set([
  ".git",
  "node_modules",
  ".build",
  ".release-rehearsal-public",
  "dist",
  "site",
  "fixtures",
]);

function walkMarkdown(target) {
  const out = [];
  const st = statSync(target);
  if (st.isFile()) {
    if (target.endsWith(".md")) out.push(target);
    return out;
  }
  for (const ent of readdirSync(target, { withFileTypes: true })) {
    if (SKIP_DIRS.has(ent.name)) continue;
    const p = join(target, ent.name);
    if (ent.isDirectory()) out.push(...walkMarkdown(p));
    else if (ent.name.endsWith(".md")) out.push(p);
  }
  return out;
}

/**
 * Normalize LaTeX delimiters in a Markdown string, strictly preserving fenced
 * code blocks and inline backtick spans.
 *
 * - Converts `\[ ... \]` (single-line or multi-line) -> `$$ ... $$`
 * - Converts `\( ... \)` -> `$ ... $`
 * - For public GitHub Markdown (`isGitHubDoc = true`), also detects bare `$...$`
 *   inline math that contains `_` alongside another `_` on the same line (the
 *   classic GFM emphasis-eats-subscript bug) and flags/fixes it to `` $`...`$ ``.
 */
export function processMarkdownMath(text, { isGitHubDoc = false } = {}) {
  const issues = [];
  const lines = text.split("\n");
  const outLines = [];

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;

  // Track whether we are inside a multi-line `\[` ... `\]` block
  let inBracketMath = false;

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const lineNum = i + 1;

    // Detect fenced code block open/close (``` or ~~~)
    const fenceMatch = line.match(/^\s{0,3}(`{3,}|~{3,})/);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
      } else if (marker[0] === fenceChar && marker.length >= fenceLen && /^\s{0,3}(`{3,}|~{3,})\s*$/.test(line)) {
        inFence = false;
      }
      outLines.push(line);
      continue;
    }

    if (inFence) {
      outLines.push(line);
      continue;
    }

    // Handle standalone `\[` and `\]` lines (preserving blockquote prefix like `> `)
    const openBlockOnly = line.match(/^(\s*(?:>\s*)*)\\\[\s*$/);
    if (openBlockOnly) {
      inBracketMath = true;
      issues.push({ line: lineNum, kind: "latex_bracket_display", detail: "\\[ -> $$" });
      outLines.push(`${openBlockOnly[1]}$$`);
      continue;
    }
    const closeBlockOnly = line.match(/^(\s*(?:>\s*)*)\\\]\s*$/);
    if (closeBlockOnly) {
      inBracketMath = false;
      issues.push({ line: lineNum, kind: "latex_bracket_display", detail: "\\] -> $$" });
      outLines.push(`${closeBlockOnly[1]}$$`);
      continue;
    }

    // Split line by inline backtick spans so we never touch code spans or $`...`$
    // Match `$` + backtick span as one atomic unit OR plain backtick span as one atomic unit.
    const tokens = [];
    let pos = 0;
    while (pos < line.length) {
      // Check for GitHub $`...`$ math span
      if (line[pos] === "$" && line[pos + 1] === "`") {
        const end = line.indexOf("`$", pos + 2);
        if (end !== -1) {
          tokens.push({ type: "code", text: line.slice(pos, end + 2) });
          pos = end + 2;
          continue;
        }
      }
      // Check for inline code span `...` (handles multi-backtick spans)
      if (line[pos] === "`") {
        let ticks = 0;
        while (line[pos + ticks] === "`") ticks++;
        const delim = "`".repeat(ticks);
        const end = line.indexOf(delim, pos + ticks);
        if (end !== -1) {
          tokens.push({ type: "code", text: line.slice(pos, end + ticks) });
          pos = end + ticks;
          continue;
        }
      }
      // Accumulate plain text until next ` or $`
      let next = pos + 1;
      while (next < line.length && line[next] !== "`" && !(line[next] === "$" && line[next + 1] === "`")) {
        next++;
      }
      tokens.push({ type: "text", text: line.slice(pos, next) });
      pos = next;
    }

    // Rewrite `\[...\]` and `\(...\)` in text tokens only
    let rewrittenLine = "";
    for (const tok of tokens) {
      if (tok.type === "code") {
        rewrittenLine += tok.text;
        continue;
      }
      let t = tok.text;
      // Inline display math \[ ... \] on one line
      t = t.replace(/\\\[([^\n]+?)\\\]/g, (_m, inner) => {
        issues.push({ line: lineNum, kind: "latex_bracket_display", detail: "\\[...\\] -> $$...$$" });
        return `$$${inner.trim()}$$`;
      });
      // Inline math \( ... \)
      t = t.replace(/\\\((.+?)\\\)/g, (_m, inner) => {
        issues.push({ line: lineNum, kind: "latex_paren_inline", detail: "\\(...\\) -> $...$" });
        return `$${inner.trim()}$`;
      });
      rewrittenLine += t;
    }

    // For public GitHub docs, check if bare `$...$` inline math contains `_`
    // and there are 2+ underscores across bare inline math / line text (GFM italic bug).
    if (isGitHubDoc && !inBracketMath && !rewrittenLine.trim().startsWith("$$")) {
      // Find bare inline `$...$` (not `$$`, not `$` followed by space or digit currency like `$2–4B`, not $`...`$)
      // Re-scan text segments only
      const bareMathRe = /(?<!\\|\$)\$(?!\$|`|\s)([^$\n]+?)(?<!\s|\\)\$(?!\$)/g;
      const matches = [...rewrittenLine.matchAll(bareMathRe)];
      const hasRiskyUnderscore = matches.some((m) => {
        const body = m[1];
        // Ignore currency like $2–4B or $5
        if (/^\d/.test(body) && !/[\\^_{}]/.test(body)) return false;
        return body.includes("_");
      });
      // Count total underscores in non-code portions of the line
      if (hasRiskyUnderscore) {
        let totalUnderscores = 0;
        for (const m of matches) {
          const u = m[1].match(/_/g);
          if (u) totalUnderscores += u.length;
        }
        // GFM's emphasis parser breaks whenever there are >=2 underscores in a paragraph/line
        // (e.g. `$\mathbb{Z}_2$` and `$\widehat{\mathbb{Z}}_{\text{odd}}$` on one line,
        // or two subscripts in one formula like `$a_1 + a_2$`).
        if (totalUnderscores >= 2) {
          // Only rewrite tokens outside code spans
          const rebuilt = [];
          let p = 0;
          while (p < rewrittenLine.length) {
            if (rewrittenLine[p] === "$" && rewrittenLine[p + 1] === "`") {
              const end = rewrittenLine.indexOf("`$", p + 2);
              if (end !== -1) {
                rebuilt.push(rewrittenLine.slice(p, end + 2));
                p = end + 2;
                continue;
              }
            }
            if (rewrittenLine[p] === "`") {
              let ticks = 0;
              while (rewrittenLine[p + ticks] === "`") ticks++;
              const delim = "`".repeat(ticks);
              const end = rewrittenLine.indexOf(delim, p + ticks);
              if (end !== -1) {
                rebuilt.push(rewrittenLine.slice(p, end + ticks));
                p = end + ticks;
                continue;
              }
            }
            let next = p + 1;
            while (
              next < rewrittenLine.length &&
              rewrittenLine[next] !== "`" &&
              !(rewrittenLine[next] === "$" && rewrittenLine[next + 1] === "`")
            ) {
              next++;
            }
            const seg = rewrittenLine.slice(p, next).replace(bareMathRe, (full, body) => {
              if (/^\d/.test(body) && !/[\\^_{}]/.test(body)) return full;
              if (!body.includes("_")) return full;
              issues.push({
                line: lineNum,
                kind: "gfm_underscore_inline_math",
                detail: `$${body}$ -> $\`${body}\`$`,
              });
              return `$\`${body}\`$`;
            });
            rebuilt.push(seg);
            p = next;
          }
          rewrittenLine = rebuilt.join("");
        }
      }
    }

    outLines.push(rewrittenLine);
  }

  return { text: outLines.join("\n"), issues };
}

function isPublicGitHubDoc(absPath) {
  const rel = relative(REPO_ROOT, absPath).replace(/\\/g, "/");
  // Everything outside prose/ is rendered on GitHub (README, PAPER, docs/, spec/, etc.)
  return !rel.startsWith("prose/");
}

// CLI entry
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const fix = args.includes("--fix");
  const check = args.includes("--check") || !fix;
  const rawTargets = args.filter((a) => !a.startsWith("--"));
  const targets = rawTargets.length
    ? rawTargets.map((t) => resolve(process.cwd(), t))
    : [REPO_ROOT];

  const files = targets.flatMap(walkMarkdown).sort();
  let totalIssues = 0;
  let filesChanged = 0;

  for (const file of files) {
    const orig = readFileSync(file, "utf8");
    const isGitHubDoc = isPublicGitHubDoc(file);
    const { text, issues } = processMarkdownMath(orig, { isGitHubDoc });
    if (issues.length > 0) {
      totalIssues += issues.length;
      const rel = relative(REPO_ROOT, file);
      console.log(`${fix ? "FIXED" : "ISSUE"} ${rel} (${issues.length}):`);
      for (const iss of issues.slice(0, 8)) {
        console.log(`  L${iss.line} [${iss.kind}] ${iss.detail}`);
      }
      if (issues.length > 8) {
        console.log(`  ... and ${issues.length - 8} more`);
      }
      if (fix && text !== orig) {
        writeFileSync(file, text, "utf8");
        filesChanged++;
      }
    }
  }

  if (totalIssues === 0) {
    console.log(`ok: ${files.length} markdown files checked, zero math delimiter issues`);
  } else if (fix) {
    console.log(`fixed ${totalIssues} math issue(s) across ${filesChanged} file(s)`);
  } else {
    console.error(`found ${totalIssues} math delimiter issue(s). Run: npm run fix:math`);
    process.exit(1);
  }
}
