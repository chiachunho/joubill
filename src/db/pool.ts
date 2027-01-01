import { Pool } from "@neondatabase/serverless";
import { attachDatabasePool } from "@vercel/functions";

/**
 * The connection pool, kept for the life of a function instance and shared by its requests.
 *
 * Neon suspends the database after five minutes without a query and closes every connection,
 * including the idle ones waiting here. Two things keep that from hurting a request:
 *
 * - `attachDatabasePool` keeps the instance running until the pool has closed its idle
 *   connections (`idleTimeoutMillis`). Vercel otherwise freezes the instance first, that timer
 *   never fires, and the next request can be handed a connection Neon closed long ago.
 * - The `error` listener covers a connection that is cut while idle anyway. The pool has already
 *   dropped it by then, but without a listener the event is thrown as an uncaught exception.
 */
export function createPool(connectionString: string): Pool {
  const pool = new Pool({ connectionString });
  pool.on("error", (err: Error & { code?: string }) => {
    // Never log `err` itself: it carries the client, connection settings included. A dropped
    // WebSocket arrives as an ErrorEvent, whose message may be empty.
    console.warn("[db] idle connection closed:", err.code ?? "", err.message || "connection lost");
  });
  // Neon's bundled types omit the `release` event this relies on; the pool does emit it
  // (`pool.test.ts` fails if an upgrade stops doing so).
  attachDatabasePool(pool as unknown as Parameters<typeof attachDatabasePool>[0]);
  return pool;
}
