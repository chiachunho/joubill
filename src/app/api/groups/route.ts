import { NextResponse } from "next/server";

import { db } from "@/db";
import { groupMembers, groups, users } from "@/db/schema";
import { getAuth } from "@/lib/auth";
import { withAuth } from "@/lib/auth/route";
import { rotateInvite } from "@/lib/invites";
import { isDuplicateName } from "@/lib/placeholder";
import { DEFAULT_SETTLEMENT_MODE } from "@/lib/settlement-mode";
import { DEFAULT_TIME_ZONE } from "@/lib/timezone";
import { groupCreateSchema } from "@/lib/zod";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Creates a group with no chat (`chat_type` / `chat_id` stay NULL) its first invite,
 *  and a placeholder member for each of `memberNames`: all of it, or nothing. */
export const POST = withAuth(async (req: Request) => {
  const auth = await getAuth(req);

  const parsed = groupCreateSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "invalid body" },
      { status: 400 },
    );
  }

  const memberNames = parsed.data.memberNames ?? [];
  // The names are unique among themselves (the schema); the creator is the only other member.
  const taken = memberNames.find((name) => isDuplicateName(name, [auth.user]));
  if (taken !== undefined) {
    return NextResponse.json({ error: `「${taken}」和你的名字相同` }, { status: 409 });
  }

  const group = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(groups)
      .values({
        title: parsed.data.title,
        settlementCurrency: parsed.data.settlementCurrency,
        timezone: parsed.data.timezone ?? DEFAULT_TIME_ZONE,
        settlementMode: parsed.data.settlementMode ?? DEFAULT_SETTLEMENT_MODE,
      })
      .returning();
    await tx.insert(groupMembers).values({ groupId: created.id, userId: auth.user.id });
    if (memberNames.length > 0) {
      const added = await tx
        .insert(users)
        .values(memberNames.map((firstName) => ({ firstName, placeholderGroupId: created.id })))
        .returning({ id: users.id });
      await tx
        .insert(groupMembers)
        .values(added.map((user) => ({ groupId: created.id, userId: user.id })));
    }
    await rotateInvite(tx, created.id, auth.user.id);
    return created;
  });

  return NextResponse.json({ id: group.id }, { status: 201 });
});
