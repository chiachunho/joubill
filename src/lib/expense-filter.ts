/**
 * The record list's filters (issue: 紀錄列表篩選): 日期, 誰付的, 誰有分到, 幣別, 類型, 備註,
 * plus 只看我的. One query-string shape is both the page's URL and the API's request, so it is
 * built and parsed here and nowhere else (the wire-contract rule in CLAUDE.md): a builder that
 * drifted from the parser would not throw, the filter would just quietly stop applying.
 *
 * Within one dimension the choices are OR-ed (阿哲 或 小明 付); across dimensions they are
 * AND-ed. 只看我的 (`involves=me`) is its own switch, AND-ed with the rest, and keeps its
 * meaning from before: a record I paid for or have a share of.
 *
 * Pure and free of server-only imports; the page imports it too.
 */

import type { ExpenseListSummary, ExpenseSum } from "./api-types";
import { addDays, isDay } from "./day";
import type { ExpenseViewMode } from "./expense-view";
import { fmt } from "./format";
import { SUPPORTED_CURRENCIES } from "./zod";

export const RECORD_TYPES = ["expense", "settlement", "refund"] as const;
export type RecordTypeFilter = (typeof RECORD_TYPES)[number];

export const DATE_PRESETS = ["this_month", "last_month"] as const;
export type DatePreset = (typeof DATE_PRESETS)[number];

export const NOTE_FILTERS = ["yes", "no"] as const;
export type NoteFilter = (typeof NOTE_FILTERS)[number];

export type DateFilter =
  | { kind: "preset"; preset: DatePreset }
  /** Inclusive `YYYY-MM-DD` days; either end may be open. */
  | { kind: "range"; from: string | null; to: string | null };

export type ExpenseFilter = {
  date: DateFilter | null;
  payers: number[];
  sharers: number[];
  currencies: string[];
  types: RecordTypeFilter[];
  note: NoteFilter | null;
};

/** What a list request carries: the panel's filter plus the separate 只看我的 switch. */
export type ExpenseListQuery = { filter: ExpenseFilter; involvesMe: boolean };

export const EMPTY_FILTER: ExpenseFilter = {
  date: null,
  payers: [],
  sharers: [],
  currencies: [],
  types: [],
  note: null,
};

/** A dimension of the panel; facet counts are computed with that one dimension left out. */
export type FilterDimension = "date" | "payer" | "sharer" | "currency" | "type" | "note";

export const RECORD_TYPE_LABEL: Record<RecordTypeFilter, string> = {
  expense: "支出",
  settlement: "還款",
  refund: "退稅",
};

export const DATE_PRESET_LABEL: Record<DatePreset, string> = {
  this_month: "本月",
  last_month: "上個月",
};

export const NOTE_FILTER_LABEL: Record<NoteFilter, string> = {
  yes: "有備註",
  no: "沒有備註",
};

/** How many conditions the panel has set (the number on 篩選); 只看我的 is not one of them. */
export function activeFilterCount(f: ExpenseFilter): number {
  return (
    (f.date ? 1 : 0) +
    f.payers.length +
    f.sharers.length +
    f.currencies.length +
    f.types.length +
    (f.note ? 1 : 0)
  );
}

export function isFilterActive(f: ExpenseFilter): boolean {
  return activeFilterCount(f) > 0;
}

/**
 * The inclusive days a date filter covers, with `today` the group's today. `null` ends are
 * open. 本月 runs to the end of the month, not to today, so a record dated later this month
 * (a booking entered ahead) still counts.
 */
export function dateFilterRange(
  date: DateFilter,
  today: string,
): { from: string | null; to: string | null } {
  if (date.kind === "range") return { from: date.from, to: date.to };
  const monthStart = `${today.slice(0, 7)}-01`;
  if (date.preset === "this_month") {
    return { from: monthStart, to: addDays(nextMonthStart(monthStart), -1) };
  }
  const lastStart = `${addDays(monthStart, -1).slice(0, 7)}-01`;
  return { from: lastStart, to: addDays(monthStart, -1) };
}

function nextMonthStart(monthStart: string): string {
  // The 1st plus 31 days is always in the next month; take that month's 1st.
  return `${addDays(monthStart, 31).slice(0, 7)}-01`;
}

const ids = (xs: readonly number[]) => [...new Set(xs)].sort((a, b) => a - b).join(",");

/**
 * The query parameters for a list or facets request, and for the page's URL. Keys are
 * written in a fixed order and values sorted, so the same filter is the same string (one
 * cache entry, one URL).
 */
export function filterToParams(q: ExpenseListQuery): URLSearchParams {
  const { filter: f } = q;
  const p = new URLSearchParams();
  if (f.date?.kind === "preset") p.set("date", f.date.preset);
  if (f.date?.kind === "range") {
    if (f.date.from) p.set("from", f.date.from);
    if (f.date.to) p.set("to", f.date.to);
  }
  if (f.payers.length) p.set("payer", ids(f.payers));
  if (f.sharers.length) p.set("sharer", ids(f.sharers));
  if (f.currencies.length) p.set("currency", [...new Set(f.currencies)].sort().join(","));
  if (f.types.length) {
    p.set("type", RECORD_TYPES.filter((t) => f.types.includes(t)).join(","));
  }
  if (f.note) p.set("note", f.note);
  if (q.involvesMe) p.set("involves", "me");
  return p;
}

/** `filterToParams` as a string without the leading `?` ("" for no filter). */
export function filterQueryString(q: ExpenseListQuery): string {
  return filterToParams(q).toString();
}

export type ParsedListQuery = { ok: true; query: ExpenseListQuery } | { ok: false; error: string };

type Reader = { get(name: string): string | null };

const INT4_MAX = 2_147_483_647;

function parseIds(raw: string): number[] | null {
  const out: number[] = [];
  for (const part of raw.split(",")) {
    if (!/^[1-9]\d{0,9}$/.test(part)) return null;
    const v = Number(part);
    if (v > INT4_MAX) return null;
    out.push(v);
  }
  return [...new Set(out)];
}

function parseEnumList<T extends string>(raw: string, allowed: readonly T[]): T[] | null {
  const out: T[] = [];
  for (const part of raw.split(",")) {
    if (!(allowed as readonly string[]).includes(part)) return null;
    if (!out.includes(part as T)) out.push(part as T);
  }
  return out;
}

/**
 * Reads the parameters back. Strict: anything malformed is an error naming the parameter,
 * which the route answers with 400 (a list quietly showing everything would read as "the
 * filter found all of these"). The page uses `parseFilterParamsLenient` for its own URL.
 */
export function parseFilterParams(sp: Reader): ParsedListQuery {
  const filter: ExpenseFilter = { ...EMPTY_FILTER };

  const date = sp.get("date");
  const from = sp.get("from");
  const to = sp.get("to");
  if (date != null) {
    if (from != null || to != null) return { ok: false, error: "date and from/to together" };
    if (!(DATE_PRESETS as readonly string[]).includes(date)) {
      return { ok: false, error: "invalid date" };
    }
    filter.date = { kind: "preset", preset: date as DatePreset };
  } else if (from != null || to != null) {
    if (from != null && !isDay(from)) return { ok: false, error: "invalid from" };
    if (to != null && !isDay(to)) return { ok: false, error: "invalid to" };
    if (from != null && to != null && from > to) return { ok: false, error: "from after to" };
    filter.date = { kind: "range", from, to };
  }

  for (const [key, field] of [
    ["payer", "payers"],
    ["sharer", "sharers"],
  ] as const) {
    const raw = sp.get(key);
    if (raw == null) continue;
    const parsed = parseIds(raw);
    if (!parsed) return { ok: false, error: `invalid ${key}` };
    filter[field] = parsed;
  }

  const currency = sp.get("currency");
  if (currency != null) {
    const parsed = parseEnumList(currency, SUPPORTED_CURRENCIES);
    if (!parsed) return { ok: false, error: "invalid currency" };
    filter.currencies = parsed;
  }

  const type = sp.get("type");
  if (type != null) {
    const parsed = parseEnumList(type, RECORD_TYPES);
    if (!parsed) return { ok: false, error: "invalid type" };
    filter.types = parsed;
  }

  const note = sp.get("note");
  if (note != null) {
    if (!(NOTE_FILTERS as readonly string[]).includes(note)) {
      return { ok: false, error: "invalid note" };
    }
    filter.note = note as NoteFilter;
  }

  const involves = sp.get("involves");
  if (involves != null && involves !== "me") return { ok: false, error: "invalid involves" };

  return { ok: true, query: { filter, involvesMe: involves === "me" } };
}

/**
 * The page's own URL: a link shared from an older version, or one edited by hand, should
 * still open the list, so each bad parameter is dropped on its own instead of failing the
 * page. 只看我的 is not read from the URL; it is a per-device setting.
 */
export function parseFilterParamsLenient(sp: Reader): ExpenseFilter {
  const filter: ExpenseFilter = { ...EMPTY_FILTER };
  const only = (keys: string[]) => ({
    get: (name: string) => (keys.includes(name) ? sp.get(name) : null),
  });
  const pick = (keys: string[]) => {
    const r = parseFilterParams(only(keys));
    return r.ok ? r.query.filter : null;
  };
  // A bad end of a range drops that end only; a preset beside a range wins.
  filter.date =
    pick(["date", "from", "to"])?.date ??
    pick(["date"])?.date ??
    pick(["from"])?.date ??
    pick(["to"])?.date ??
    null;
  filter.payers = pick(["payer"])?.payers ?? [];
  filter.sharers = pick(["sharer"])?.sharers ?? [];
  filter.currencies = pick(["currency"])?.currencies ?? [];
  filter.types = pick(["type"])?.types ?? [];
  filter.note = pick(["note"])?.note ?? null;
  return filter;
}

/** `M/D` for a chip ("12/3"); the year is left out, as everywhere else in the list. */
export function shortDay(day: string): string {
  return `${Number(day.slice(5, 7))}/${Number(day.slice(8, 10))}`;
}

/** The chip for a date filter: 本月, 12/3–12/5, 12/3 起, 到 12/5. */
export function dateFilterLabel(date: DateFilter): string {
  if (date.kind === "preset") return DATE_PRESET_LABEL[date.preset];
  if (date.from && date.to) {
    return date.from === date.to
      ? shortDay(date.from)
      : `${shortDay(date.from)}–${shortDay(date.to)}`;
  }
  if (date.from) return `${shortDay(date.from)} 起`;
  if (date.to) return `到 ${shortDay(date.to)}`;
  return "不限";
}

/** Toggles `value` in a multi-select dimension. */
export function toggleValue<T>(list: readonly T[], value: T): T[] {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

export type SummaryPart = { label: string; amount: string; tone?: "positive" | "negative" };

/**
 * One sum as the line reads it: one foreign currency in that currency with the converted
 * amount after it, the settlement currency alone as it is, anything mixed converted with ≈.
 * `signed` writes a + on a positive amount, for the viewer's net.
 */
function sumText(sum: ExpenseSum, quote: string, signed: boolean): string {
  const f = (v: number) => (signed && v > 0 ? "+" : "") + fmt(v);
  // Nothing at all (the viewer is in none of the matched records): a plain zero.
  if (sum.byCurrency.length === 0) return `${f(0)} ${quote}`;
  const only = sum.byCurrency.length === 1 ? sum.byCurrency[0] : null;
  if (only && only.currency === quote) return `${f(only.amount)} ${quote}`;
  if (only) return `${f(only.amount)} ${only.currency}（≈ ${f(sum.converted)} ${quote}）`;
  return `≈ ${f(sum.converted)} ${quote}`;
}

/**
 * The totals on the line under a filtered list, following the list's 總額 / 淨額 switch.
 * 總額 sums each kind apart (支出合計, 退稅合計, 還款合計, each shown only when that kind
 * matched), so nothing is netted out of sight; 淨額 gives one 淨額合計, the sum of what
 * each row shows, signed and coloured like the rows. Empty when no rate could be fetched.
 */
export function summaryParts(
  summary: ExpenseListSummary,
  viewMode: ExpenseViewMode,
): SummaryPart[] {
  const quote = summary.currency;
  if (viewMode === "balance") {
    if (!summary.net) return [];
    const v = summary.net.converted;
    return [
      {
        label: "淨額合計",
        amount: sumText(summary.net, quote, true),
        tone: v > 0 ? "positive" : v < 0 ? "negative" : undefined,
      },
    ];
  }
  const parts: SummaryPart[] = [];
  if (summary.expenses)
    parts.push({ label: "支出合計", amount: sumText(summary.expenses, quote, false) });
  if (summary.refunds)
    parts.push({ label: "退稅合計", amount: sumText(summary.refunds, quote, false) });
  if (summary.settlements) {
    parts.push({ label: "還款合計", amount: sumText(summary.settlements, quote, false) });
  }
  return parts;
}

/** Where a group's filter is kept for the session (sessionStorage), one per group. */
export function expenseFilterKey(groupId: string | number): string {
  return `joubill:expenseFilter:${groupId}`;
}

/** The stored filter, as `filterQueryString` wrote it; anything unreadable is dropped. */
export function parseStoredFilter(stored: string | null): ExpenseFilter {
  return stored ? parseFilterParamsLenient(new URLSearchParams(stored)) : EMPTY_FILTER;
}
