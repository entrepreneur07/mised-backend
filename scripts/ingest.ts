import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { Readable } from "node:stream";
import { pool } from "../src/db/pool.js";
import { config } from "../src/config.js";
import type { RawRecord } from "../src/types.js";

async function openStream(source: string): Promise<NodeJS.ReadableStream> {
  if (/^https?:\/\//.test(source)) {
    console.log(`Fetching ${source} ...`);
    const res = await fetch(source);
    if (!res.ok || !res.body) throw new Error(`fetch failed: HTTP ${res.status}`);
    return Readable.fromWeb(res.body as any);
  }
  console.log(`Reading local file ${source} ...`);
  return createReadStream(source, { encoding: "utf8" });
}

// Chunked multi-row INSERT that stays under Postgres' 65535-param limit.
async function insertRows(
  table: string,
  cols: string[],
  rows: unknown[][],
  conflict = "",
) {
  if (rows.length === 0) return;
  const perChunk = Math.max(1, Math.floor(60000 / cols.length));
  for (let start = 0; start < rows.length; start += perChunk) {
    const slice = rows.slice(start, start + perChunk);
    const params: unknown[] = [];
    const tuples = slice.map((row) => {
      const ph = row.map((_, ci) => `$${params.length + ci + 1}`);
      params.push(...row);
      return `(${ph.join(", ")})`;
    });
    await pool.query(
      `INSERT INTO ${table} (${cols.join(", ")}) VALUES ${tuples.join(", ")} ${conflict}`,
      params,
    );
  }
}

async function ingestRecord(rec: RawRecord) {
  const meetingId = rec.meeting?.meetingId;
  const dialogId = rec.dialogId;
  if (!meetingId || !dialogId) return;

  const segs = rec.meeting.transcriptSegments ?? [];
  const speakerCount = new Set(segs.map((s) => s.speakerName)).size;

  const mIns = await pool.query(
    `INSERT INTO meetings (meeting_id, segment_count, speaker_count)
     VALUES ($1, $2, $3) ON CONFLICT (meeting_id) DO NOTHING`,
    [meetingId, segs.length, speakerCount],
  );
  if (mIns.rowCount === 1 && segs.length > 0) {
    const segRows = segs.map((s, i) => [meetingId, i, s.speakerName ?? "", s.text ?? ""]);
    await insertRows(
      "transcript_segments",
      ["meeting_id", "seg_index", "speaker_name", "text"],
      segRows,
      "ON CONFLICT DO NOTHING",
    );
  }

  const turns = rec.dialog?.dialogTurns ?? [];
  const flags = {
    specific: false,
    general: false,
    yesno: false,
    unans: false,
    ctx: false,
  };
  for (const t of turns) {
    const qt = t.queryMetadata?.queryType;
    if (qt === "QUERY_TYPE_SPECIFIC") flags.specific = true;
    else if (qt === "QUERY_TYPE_GENERAL") flags.general = true;
    else if (qt === "QUERY_TYPE_YES_NO") flags.yesno = true;
    if (t.queryMetadata?.isUnanswerable) flags.unans = true;
    if (t.queryMetadata?.isContextDependent) flags.ctx = true;
  }

  const dIns = await pool.query(
    `INSERT INTO dialogs
        (dialog_id, meeting_id, turn_count,
         has_specific_query, has_general_query, has_yes_no_query,
         has_unanswerable, has_context_dependent)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (dialog_id) DO NOTHING`,
    [dialogId, meetingId, turns.length, flags.specific, flags.general, flags.yesno, flags.unans, flags.ctx],
  );
  if (dIns.rowCount === 1 && turns.length > 0) {
    const turnRows = turns.map((t, i) => [
      dialogId,
      i,
      t.query ?? "",
      t.response ?? "",
      t.queryMetadata?.queryType ?? "QUERY_TYPE_SPECIFIC",
      Boolean(t.queryMetadata?.isContextDependent),
      Boolean(t.queryMetadata?.isUnanswerable),
      JSON.stringify(t.responseAttribution?.indexRanges ?? []),
    ]);
    await insertRows(
      "dialog_turns",
      [
        "dialog_id",
        "turn_index",
        "query",
        "response",
        "query_type",
        "is_context_dependent",
        "is_unanswerable",
        "attribution",
      ],
      turnRows,
      "ON CONFLICT DO NOTHING",
    );
  }
}

async function main() {
  const source = process.argv[2] ?? config.INGEST_SOURCE;
  const stream = await openStream(source);
  const rl = createInterface({ input: stream, crlfDelay: Infinity });

  let total = 0;
  let ingested = 0;
  let skipped = 0;

  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue; // header/blank lines
    total++;
    let rec: RawRecord;
    try {
      rec = JSON.parse(trimmed) as RawRecord;
    } catch {
      skipped++;
      continue; // tolerate a truncated/malformed line
    }
    try {
      await ingestRecord(rec);
      ingested++;
    } catch (err) {
      skipped++;
      console.error(`Failed record #${total}:`, (err as Error).message);
    }
    if (ingested % 500 === 0 && ingested > 0) {
      console.log(`... ingested ${ingested} records`);
    }
  }

  console.log("Finalizing: dialog_count + materialized view refresh ...");
  await pool.query(
    `UPDATE meetings m
        SET dialog_count = sub.cnt
       FROM (SELECT meeting_id, count(*) AS cnt FROM dialogs GROUP BY meeting_id) sub
      WHERE sub.meeting_id = m.meeting_id`,
  );
  await pool.query(`REFRESH MATERIALIZED VIEW dataset_stats`);

  console.log(`Done. records=${total} ingested=${ingested} skipped=${skipped}`);
  await pool.end();
}

main().catch(async (err) => {
  console.error("Ingestion failed:", err);
  await pool.end();
  process.exit(1);
});
