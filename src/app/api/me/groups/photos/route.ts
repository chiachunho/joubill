import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { Api } from "grammy";

import { db } from "@/db";
import { groupMembers, groups } from "@/db/schema";
import { telegramChatId } from "@/lib/chat";
import { storedGroupPhotoUrl } from "@/lib/group-photo";
import { getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { serverEnv } from "@/lib/env";
import { pathPhotoUrl } from "@/lib/tg-photo-sign";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type PhotosResponse = { photos: Record<number, string | null> };
/** Chat photos only: a web group's own picture is a column, read fresh on every request so a
 *  change shows at once. */
type CacheEntry = { photos: Record<number, string | null>; expires: number };
const cache = new Map<number, CacheEntry>(); // keyed by userId
const TTL = 4 * 60 * 60 * 1000;

export const GET = withAuth(async (req: Request) => {
  const auth = await getAuth(req);

  const rows = await db
    .select({
      id: groups.id,
      chatType: groups.chatType,
      chatId: groups.chatId,
      photoFileId: groups.photoFileId,
    })
    .from(groups)
    .innerJoin(groupMembers, eq(groupMembers.groupId, groups.id))
    .where(eq(groupMembers.userId, auth.user.id));

  const stored: Record<number, string | null> = {};
  for (const row of rows) {
    if (telegramChatId(row) === null) stored[row.id] = storedGroupPhotoUrl(row.photoFileId);
  }

  const cached = cache.get(auth.user.id);
  if (cached && cached.expires > Date.now()) {
    return NextResponse.json({ photos: { ...cached.photos, ...stored } } satisfies PhotosResponse);
  }

  const { TELEGRAM_BOT_TOKEN: token } = serverEnv();
  const tgApi = new Api(token);

  const results = await Promise.allSettled(
    rows.map(async ({ id, ...group }) => {
      // No chat (a group made on the web): its own picture, filled in from `stored` below.
      const chatId = telegramChatId(group);
      if (chatId === null) return { id, url: null };
      try {
        const chat = await tgApi.getChat(chatId);
        const photo = (chat as { photo?: { big_file_id: string } }).photo;
        if (!photo?.big_file_id) return { id, url: null };
        const file = await tgApi.getFile(photo.big_file_id);
        if (!file.file_path) return { id, url: null };
        return { id, url: pathPhotoUrl(file.file_path) };
      } catch {
        return { id, url: null };
      }
    }),
  );

  const photos: Record<number, string | null> = {};
  for (const r of results) {
    if (r.status === "fulfilled") photos[r.value.id] = r.value.url;
  }

  cache.set(auth.user.id, { photos, expires: Date.now() + TTL });
  return NextResponse.json({ photos: { ...photos, ...stored } } satisfies PhotosResponse);
});
