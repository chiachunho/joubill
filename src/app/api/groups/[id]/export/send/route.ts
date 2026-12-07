import { eq } from "drizzle-orm";
import { InputFile } from "grammy";
import { NextResponse } from "next/server";

import { getBot } from "@/bot";
import { db } from "@/db";
import { groups } from "@/db/schema";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { buildGroupExport } from "@/lib/export";
import { chatTargetOf, sendToGroupChat } from "@/lib/notice-thread";
import { requireId } from "@/lib/route-params";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Posts the CSV into the group's Telegram chat. This is the Mini App's export:
 * Telegram's webview can't be handed an authenticated download, but the bot can
 * drop the file in the chat where every member can open it.
 */
export const POST = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const [group] = await db.select().from(groups).where(eq(groups.id, groupId));
  if (!group) return NextResponse.json({ error: "group not found" }, { status: 404 });
  const target = chatTargetOf(group);
  if (target === null) {
    return NextResponse.json({ error: "這個群組沒有 Telegram 聊天室" }, { status: 400 });
  }

  // `archive=<id>` exports one archive (封存, issue #210) instead of the current ledger.
  const rawArchive = new URL(req.url).searchParams.get("archive");
  const file = await buildGroupExport(
    groupId,
    new Date(),
    rawArchive != null
      ? { kind: "archive", archiveId: requireId(rawArchive, "archive id") }
      : { kind: "current" },
  );
  if (!file) return NextResponse.json({ error: "group not found" }, { status: 404 });

  try {
    const api = getBot().api;
    await sendToGroupChat(api, target, (thread) =>
      api.sendDocument(target.chatId, new InputFile(Buffer.from(file.csv), file.filename), thread),
    );
  } catch (err) {
    console.error("[export] sendDocument failed:", err);
    return NextResponse.json({ error: "傳送失敗，請確認機器人還在群組裡" }, { status: 502 });
  }
  return NextResponse.json({ ok: true });
});
