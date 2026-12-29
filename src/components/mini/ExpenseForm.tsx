"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { skipToken } from "@reduxjs/toolkit/query";
import { ArrowLeft, Calendar as CalendarIcon, Check, ChevronRight, Plus, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFieldArray, useForm, useWatch } from "react-hook-form";

import { useAuthMode } from "@/components/AuthProvider";
import {
  ArchivedRateField,
  ArchivedRecordNote,
  archiveHref,
  READ_ONLY_FIELDS,
} from "@/components/mini/ArchivedRecordNote";
import { Avatar } from "@/components/mini/Avatar";
import { ConfirmDialog } from "@/components/mini/ConfirmDialog";
import { ErrorNote } from "@/components/mini/ErrorNote";
import { GroupRateLine } from "@/components/mini/GroupRateLine";
import { MemberSelect } from "@/components/mini/MemberSelect";
import { NoteBox, NoteToggle, useNoteToggle } from "@/components/mini/NoteField";
import { Panel } from "@/components/mini/Panel";
import { Pill } from "@/components/mini/Pill";
import { ReceiptPhotos, useReceiptPhotos } from "@/components/mini/ReceiptPhotos";
import { RefundIcon } from "@/components/mini/RefundIcon";
import { SegmentedControl } from "@/components/mini/SegmentedControl";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Form,
  FormControl,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { recordHistoryHref } from "@/lib/activity-link";
import { apiErrorStatus, deleteErrorMessage, saveErrorMessage } from "@/lib/api-error";
import type { ArchiveRef, RefundSummary } from "@/lib/api-types";
import { viaText } from "@/lib/app-ui";
import { dayToLocalDate, localDateToDay } from "@/lib/day";
import { stampLabel } from "@/lib/format";
import { FORMER_MEMBER, labelUser, memberLabels } from "@/lib/label";
import { formatMoney, n, splitEqual } from "@/lib/money";
import { rateSourceLabel } from "@/lib/rate-source-label";
import type { SettlementMode } from "@/lib/settlement-mode";
import { computeSplits } from "@/lib/splits";
import { useTelegramBackButton } from "@/lib/use-tg-back-button";
import { cn } from "@/lib/utils";
import { expenseFormSchema, type ExpenseFormValues, SUPPORTED_CURRENCIES } from "@/lib/zod";
import {
  useCreateExpenseMutation,
  useDeleteExpenseMutation,
  useGetEffectiveRateQuery,
  useUpdateExpenseMutation,
} from "@/store/api";

type SplitMode = ExpenseFormValues["shareType"];

const SPLIT_MODES: { value: SplitMode; label: string }[] = [
  { value: "equal", label: "均分" },
  { value: "exact", label: "指定" },
  { value: "percent", label: "比例" },
  { value: "shares", label: "份數" },
  { value: "adjustment", label: "調整" },
];

type Member = {
  id: number;
  displayName: string | null;
  firstName: string;
  lastName?: string | null;
  username: string | null;
  status?: string | null;
};
type MultiPayerEntry = { userId: number; included: boolean; amount: string };

type Initial = {
  id: number;
  /** Required, not optional: an omitted field here is exactly how the
   *  attribution silently stopped rendering once before. */
  createdBy: number | null;
  /** When it was entered — distinct from spentAt, which is the date of the
   *  expense itself and is an editable field. Required for the same reason
   *  createdBy is: an optional attribution field silently rendered nothing
   *  once already. */
  createdAt: string | null;
  /** The AI assistant it was entered through (issue #150): required, like createdBy. */
  createdVia: string | null;
  /** The most recent edit, or null when nobody has touched it since. */
  lastActivity: { actorId: number | null; at: string; via: string | null } | null;
  amount: number;
  currency: string;
  fxRate?: number | null;
  fxQuote?: string | null;
  description: string | null;
  /** 備註: required so a detail endpoint that stops sending it fails the type check. */
  note: string | null;
  payers: Array<{ payerId: number; amount: number }>;
  spentAt: string;
  receiptFileIds?: string[];
  /** Signed `/api/tg-photo` link for each receipt id (an <img> cannot send the auth header). */
  receiptUrls: Record<string, string>;
  splits: Array<{
    debtorId: number;
    amount: number;
    shareType: string;
    splitValue?: number | null;
  }>;
  /** Money that came back on this expense (issue #178). */
  refunds?: RefundSummary[];
  /** 封存 (issue #210): the archive it is in, which makes the form read-only. Required, like createdBy. */
  archive: ArchiveRef | null;
};

type Props = {
  groupId: number;
  settlementCurrency: string;
  /** 結算方式 (issue #201): under 保留各幣別 there is no rate field, only the group's rate. */
  settlementMode?: SettlementMode;
  currentUserId: number;
  members: Member[];
  photos?: Record<number, string | null>;
  initial?: Initial;
  /** Where to navigate after save/delete. Defaults to /mini/groups/:groupId. */
  returnPath?: string;
  /** Opened to add receipt photos (`?focus=receipts`, `src/lib/record-path.ts`): scroll there. */
  focusReceipts?: boolean;
};

function distributePayerAmounts(
  entries: MultiPayerEntry[],
  locked: Set<number>,
  total: number,
): MultiPayerEntry[] {
  const { lockedSum, unlocked } = entries.reduce(
    (acc, e) => {
      if (!e.included) return acc;
      if (locked.has(e.userId)) acc.lockedSum += parseFloat(e.amount) || 0;
      else acc.unlocked.push(e);
      return acc;
    },
    { lockedSum: 0, unlocked: [] as MultiPayerEntry[] },
  );
  if (unlocked.length === 0) return entries;
  const shares = splitEqual(Math.max(total - lockedSum, 0), unlocked.length);
  const newAmounts = new Map(unlocked.map((e, i) => [e.userId, shares[i].toFixed(2)]));
  return entries.map((e) => ({
    ...e,
    amount: newAmounts.has(e.userId) ? newAmounts.get(e.userId)! : e.amount,
  }));
}

function buildDefaults(props: Props): ExpenseFormValues {
  const { members, initial, settlementCurrency, currentUserId } = props;
  const initialSplits = initial?.splits ?? [];
  const initialShareType = initialSplits[0]?.shareType;
  // Use the stored shareType as-is when splitValues are available to restore inputs.
  // For shares/adjustment/percent without splitValues (old records), fall back to exact.
  const hasSplitValues =
    initialSplits.length > 0 && initialSplits.every((s) => s.splitValue != null);
  const shareType: ExpenseFormValues["shareType"] =
    !initialShareType || initialShareType === "equal"
      ? "equal"
      : initialShareType === "exact"
        ? "exact"
        : hasSplitValues
          ? (initialShareType as ExpenseFormValues["shareType"])
          : "exact";
  // Use splitValue (raw input) when available; otherwise fall back to computed amount.
  const splitByDebtor = new Map(initialSplits.map((s) => [s.debtorId, s.splitValue ?? s.amount]));
  return {
    amount: initial ? initial.amount.toFixed(2) : "",
    currency: (initial?.currency ?? settlementCurrency) as ExpenseFormValues["currency"],
    // Restore a pinned rate only while it still targets the group's current
    // settlement currency; a dormant pin (default changed since) starts blank.
    fxRate:
      initial?.fxRate != null && initial.fxQuote === settlementCurrency
        ? String(initial.fxRate)
        : "",
    description: initial?.description ?? "",
    note: initial?.note ?? "",
    payers: initial?.payers.length
      ? initial.payers.map((p) => ({ userId: String(p.payerId), amount: p.amount.toFixed(2) }))
      : [{ userId: String(currentUserId), amount: initial ? initial.amount.toFixed(2) : "" }],
    spentDate: initial ? dayToLocalDate(initial.spentAt) : new Date(),
    shareType,
    participants: members.map((m) => {
      const rawVal = splitByDebtor.get(m.id);
      return {
        userId: m.id,
        included: initial ? rawVal !== undefined : m.status !== "inactive",
        // Strip trailing zeros from split values (e.g. "2.0000" → "2", "33.3300" → "33.33")
        value: rawVal !== undefined ? String(parseFloat(rawVal.toFixed(4))) : "",
      };
    }),
  };
}

export function ExpenseForm(props: Props) {
  const { groupId, members, photos, initial, returnPath, focusReceipts } = props;
  // Display names are free text, so two members can read the same; the payer and participant
  // rows must still be told apart.
  const labels = useMemo(() => memberLabels(members), [members]);
  const router = useRouter();
  const pathname = usePathname();
  const mode = useAuthMode();
  // "tma" → /mini, "web" → /app. Same split the fetchers make below.
  const appBase = mode === "web" ? "/app" : "/mini";
  const isEdit = !!initial;
  const archive = initial?.archive ?? null;
  const back = returnPath ?? `/mini/groups/${groupId}`;

  // Anyone in the group may edit or delete any record, so who entered it is
  // shown rather than enforced — attribution in place of a lock (see CLAUDE.md).
  const createdBy = initial?.createdBy;
  const recordedBy = useMemo(() => {
    if (createdBy == null) return null;
    const m = members.find((x) => x.id === createdBy);
    // A creator who has since left the group is still named, not dropped: this line is what
    // stands in for an owner lock.
    return m ? labelUser({ ...m, userId: m.id }, props.currentUserId) : FORMER_MEMBER;
  }, [createdBy, members, props.currentUserId]);
  const recordedBySomeoneElse = createdBy != null && createdBy !== props.currentUserId;

  // Only rendered once someone has actually edited the record: until then
  // "由 X 記錄" above already says everything there is to know.
  const lastEdit = useMemo(() => {
    const activity = initial?.lastActivity;
    if (!activity) return null;
    const m = members.find((x) => x.id === activity.actorId);
    return {
      by: m ? labelUser({ ...m, userId: m.id }, props.currentUserId) : FORMER_MEMBER,
      at: activity.at,
      via: activity.via,
    };
  }, [initial?.lastActivity, members, props.currentUserId]);

  const backToGroup = useCallback(() => {
    router.push(back);
  }, [router, back]);
  useTelegramBackButton(backToGroup);

  const form = useForm<ExpenseFormValues>({
    resolver: zodResolver(expenseFormSchema),
    defaultValues: buildDefaults(props),
    mode: "onChange",
  });
  const { fields, replace } = useFieldArray({ control: form.control, name: "participants" });
  const { replace: replacePayerFields } = useFieldArray({
    control: form.control,
    name: "payers",
  });

  // Persist participant values per shareType so switching away and back restores the original inputs.
  const savedValuesByType = useRef<Partial<Record<ExpenseFormValues["shareType"], string[]>>>(
    (() => {
      const v = form.getValues();
      return { [v.shareType]: v.participants.map((p) => p.value) } as Partial<
        Record<ExpenseFormValues["shareType"], string[]>
      >;
    })(),
  );

  // Whose 指定 / 比例 value auto-distribution must leave alone: those typed here, and those the
  // record was saved with (someone chose them, and rewriting them would lose the numbers).
  const lockedParticipants = useRef<Map<number, "saved" | "typed">>(
    new Map((initial?.splits ?? []).map((s) => [s.debtorId, "saved"])),
  );
  // Kept per shareType with the values above, so coming back to a type keeps its locks too.
  const locksByType = useRef<
    Partial<Record<ExpenseFormValues["shareType"], Map<number, "saved" | "typed">>>
  >({});

  // What the focused split input held, when the split added up; "" when it didn't.
  const valueBeforeFocus = useRef("");

  const [multiPayerMode, setMultiPayerMode] = useState<boolean>(
    () => (initial?.payers.length ?? 0) > 1,
  );
  const [multiPayerEntries, setMultiPayerEntries] = useState<MultiPayerEntry[]>(() => {
    if ((initial?.payers.length ?? 0) > 1) {
      const payerMap = new Map(initial!.payers.map((p) => [p.payerId, p.amount]));
      const base = members.map((m) => ({
        userId: m.id,
        included: payerMap.has(m.id),
        amount: payerMap.has(m.id) ? payerMap.get(m.id)!.toFixed(2) : "",
      }));
      // Carry payers that are no longer group members (e.g. removed after the
      // expense was created) so their saved amount isn't silently dropped on save.
      const memberIds = new Set(members.map((m) => m.id));
      const orphanPayers = initial!.payers
        .filter((p) => !memberIds.has(p.payerId))
        .map((p) => ({ userId: p.payerId, included: true, amount: p.amount.toFixed(2) }));
      return [...base, ...orphanPayers];
    }
    return [];
  });
  // Treat already-saved payer amounts as locked so the mount-time redistribute effect
  // doesn't overwrite them with an even split (e.g. saved 70/30 → shown 50/50).
  const lockedPayerAmounts = useRef<Set<number>>(
    new Set((initial?.payers.length ?? 0) > 1 ? initial!.payers.map((p) => p.payerId) : []),
  );

  function splitAddsUp(type: "exact" | "percent") {
    const total = type === "percent" ? 100 : n(form.getValues("amount")) || 0;
    const sum = form
      .getValues("participants")
      .reduce((acc, p) => acc + (p.included ? n(p.value) || 0 : 0), 0);
    return Math.abs(sum - total) < 0.005;
  }

  function distributeRemainder(type: "exact" | "percent") {
    const total = type === "percent" ? 100 : n(form.getValues("amount")) || 0;
    const current = form.getValues("participants");
    const locked = lockedParticipants.current;
    const indexByUserId = new Map(current.map((p, i) => [p.userId, i]));
    const { lockedSum, unlocked } = current.reduce(
      (acc, p) => {
        if (!p.included) return acc;
        if (locked.has(p.userId)) acc.lockedSum += n(p.value) || 0;
        else acc.unlocked.push(p);
        return acc;
      },
      { lockedSum: 0, unlocked: [] as typeof current },
    );
    if (unlocked.length === 0) return;
    const shares = splitEqual(Math.max(total - lockedSum, 0), unlocked.length);
    unlocked.forEach((p, idx) => {
      const i = indexByUserId.get(p.userId);
      if (i !== undefined) form.setValue(`participants.${i}.value`, String(shares[idx]));
    });
  }

  function makeDistributeHandlers(
    type: "exact" | "percent",
    userId: number,
    field: { value: string; onChange: (v: string) => void; onBlur: () => void },
  ) {
    return {
      onFocus(e: React.FocusEvent<HTMLInputElement>) {
        valueBeforeFocus.current = splitAddsUp(type) ? field.value : "";
        field.onChange("");
        e.target.value = "";
      },
      onBlur(e: React.FocusEvent<HTMLInputElement>) {
        field.onBlur();
        const lock = lockedParticipants.current.get(userId);
        // Tapped and left alone while the split adds up: put the amount back, still locked if it
        // was saved. Otherwise an empty input takes whatever the locked ones leave over.
        if (!e.target.value && valueBeforeFocus.current && lock !== "typed") {
          field.onChange(valueBeforeFocus.current);
          return;
        }
        if (!e.target.value) lockedParticipants.current.delete(userId);
        else lockedParticipants.current.set(userId, "typed");
        distributeRemainder(type);
        // On a saved split the new number, typed or filled in, is locked like the one it
        // replaces, or the next edit to someone else would silently rewrite it.
        if (lock === "saved") lockedParticipants.current.set(userId, "saved");
        // `setValue` doesn't validate, so without this isValid keeps the mid-edit result
        // and 儲存 stays disabled although the split adds up again.
        void form.trigger("participants");
      },
    };
  }

  function enterMultiPayerMode() {
    const currentPayerId = Number(form.getValues("payers.0.userId"));
    const totalAmt = parseFloat(form.getValues("amount")) || 0;
    lockedPayerAmounts.current = new Set();
    const base = members.map((m) => ({
      userId: m.id,
      included: m.id === currentPayerId,
      amount: "",
    }));
    setMultiPayerEntries(distributePayerAmounts(base, new Set(), totalAmt));
    setMultiPayerMode(true);
  }

  /** Back to one payer: whoever is ticked first (or the viewer), paying the whole amount. */
  function leaveMultiPayerMode() {
    // Only a current member: an entry carried over for a payer who has left the group can't be
    // picked in the single-payer select, and saving them as the sole payer is refused.
    const memberIds = new Set(members.map((m) => m.id));
    const first =
      multiPayerEntries.find((e) => e.included && memberIds.has(e.userId))?.userId ??
      props.currentUserId;
    lockedPayerAmounts.current = new Set();
    setMultiPayerMode(false);
    replacePayerFields([{ userId: String(first), amount: form.getValues("amount") }]);
    void form.trigger("payers");
  }

  function togglePayerIncluded(userId: number, checked: boolean) {
    lockedPayerAmounts.current.delete(userId);
    setMultiPayerEntries((prev) => {
      const next = prev.map((e) =>
        e.userId === userId ? { ...e, included: checked, amount: checked ? e.amount : "" } : e,
      );
      return distributePayerAmounts(next, lockedPayerAmounts.current, parseFloat(amount) || 0);
    });
  }

  function makeMultiPayerAmountHandlers(userId: number) {
    return {
      onFocus() {
        setMultiPayerEntries((prev) =>
          prev.map((e) => (e.userId === userId ? { ...e, amount: "" } : e)),
        );
      },
      onChange(ev: React.ChangeEvent<HTMLInputElement>) {
        const val = ev.target.value;
        setMultiPayerEntries((prev) =>
          prev.map((e) => (e.userId === userId ? { ...e, amount: val } : e)),
        );
      },
      onBlur(ev: React.FocusEvent<HTMLInputElement>) {
        const val = ev.target.value;
        if (!val) lockedPayerAmounts.current.delete(userId);
        else lockedPayerAmounts.current.add(userId);
        setMultiPayerEntries((prev) => {
          const next = prev.map((e) => (e.userId === userId ? { ...e, amount: val } : e));
          return distributePayerAmounts(next, lockedPayerAmounts.current, parseFloat(amount) || 0);
        });
      },
    };
  }

  const amount = useWatch({ control: form.control, name: "amount" });
  const currency = useWatch({ control: form.control, name: "currency" });
  const spentDate = useWatch({ control: form.control, name: "spentDate" });
  const note = useWatch({ control: form.control, name: "note" });
  const noteToggle = useNoteToggle(initial?.note);
  const shareType = useWatch({ control: form.control, name: "shareType" });
  const participants = useWatch({ control: form.control, name: "participants" });
  const payers = useWatch({ control: form.control, name: "payers" });
  const fxRateInput = useWatch({ control: form.control, name: "fxRate" });

  // A rate typed for one currency is meaningless for another — clear the field
  // when the currency changes, restoring the saved pin when switching back to
  // the record's stored currency.
  useEffect(() => {
    const restored =
      initial?.fxRate != null &&
      initial.fxQuote === props.settlementCurrency &&
      currency === initial.currency
        ? String(initial.fxRate)
        : "";
    if (form.getValues("fxRate") !== restored) {
      form.setValue("fxRate", restored, { shouldValidate: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currency]);

  // Reference rate for the FX field (group custom rate if set, else market rate
  // as of the spend date). Goes through the surrounding store, so it works in
  // both the Mini App and the Web App.
  const isForeignCurrency = currency !== props.settlementCurrency;
  // `data` keeps the previous date's result while the new one loads, so nothing derived
  // from it is shown while `isFetching` (the ≈ line is a skeleton instead).
  const {
    data: effectiveRate,
    currentData: currentRate,
    isFetching,
  } = useGetEffectiveRateQuery(
    isForeignCurrency ? { groupId, base: currency, date: localDateToDay(spentDate) } : skipToken,
  );
  // Only a load for a NEW date counts; a background refresh of the same date keeps the value.
  const rateFetching = isFetching && currentRate === undefined;
  // The rate the record will be converted at: the typed one, else the group or market rate.
  // Read from `currentRate`, never `effectiveRate`: that keeps the previous date's or
  // currency's rate while a new one loads or after it fails, and a ≈ must not show it.
  const typedRate = parseFloat(fxRateInput);
  // Under 保留各幣別 a record has no rate of its own: the group's rate is the one in use.
  const perCurrency = props.settlementMode === "per_currency";
  const usingTypedRate =
    !perCurrency && fxRateInput !== "" && Number.isFinite(typedRate) && typedRate > 0;
  const rateInUse = !isForeignCurrency
    ? null
    : usingTypedRate
      ? typedRate
      : (currentRate?.rate ?? null);
  /** One person's amount in the record's currency, and ≈ in the group's when it differs. */
  const amountLine = (value: number) =>
    rateInUse != null
      ? `${formatMoney(value, currency)} ≈ ${formatMoney(value * rateInUse, props.settlementCurrency)}`
      : formatMoney(value, currency);
  const [createExpense] = useCreateExpenseMutation();
  const [updateExpense] = useUpdateExpenseMutation();
  const [deleteExpense] = useDeleteExpenseMutation();

  // Single mode: keep the lone payer's amount equal to the total.
  useEffect(() => {
    if (!multiPayerMode) form.setValue("payers.0.amount", amount, { shouldValidate: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [amount, multiPayerMode]);

  // Multi mode: redistribute unlocked payers when the total changes. Keyed on `amount`
  // only — never on payers.length, or focus-clearing a field would feed back and refill it.
  useEffect(() => {
    if (multiPayerMode) {
      setMultiPayerEntries((prev) =>
        distributePayerAmounts(prev, lockedPayerAmounts.current, parseFloat(amount) || 0),
      );
    }
  }, [amount, multiPayerMode]);

  // Reconcile members that load/join after mount (e.g. a background refetch) into the
  // payer entries so they become selectable; existing entries keep their edited state.
  // Done while rendering rather than in an effect: it converges (once every member has an
  // entry there is nothing left to add), and no frame shows a member without a row.
  if (multiPayerMode) {
    const known = new Set(multiPayerEntries.map((e) => e.userId));
    const additions = members
      .filter((m) => !known.has(m.id))
      .map((m) => ({ userId: m.id, included: false, amount: "" }));
    if (additions.length > 0) setMultiPayerEntries([...multiPayerEntries, ...additions]);
  }

  // Keep the form's payers field in sync with multi-payer entries so zod validation fires correctly
  useEffect(() => {
    if (!multiPayerMode) return;
    const active = multiPayerEntries
      .filter((e) => e.included && parseFloat(e.amount) > 0)
      .map((e) => ({ userId: String(e.userId), amount: e.amount }));
    replacePayerFields(active.length > 0 ? active : [{ userId: "", amount: "" }]);
    // `replace` is programmatic, so isValid won't recompute on its own — trigger it
    // explicitly or the submit button's enabled state lags behind payer edits.
    void form.trigger("payers");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [multiPayerMode, multiPayerEntries]);

  const totalAmount = parseFloat(amount) || 0;
  const payerSum = multiPayerMode
    ? multiPayerEntries
        .filter((e) => e.included)
        .reduce((s, e) => s + (parseFloat(e.amount) || 0), 0)
    : payers.reduce((s, p) => s + (parseFloat(p.amount) || 0), 0);
  const payersBalanced = totalAmount > 0 && Math.abs(payerSum - totalAmount) < 0.005;

  const included = participants
    .filter((p) => p.included)
    .map((p) => ({ userId: p.userId, value: p.value }));
  const computedSplits = computeSplits(totalAmount, shareType, included);
  const inputSum = included.reduce((s, p) => s + (parseFloat(p.value) || 0), 0);
  const splitsBalanced =
    shareType === "equal"
      ? true
      : shareType === "percent"
        ? Math.abs(inputSum - 100) < 0.005
        : shareType === "shares"
          ? inputSum > 0
          : shareType === "adjustment"
            ? inputSum <= totalAmount && totalAmount > 0
            : Math.abs(inputSum - totalAmount) < 0.005;

  // Default value per userId for shares inputs (used for focus-clear / blur-restore UX).
  const defaultValueByUserId = new Map<number, string>();
  if (shareType === "shares") included.forEach((p) => defaultValueByUserId.set(p.userId, "1"));

  const adjBases = (() => {
    if (shareType !== "adjustment" || included.length === 0) return new Map<number, number>();
    const adjBaseTotal = Math.max(totalAmount - inputSum, 0);
    const bases = splitEqual(adjBaseTotal, included.length);
    return new Map(included.map((p, idx) => [p.userId, bases[idx]]));
  })();
  const allIncluded = participants.every((p) => p.included);

  async function onSubmit(values: ExpenseFormValues) {
    const initialSplits = initial?.splits ?? [];
    const initialShareType = initialSplits[0]?.shareType as
      ExpenseFormValues["shareType"] | undefined;
    // Old records without splitValues (pre-migration) load as "exact" in buildDefaults.
    // Preserve the original stored shareType so a description-only edit doesn't corrupt the DB.
    const RESTORABLE = new Set<string>(["percent", "shares", "adjustment"]);
    const loadedAsExactFallback =
      values.shareType === "exact" &&
      initialShareType !== undefined &&
      RESTORABLE.has(initialShareType) &&
      !initialSplits.every((s) => s.splitValue != null);
    const submittedShareType = loadedAsExactFallback ? initialShareType! : values.shareType;

    // Store raw inputs for percent/shares/adjustment so editing restores the original type.
    const NEEDS_RAW = new Set<string>(["percent", "shares", "adjustment"]);
    const storeRawValue = NEEDS_RAW.has(submittedShareType);

    // Build map of userId → raw input value (null when blank/NaN — not the same as zero).
    const rawValueByUserId = new Map(
      values.participants
        .filter((p) => p.included)
        .map((p) => {
          const v = parseFloat(p.value);
          return [p.userId, Number.isFinite(v) ? v : null] as const;
        }),
    );

    const body = {
      amount: parseFloat(values.amount),
      currency: values.currency,
      // Under 保留各幣別 no rate is sent: an edit keeps a paused pin (`updateFxColumns`).
      ...(!perCurrency && {
        fxRate:
          values.currency !== props.settlementCurrency && values.fxRate !== ""
            ? parseFloat(values.fxRate)
            : null,
      }),
      description: values.description.trim() || null,
      note: values.note.trim() || null,
      payers: values.payers.map((p) => ({
        payerId: Number(p.userId),
        amount: parseFloat(p.amount),
      })),
      spentAt: localDateToDay(values.spentDate),
      shareType: submittedShareType,
      receiptFileIds,
      splits: computedSplits.map((s) => ({
        ...s,
        splitValue: storeRawValue ? (rawValueByUserId.get(s.debtorId) ?? null) : null,
      })),
    };

    // Saving invalidates the lists, balance, stats, activity and this record's detail
    // (see `ledgerTags` in src/store/api.ts), so nothing here names a cache key.
    try {
      if (isEdit) {
        await updateExpense({ groupId, expenseId: initial!.id, body }).unwrap();
      } else {
        await createExpense({ groupId, body }).unwrap();
      }
    } catch (e) {
      form.setError("root", {
        message: saveErrorMessage(e, "這筆支出"),
      });
      return;
    }
    router.push(back);
  }

  const receipts = useReceiptPhotos(initial);
  const receiptFileIds = receipts.fileIds;
  const receiptUploading = receipts.uploading;

  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function handleDelete() {
    if (!initial) return;
    setDeletePending(true);
    try {
      await deleteExpense({ groupId, expenseId: initial.id }).unwrap();
    } catch (e) {
      setDeletePending(false);
      setDeleteError(deleteErrorMessage({ status: apiErrorStatus(e) ?? 0 }, "這筆支出"));
      return;
    }
    setDeletePending(false);
    router.push(back);
  }

  return (
    <>
      <Form {...form}>
        <form onSubmit={form.handleSubmit(onSubmit)} className="flex flex-col gap-5 px-4 py-4">
          {/* Header */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {mode === "web" && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="shrink-0 rounded-lg"
                  aria-label="返回"
                  onClick={backToGroup}
                >
                  <ArrowLeft className="size-4" />
                </Button>
              )}
              <h1 className="text-lg font-semibold">
                {archive ? "支出" : isEdit ? "編輯支出" : "新增支出"}
              </h1>
              {archive && <Pill>已封存</Pill>}
            </div>
          </div>

          {archive && initial && (
            <ArchivedRecordNote
              archive={archive}
              archiveHref={archiveHref(appBase, groupId, archive.id)}
            />
          )}

          {/* An archived record is read-only: every control below is disabled at once. */}
          <fieldset disabled={!!archive} className={cn("contents", archive && READ_ONLY_FIELDS)}>
            {/* Amount + currency row */}
            <div className="flex gap-2">
              <FormField
                control={form.control}
                name="amount"
                render={({ field }) => (
                  <FormItem className="flex-1">
                    <FormLabel>金額</FormLabel>
                    <FormControl>
                      <Input
                        type="number"
                        step="0.01"
                        min="0.01"
                        inputMode="decimal"
                        className="text-base font-semibold num"
                        {...field}
                      />
                    </FormControl>
                    <FormMessage />
                  </FormItem>
                )}
              />
              <FormField
                control={form.control}
                name="currency"
                render={({ field }) => (
                  <FormItem className="w-28">
                    <FormLabel>幣別</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange} disabled={!!archive}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {SUPPORTED_CURRENCIES.map((c) => (
                          <SelectItem key={c} value={c}>
                            {c}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </FormItem>
                )}
              />
            </div>

            {/* An archived foreign-currency record: the rate frozen when it was archived. */}
            {archive && initial && initial.currency !== archive.currency && (
              <ArchivedRateField
                archive={archive}
                amount={initial.amount}
                currency={initial.currency}
              />
            )}

            {/* Under 保留各幣別: the group's rate, changed on 貨幣與匯率 (issue #201) */}
            {isForeignCurrency && perCurrency && !archive && (
              <GroupRateLine
                converted={rateInUse != null && totalAmount > 0 ? totalAmount * rateInUse : null}
                loading={rateFetching && totalAmount > 0}
                settlementCurrency={props.settlementCurrency}
                ratesHref={`${appBase}/groups/${groupId}/settings/rates`}
              />
            )}

            {/* Custom FX rate (foreign-currency expenses only) */}
            {isForeignCurrency && !perCurrency && !archive && (
              <FormField
                control={form.control}
                name="fxRate"
                render={({ field }) => {
                  return (
                    <FormItem>
                      <FormLabel>
                        匯率（1 {currency} = ? {props.settlementCurrency}）
                      </FormLabel>
                      <div className="relative">
                        <FormControl>
                          <Input
                            type="number"
                            step="any"
                            min="0"
                            inputMode="decimal"
                            className="num"
                            placeholder={
                              effectiveRate?.rate != null && !rateFetching
                                ? `${effectiveRate.rate}（${rateSourceLabel(effectiveRate)}）`
                                : rateFetching
                                  ? ""
                                  : "無法取得匯率，請手動輸入"
                            }
                            {...field}
                          />
                        </FormControl>
                        {field.value === "" && rateFetching && (
                          <Skeleton className="pointer-events-none absolute top-1/2 left-3 h-4 w-20 -translate-y-1/2" />
                        )}
                      </div>
                      {!usingTypedRate && rateFetching && totalAmount > 0 ? (
                        <Skeleton className="h-4 w-48" />
                      ) : rateInUse != null && totalAmount > 0 ? (
                        <p className="text-xs num text-muted-foreground">
                          ≈ {formatMoney(totalAmount * rateInUse, props.settlementCurrency)}
                        </p>
                      ) : null}
                      <FormMessage />
                    </FormItem>
                  );
                }}
              />
            )}

            {/* Date */}
            <FormField
              control={form.control}
              name="spentDate"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>日期</FormLabel>
                  <Popover>
                    <PopoverTrigger asChild>
                      <Button
                        disabled={!!archive}
                        type="button"
                        variant="outline"
                        className="w-full justify-start text-base font-normal md:text-sm"
                      >
                        <CalendarIcon />
                        {localDateToDay(field.value)}
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-auto p-0" align="start">
                      <Calendar
                        mode="single"
                        selected={field.value}
                        onSelect={(d) => d && field.onChange(d)}
                        initialFocus
                      />
                    </PopoverContent>
                  </Popover>
                </FormItem>
              )}
            />

            {/* Description */}
            <FormField
              control={form.control}
              name="description"
              render={({ field }) => (
                <FormItem>
                  <div className="flex items-center justify-between">
                    <FormLabel>說明</FormLabel>
                    {!archive && (
                      <NoteToggle
                        open={noteToggle.open}
                        hasText={note.trim() !== ""}
                        onToggle={noteToggle.toggle}
                      />
                    )}
                  </div>
                  <FormControl>
                    <Input placeholder="例如：晚餐、機票" maxLength={500} {...field} />
                  </FormControl>
                  <FormMessage />
                  {/* 備註 folds under 說明 (src/components/mini/NoteField.tsx). */}
                  {noteToggle.open && (
                    <NoteBox
                      value={note}
                      onChange={(v) => form.setValue("note", v, { shouldValidate: true })}
                      placeholder="選填，例如：誰點了什麼、發票號碼"
                      autoFocus={noteToggle.autoFocus}
                    />
                  )}
                </FormItem>
              )}
            />

            {/* Receipt photos */}
          </fieldset>
          {/* Outside the disabled fieldset, so an archived record's photos still open. */}
          <ReceiptPhotos
            state={receipts}
            initialFileIds={isEdit ? (initial?.receiptFileIds ?? []) : null}
            focus={focusReceipts}
            readOnly={!!archive}
            recordLabel="這筆支出"
          />
          <fieldset disabled={!!archive} className={cn("contents", archive && READ_ONLY_FIELDS)}>
            {/* Payers */}
            <FormField
              control={form.control}
              name="payers"
              render={() => (
                <FormItem>
                  <div className="flex items-center justify-between">
                    <FormLabel>付款人</FormLabel>
                    {archive ? null : multiPayerMode ? (
                      <button
                        type="button"
                        onClick={leaveMultiPayerMode}
                        className="-my-2 rounded-lg px-1 py-2 text-xs font-medium text-primary"
                      >
                        改回一人付款
                      </button>
                    ) : (
                      // Same look as ＋ 備註 in the 說明 row (NoteToggle). The ＋ is hidden from
                      // the accessible name so the button stays 新增付款人.
                      <button
                        type="button"
                        onClick={enterMultiPayerMode}
                        className="-my-2 rounded-lg px-1 py-2 text-xs font-medium text-primary"
                      >
                        <span aria-hidden>＋ </span>新增付款人
                      </button>
                    )}
                  </div>
                  {multiPayerMode ? (
                    <>
                      <Panel>
                        {multiPayerEntries.map((entry) => {
                          const m = members.find((x) => x.id === entry.userId);
                          return (
                            <div
                              key={entry.userId}
                              className="flex min-h-[60px] items-center gap-3 px-4 py-3"
                            >
                              <Checkbox
                                checked={entry.included}
                                onCheckedChange={(c) =>
                                  togglePayerIncluded(entry.userId, c === true)
                                }
                              />
                              <Avatar
                                src={photos?.[entry.userId] ?? null}
                                name={m ? labels.get(m.id)! : String(entry.userId)}
                                userId={entry.userId}
                                size="sm"
                              />
                              <div className="min-w-0 flex-1 truncate text-sm leading-tight">
                                {m ? labels.get(m.id)! : `#${entry.userId}`}
                              </div>
                              {entry.included && (
                                <Input
                                  type="number"
                                  step="0.01"
                                  min="0"
                                  inputMode="decimal"
                                  className="w-24 shrink-0 text-right num"
                                  value={entry.amount}
                                  {...makeMultiPayerAmountHandlers(entry.userId)}
                                />
                              )}
                            </div>
                          );
                        })}
                      </Panel>
                      {totalAmount > 0 && (
                        <div className="rounded-2xl bg-secondary/50 px-4 py-3">
                          <div
                            className={cn(
                              "flex items-center gap-1.5 text-sm num",
                              payersBalanced ? "text-muted-foreground" : "text-rose-500",
                            )}
                          >
                            已付 {formatMoney(payerSum, currency)} /{" "}
                            {formatMoney(totalAmount, currency)}
                            {!payersBalanced && (
                              <>
                                {" "}
                                · {payerSum < totalAmount ? "還差" : "超出"}{" "}
                                {formatMoney(Math.abs(totalAmount - payerSum), currency)}
                              </>
                            )}
                            {payersBalanced ? (
                              <Check className="size-3.5 shrink-0" />
                            ) : (
                              <X className="size-3.5 shrink-0" />
                            )}
                          </div>
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <FormField
                        control={form.control}
                        name="payers.0.userId"
                        render={({ field, fieldState }) => (
                          <FormItem>
                            <FormControl>
                              <MemberSelect
                                disabled={!!archive}
                                value={field.value}
                                onValueChange={field.onChange}
                                members={members}
                                photos={photos}
                                placeholder="選擇付款人"
                              />
                            </FormControl>
                            {fieldState.error && <FormMessage />}
                          </FormItem>
                        )}
                      />
                    </>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Split type */}
            <FormField
              control={form.control}
              name="shareType"
              render={({ field }) => (
                <FormItem>
                  <FormLabel>分帳方式</FormLabel>
                  <SegmentedControl
                    label="分帳方式"
                    value={field.value as SplitMode}
                    options={SPLIT_MODES}
                    onChange={(m) => {
                      // Save current values before switching away.
                      const from = field.value as ExpenseFormValues["shareType"];
                      savedValuesByType.current[from] = participants.map((p) => p.value);
                      locksByType.current[from] = lockedParticipants.current;
                      lockedParticipants.current = locksByType.current[m] ?? new Map();

                      field.onChange(m);

                      // If we have saved values for the target type, restore them.
                      const saved = savedValuesByType.current[m];
                      if (saved) {
                        replace(fields.map((f, i) => ({ ...f, value: saved[i] ?? "" })));
                        return;
                      }

                      // Otherwise use new-record defaults.
                      if (m === "exact" || m === "percent") {
                        // Pre-fill with equal-split values so users only need to adjust differences.
                        const total = m === "percent" ? 100 : totalAmount;
                        const includedCount = included.length;
                        if (includedCount > 0 && total > 0) {
                          const equalAmounts = splitEqual(total, includedCount);
                          let idx = 0;
                          replace(
                            fields.map((f, i) => ({
                              ...f,
                              value: participants[i]?.included
                                ? equalAmounts[idx++].toFixed(2)
                                : "",
                            })),
                          );
                        } else {
                          replace(fields.map((f) => ({ ...f, value: "" })));
                        }
                      } else {
                        const defaultValue = m === "shares" ? "1" : m === "adjustment" ? "0" : "";
                        replace(fields.map((f) => ({ ...f, value: defaultValue })));
                      }
                    }}
                  />
                </FormItem>
              )}
            />

            {/* Participants */}
            <FormField
              control={form.control}
              name="participants"
              render={() => (
                <FormItem>
                  <FormLabel>參與者</FormLabel>
                  {archive ? (
                    // Read-only: who was in it and what each came to, with nothing to tick.
                    <Panel>
                      {(initial?.splits ?? []).map((c) => {
                        const m = members.find((x) => x.id === c.debtorId);
                        const label = m ? labels.get(m.id)! : `#${c.debtorId}`;
                        return (
                          <div key={c.debtorId} className="flex items-center gap-3 px-4 py-3">
                            <Avatar
                              src={photos?.[c.debtorId] ?? null}
                              name={label}
                              userId={c.debtorId}
                              size="sm"
                            />
                            <div className="min-w-0 flex-1">
                              <div className="text-sm leading-tight">{label}</div>
                              <div className="mt-0.5 text-xs num text-muted-foreground">
                                {/* No ≈ here: today's rate isn't the one it was archived at. */}
                                {formatMoney(c.amount, currency)}
                              </div>
                            </div>
                          </div>
                        );
                      })}
                    </Panel>
                  ) : (
                    <>
                      <Panel>
                        {fields.map((f, i) => {
                          const m = members.find((x) => x.id === f.userId);
                          const isIncluded = participants[i]?.included ?? false;
                          const computed = computedSplits.find((x) => x.debtorId === f.userId);
                          return (
                            <div
                              key={f.id}
                              className="flex min-h-[60px] items-center gap-3 px-4 py-3"
                            >
                              <FormField
                                control={form.control}
                                name={`participants.${i}.included`}
                                render={({ field }) => (
                                  <Checkbox
                                    checked={field.value}
                                    onCheckedChange={(c) => field.onChange(c === true)}
                                  />
                                )}
                              />
                              <Avatar
                                src={photos?.[f.userId] ?? null}
                                name={m ? labels.get(m.id)! : String(f.userId)}
                                userId={f.userId}
                                size="sm"
                              />
                              <div className="min-w-0 flex-1">
                                <div className="text-sm leading-tight">
                                  {m ? labels.get(m.id)! : `#${f.userId}`}
                                </div>
                                {/* What 份數 and 比例 come to, so a share or a percentage reads as money. */}
                                {(shareType === "shares" || shareType === "percent") &&
                                  isIncluded &&
                                  computed && (
                                    <div className="mt-0.5 text-xs num text-muted-foreground">
                                      {amountLine(computed.amount)}
                                    </div>
                                  )}
                                {shareType === "exact" &&
                                  isIncluded &&
                                  computed &&
                                  rateInUse != null && (
                                    <div className="mt-0.5 text-xs num text-muted-foreground">
                                      ≈{" "}
                                      {formatMoney(
                                        computed.amount * rateInUse,
                                        props.settlementCurrency,
                                      )}
                                    </div>
                                  )}
                                {shareType === "adjustment" &&
                                  isIncluded &&
                                  adjBases.has(f.userId) && (
                                    <div className="mt-0.5 text-xs num text-muted-foreground">
                                      {amountLine(
                                        adjBases.get(f.userId)! +
                                          (parseFloat(participants[i]?.value) || 0),
                                      )}
                                    </div>
                                  )}
                              </div>
                              {shareType === "equal" ? null : (
                                <FormField
                                  control={form.control}
                                  name={`participants.${i}.value`}
                                  render={({ field }) =>
                                    shareType === "percent" ? (
                                      <div className="relative shrink-0">
                                        <Input
                                          type="number"
                                          step="0.01"
                                          min="0"
                                          inputMode="decimal"
                                          className="w-24 pr-6 text-right num"
                                          disabled={!isIncluded}
                                          {...field}
                                          {...makeDistributeHandlers("percent", f.userId, field)}
                                        />
                                        <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted-foreground">
                                          %
                                        </span>
                                      </div>
                                    ) : shareType === "shares" ? (
                                      <div className="relative shrink-0">
                                        <Input
                                          type="number"
                                          step="1"
                                          min="0"
                                          inputMode="numeric"
                                          className="w-24 pr-7 text-right num"
                                          disabled={!isIncluded}
                                          {...field}
                                          onFocus={(e) => {
                                            const def = defaultValueByUserId.get(f.userId);
                                            if (def !== undefined && field.value === def) {
                                              field.onChange("");
                                              e.target.value = "";
                                            }
                                          }}
                                          onBlur={(e) => {
                                            field.onBlur();
                                            if (!e.target.value) {
                                              const def = defaultValueByUserId.get(f.userId) ?? "";
                                              field.onChange(def);
                                            }
                                          }}
                                        />
                                        <span className="pointer-events-none absolute top-1/2 right-3 -translate-y-1/2 text-sm text-muted-foreground">
                                          份
                                        </span>
                                      </div>
                                    ) : shareType === "adjustment" ? (
                                      <div className="flex shrink-0 items-center gap-1">
                                        <span className="text-sm text-muted-foreground select-none">
                                          +
                                        </span>
                                        <Input
                                          type="number"
                                          step="0.01"
                                          min="0"
                                          inputMode="decimal"
                                          className="w-20 text-right num"
                                          disabled={!isIncluded}
                                          {...field}
                                          onFocus={(e) => {
                                            if (field.value === "0") {
                                              field.onChange("");
                                              e.target.value = "";
                                            }
                                          }}
                                          onBlur={(e) => {
                                            field.onBlur();
                                            if (!e.target.value) field.onChange("0");
                                          }}
                                        />
                                      </div>
                                    ) : (
                                      <Input
                                        type="number"
                                        step="0.01"
                                        min="0"
                                        inputMode="decimal"
                                        className="w-24 shrink-0 text-right num"
                                        disabled={!isIncluded}
                                        {...field}
                                        {...makeDistributeHandlers("exact", f.userId, field)}
                                      />
                                    )
                                  }
                                />
                              )}
                            </div>
                          );
                        })}
                      </Panel>
                      {/* Stats bar */}
                      <div className="rounded-2xl bg-secondary/50 px-4 py-3">
                        {shareType === "equal" ? (
                          <div className="flex items-center justify-between">
                            <span className="text-sm num text-muted-foreground">
                              每人 {amountLine(computedSplits[0]?.amount ?? 0)} · 共{" "}
                              {included.length} 人
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                if (!allIncluded)
                                  replace(fields.map((f) => ({ ...f, included: true })));
                              }}
                              className={cn(
                                "flex items-center gap-1 rounded-lg px-2.5 py-1 text-xs font-medium transition-all",
                                allIncluded
                                  ? "bg-primary/10 text-primary"
                                  : "text-muted-foreground hover:text-foreground",
                              )}
                            >
                              {allIncluded && <Check className="size-3" />}
                              全選
                            </button>
                          </div>
                        ) : shareType === "percent" ? (
                          <div
                            className={cn(
                              "flex items-center gap-1.5 text-sm num",
                              splitsBalanced ? "text-muted-foreground" : "text-rose-500",
                            )}
                          >
                            {inputSum.toFixed(2)}% / 100%
                            {!splitsBalanced && (
                              <>
                                {" "}
                                · {inputSum < 100 ? "還差" : "超出"}{" "}
                                {Math.abs(100 - inputSum).toFixed(2)}%
                              </>
                            )}
                            {splitsBalanced ? (
                              <Check className="size-3.5 shrink-0" />
                            ) : (
                              <X className="size-3.5 shrink-0" />
                            )}
                          </div>
                        ) : shareType === "shares" ? (
                          <div
                            className={cn(
                              "flex items-center gap-1.5 text-sm num",
                              splitsBalanced ? "text-muted-foreground" : "text-rose-500",
                            )}
                          >
                            共 {inputSum.toFixed(0)} 份
                            {splitsBalanced ? (
                              <Check className="size-3.5 shrink-0" />
                            ) : (
                              <X className="size-3.5 shrink-0" />
                            )}
                          </div>
                        ) : shareType === "adjustment" ? (
                          <div
                            className={cn(
                              "flex items-center gap-1.5 text-sm num",
                              splitsBalanced ? "text-muted-foreground" : "text-rose-500",
                            )}
                          >
                            額外 {formatMoney(inputSum, currency)} · 每人{" "}
                            {formatMoney(adjBases.values().next().value ?? 0, currency)}
                            {splitsBalanced ? (
                              <Check className="size-3.5 shrink-0" />
                            ) : (
                              <X className="size-3.5 shrink-0" />
                            )}
                          </div>
                        ) : (
                          <div
                            className={cn(
                              "flex items-center gap-1.5 text-sm num",
                              splitsBalanced ? "text-muted-foreground" : "text-rose-500",
                            )}
                          >
                            {formatMoney(inputSum, currency)} / {formatMoney(totalAmount, currency)}
                            {!splitsBalanced && totalAmount > 0 && (
                              <>
                                {" "}
                                · {inputSum < totalAmount ? "還差" : "超出"}{" "}
                                {formatMoney(Math.abs(totalAmount - inputSum), currency)}
                              </>
                            )}
                            {splitsBalanced ? (
                              <Check className="size-3.5 shrink-0" />
                            ) : (
                              <X className="size-3.5 shrink-0" />
                            )}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                  <FormMessage />
                </FormItem>
              )}
            />

            {/* Refunds (issue #178): a quiet action, since few expenses have one. Green with
              a ＋ like 新增付款人, so it doesn't read as the grey 最後由…修改 › link below. */}
            {isEdit && initial && (
              <div className="flex flex-col gap-2">
                {(initial.refunds ?? []).map((r) => {
                  const to =
                    r.receivedBy != null ? members.find((m) => m.id === r.receivedBy) : null;
                  return (
                    <Link
                      key={r.id}
                      href={`${appBase}/groups/${groupId}/refunds/${r.id}`}
                      className="flex items-center gap-3 rounded-2xl bg-secondary/50 px-4 py-3 transition-colors hover:bg-accent/30 active:bg-accent/50"
                    >
                      <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary/10 text-primary">
                        <RefundIcon className="size-4" aria-hidden />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium num">
                          已退稅 {formatMoney(r.amount, r.currency)}
                        </p>
                        <p className="truncate text-xs text-muted-foreground">
                          {to ? labels.get(to.id) : FORMER_MEMBER} 收到 ·{" "}
                          {Number(r.refundedAt.slice(5, 7))}/{Number(r.refundedAt.slice(8, 10))}
                        </p>
                      </div>
                      <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/70" />
                    </Link>
                  );
                })}
                {!archive && (
                  <Link
                    href={`${appBase}/groups/${groupId}/expenses/${initial.id}/refunds/new`}
                    className="flex items-center gap-1.5 self-start text-sm text-primary transition-opacity hover:underline"
                  >
                    <Plus className="size-3.5" />
                    記一筆退稅
                  </Link>
                )}
              </div>
            )}
          </fieldset>

          {form.formState.errors.root && (
            <ErrorNote>{form.formState.errors.root.message}</ErrorNote>
          )}

          {/* Actions */}
          {isEdit && recordedBy && (
            <div className="space-y-1">
              <p className="text-xs text-muted-foreground">
                由 {recordedBy} {initial?.createdVia ? `${viaText(initial.createdVia)} ` : ""}
                {initial?.createdAt ? `於 ${stampLabel(initial.createdAt)} ` : ""}
                記錄
              </p>
              {lastEdit && (
                <Link
                  href={recordHistoryHref({
                    appBase,
                    groupId,
                    recordId: initial!.id,
                    from: pathname,
                  })}
                  className="-mx-2 flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-secondary"
                >
                  <span>
                    最後由 {lastEdit.by} {lastEdit.via ? `${viaText(lastEdit.via)} ` : ""}於{" "}
                    {stampLabel(lastEdit.at)} 修改
                  </span>
                  <ChevronRight className="size-3.5 shrink-0" />
                </Link>
              )}
              {/* Never edited, but its refunds have history of their own (issue #178): the
                  same grey link, so that history is still one tap away. */}
              {!lastEdit && !!initial?.refunds?.length && (
                <Link
                  href={recordHistoryHref({
                    appBase,
                    groupId,
                    recordId: initial.id,
                    from: pathname,
                  })}
                  className="-mx-2 flex items-center justify-between gap-2 rounded-lg px-2 py-1 text-xs text-muted-foreground transition-colors hover:bg-secondary"
                >
                  <span>變更紀錄（含 {initial.refunds.length} 筆退稅）</span>
                  <ChevronRight className="size-3.5 shrink-0" />
                </Link>
              )}
            </div>
          )}
          {!archive && (
            <div className="flex gap-2 pt-1">
              <Button
                type="submit"
                disabled={
                  form.formState.isSubmitting || !form.formState.isValid || receiptUploading
                }
                className="flex-1 rounded-lg"
              >
                {form.formState.isSubmitting ? "儲存中…" : "儲存"}
              </Button>
              {isEdit && (
                <Button
                  type="button"
                  variant="destructive"
                  disabled={deletePending}
                  className="rounded-lg"
                  onClick={() => setDeleteConfirmOpen(true)}
                >
                  刪除
                </Button>
              )}
            </div>
          )}
          {deleteError && <ErrorNote>{deleteError}</ErrorNote>}
        </form>

        <ConfirmDialog
          open={deleteConfirmOpen}
          onOpenChange={setDeleteConfirmOpen}
          title="確認刪除"
          description={`${
            recordedBySomeoneElse && recordedBy
              ? `這筆是 ${recordedBy} 記錄的。刪除後可以到動態紀錄復原。`
              : "刪除後可以到動態紀錄復原。"
          }${
            // Its refunds go with it (each logged and tombstoned), so say so first.
            initial?.refunds?.length
              ? `它的 ${initial.refunds.length} 筆退稅會一起刪除，也會一起復原。`
              : ""
          }`}
          confirmLabel="刪除"
          variant="destructive"
          loading={deletePending}
          onConfirm={handleDelete}
        />
      </Form>
    </>
  );
}
