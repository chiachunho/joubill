import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * 封存 (issue #210): a query on a group's records that forgets archived ones exist doesn't
 * fail, it quietly counts them in a balance, a stat or a rate question. So no file filters
 * `expenses` by group directly; each picks `currentLedger`, `archiveLedger`, `ledgerOf` or
 * `anyLedger` from `src/lib/ledger.ts`, which makes the choice visible where it is made.
 */
const ALLOWED = new Set([
  // Where the helpers are defined.
  "src/lib/ledger.ts",
  // A join (`eq(expenses.groupId, groups.id)`) that only orders groups by their latest record.
  "src/bot/myGroups.ts",
]);

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "__tests__" ? [] : walk(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("ledger coverage", () => {
  it("every query on a group's records says which ledger it means", () => {
    const offenders = walk("src").filter(
      (file) => !ALLOWED.has(file) && /eq\(\s*expenses\.groupId\b/.test(readFileSync(file, "utf8")),
    );
    expect(offenders).toEqual([]);
  });
});
