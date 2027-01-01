import { serverEnv } from "@/lib/env";
import { normalizeInviteCode } from "@/lib/invite";

/**
 * Mini App deep links — the `startapp` payload, built here and parsed here.
 *
 * The format is a wire contract with two ends that are far apart: the bot builds
 * these URLs (expense card, settlement notice, /start, /app, /list, /balance,
 * /join) and the API auth path reads the payload back out of Telegram's
 * `initData.start_param` to decide which group — and which record — to open. A
 * builder that drifts from the parser doesn't fail loudly; the link just lands
 * on the group list, or nowhere, and nobody notices for a while.
 *
 * So the shape lives in exactly one file, with `parseStartParam` unit-tested
 * against the builders rather than against hand-written strings.
 *
 * Telegram restriction worth remembering at the call sites: a `web_app` button
 * only works in private chat, so groups get a plain url button with `startapp`,
 * which Telegram turns into a Mini App launch.
 */

/** `group_<chatId>` — opens the group. */
export function groupLink(botUsername: string, chatId: number): string {
  return miniAppUrl(botUsername, `group_${chatId}`);
}

/** `group_<chatId>_exp_<id>` — opens an expense's edit form. */
export function expenseLink(botUsername: string, chatId: number, expenseId: number): string {
  return miniAppUrl(botUsername, `group_${chatId}_exp_${expenseId}`);
}

/** `group_<chatId>_exp_<id>_rcp` — opens an expense's edit form at its receipt photos (issue #163). */
export function expenseReceiptsLink(
  botUsername: string,
  chatId: number,
  expenseId: number,
): string {
  return miniAppUrl(botUsername, `group_${chatId}_exp_${expenseId}_rcp`);
}

/** `group_<chatId>_stl_<id>` — opens a settlement's edit form. */
export function settlementLink(botUsername: string, chatId: number, settlementId: number): string {
  return miniAppUrl(botUsername, `group_${chatId}_stl_${settlementId}`);
}

/** `group_<chatId>_rfd_<id>` — opens a refund's edit form. */
export function refundLink(botUsername: string, chatId: number, refundId: number): string {
  return miniAppUrl(botUsername, `group_${chatId}_rfd_${refundId}`);
}

/** `group_<chatId>_arc_<id>` — opens one of the group's archives (封存的帳, issue #210). */
export function archiveLink(botUsername: string, chatId: number, archiveId: number): string {
  return miniAppUrl(botUsername, `group_${chatId}_arc_${archiveId}`);
}

/** `join_<code>` — opens the invite preview, where the person confirms joining. */
export function joinLink(botUsername: string, code: string): string {
  return miniAppUrl(botUsername, `join_${code}`);
}

/** Opens Telegram's "add to group" picker for the bot (not a Mini App link). */
export function addToGroupLink(botUsername: string): string {
  return `https://t.me/${botUsername}?startgroup=true`;
}

function miniAppUrl(botUsername: string, startParam: string): string {
  const appName = serverEnv().TELEGRAM_MINI_APP_NAME;
  return `https://t.me/${botUsername}/${appName}?startapp=${startParam}`;
}

export type StartParam =
  | {
      kind: "group";
      /** Telegram chat id — negative for groups, so the pattern allows a leading `-`. */
      telegramChatId: number;
      /** Set when the link pointed at one record. */
      record?: { kind: "expense" | "settlement" | "refund"; id: number };
      /** Set when the link pointed at an expense's receipt photos. */
      focus?: "receipts";
      /** Set when the link pointed at one archive. */
      archiveId?: number;
    }
  | { kind: "join"; code: string };

const WITH_RECORD = /^group_(-?\d+)_(exp|stl|rfd)_(\d+)$/;
const RECORD_KINDS = { exp: "expense", stl: "settlement", rfd: "refund" } as const;
const WITH_RECEIPTS = /^group_(-?\d+)_exp_(\d+)_rcp$/;
const WITH_ARCHIVE = /^group_(-?\d+)_arc_(\d+)$/;
const GROUP_ONLY = /^group_(-?\d+)$/;
const JOIN = /^join_([A-Za-z0-9]+)$/;

/** Reads a `startapp` payload back. Returns null for anything unrecognised. */
export function parseStartParam(raw: string | null | undefined): StartParam | null {
  if (!raw) return null;

  const join = raw.match(JOIN);
  if (join) {
    const code = normalizeInviteCode(join[1]);
    return code ? { kind: "join", code } : null;
  }

  const withRecord = raw.match(WITH_RECORD);
  if (withRecord) {
    const telegramChatId = Number(withRecord[1]);
    if (!Number.isFinite(telegramChatId)) return null;
    return {
      kind: "group",
      telegramChatId,
      record: {
        kind: RECORD_KINDS[withRecord[2] as keyof typeof RECORD_KINDS],
        id: Number(withRecord[3]),
      },
    };
  }

  const withReceipts = raw.match(WITH_RECEIPTS);
  if (withReceipts) {
    const telegramChatId = Number(withReceipts[1]);
    if (!Number.isFinite(telegramChatId)) return null;
    return {
      kind: "group",
      telegramChatId,
      record: { kind: "expense", id: Number(withReceipts[2]) },
      focus: "receipts",
    };
  }

  const withArchive = raw.match(WITH_ARCHIVE);
  if (withArchive) {
    const telegramChatId = Number(withArchive[1]);
    if (!Number.isFinite(telegramChatId)) return null;
    return { kind: "group", telegramChatId, archiveId: Number(withArchive[2]) };
  }

  const groupOnly = raw.match(GROUP_ONLY);
  if (groupOnly) {
    const telegramChatId = Number(groupOnly[1]);
    if (!Number.isFinite(telegramChatId)) return null;
    return { kind: "group", telegramChatId };
  }

  return null;
}
