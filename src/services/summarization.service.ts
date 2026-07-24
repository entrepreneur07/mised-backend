import { createHash, randomUUID } from "node:crypto";
import { query } from "../db/pool.js";
import { config } from "../config.js";
import { notFound } from "../lib/errors.js";
import { complete } from "../lib/openai.js";
import { chunkLines, countTokens } from "../lib/chunk.js";

type TargetType = "meeting" | "dialog";

interface SummaryRow {
  target_type: TargetType;
  target_id: string;
  model: string;
  prompt_version: string;
  summary: string;
  token_usage: unknown;
  created_at: Date;
}

export interface SummaryOptions {
  model?: string;
  promptVersion?: string;
  force?: boolean;
}

const MEETING_SYSTEM =
  "You write concise, faithful summaries of meeting transcripts. Capture the key topics discussed, decisions made, and any action items. Do not invent information that is not present.";
const DIALOG_SYSTEM =
  "You write concise summaries of a question-and-answer dialog about a meeting, capturing what the user asked about and the key information conveyed.";

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

function serialize(row: SummaryRow) {
  return {
    targetType: row.target_type,
    targetId: row.target_id,
    model: row.model,
    promptVersion: row.prompt_version,
    summary: row.summary,
    createdAt: row.created_at,
  };
}

async function getCached(
  targetType: TargetType,
  targetId: string,
  model: string,
  promptVersion: string,
): Promise<SummaryRow | null> {
  const { rows } = await query<SummaryRow>(
    `SELECT target_type, target_id, model, prompt_version, summary, token_usage, created_at
       FROM summaries
      WHERE target_type = $1 AND target_id = $2 AND model = $3 AND prompt_version = $4`,
    [targetType, targetId, model, promptVersion],
  );
  return rows[0] ?? null;
}

async function storeSummary(
  targetType: TargetType,
  targetId: string,
  model: string,
  promptVersion: string,
  summary: string,
  sourceHash: string,
  usage: unknown,
): Promise<SummaryRow> {
  const { rows } = await query<SummaryRow>(
    `INSERT INTO summaries
        (target_type, target_id, model, prompt_version, summary, source_hash, token_usage)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (target_type, target_id, model, prompt_version)
     DO UPDATE SET summary = EXCLUDED.summary,
                   source_hash = EXCLUDED.source_hash,
                   token_usage = EXCLUDED.token_usage,
                   created_at = now()
     RETURNING target_type, target_id, model, prompt_version, summary, token_usage, created_at`,
    [targetType, targetId, model, promptVersion, summary, sourceHash, JSON.stringify(usage)],
  );
  return rows[0]!;
}

// -------------------- DIALOG --------------------

export async function summarizeDialog(id: string, opts: SummaryOptions) {
  const model = opts.model ?? config.OPENAI_MODEL;
  const promptVersion = opts.promptVersion ?? config.PROMPT_VERSION;

  const { rows: turns } = await query<{ query: string; response: string }>(
    `SELECT query, response FROM dialog_turns WHERE dialog_id = $1 ORDER BY turn_index`,
    [id],
  );
  if (turns.length === 0) throw notFound(`dialog '${id}' does not exist`);

  if (!opts.force) {
    const cached = await getCached("dialog", id, model, promptVersion);
    if (cached) return { ...serialize(cached), cached: true };
  }

  const text = turns.map((t, i) => `Q${i + 1}: ${t.query}\nA${i + 1}: ${t.response}`).join("\n\n");
  const result = await complete(DIALOG_SYSTEM, text, 500);
  const row = await storeSummary("dialog", id, model, promptVersion, result.text, sha256(text), result.usage);
  return { ...serialize(row), cached: false };
}

// -------------------- MEETING --------------------

async function meetingLines(id: string): Promise<string[] | null> {
  const { rows: exists } = await query(`SELECT 1 FROM meetings WHERE meeting_id = $1`, [id]);
  if (exists.length === 0) return null;

  const { rows } = await query<{ speaker_name: string; text: string }>(
    `SELECT speaker_name, text FROM transcript_segments WHERE meeting_id = $1 ORDER BY seg_index`,
    [id],
  );
  return rows.map((r) => `${r.speaker_name}: ${r.text}`);
}

export type MeetingSummaryResult =
  | { kind: "summary"; data: ReturnType<typeof serialize> & { cached: boolean } }
  | { kind: "job"; jobId: string; status: string };

export async function summarizeMeeting(id: string, opts: SummaryOptions): Promise<MeetingSummaryResult> {
  const model = opts.model ?? config.OPENAI_MODEL;
  const promptVersion = opts.promptVersion ?? config.PROMPT_VERSION;

  const lines = await meetingLines(id);
  if (lines === null) throw notFound(`meeting '${id}' does not exist`);

  if (!opts.force) {
    const cached = await getCached("meeting", id, model, promptVersion);
    if (cached) return { kind: "summary", data: { ...serialize(cached), cached: true } };
  }

  const fullText = lines.join("\n");

  // Small meeting: summarize synchronously in one call.
  if (countTokens(fullText) <= config.SUMMARY_TOKEN_BUDGET) {
    const result = await complete(MEETING_SYSTEM, fullText, 800);
    const row = await storeSummary("meeting", id, model, promptVersion, result.text, sha256(fullText), result.usage);
    return { kind: "summary", data: { ...serialize(row), cached: false } };
  }

  // Large meeting: enqueue an async map-reduce job (guarded against duplicates).
  const jobId = `sum_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
  try {
    await query(
      `INSERT INTO summary_jobs (job_id, target_type, target_id) VALUES ($1, 'meeting', $2)`,
      [jobId, id],
    );
  } catch (err) {
    // Unique partial index violation -> a job is already PROCESSING for this target.
    if ((err as { code?: string }).code === "23505") {
      const { rows } = await query<{ job_id: string; status: string }>(
        `SELECT job_id, status FROM summary_jobs
          WHERE target_type = 'meeting' AND target_id = $1 AND status = 'PROCESSING'
          LIMIT 1`,
        [id],
      );
      const existing = rows[0];
      if (existing) return { kind: "job", jobId: existing.job_id, status: existing.status };
    }
    throw err;
  }

  // Fire-and-forget background processing.
  void runMeetingJob(jobId, id, lines, model, promptVersion).catch((err) => {
    console.error(`summary job ${jobId} failed:`, err);
  });

  return { kind: "job", jobId, status: "PROCESSING" };
}

async function runMeetingJob(
  jobId: string,
  id: string,
  lines: string[],
  model: string,
  promptVersion: string,
) {
  try {
    // Leave headroom under the budget for prompt overhead.
    const budget = Math.max(1000, Math.floor(config.SUMMARY_TOKEN_BUDGET * 0.8));
    const chunks = chunkLines(lines, budget);

    // MAP: summarize every chunk in parallel (event-loop fan-out).
    const chunkSummaries = await Promise.all(
      chunks.map((c) =>
        complete(MEETING_SYSTEM, `Summarize this portion of a meeting transcript:\n\n${c}`, 500),
      ),
    );

    // REDUCE: fold chunk summaries into one cohesive summary.
    const joined = chunkSummaries.map((r, i) => `Part ${i + 1}:\n${r.text}`).join("\n\n");
    const final = await complete(
      MEETING_SYSTEM,
      `The following are summaries of consecutive portions of one meeting. Write a single cohesive summary of the entire meeting:\n\n${joined}`,
      900,
    );

    const totalUsage = [...chunkSummaries, final].reduce(
      (acc, r) => acc + (r.usage?.total ?? 0),
      0,
    );
    const fullText = lines.join("\n");
    const row = await storeSummary(
      "meeting",
      id,
      model,
      promptVersion,
      final.text,
      sha256(fullText),
      { total: totalUsage, chunks: chunks.length },
    );

    await query(
      `UPDATE summary_jobs
          SET status = 'COMPLETED',
              summary_id = (SELECT id FROM summaries WHERE target_type = 'meeting' AND target_id = $2
                              AND model = $3 AND prompt_version = $4),
              updated_at = now()
        WHERE job_id = $1`,
      [jobId, id, model, promptVersion],
    );
    void row;
  } catch (err) {
    const message = err instanceof Error ? err.message : "unknown error";
    await query(
      `UPDATE summary_jobs SET status = 'FAILED', error = $2, updated_at = now() WHERE job_id = $1`,
      [jobId, message],
    );
    throw err;
  }
}

// -------------------- JOB POLLING --------------------

export async function getJob(jobId: string) {
  const { rows } = await query<{
    job_id: string;
    target_type: TargetType;
    target_id: string;
    status: string;
    summary_id: number | null;
    error: string | null;
  }>(
    `SELECT job_id, target_type, target_id, status, summary_id, error
       FROM summary_jobs WHERE job_id = $1`,
    [jobId],
  );
  const job = rows[0];
  if (!job) throw notFound(`summary job '${jobId}' does not exist`);

  if (job.status !== "COMPLETED") {
    return { jobId: job.job_id, status: job.status, error: job.error ?? undefined };
  }

  const { rows: sRows } = await query<SummaryRow>(
    `SELECT target_type, target_id, model, prompt_version, summary, token_usage, created_at
       FROM summaries WHERE id = $1`,
    [job.summary_id],
  );
  const summary = sRows[0];
  return {
    jobId: job.job_id,
    status: job.status,
    result: summary ? { ...serialize(summary), cached: false } : null,
  };
}
