import { DrizzleQueryError } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { getEnv } from "@/lib/env";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;
/** The transaction handle passed to `db.transaction(async (tx) => ...)`. */
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
/** Anything a service can run queries on: the database or an open transaction. */
export type DbOrTx = Db | Tx;

export interface DbHandle {
  db: Db;
  pool: Pool;
  close(): Promise<void>;
}

export function createDb(connectionString: string, options: { max?: number } = {}): DbHandle {
  const pool = new Pool({
    connectionString,
    max: options.max ?? 10,
    application_name: "srpska-agora",
    // Fail fast instead of hanging when the database is unreachable.
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 30_000,
  });
  const db = drizzle({ client: pool, schema, casing: "snake_case" });
  return {
    db,
    pool,
    close: () => pool.end(),
  };
}

/** Why a command failed, in one line. A failed query tells only what it asked; its cause tells why. */
export function describeFailure(error: unknown): string {
  const cause = error instanceof DrizzleQueryError ? (error.cause ?? error) : error;
  if (!(cause instanceof Error)) return String(cause);
  // A refused connection has a code and no message when the host has several addresses.
  return cause.message || ("code" in cause ? String(cause.code) : cause.name);
}

// One pool per process. Next.js re-evaluates modules during development, so
// the handle is parked on globalThis to avoid leaking connections on reload.
const globalForDb = globalThis as unknown as { __agoraDb?: DbHandle };

export function getDbHandle(): DbHandle {
  if (!globalForDb.__agoraDb) {
    globalForDb.__agoraDb = createDb(getEnv().DATABASE_URL);
  }
  return globalForDb.__agoraDb;
}

export function getDb(): Db {
  return getDbHandle().db;
}
