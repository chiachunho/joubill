"use client";

import { Loader2, Pencil } from "lucide-react";
import { useRef, useState } from "react";

import { Avatar } from "@/components/mini/Avatar";
import { ErrorNote } from "@/components/mini/ErrorNote";
import { MemberNameDialog } from "@/components/mini/MemberNameDialog";
import { GroupCardSkeleton } from "@/components/mini/skeletons";
import { apiErrorStatus, apiErrorText } from "@/lib/api-error";
import { PhotoTooLargeError, shrinkPhoto } from "@/lib/photo-shrink";
import { GROUP_TITLE_MAX } from "@/lib/zod";
import {
  useGetAvatarsQuery,
  useGetGroupInfoQuery,
  useRenameGroupMutation,
  useUploadGroupPhotoMutation,
} from "@/store/api";

/**
 * The top of 群組設定 (issue #195): the group's picture and name, laid out like the 個人設定
 * card. A web group's are its own, so a pencil on each changes it, each saved on its own. A
 * Telegram group's are the chat's (the bot overwrites the name from the chat's title), so they
 * are only shown.
 */
export function GroupCard({ groupId }: { groupId: string }) {
  const { data: info, isError: infoFailed } = useGetGroupInfoQuery(groupId);
  const { data: avatars } = useGetAvatarsQuery(groupId);
  const [renameGroup] = useRenameGroupMutation();
  const [uploadGroupPhoto] = useUploadGroupPhotoMutation();
  // Covers shrinking the photo as well as sending it.
  const [uploading, setUploading] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  // A failed read shows nothing rather than a skeleton that never resolves; the rest of
  // 群組設定 still works without the card.
  if (!info) return infoFailed ? null : <GroupCardSkeleton />;

  const editable = !info.hasTelegramChat;
  const avatar = (
    <Avatar src={avatars?.groupPhoto ?? null} name={info.title} userId={info.id} size="lg" />
  );

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError(null);
    setUploading(true);
    try {
      const photo = await shrinkPhoto(file, "avatar");
      await uploadGroupPhoto({ groupId, file: photo }).unwrap();
    } catch (err) {
      const tooLarge = err instanceof PhotoTooLargeError || apiErrorStatus(err) === 413;
      setError(tooLarge ? "照片太大，請換小一點的" : apiErrorText(err, "頭貼上傳失敗，請再試一次"));
    } finally {
      setUploading(false);
    }
  }

  return (
    <section className="px-4">
      <div className="flex items-center gap-4 rounded-2xl bg-secondary/50 px-4 py-4">
        {editable ? (
          <>
            <button
              type="button"
              onClick={() => fileRef.current?.click()}
              disabled={uploading}
              aria-label="更換群組頭貼"
              className="relative shrink-0 rounded-full focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:outline-hidden"
            >
              {avatar}
              <span className="absolute -right-0.5 -bottom-0.5 flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground ring-2 ring-background">
                {uploading ? (
                  <Loader2 className="size-2.5 animate-spin" />
                ) : (
                  <Pencil className="size-2.5" />
                )}
              </span>
            </button>
            <input
              ref={fileRef}
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="hidden"
              aria-label="群組頭貼檔案"
              onChange={(e) => void onFile(e)}
            />
          </>
        ) : (
          avatar
        )}
        <div className="flex min-w-0 flex-1 items-center gap-1">
          <p className="truncate font-semibold">{info.title}</p>
          {editable && (
            <button
              type="button"
              onClick={() => setRenaming(true)}
              aria-label="編輯群組名稱"
              className="shrink-0 rounded-lg p-1 text-muted-foreground transition-colors hover:bg-accent/30 hover:text-foreground active:bg-accent/50"
            >
              <Pencil className="size-3.5" />
            </button>
          )}
        </div>
      </div>
      {error && (
        <ErrorNote className="mt-2" onDismiss={() => setError(null)}>
          {error}
        </ErrorNote>
      )}

      <MemberNameDialog
        open={renaming}
        onOpenChange={setRenaming}
        title="群組名稱"
        initialName={info.title}
        fieldLabel="群組名稱"
        maxLength={GROUP_TITLE_MAX}
        confirmLabel="儲存"
        onSubmit={async (name) => {
          try {
            await renameGroup({ groupId, title: name.trim() }).unwrap();
            setRenaming(false);
            return null;
          } catch (err) {
            return apiErrorText(err, "儲存失敗，請再試一次");
          }
        }}
      />
    </section>
  );
}
