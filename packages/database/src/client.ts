import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.js";

const { Pool } = pg;

declare global {
  var __launchlensPgPool: pg.Pool | undefined;
}

export function getPool(): pg.Pool {
  if (!globalThis.__launchlensPgPool) {
    const connectionString = process.env.DATABASE_URL;
    if (!connectionString) {
      throw new Error("DATABASE_URL environment variable is not set.");
    }
    globalThis.__launchlensPgPool = new Pool({
      connectionString,
      max: 10,
      idleTimeoutMillis: 30000,
    });
  }
  return globalThis.__launchlensPgPool;
}

export function getDb() {
  return drizzle(getPool(), { schema });
}
