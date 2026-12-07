"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { skipToken } from "@reduxjs/toolkit/query";
import { ArrowLeft, Calendar as CalendarIcon, ChevronRight } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { useForm, useWatch } from "react-hook-form";

import { useAuthMode } from "@/components/AuthProvider";
import {
  ArchivedRateField,
  ArchivedRecordNote,
  archiveHref,
  READ_ONLY_FIELDS,
} from "@/components/mini/ArchivedRecordNote";
import { ConfirmDialog } from "@/components/mini/ConfirmDialog";
import { ErrorNote } from "@/components/mini/ErrorNote";
import { GroupRateLine } from "@/components/mini/GroupRateLine";
import { MemberSelect } from "@/components/mini/MemberSelect";
import { NoteBox, NoteToggle, useNoteToggle } from "@/components/mini/NoteField";
import { Pill } from "@/components/mini/Pill";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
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
import type { ArchiveRef } from "@/lib/api-types";
import { viaText } from "@/lib/app-ui";
import { dayToLocalDate, localDateToDay } from "@/lib/day";
import { stampLabel } from "@/lib/format";
import { FORMER_MEMBER, labelUser } from "@/lib/label";
import { formatMoney } from "@/lib/money";
import { rateSourceLabel } from "@/lib/rate-source-label";
import type { SettlementMode } from "@/lib/settlement-mode";
import { useTelegramBackButton } from "@/lib/use-tg-back-button";
import { cn } from "@/lib/utils";
import { settlementFormSchema, type SettlementFormValues, SUPPORTED_CURRENCIES } from "@/lib/zod";
import {
  useCreateSettlementMutation,
  useDeleteSettlementMutation,
  useGetEffectiveRateQuery,
  useUpdateSettlementMutation,
} from "@/store/api";

type Member = {
  id: number;
  displayName: string | null;
  firstName: string | null;
  lastName?: string | null;
  username: string | null;
};

type Initial = {
  id: number;
  /** Required, not optional: an omitted field here is exactly how the
   *  attribution silently stopped rendering once before. */
  createdBy: number | null;
  /** When it was entered — distinct from settledAt, the date of the repayment.
   *  Required for the same reason createdBy is. */
  createdAt: string | null;
  /** The AI assistant it was entered through (issue #150): required, like createdBy. */
  createdVia: string | null;
  /** The most recent edit, or null when nobody has touched it since. */
  lastActivity: { actorId: number | null; at: string; via: string | null } | null;
  amount: number;
  currency: string;
  fxRate?: number | null;
  fxQuote?: string | null;
  settledAt: string;
  /** 備註: required so a detail endpoint that stops sending it fails the type check. */
  note: string | null;
  from: { userId: number };
  to: { userId: number };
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
  /** Where to navigate after save/delete. Defaults to /mini/groups/:groupId
   *  (the merged expense/settlement list). */
  returnPath?: string;
};

export function SettlementForm({
  groupId,
  settlementCurrency,
  settlementMode,
  currentUserId,
  members,
  photos,
  initial,
  returnPath,
}: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const mode = useAuthMode();
  // "tma" → /mini, "web" → /app. Same split the fetchers make below.
  const appBase = mode === "web" ? "/app" : "/mini";
  const isEdit = !!initial;
  const archive = initial?.archive ?? null;
  // A merge can leave a settlement whose two sides are now the same person. It can't pass the
  // from ≠ to rule, so it stays as it is until someone deletes it.
  const merged = !!initial && initial.from.userId === initial.to.userId;

  // Anyone in the group may edit or delete any record, so who entered it is
  // shown rather than enforced — attribution in place of a lock (see CLAUDE.md).
  const recorder =
    initial?.createdBy != null ? members.find((m) => m.id === initial.createdBy) : undefined;
  // A creator who has since left the group is still named, not dropped: this line is what
  // stands in for an owner lock.
  const recordedBy = recorder
    ? labelUser({ ...recorder, userId: recorder.id }, currentUserId)
    : initial?.createdBy != null
      ? FORMER_MEMBER
      : null;
  const recordedBySomeoneElse = initial?.createdBy != null && initial.createdBy !== currentUserId;

  // Only rendered once someone has actually edited the record — see ExpenseForm.
  const lastEditor = initial?.lastActivity
    ? members.find((m) => m.id === initial.lastActivity?.actorId)
    : undefined;
  const lastEdit = initial?.lastActivity
    ? {
        by: lastEditor
          ? labelUser({ ...lastEditor, userId: lastEditor.id }, currentUserId)
          : FORMER_MEMBER,
        at: initial.lastActivity.at,
        via: initial.lastActivity.via,
      }
    : null;
  const back = returnPath ?? `/mini/groups/${groupId}`;

  const backToList = useCallback(() => {
    router.push(back);
  }, [router, back]);
  useTelegramBackButton(backToList);

  const form = useForm<SettlementFormValues>({
    resolver: zodResolver(settlementFormSchema),
    mode: "onChange",
    defaultValues: {
      fromUserId: initial ? String(initial.from.userId) : "",
      toUserId: initial ? String(initial.to.userId) : "",
      amount: initial ? initial.amount.toFixed(2) : "",
      currency: (initial?.currency ?? settlementCurrency) as SettlementFormValues["currency"],
      // Restore a pinned rate only while it still targets the group's current
      // settlement currency; a dormant pin (default changed since) starts blank.
      fxRate:
        initial?.fxRate != null && initial.fxQuote === settlementCurrency
          ? String(initial.fxRate)
          : "",
      settledDate: initial ? dayToLocalDate(initial.settledAt) : new Date(),
      note: initial?.note ?? "",
    },
  });

  const amount = useWatch({ control: form.control, name: "amount" });
  const currency = useWatch({ control: form.control, name: "currency" });
  const settledDate = useWatch({ control: form.control, name: "settledDate" });
  const note = useWatch({ control: form.control, name: "note" });
  const noteToggle = useNoteToggle(initial?.note);
  const isForeignCurrency = currency !== settlementCurrency;
  const perCurrency = settlementMode === "per_currency";

  // A rate typed for one currency is meaningless for another — clear the field
  // when the currency changes, restoring the saved pin when switching back to
  // the record's stored currency.
  useEffect(() => {
    const restored =
      initial?.fxRate != null &&
      initial.fxQuote === settlementCurrency &&
      currency === initial.currency
        ? String(initial.fxRate)
        : "";
    if (form.getValues("fxRate") !== restored) {
      form.setValue("fxRate", restored, { shouldValidate: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currency]);

  // Reference rate (group custom rate if set, else market rate as of the date).
  // `data` keeps the previous date's result while the new one loads, so nothing derived
  // from it is shown while `isFetching` (the ≈ line is a skeleton instead).
  const {
    data: effectiveRate,
    currentData: currentRate,
    isFetching,
  } = useGetEffectiveRateQuery(
    isForeignCurrency ? { groupId, base: currency, date: localDateToDay(settledDate) } : skipToken,
  );
  // Only a load for a NEW date counts; a background refresh of the same date keeps the value.
  const rateFetching = isFetching && currentRate === undefined;
  const [createSettlement] = useCreateSettlementMutation();
  const [updateSettlement] = useUpdateSettlementMutation();
  const [deleteSettlement] = useDeleteSettlementMutation();

  async function onSubmit(values: SettlementFormValues) {
    const body = {
      fromUserId: Number(values.fromUserId),
      toUserId: Number(values.toUserId),
      amount: parseFloat(values.amount),
      currency: values.currency,
      // Under 保留各幣別 no rate is sent: an edit keeps a paused pin (`updateFxColumns`).
      ...(!perCurrency && {
        fxRate:
          values.currency !== settlementCurrency && values.fxRate !== ""
            ? parseFloat(values.fxRate)
            : null,
      }),
      settledAt: localDateToDay(values.settledDate),
      note: values.note.trim() || null,
    };

    try {
      if (isEdit) {
        await updateSettlement({ groupId, settlementId: initial!.id, body }).unwrap();
      } else {
        await createSettlement({ groupId, body }).unwrap();
      }
    } catch (e) {
      form.setError("root", {
        message: saveErrorMessage(e, "這筆還款"),
      });
      return;
    }
    router.push(back);
  }

  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deletePending, setDeletePending] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  async function handleDelete() {
    if (!initial) return;
    setDeletePending(true);
    try {
      await deleteSettlement({ groupId, settlementId: initial.id }).unwrap();
    } catch (e) {
      setDeletePending(false);
      setDeleteError(deleteErrorMessage({ status: apiErrorStatus(e) ?? 0 }, "這筆還款"));
      return;
    }
    setDeletePending(false);
    router.push(back);
  }

  return (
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
                onClick={backToList}
              >
                <ArrowLeft className="size-4" />
              </Button>
            )}
            <div className="flex items-center gap-2">
              <h1 className="text-lg font-semibold">
                {archive ? "還款" : isEdit ? "編輯還款" : "新增還款"}
              </h1>
              {archive && <Pill>已封存</Pill>}
            </div>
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
          {/* From */}
          <FormField
            control={form.control}
            name="fromUserId"
            render={({ field }) => (
              <FormItem>
                <FormLabel>付款人（誰轉帳）</FormLabel>
                <MemberSelect
                  disabled={!!archive}
                  value={field.value}
                  onValueChange={field.onChange}
                  members={members}
                  photos={photos}
                  placeholder="選擇付款人"
                />
                <FormMessage />
              </FormItem>
            )}
          />

          {/* To */}
          <FormField
            control={form.control}
            name="toUserId"
            render={({ field }) => (
              <FormItem>
                <FormLabel>收款人（誰收到錢）</FormLabel>
                <MemberSelect
                  disabled={!!archive}
                  value={field.value}
                  onValueChange={field.onChange}
                  members={members}
                  photos={photos}
                  placeholder="選擇收款人"
                />
                <FormMessage />
              </FormItem>
            )}
          />

          {/* Amount + currency */}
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
              converted={
                currentRate?.rate != null && (parseFloat(amount) || 0) > 0
                  ? (parseFloat(amount) || 0) * currentRate.rate
                  : null
              }
              loading={rateFetching && (parseFloat(amount) || 0) > 0}
              settlementCurrency={settlementCurrency}
              ratesHref={`${appBase}/groups/${groupId}/settings/rates`}
            />
          )}

          {/* Custom FX rate (foreign-currency settlements only) */}
          {isForeignCurrency && !perCurrency && !archive && (
            <FormField
              control={form.control}
              name="fxRate"
              render={({ field }) => {
                const typed = parseFloat(field.value);
                const usingCustom = field.value !== "" && Number.isFinite(typed) && typed > 0;
                const rateInUse = usingCustom ? typed : (effectiveRate?.rate ?? null);
                const total = parseFloat(amount) || 0;
                return (
                  <FormItem>
                    <FormLabel>
                      匯率（1 {currency} = ? {settlementCurrency}）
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
                    {!usingCustom && rateFetching && total > 0 ? (
                      <Skeleton className="h-4 w-48" />
                    ) : rateInUse != null && total > 0 ? (
                      <p className="text-xs num text-muted-foreground">
                        ≈ {formatMoney(total * rateInUse, settlementCurrency)}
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
            name="settledDate"
            render={({ field }) => (
              <FormItem>
                <div className="flex items-center justify-between">
                  <FormLabel>日期</FormLabel>
                  {!archive && (
                    <NoteToggle
                      open={noteToggle.open}
                      hasText={note.trim() !== ""}
                      onToggle={noteToggle.toggle}
                    />
                  )}
                </div>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      disabled={!!archive}
                      type="button"
                      variant="outline"
                      className={cn("w-full justify-start text-base font-normal md:text-sm")}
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
                {/* 備註 folds under 日期 (src/components/mini/NoteField.tsx); a settlement has no 說明. */}
                {noteToggle.open && (
                  <NoteBox
                    value={note}
                    onChange={(v) => form.setValue("note", v, { shouldValidate: true })}
                    placeholder="選填，例如：轉帳末五碼"
                    autoFocus={noteToggle.autoFocus}
                  />
                )}
              </FormItem>
            )}
          />
        </fieldset>

        {form.formState.errors.root && <ErrorNote>{form.formState.errors.root.message}</ErrorNote>}

        {/* Actions */}
        {isEdit && recordedBy && (
          <div className="space-y-1">
            <p className="text-xs text-muted-foreground">
              由 {recordedBy} {initial?.createdVia ? `${viaText(initial.createdVia)} ` : ""}
              {initial?.createdAt ? `於 ${stampLabel(initial.createdAt)} ` : ""}記錄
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
          </div>
        )}
        {merged && !archive && (
          <p className="rounded-lg bg-secondary px-3.5 py-2.5 text-sm text-muted-foreground">
            付款人和收款人已合併成同一個人，這筆還款無法再編輯，只能刪除。
          </p>
        )}
        {!archive && (
          <div className="flex gap-2 pt-1">
            <Button
              type="submit"
              disabled={merged || form.formState.isSubmitting || !form.formState.isValid}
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
        description={
          recordedBySomeoneElse && recordedBy
            ? `這筆是 ${recordedBy} 記錄的。刪除後無法復原，動態紀錄會留下這次刪除。`
            : "刪除後無法復原，動態紀錄會留下這次刪除。"
        }
        confirmLabel="刪除"
        variant="destructive"
        loading={deletePending}
        onConfirm={handleDelete}
      />
    </Form>
  );
}
