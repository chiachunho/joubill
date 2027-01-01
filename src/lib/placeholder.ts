import { z } from "zod";

import { displayName } from "@/lib/profile";

export const PLACEHOLDER_NAME_MAX = 30;

/** The name of a member who has no account. Trimmed; whitespace runs collapse. */
export const placeholderNameSchema = z
  .string()
  .transform((s) => s.trim().replace(/\s+/g, " "))
  .pipe(z.string().min(1, "請輸入名字").max(PLACEHOLDER_NAME_MAX, "名字太長"));

/** Case-insensitive key used to keep names unique within a group. */
export function nameKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * True when `name` would read the same as an existing member in `/balance` and the
 * pickers. `exceptUserId` lets a rename keep its own current name.
 */
export function isDuplicateName(
  name: string,
  members: { id: number; displayName: string | null; firstName: string; lastName: string | null }[],
  exceptUserId?: number,
): boolean {
  const key = nameKey(name);
  return members.some(
    (m) => m.id !== exceptUserId && nameKey(displayName({ ...m, username: null })) === key,
  );
}

/** How many people can be named at once while creating a group. */
export const MEMBER_NAMES_MAX = 50;

/** POST /api/groups `memberNames`: the people who go in as placeholders with the new group. */
export const memberNamesSchema = z
  .array(placeholderNameSchema)
  .max(MEMBER_NAMES_MAX, memberNamesFull())
  .superRefine((names, ctx) => {
    const taken = repeatedName(names);
    if (taken !== null) ctx.addIssue({ code: "custom", message: nameListed(taken) });
  });

/** The first name that reads the same as an earlier one, or null. */
function repeatedName(names: string[]): string | null {
  const seen = new Set<string>();
  for (const name of names) {
    const key = nameKey(name);
    if (seen.has(key)) return name;
    seen.add(key);
  }
  return null;
}

// Function declarations, so the schema above can use them while this module loads.
function nameListed(name: string): string {
  return `「${name}」已經在名單裡`;
}

function memberNamesFull(): string {
  return `一次最多加 ${MEMBER_NAMES_MAX} 位`;
}

/**
 * Adds what was typed to the list of names. Several people can be typed or pasted at once,
 * separated by a comma, 、 or a new line; a space is part of a name ("Amy Lee"). All or
 * nothing: one bad name adds none of them, and blank text changes nothing.
 */
export function addMemberNames(
  names: string[],
  typed: string,
): { ok: true; names: string[] } | { ok: false; error: string } {
  const added: string[] = [];
  for (const part of typed.split(/[,，、\r\n]/)) {
    if (!part.trim()) continue;
    const parsed = placeholderNameSchema.safeParse(part);
    if (!parsed.success) {
      return { ok: false, error: parsed.error.issues[0]?.message ?? "名字無法使用" };
    }
    added.push(parsed.data);
  }
  const next = [...names, ...added];
  const list = memberNamesSchema.safeParse(next);
  return list.success
    ? { ok: true, names: next }
    : { ok: false, error: list.error.issues[0]?.message ?? "名字無法使用" };
}
