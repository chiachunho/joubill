import { neon } from "@neondatabase/serverless";
import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/neon-serverless";

import up from "../migrations/0008-flip-reversed-group-rates";
import * as schema from "../src/db/schema";
import { expect, test } from "./fixtures";

// migrations/0008: a group rate stored the other way round (base = the group's default) is
// turned into the direction the 貨幣與匯率 list shows, and dropped where that pair already exists.
test("reversed group rates are turned around, and an explicit pair wins", async ({
  seeded,
  dbPool,
}) => {
  const db = drizzle(dbPool, { schema });
  const rates = schema.groupExchangeRates;
  // The seeded group's default currency is TWD.
  await db.insert(rates).values([
    { groupId: seeded.groupId, base: "TWD", quote: "JPY", rate: "4.5", createdBy: seeded.userId },
    { groupId: seeded.groupId, base: "TWD", quote: "KRW", rate: "40", createdBy: seeded.userId },
    { groupId: seeded.groupId, base: "KRW", quote: "TWD", rate: "0.024", createdBy: seeded.userId },
  ]);

  const sql = neon(process.env.E2E_DATABASE_URL!);
  await up(sql);
  await up(sql); // a rerun changes nothing

  const rows = await db
    .select({ base: rates.base, quote: rates.quote, rate: rates.rate })
    .from(rates)
    .where(and(eq(rates.groupId, seeded.groupId)))
    .orderBy(rates.base);
  expect(rows.map((r) => [r.base, r.quote, Number(r.rate)])).toEqual([
    ["JPY", "TWD", 0.2222222222],
    ["KRW", "TWD", 0.024],
  ]);
});
