import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";

import ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * No two modules under src/ may import each other, directly or around a loop. A cycle
 * doesn't fail the build: one side just sees the other's exports as `undefined` while the
 * loop is still loading, depending on which module a route happened to import first. CLAUDE.md
 * keeps some modules dependency-free leaves for this reason (`expenseCard.ts`, `src/bot/api.ts`).
 *
 * `import/no-cycle` does the same job but took over 80% of a two-minute `pnpm lint`, so the
 * graph is built here with the TypeScript parser instead. Only imports that run at load time
 * count: `import type`, imports whose every name is a type, and dynamic `import()` don't.
 */

const ROOT = "src";

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" ? [] : walk(path);
    return /\.tsx?$/.test(name) && !name.endsWith(".d.ts") ? [path] : [];
  });
}

function resolve(from: string, spec: string): string | null {
  let base: string;
  if (spec.startsWith("@/")) base = join(ROOT, spec.slice(2));
  else if (spec.startsWith(".")) base = join(dirname(from), spec);
  else return null; // a package
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    join(base, "index.ts"),
    join(base, "index.tsx"),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

/** The modules `file` loads when it is loaded. */
function runtimeImports(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest);
  const specs: string[] = [];
  for (const stmt of source.statements) {
    if (ts.isImportDeclaration(stmt)) {
      const clause = stmt.importClause;
      if (clause?.isTypeOnly) continue;
      const bindings = clause?.namedBindings;
      const onlyTypes =
        clause &&
        !clause.name &&
        bindings &&
        ts.isNamedImports(bindings) &&
        bindings.elements.length > 0 &&
        bindings.elements.every((e) => e.isTypeOnly);
      if (onlyTypes) continue;
      specs.push((stmt.moduleSpecifier as ts.StringLiteral).text);
    } else if (ts.isExportDeclaration(stmt) && stmt.moduleSpecifier && !stmt.isTypeOnly) {
      specs.push((stmt.moduleSpecifier as ts.StringLiteral).text);
    }
  }
  return specs.map((spec) => resolve(file, spec)).filter((f): f is string => f !== null);
}

/** Every cycle's members, one strongly connected component at a time (Tarjan). */
function cycles(graph: Map<string, string[]>): string[][] {
  let index = 0;
  const indices = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const found: string[][] = [];

  function visit(v: string) {
    indices.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);
    for (const w of graph.get(v) ?? []) {
      if (!indices.has(w)) {
        visit(w);
        low.set(v, Math.min(low.get(v)!, low.get(w)!));
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v)!, indices.get(w)!));
      }
    }
    if (low.get(v) === indices.get(v)) {
      const component: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        component.push(w);
      } while (w !== v);
      const selfLoop = (graph.get(v) ?? []).includes(v);
      if (component.length > 1 || selfLoop) found.push(component.sort());
    }
  }

  for (const v of graph.keys()) if (!indices.has(v)) visit(v);
  return found;
}

describe("import cycles", () => {
  it("no module under src/ imports itself back through its own imports", () => {
    const graph = new Map(walk(ROOT).map((file) => [file, runtimeImports(file)]));
    const loops = cycles(graph).map((c) => c.map((f) => relative(".", f)));
    expect(loops).toEqual([]);
  });
});
