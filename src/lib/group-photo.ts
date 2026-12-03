import { receiptPhotoUrl } from "@/lib/tg-photo-sign";

/**
 * The signed link to a web group's own picture (`groups.photo_file_id`), or null for none.
 * A group with a chat shows the chat's photo instead, which the callers look up from Telegram;
 * this is the other half, shared by `GET /api/groups/[id]/avatars` and
 * `GET /api/me/groups/photos` so the group page and the group list can't show different pictures.
 */
export function storedGroupPhotoUrl(photoFileId: string | null | undefined): string | null {
  return photoFileId ? receiptPhotoUrl(photoFileId) : null;
}
