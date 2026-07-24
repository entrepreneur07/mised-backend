import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { pool } from "./pool.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = join(__dirname, "../../schema.sql");

// Objects are dropped child-first so FKs never block a --fresh reset.
const DROP_SQL = `
DROP MATERIALIZED VIEW IF EXISTS dataset_stats CASCADE;
DROP VIEW IF EXISTS dialog_overview CASCADE;
DROP TABLE IF EXISTS summary_jobs CASCADE;
DROP TABLE IF EXISTS summaries CASCADE;
DROP TABLE IF EXISTS dialog_turns CASCADE;
DROP TABLE IF EXISTS dialogs CASCADE;
DROP TABLE IF EXISTS transcript_segments CASCADE;
DROP TABLE IF EXISTS meetings CASCADE;
`;

async function migrate() {
  const fresh = process.argv.includes("--fresh");
  const schema = await readFile(SCHEMA_PATH, "utf8");

  const client = await pool.connect();
  try {
    if (fresh) {
      console.log("Dropping existing objects (--fresh)...");
      await client.query(DROP_SQL);
    }
    console.log(`Applying schema from ${SCHEMA_PATH} ...`);
    await client.query(schema);
    console.log("Migration complete.");
  } finally {
    client.release();
    await pool.end();
  }
}

migrate().catch((err) => {
  console.error("Migration failed:", err.message);
  process.exit(1);
});
