import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";

import { db } from "@/db";
import { groups } from "@/db/schema";
import { assertGroupMember, getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { telegramChatId, whereNoChat } from "@/lib/chat";
import { storedGroupPhotoUrl } from "@/lib/group-photo";
import {
  MAX_RECEIPT_BYTES,
  ReceiptUploadError,
  sniffImage,
  uploadReceiptPhoto,
} from "@/lib/receipt-upload";
import { logGroupPhotoChanged } from "@/lib/record-mutation";
import { requireId } from "@/lib/route-params";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Replace a web group's picture (multipart `file`). It is stored like a receipt: posted to the
 * storage channel by `uploadReceiptPhoto`, with only the `file_id` kept. The upload happens
 * here rather than taking a `file_id` from the client, so a group can't be pointed at a photo
 * someone else uploaded. A group with a Telegram chat is refused (409): its photo is the chat's.
 */
export const POST = withAuth(async (req: Request, { params }: Params) => {
  const auth = await getAuth(req);
  const groupId = requireId((await params).id, "group id");
  await assertGroupMember(auth.user.id, groupId);

  const [group] = await db
    .select({ chatType: groups.chatType, chatId: groups.chatId })
    .from(groups)
    .where(eq(groups.id, groupId));
  if (!group) return NextResponse.json({ error: "group not found" }, { status: 404 });
  if (telegramChatId(group) !== null) {
    return NextResponse.json(
      { error: "Telegram 群組的頭貼跟著 Telegram，要在 Telegram 裡換" },
      { status: 409 },
    );
  }

  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  if (!(file instanceof File)) return NextResponse.json({ error: "no file" }, { status: 400 });
  if (file.size > MAX_RECEIPT_BYTES) {
    return NextResponse.json({ error: "照片太大（最多 10 MB）" }, { status: 413 });
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  // The bytes decide, never the client's content type.
  const mime = sniffImage(bytes);
  if (!mime) {
    return NextResponse.json({ error: "只能上傳 JPEG、PNG 或 WebP 照片" }, { status: 400 });
  }

  let fileId: string;
  try {
    fileId = await uploadReceiptPhoto(bytes, mime, file.name || "group.jpg");
  } catch (err) {
    if (err instanceof ReceiptUploadError) {
      return NextResponse.json({ error: "上傳失敗，請再試一次" }, { status: 502 });
    }
    throw err;
  }

  // Conditional on still having no chat: a `/link` during the upload makes it the chat's photo.
  const updated = await db
    .update(groups)
    .set({ photoFileId: fileId, updatedAt: new Date() })
    .where(and(eq(groups.id, groupId), whereNoChat()))
    .returning({ id: groups.id });
  if (updated.length === 0) {
    return NextResponse.json(
      { error: "Telegram 群組的頭貼跟著 Telegram，要在 Telegram 裡換" },
      { status: 409 },
    );
  }
  await logGroupPhotoChanged(groupId, { userId: auth.user.id, source: "app" });

  return NextResponse.json({ photoUrl: storedGroupPhotoUrl(fileId) });
});
