import { and, eq, isNull, type SQL } from "drizzle-orm";

import { expenses } from "@/db/schema";

/**
 * Which of a group's records a query means (封存, issue #210). A group's records live in its
 * current ledger (`archive_id IS NULL`) or in one of its archives, and a query that forgets
 * the difference doesn't fail: it quietly counts archived records in a balance, a stat or a
 * rate question. So no query names `expenses.groupId` on its own (`ledger-coverage.test.ts`):
 * it picks one of these.
 */

/** The group's current ledger: what balances, stats, rate questions and the list show. */
export function currentLedger(groupId: number): SQL {
  return and(eq(expenses.groupId, groupId), isNull(expenses.archiveId))!;
}

/** One archive of the group. The group id is checked too, so an id can't reach across groups. */
export function archiveLedger(groupId: number, archiveId: number): SQL {
  return and(eq(expenses.groupId, groupId), eq(expenses.archiveId, archiveId))!;
}

/** The current ledger, or one archive when `archiveId` is given. */
export function ledgerOf(groupId: number, archiveId: number | null | undefined): SQL {
  return archiveId == null ? currentLedger(groupId) : archiveLedger(groupId, archiveId);
}

/**
 * Every record of the group, archived or not: a record looked up by id (which then refuses a
 * write itself, `assertNotArchived`), and what must see every row (deleting the group,
 * repointing a merged user, whether a member still appears anywhere).
 */
export function anyLedger(groupId: number): SQL {
  return eq(expenses.groupId, groupId);
}
