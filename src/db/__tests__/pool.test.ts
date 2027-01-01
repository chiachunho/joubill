import { EventEmitter } from "node:events";

import type { Pool } from "@neondatabase/serverless";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createPool } from "../pool";

/** Stands in for the network connection only; the Pool under test is Neon's own. */
class FakeClient extends EventEmitter {
  static opened: FakeClient[] = [];
  _queryable = true;
  constructor() {
    super();
    FakeClient.opened.push(this);
  }
  connect(cb: (err?: Error) => void) {
    cb();
  }
  query(_text: string, _values: unknown, cb: (err: Error | null, res: unknown) => void) {
    cb(null, { rows: [] });
  }
  end(cb?: () => void) {
    cb?.();
  }
  ref() {}
  unref() {}
}

const REQUEST_CONTEXT = Symbol.for("@vercel/request-context");
const globals = globalThis as Record<symbol, unknown>;

function testPool(): Pool {
  const pool = createPool("postgres://user:secret@localhost:5432/test");
  (pool as unknown as { Client: unknown }).Client = FakeClient;
  return pool;
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeClient.opened = [];
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  delete globals[REQUEST_CONTEXT];
});

describe("createPool", () => {
  it("survives Neon closing an idle connection, and opens a new one for the next query", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const pool = testPool();
    await pool.query("select 1");
    expect(pool.idleCount).toBe(1);

    const fatal = Object.assign(new Error("terminating connection due to administrator command"), {
      code: "57P01",
    });
    expect(() => FakeClient.opened[0].emit("error", fatal)).not.toThrow();

    expect(pool.totalCount).toBe(0);
    await pool.query("select 1");
    expect(FakeClient.opened).toHaveLength(2);
    expect(warn).toHaveBeenCalledOnce();
  });

  it("handles a dropped WebSocket, which is not an Error, without logging the client", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const pool = testPool();
    await pool.query("select 1");

    expect(() => FakeClient.opened[0].emit("error", { type: "error" })).not.toThrow();

    expect(warn.mock.calls[0].every((arg) => typeof arg === "string")).toBe(true);
    expect(warn.mock.calls[0].join(" ")).toContain("connection lost");
  });

  it("keeps a Vercel instance alive until its idle connections are closed", async () => {
    vi.stubEnv("VERCEL_URL", "example.vercel.app");
    vi.stubEnv("VERCEL_REGION", "iad1");
    const waitUntil = vi.fn<(promise: Promise<unknown>) => void>();
    globals[REQUEST_CONTEXT] = { get: () => ({ waitUntil }) };
    const pool = testPool();

    await pool.query("select 1");

    expect(waitUntil).toHaveBeenCalledOnce();
    let released = false;
    void waitUntil.mock.calls[0][0].then(() => (released = true));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(released).toBe(false);
    expect(pool.totalCount).toBe(1);

    await vi.advanceTimersByTimeAsync(6_000);
    expect(released).toBe(true);
    expect(pool.totalCount).toBe(0);
  });
});
