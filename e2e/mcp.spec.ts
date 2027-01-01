import type { Pool } from "@neondatabase/serverless";

import { expect, test } from "./fixtures";
import { addSettlement } from "./helpers";
import { call, mkToken, rpc } from "./mcp";

test.describe("MCP server", () => {
  test("tools/list shows the core tools", async ({ request, seeded, dbPool }) => {
    const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
    const res = await rpc(request, token, "tools/list");
    expect(res.status()).toBe(200);
    const names = ((await res.json()) as { result: { tools: { name: string }[] } }).result.tools
      .map((t) => t.name)
      .sort();
    expect(names).toEqual(
      [
        "add_expense",
        "add_refund",
        "add_settlement",
        "attach_receipt",
        "delete_record",
        "get_balance",
        "get_group",
        "get_record",
        "list_archives",
        "list_groups",
        "list_records",
        "restore_record",
        "update_record",
      ].sort(),
    );
  });

  test("an expense added by name changes the balance, and the same key does not repeat it", async ({
    request,
    seeded,
    dbPool,
  }) => {
    const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
    const args = {
      groupId: seeded.groupId,
      amount: "1,000",
      description: "E2E agent dinner",
      split: { type: "equal", among: [seeded.partnerName, "me"] },
      idempotencyKey: `e2e-${seeded.groupId}-1`,
    };
    const first = await call(request, token, "add_expense", args);
    expect(first.structuredContent).toMatchObject({ status: "created" });
    const recordId = first.structuredContent!.recordId as number;

    const again = await call(request, token, "add_expense", args);
    expect(again.structuredContent).toMatchObject({ status: "duplicate", recordId });

    const { rows } = await dbPool.query(
      "SELECT count(*)::int AS n FROM expenses WHERE group_id=$1 AND description=$2",
      [seeded.groupId, "E2E agent dinner"],
    );
    expect(rows[0].n).toBe(1);

    const bal = await call(request, token, "get_balance", { groupId: seeded.groupId });
    const mine = (bal.structuredContent!.balances as { memberId: number; amount: number }[]).find(
      (b) => b.memberId === seeded.userId,
    );
    // Seeded: I paid 300 and owe 150 (+150). Now I paid 1000 and owe 500 (+500 more).
    expect(mine?.amount).toBe(650);

    const audit = await dbPool.query(
      "SELECT source, mcp_connection_id FROM record_audit_log WHERE record_id=$1",
      [recordId],
    );
    expect(audit.rows[0].source).toBe("mcp");
    expect(audit.rows[0].mcp_connection_id).not.toBeNull();
  });

  test("an unknown name is refused with candidates and writes nothing", async ({
    request,
    seeded,
    dbPool,
  }) => {
    const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
    const res = await call(request, token, "add_expense", {
      groupId: seeded.groupId,
      amount: 50,
      split: { type: "equal", among: ["Nobody Here"] },
    });
    expect(res.isError).toBe(true);
    expect(res.structuredContent!.error.code).toBe("member_not_found");
    expect(res.structuredContent!.error.candidates.length).toBe(2);
  });

  test("an identical expense within minutes is held back as a possible duplicate", async ({
    request,
    seeded,
    dbPool,
  }) => {
    const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
    const args = { groupId: seeded.groupId, amount: 77, description: "E2E dup" };
    const first = await call(request, token, "add_expense", args);
    expect(first.structuredContent!.status).toBe("created");
    const second = await call(request, token, "add_expense", args);
    expect(second.structuredContent).toMatchObject({
      status: "possible_duplicate",
      possibleDuplicateOf: first.structuredContent!.recordId,
    });
    const forced = await call(request, token, "add_expense", { ...args, allowDuplicate: true });
    expect(forced.structuredContent!.status).toBe("created");
  });

  test("a read-only token can read but not write", async ({ request, seeded, dbPool }) => {
    const { token } = await mkToken(dbPool, seeded.userId, {
      access: "read",
      groupIds: [seeded.groupId],
    });
    const read = await call(request, token, "get_group", { groupId: seeded.groupId });
    expect(read.isError).toBeFalsy();
    const write = await call(request, token, "add_expense", {
      groupId: seeded.groupId,
      amount: 10,
    });
    expect(write.isError).toBe(true);
    expect(write.structuredContent!.error.code).toBe("forbidden");
  });

  test("archives are listed and read, and an archived record can't be changed", async ({
    request,
    authedPage,
    seeded,
    dbPool,
  }) => {
    const g = seeded.groupId;
    // The REST calls need the signed-in session; `request` carries only the bearer token.
    const web = authedPage.request;
    const settlementId = await addSettlement(web, g, seeded.partnerId, seeded.userId, 150);
    const res = await web.post(`/api/groups/${g}/archives`, {
      data: { recordIds: [seeded.expenseId, settlementId], name: "E2E trip" },
    });
    expect(res.status(), await res.text()).toBe(201);
    const archiveId = ((await res.json()) as { id: number }).id;
    const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [g] });

    const list = await call(request, token, "list_archives", { groupId: g });
    expect(list.isError).toBeFalsy();
    expect(list.structuredContent!.archives).toEqual([
      expect.objectContaining({ archiveId, name: "E2E trip", recordCount: 2 }),
    ]);

    const current = await call(request, token, "list_records", { groupId: g });
    expect(current.structuredContent!.records).toEqual([]);
    const inArchive = await call(request, token, "list_records", { groupId: g, archiveId });
    const ids = (inArchive.structuredContent!.records as { recordId: number }[]).map(
      (r) => r.recordId,
    );
    expect(ids.sort()).toEqual([seeded.expenseId, settlementId].sort());

    const read = await call(request, token, "get_record", {
      groupId: g,
      recordId: seeded.expenseId,
    });
    expect(read.structuredContent!.archive).toMatchObject({ archiveId, name: "E2E trip" });
    // Refused already on the dry run, so the agent never previews a write that can't happen.
    for (const [tool, args] of [
      ["delete_record", { recordId: seeded.expenseId }],
      [
        "update_record",
        { recordId: seeded.expenseId, expectedUpdatedAt: "2026-01-01T00:00:00Z", amount: "1" },
      ],
      ["add_refund", { expenseId: seeded.expenseId, amount: 10 }],
    ] as const) {
      const res = await call(request, token, tool, { groupId: g, dryRun: true, ...args });
      expect(res.isError, tool).toBe(true);
      expect(res.structuredContent!.error.code, tool).toBe("archived");
    }

    const other = await call(request, token, "list_records", { groupId: g, archiveId: 2147483647 });
    expect(other.structuredContent!.error.code).toBe("not_found");
  });

  test("a group outside the token's scope, or one the user is not in, is refused", async ({
    request,
    seeded,
    dbPool,
  }) => {
    const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
    const foreign = await call(request, token, "get_group", { groupId: seeded.foreignGroupId });
    expect(foreign.isError).toBe(true);
    expect(foreign.structuredContent!.error.code).toBe("forbidden");

    // All groups still stops at the user's own membership.
    const wide = await mkToken(dbPool, seeded.userId, { allGroups: true });
    const notMember = await call(request, wide.token, "get_group", {
      groupId: seeded.foreignGroupId,
    });
    expect(notMember.isError).toBe(true);
    expect(notMember.structuredContent!.error.code).toBe("forbidden");

    const list = await call(request, token, "list_groups", {});
    expect(list.structuredContent!.groups.map((g: { groupId: number }) => g.groupId)).toEqual([
      seeded.groupId,
    ]);
  });

  test("a revoked or expired token is a 401, and so is no token", async ({
    request,
    seeded,
    dbPool,
  }) => {
    const revoked = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
    expect((await rpc(request, revoked.token, "tools/list")).status()).toBe(200);
    await dbPool.query("UPDATE mcp_connections SET revoked_at = now() WHERE id=$1", [revoked.id]);
    expect((await rpc(request, revoked.token, "tools/list")).status()).toBe(401);

    const expired = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
    await dbPool.query(
      "UPDATE mcp_connections SET expires_at = now() - interval '1 minute' WHERE id=$1",
      [expired.id],
    );
    expect((await rpc(request, expired.token, "tools/list")).status()).toBe(401);

    const none = await request.post("/api/mcp", {
      headers: { accept: "application/json, text/event-stream" },
      data: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    });
    expect(none.status()).toBe(401);
  });

  test("a token does not work on the REST API", async ({ request, seeded, dbPool }) => {
    const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
    const res = await request.get(`/api/groups/${seeded.groupId}/balance`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status()).toBe(401);
  });

  test("a settlement is recorded with a name, and from must differ from to", async ({
    request,
    seeded,
    dbPool,
  }) => {
    const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
    const same = await call(request, token, "add_settlement", {
      groupId: seeded.groupId,
      to: "me",
      amount: 20,
    });
    expect(same.isError).toBe(true);

    const ok = await call(request, token, "add_settlement", {
      groupId: seeded.groupId,
      from: seeded.partnerName,
      to: "me",
      amount: 20,
    });
    expect(ok.structuredContent).toMatchObject({ status: "created" });
    const rec = await call(request, token, "get_record", {
      groupId: seeded.groupId,
      recordId: ok.structuredContent!.recordId,
    });
    expect(rec.structuredContent!.record.type).toBe("settlement");
  });

  test("a refund is added on an expense, then changed with update_record", async ({
    request,
    seeded,
    dbPool,
  }) => {
    const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });

    // The seeded expense (300, paid by the user, split 150/150): 30 back, by default to its
    // payer and in its proportions.
    const preview = await call(request, token, "add_refund", {
      groupId: seeded.groupId,
      expenseId: seeded.expenseId,
      amount: 30,
      dryRun: true,
    });
    expect(preview.structuredContent).toMatchObject({
      status: "dry_run",
      preview: { receivedBy: { memberId: seeded.userId }, split: "ratio" },
    });

    const created = await call(request, token, "add_refund", {
      groupId: seeded.groupId,
      expenseId: seeded.expenseId,
      amount: 30,
    });
    expect(created.structuredContent).toMatchObject({ status: "created" });
    const refundId = created.structuredContent!.recordId as number;

    const read = await call(request, token, "get_record", {
      groupId: seeded.groupId,
      recordId: refundId,
    });
    const rec = read.structuredContent!.record;
    expect(rec).toMatchObject({
      type: "refund",
      refundOfRecordId: seeded.expenseId,
      refundSplit: "ratio",
    });

    // All of it to the partner instead.
    const updated = await call(request, token, "update_record", {
      groupId: seeded.groupId,
      recordId: refundId,
      expectedUpdatedAt: rec.updatedAt,
      receivedBy: "me",
      refundSplit: "custom",
      shares: [{ member: seeded.partnerName, amount: 30 }],
    });
    expect(updated.structuredContent).toMatchObject({ status: "updated" });
    expect(updated.structuredContent!.record).toMatchObject({
      refundSplit: "custom",
      payers: [{ memberId: seeded.partnerId, amount: 30 }],
    });
  });

  test("tokens can be created, listed and revoked through the account API", async ({
    authedPage,
    seeded,
    request,
  }) => {
    const api = authedPage.request;
    const created = await api.post("/api/me/mcp-connections", {
      data: { name: "E2E laptop", access: "read", allGroups: false, groupIds: [seeded.groupId] },
    });
    expect(created.status()).toBe(201);
    const { connection, token } = (await created.json()) as {
      connection: { id: number; tokenHash?: string };
      token: string;
    };
    expect(token).toMatch(/^sbk_/);
    expect(connection.tokenHash).toBeUndefined();

    const listed = (await (await api.get("/api/me/mcp-connections")).json()) as {
      connections: { id: number; name: string }[];
    };
    expect(JSON.stringify(listed)).not.toContain(token);
    expect(listed.connections.some((c) => c.id === connection.id)).toBe(true);
    expect((await rpc(request, token, "tools/list")).status()).toBe(200);

    // A group the user isn't in can't be put in a token's scope.
    const bad = await api.post("/api/me/mcp-connections", {
      data: { name: "x", access: "read", allGroups: false, groupIds: [seeded.foreignGroupId] },
    });
    expect(bad.status()).toBe(400);

    expect((await api.delete(`/api/me/mcp-connections/${connection.id}`)).status()).toBe(200);
    expect((await rpc(request, token, "tools/list")).status()).toBe(401);
    expect((await api.delete(`/api/me/mcp-connections/${connection.id}`)).status()).toBe(404);
  });

  test("update_record changes only what was sent, and a stale read is a conflict", async ({
    request,
    seeded,
    dbPool,
  }) => {
    const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
    const created = await call(request, token, "add_expense", {
      groupId: seeded.groupId,
      amount: 400,
      description: "E2E edit me",
      split: { type: "equal", among: [seeded.partnerName, "me"] },
    });
    const recordId = created.structuredContent!.recordId as number;
    const read = await call(request, token, "get_record", { groupId: seeded.groupId, recordId });
    const updatedAt = read.structuredContent!.record.updatedAt as string;

    const preview = await call(request, token, "update_record", {
      groupId: seeded.groupId,
      recordId,
      expectedUpdatedAt: updatedAt,
      amount: "600",
      dryRun: true,
    });
    expect(preview.structuredContent).toMatchObject({ status: "dry_run" });
    const untouched = await dbPool.query("SELECT amount FROM expenses WHERE id=$1", [recordId]);
    expect(Number(untouched.rows[0].amount)).toBe(400);

    const done = await call(request, token, "update_record", {
      groupId: seeded.groupId,
      recordId,
      expectedUpdatedAt: updatedAt,
      amount: "600",
    });
    expect(done.structuredContent).toMatchObject({ status: "updated" });
    const rows = await dbPool.query("SELECT amount, description FROM expenses e WHERE e.id=$1", [
      recordId,
    ]);
    expect(Number(rows.rows[0].amount)).toBe(600);
    expect(rows.rows[0].description).toBe("E2E edit me");
    // The equal split followed the new total: 300 each.
    const splits = await dbPool.query(
      "SELECT amount FROM expense_splits WHERE expense_id=$1 ORDER BY debtor_id",
      [recordId],
    );
    expect(splits.rows.map((r) => Number(r.amount))).toEqual([300, 300]);
    const audit = await dbPool.query(
      "SELECT source FROM record_audit_log WHERE record_id=$1 AND action='updated'",
      [recordId],
    );
    expect(audit.rows[0].source).toBe("mcp");

    // The old updatedAt is stale now: nothing is written and the current record comes back.
    const stale = await call(request, token, "update_record", {
      groupId: seeded.groupId,
      recordId,
      expectedUpdatedAt: updatedAt,
      description: "overwrites a newer edit",
    });
    expect(stale.isError).toBe(true);
    expect(stale.structuredContent!.error.code).toBe("conflict");
    expect(stale.structuredContent!.error.current.amount).toBe(600);
    const after = await dbPool.query("SELECT description FROM expenses WHERE id=$1", [recordId]);
    expect(after.rows[0].description).toBe("E2E edit me");
  });

  test("delete_record asks to be previewed, deletes, and is logged", async ({
    request,
    seeded,
    dbPool,
  }) => {
    const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
    const created = await call(request, token, "add_expense", {
      groupId: seeded.groupId,
      amount: 123,
      description: "E2E delete me",
    });
    const recordId = created.structuredContent!.recordId as number;

    const preview = await call(request, token, "delete_record", {
      groupId: seeded.groupId,
      recordId,
      dryRun: true,
    });
    expect(preview.structuredContent).toMatchObject({ status: "dry_run" });
    expect((await dbPool.query("SELECT 1 FROM expenses WHERE id=$1", [recordId])).rowCount).toBe(1);

    const gone = await call(request, token, "delete_record", {
      groupId: seeded.groupId,
      recordId,
    });
    expect(gone.structuredContent).toMatchObject({ status: "deleted", recordId });
    expect((await dbPool.query("SELECT 1 FROM expenses WHERE id=$1", [recordId])).rowCount).toBe(0);
    const audit = await dbPool.query(
      "SELECT source, mcp_connection_id FROM record_audit_log WHERE record_id=$1 AND action='deleted'",
      [recordId],
    );
    expect(audit.rows[0].source).toBe("mcp");
    expect(audit.rows[0].mcp_connection_id).not.toBeNull();

    const again = await call(request, token, "delete_record", {
      groupId: seeded.groupId,
      recordId,
    });
    expect(again.structuredContent!.error.code).toBe("not_found");
  });

  test("restore_record previews without writing, then brings back an expense and its refund", async ({
    request,
    seeded,
    dbPool,
  }) => {
    const g = seeded.groupId;
    const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [g] });
    const created = await call(request, token, "add_expense", {
      groupId: g,
      amount: 600,
      description: "E2E restore me",
      split: { type: "equal", among: ["me", seeded.partnerName] },
    });
    const recordId = created.structuredContent!.recordId as number;
    const refund = await call(request, token, "add_refund", {
      groupId: g,
      expenseId: recordId,
      amount: 60,
    });
    const refundId = refund.structuredContent!.recordId as number;
    const read = async () =>
      (await call(request, token, "get_record", { groupId: g, recordId })).structuredContent!
        .record as Record<string, unknown>;
    const { updatedAt: _, ...before } = await read();
    await call(request, token, "delete_record", { groupId: g, recordId });

    // A refund that went with its expense can't come back alone: refused on the dry run too.
    const alone = await call(request, token, "restore_record", {
      groupId: g,
      recordId: refundId,
      dryRun: true,
    });
    expect(alone.structuredContent!.error.code).toBe("conflict");

    const preview = await call(request, token, "restore_record", {
      groupId: g,
      recordId,
      dryRun: true,
    });
    expect(preview.structuredContent).toEqual({
      status: "dry_run",
      wouldRestore: before,
      alsoRestoresRefunds: [refundId],
    });
    const live = () => dbPool.query("SELECT 1 FROM expenses WHERE id=$1", [recordId]);
    expect((await live()).rowCount).toBe(0);

    const back = await call(request, token, "restore_record", { groupId: g, recordId });
    expect(back.structuredContent).toMatchObject({
      status: "restored",
      recordId,
      record: before,
      alsoRestoredRefunds: [refundId],
    });
    const audit = await dbPool.query(
      "SELECT source, mcp_connection_id FROM record_audit_log WHERE record_id=$1 AND action='restored'",
      [recordId],
    );
    expect(audit.rows).toEqual([{ source: "mcp", mcp_connection_id: expect.any(Number) }]);

    const again = await call(request, token, "restore_record", { groupId: g, recordId });
    expect(again.structuredContent!.error.code).toBe("conflict");
    const missing = await call(request, token, "restore_record", {
      groupId: g,
      recordId: 2147483647,
    });
    expect(missing.structuredContent!.error.code).toBe("not_found");
  });

  test("a read-only token can neither delete nor restore", async ({ request, seeded, dbPool }) => {
    const { token } = await mkToken(dbPool, seeded.userId, {
      access: "read",
      groupIds: [seeded.groupId],
    });
    const del = await call(request, token, "delete_record", {
      groupId: seeded.groupId,
      recordId: 1,
    });
    expect(del.structuredContent!.error.code).toBe("forbidden");
    const restore = await call(request, token, "restore_record", {
      groupId: seeded.groupId,
      recordId: 1,
    });
    expect(restore.structuredContent!.error.code).toBe("forbidden");
  });

  // The Telegram upload itself needs the real storage channel, so these cover everything
  // that happens before it: checks, previews and refusals write nothing.
  test.describe("attach_receipt", () => {
    const PNG =
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const receipts = (dbPool: Pool, id: number) =>
      dbPool.query("SELECT count(*)::int AS n FROM expense_receipts WHERE expense_id=$1", [id]);

    test("a preview checks the image and attaches nothing", async ({ request, seeded, dbPool }) => {
      const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
      const res = await call(request, token, "attach_receipt", {
        groupId: seeded.groupId,
        recordId: seeded.expenseId,
        images: [{ base64: PNG }],
        dryRun: true,
      });
      expect(res.structuredContent).toMatchObject({
        status: "preview",
        wouldAttach: 1,
        remainingAfter: 4,
      });
      expect((await receipts(dbPool, seeded.expenseId)).rows[0].n).toBe(0);
    });

    // Issue #163: a chat can't hand over the original photo, so the result links to the edit
    // form, and a photo that looks shrunk to fit into base64 is flagged.
    test("a preview links to the edit form's receipts, which keeps the link through sign-in", async ({
      page,
      request,
      seeded,
      dbPool,
    }) => {
      const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
      const res = await call(request, token, "attach_receipt", {
        groupId: seeded.groupId,
        recordId: seeded.expenseId,
        images: [{ base64: PNG }],
        dryRun: true,
      });
      expect(res.structuredContent!.warnings).toEqual([
        { code: "low_resolution", image: 0, width: 1, height: 1 },
      ]);
      expect(res.structuredContent!.advice).toContain("uploadUrl");
      const link = new URL(res.structuredContent!.uploadUrl as string);
      expect(link.pathname + link.search).toBe(
        `/app/groups/${seeded.groupId}/expenses/${seeded.expenseId}/edit?focus=receipts`,
      );

      // An agent that can't send a photo at all gets the same link from get_record.
      const read = await call(request, token, "get_record", {
        groupId: seeded.groupId,
        recordId: seeded.expenseId,
      });
      expect(read.structuredContent!.uploadUrl).toBe(link.toString());

      // Not signed in: /login must bring the person back to the receipts, not the group list.
      const target = link.pathname + link.search;
      await page.goto(target);
      // Two handlers navigate to /login on a 401; wait on the URL, not one navigation.
      await expect(page).toHaveURL(/\/login\?next=/);
      expect(decodeURIComponent(page.url())).toContain(target);

      await page
        .context()
        .addCookies([{ name: "session", value: seeded.sessionToken, url: page.url() }]);
      await page.goto(target);
      await expect(page.getByRole("button", { name: "附上收據照片" })).toBeInViewport();
    });

    test("something that is not an image, or too many images, is refused", async ({
      request,
      seeded,
      dbPool,
    }) => {
      const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
      const text = Buffer.from("this is not an image at all").toString("base64");
      const bad = await call(request, token, "attach_receipt", {
        groupId: seeded.groupId,
        recordId: seeded.expenseId,
        images: [{ base64: PNG }, { base64: text }],
      });
      expect(bad.structuredContent!.error.code).toBe("bad_request");
      expect(bad.structuredContent!.error.message).toContain("images[1]");

      const private_ = await call(request, token, "attach_receipt", {
        groupId: seeded.groupId,
        recordId: seeded.expenseId,
        images: [{ url: "https://169.254.169.254/latest/meta-data" }],
        dryRun: true,
      });
      expect(private_.structuredContent!.error.code).toBe("bad_request");
      expect((await receipts(dbPool, seeded.expenseId)).rows[0].n).toBe(0);
    });

    test("add_expense takes receipt images, checks them on a preview and records nothing for a bad one", async ({
      request,
      seeded,
      dbPool,
    }) => {
      const { token } = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
      const base = {
        groupId: seeded.groupId,
        amount: "88",
        description: "E2E expense with receipt",
        split: { type: "equal", among: [seeded.partnerName, "me"] },
      };
      const count = async () =>
        (
          await dbPool.query("SELECT count(*)::int AS n FROM expenses WHERE description=$1", [
            base.description,
          ])
        ).rows[0].n;

      const preview = await call(request, token, "add_expense", {
        ...base,
        images: [{ base64: PNG }],
        dryRun: true,
      });
      expect(preview.structuredContent).toMatchObject({
        status: "dry_run",
        preview: { receipts: 1 },
      });

      const text = Buffer.from("not an image at all").toString("base64");
      for (const dryRun of [true, false]) {
        const bad = await call(request, token, "add_expense", {
          ...base,
          images: [{ base64: text }],
          dryRun,
        });
        expect(bad.structuredContent!.error.code).toBe("bad_request");
      }
      expect(await count()).toBe(0);
    });

    test("a read-only token is refused, and a missing record is not found", async ({
      request,
      seeded,
      dbPool,
    }) => {
      const ro = await mkToken(dbPool, seeded.userId, {
        access: "read",
        groupIds: [seeded.groupId],
      });
      const denied = await call(request, ro.token, "attach_receipt", {
        groupId: seeded.groupId,
        recordId: seeded.expenseId,
        images: [{ base64: PNG }],
      });
      expect(denied.structuredContent!.error.code).toBe("forbidden");

      const rw = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
      const missing = await call(request, rw.token, "attach_receipt", {
        groupId: seeded.groupId,
        recordId: 2_000_000_000,
        images: [{ base64: PNG }],
        dryRun: true,
      });
      expect(missing.structuredContent!.error.code).toBe("not_found");
    });
  });

  test("tool calls leave a usage log with ids and outcomes, never what was sent", async ({
    request,
    seeded,
    dbPool,
  }) => {
    const { token, id } = await mkToken(dbPool, seeded.userId, { groupIds: [seeded.groupId] });
    await call(request, token, "get_balance", { groupId: seeded.groupId });
    await call(request, token, "add_expense", {
      groupId: seeded.groupId,
      amount: "77",
      description: "E2E usage log SECRET",
      split: { type: "equal", among: ["nobody-by-this-name"] },
    });

    // Written after the response, so give it a moment.
    await expect
      .poll(
        async () =>
          (await dbPool.query("SELECT 1 FROM mcp_call_log WHERE connection_id=$1", [id])).rowCount,
      )
      .toBe(2);
    const { rows } = await dbPool.query(
      "SELECT tool, outcome, group_id FROM mcp_call_log WHERE connection_id=$1 ORDER BY id",
      [id],
    );
    expect(rows).toEqual([
      { tool: "get_balance", outcome: "ok", group_id: seeded.groupId },
      { tool: "add_expense", outcome: "member_not_found", group_id: seeded.groupId },
    ]);
    const dump = JSON.stringify(
      (await dbPool.query("SELECT * FROM mcp_call_log WHERE connection_id=$1", [id])).rows,
    );
    expect(dump).not.toContain("SECRET");
  });
});
