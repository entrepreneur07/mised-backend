import pg from "pg";
import { config } from "../config.js";

// A single shared connection pool for the whole app.
export const pool = new pg.Pool({
  connectionString: config.DATABASE_URL,
  max: 10,
});

pool.on("error", (err) => {
  console.error("Unexpected idle Postgres client error", err);
});

// Thin helper so call sites read as `query<T>(sql, params)`.
export async function query<T extends pg.QueryResultRow = pg.QueryResultRow>(
  text: string,
  params?: unknown[],
): Promise<pg.QueryResult<T>> {
  return pool.query<T>(text, params as any[]);
}

export type { PoolClient } from "pg";
