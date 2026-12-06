import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

describe("core/ import boundary", () => {
  it("core/ never imports numerics/ or external packages", () => {
    const coreRoot = join(import.meta.dirname, "../../core");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const ent of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, ent.name);
        if (ent.isDirectory()) walk(p);
        else if (ent.name.endsWith(".ts")) files.push(p);
      }
    };
    walk(coreRoot);
    const importRe = /from\s+["']([^"']+)["']/g;
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      let m: RegExpExecArray | null;
      while ((m = importRe.exec(text))) {
        const spec = m[1]!;
        expect(spec.startsWith("."), `${file} external import ${spec}`).toBe(
          true,
        );
        expect(spec.includes("numerics"), `${file} numerics import`).toBe(
          false,
        );
      }
    }
  });
});
