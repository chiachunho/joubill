"use client";

import Link from "next/link";
import {
  ChevronRight,
  Clock,
  Coins,
  Eraser,
  Hash,
  ImageIcon,
  KeyRound,
  Link2,
  Link2Off,
  Lock,
  Pencil,
  Sparkles,
  UserCheck,
  type LucideIcon,
} from "lucide-react";

import { Panel, Section } from "@/components/mini/Panel";
import { IconTile } from "@/components/mini/IconTile";
import { RefundIcon } from "@/components/mini/RefundIcon";
import { Avatar } from "@/components/mini/Avatar";
import { activityFeedHref, recordHistoryHref } from "@/lib/activity-link";
import { viaText } from "@/lib/app-ui";
import { dayLabel, stampLabel } from "@/lib/format";
import { labelUser } from "@/lib/label";
import { changeHeading, pinsClearedLine, rateLockImpact } from "@/lib/record-audit";
import type { ActivityEntry } from "@/lib/record-history";

/**
 * The audit log, rendered.
 *
 * Shared by the group feed and a single record's history, and by `/mini` and
 * `/app` alike — the diffing already happens server-side (`record-history.ts`),
 * so what is left here is one row shape that all four views draw from. A second
 * copy of this would let "改了金額" mean two different things depending on where
 * you read it.
 */

type Props = {
  entries: ActivityEntry[];
  /** Photos keyed by user id, from the group's avatars endpoint. */
  photos?: Record<number, string | null>;
  currentUserId?: number;
  /** "/mini" or "/app" — the row links stay on the front end you came from. */
  appBase: string;
  groupId: string | number;
  /** Group feed names the record in each row; a record's own history doesn't. */
  showRecordLabel?: boolean;
  /**
   * Whether a row may link to its record's history. False on that history page
   * itself — every row there would link to the page you are already on, which
   * renders a chevron that promises navigation and then does nothing.
   */
  linkRows?: boolean;
  /** Day headings only make sense on the feed; a record's history is short. */
  groupByDay?: boolean;
  /** On one record's history: that record, so rows of its refunds can link out. */
  currentRecordId?: number;
};

/** The group-level events, which have no one record to show and so wear an icon, not an avatar. */
const GROUP_EVENT_ICONS: Record<string, LucideIcon | undefined> = {
  rate_locked: Lock,
  rate_pins_cleared: Eraser,
  invite_reset: KeyRound,
  chat_linked: Link2,
  chat_unlinked: Link2Off,
  timezone_changed: Clock,
  notice_thread_changed: Hash,
  group_renamed: Pencil,
  group_photo_changed: ImageIcon,
  member_claimed: UserCheck,
  account_merged: UserCheck,
  settlement_mode_changed: Coins,
  settlement_currency_changed: Coins,
  group_rate_created: Coins,
};

function ChangeLine({ entry }: { entry: ActivityEntry }) {
  if (entry.rateLock) return <>{rateLockImpact(entry.rateLock)}</>;
  if (entry.pinsCleared) return <>{pinsClearedLine(entry.pinsCleared)}</>;

  if (entry.groupEvent?.claimedCount != null) {
    return <>{entry.groupEvent.claimedCount} 筆紀錄改記在他名下</>;
  }

  if (entry.changes?.length) {
    return (
      <>
        {entry.changes.map((c, i) => (
          <span key={c.key}>
            {i > 0 && " · "}
            {c.label}{" "}
            {/* Struck-through grey for the old value and solid for the new,
                deliberately not red/green: those two are reserved for the sign
                of an amount (docs/design-system.md), and reusing them here
                would read as a direction of money rather than of change. */}
            <span className="num line-through opacity-70">{c.before}</span>
            <span className="px-0.5 opacity-50">→</span>
            <span className="font-semibold num text-foreground">{c.after}</span>
            {c.detail && <span className="opacity-80"> · {c.detail}</span>}
          </span>
        ))}
      </>
    );
  }

  return <>{entry.summary}</>;
}

function Row({
  entry,
  photos,
  currentUserId,
  appBase,
  groupId,
  showRecordLabel,
  showDate,
  linkRows,
  currentRecordId,
}: {
  entry: ActivityEntry;
  photos?: Record<number, string | null>;
  currentUserId?: number;
  appBase: string;
  groupId: string | number;
  showRecordLabel: boolean;
  showDate: boolean;
  linkRows: boolean;
  currentRecordId?: number;
}) {
  const who = entry.actor
    ? labelUser({ ...entry.actor, userId: entry.actor.userId }, currentUserId)
    : // No person: the migration clearing dormant rates (scripts/next-release/0012).
      "系統";

  const [date, time] = stampLabel(entry.at).split(" ");
  const stamp = { date, time };

  // A rate lock belongs to the group rather than to any one row, so it has no
  // history to open. A deleted record does: its log rows outlive it (`record_id`
  // has no foreign key), and that history is how you find out who removed it.
  // On an expense's own history, its refunds' rows (issue #178) are another record's: they
  // are marked and open that refund's history, whose 返回 comes back here.
  const ofRefund =
    currentRecordId != null &&
    entry.recordType === "refund" &&
    entry.recordId != null &&
    entry.recordId !== currentRecordId;
  const href =
    (linkRows || ofRefund) &&
    entry.recordId != null &&
    entry.action !== "rate_locked" &&
    entry.action !== "rate_pins_cleared"
      ? recordHistoryHref({
          appBase,
          groupId,
          recordId: entry.recordId,
          // 返回 on the history page comes back to this feed, or to this record's history.
          from: ofRefund
            ? recordHistoryHref({ appBase, groupId, recordId: currentRecordId })
            : activityFeedHref({ appBase, groupId }),
        })
      : null;

  const EventIcon = GROUP_EVENT_ICONS[entry.action];

  const body = (
    <>
      {EventIcon ? (
        <IconTile icon={EventIcon} />
      ) : (
        <span className="relative shrink-0">
          <Avatar
            src={entry.actor ? photos?.[entry.actor.userId] : null}
            name={who}
            userId={entry.actor?.userId ?? 0}
            size="sm"
          />
          {entry.via && (
            // The corner mark for a change a linked application made, named for screen readers.
            <span
              role="img"
              aria-label={viaText(entry.via)}
              className="absolute -right-1 -bottom-1 flex size-3.5 items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-background"
            >
              <Sparkles className="size-2" />
            </span>
          )}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm leading-snug">
          <span className="font-semibold">{who}</span>
          {entry.via && ` ${viaText(entry.via)}`} {changeHeading(entry, showRecordLabel)}
          {ofRefund && (
            <span className="ml-1.5 inline-flex translate-y-0.5 rounded-lg bg-muted p-1 align-baseline text-muted-foreground">
              <RefundIcon className="size-3" aria-label="退稅" role="img" />
            </span>
          )}
        </p>
        <p className="mt-0.5 text-xs leading-snug text-muted-foreground">
          <ChangeLine entry={entry} />
        </p>
      </div>
      {/* Time top-right, chevron bottom-right, in a column of its own so a row
          without a chevron (a rate lock, a group event) keeps its time exactly
          where the others have it. */}
      <div className="flex min-h-9 shrink-0 flex-col items-end justify-between self-stretch">
        <span className="text-right text-xs leading-tight num text-muted-foreground">
          {/* Day headings carry the date on the feed, so rows there show only a
              time; a record's own history has no headings and shows both. */}
          {showDate ? `${stamp.date} ${stamp.time}` : stamp.time}
        </span>
        {href ? (
          <ChevronRight className="size-3.5 text-muted-foreground/70" />
        ) : (
          // Only where some rows link: on a record's own history none do, and
          // the spacer would just narrow every row's text.
          linkRows && <span className="size-3.5" aria-hidden />
        )}
      </div>
    </>
  );

  const className = "flex items-start gap-3 px-4 py-3";
  return href ? (
    <Link
      href={href}
      className={`${className} transition-colors hover:bg-accent/30 active:bg-accent/50`}
    >
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}

export function ActivityList({
  entries,
  photos,
  currentUserId,
  appBase,
  groupId,
  showRecordLabel = false,
  groupByDay = false,
  linkRows = true,
  currentRecordId,
}: Props) {
  if (!groupByDay) {
    return (
      <section className="px-4">
        <Panel>
          {entries.map((e) => (
            <Row
              key={e.id}
              entry={e}
              photos={photos}
              currentUserId={currentUserId}
              appBase={appBase}
              groupId={groupId}
              showRecordLabel={showRecordLabel}
              showDate
              linkRows={linkRows}
              currentRecordId={currentRecordId}
            />
          ))}
        </Panel>
      </section>
    );
  }

  const byDay = new Map<string, ActivityEntry[]>();
  for (const e of entries) {
    const label = dayLabel(e.at);
    if (!byDay.has(label)) byDay.set(label, []);
    byDay.get(label)!.push(e);
  }

  return (
    <>
      {Array.from(byDay.entries()).map(([label, group]) => (
        <Section key={label} title={label}>
          <Panel>
            {group.map((e) => (
              <Row
                key={e.id}
                entry={e}
                photos={photos}
                currentUserId={currentUserId}
                appBase={appBase}
                groupId={groupId}
                showRecordLabel={showRecordLabel}
                showDate={false}
                linkRows={linkRows}
                currentRecordId={currentRecordId}
              />
            ))}
          </Panel>
        </Section>
      ))}
    </>
  );
}
