import { query } from "../db/pool.js";
import { notFound } from "../lib/errors.js";
import { pageMeta } from "../lib/pagination.js";
import type { QueryType, RawIndexRange } from "../types.js";

const FLAG_BY_QUERY_TYPE: Record<QueryType, string> = {
  QUERY_TYPE_SPECIFIC: "has_specific_query",
  QUERY_TYPE_GENERAL: "has_general_query",
  QUERY_TYPE_YES_NO: "has_yes_no_query",
};

interface ListArgs {
  meetingId?: string;
  queryType?: QueryType;
  unanswerable?: boolean;
  limit: number;
  offset: number;
}

export async function listDialogs(args: ListArgs) {
  const where: string[] = [];
  const params: unknown[] = [];

  if (args.meetingId) {
    params.push(args.meetingId);
    where.push(`meeting_id = $${params.length}`);
  }
  if (args.queryType) {
    // Flag column name is from a fixed whitelist, safe to interpolate.
    where.push(`${FLAG_BY_QUERY_TYPE[args.queryType]} = true`);
  }
  if (args.unanswerable !== undefined) {
    params.push(args.unanswerable);
    where.push(`has_unanswerable = $${params.length}`);
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  params.push(args.limit);
  const limitIdx = params.length;
  params.push(args.offset);
  const offsetIdx = params.length;

  const { rows } = await query<{
    dialog_id: string;
    meeting_id: string;
    turn_count: number;
  }>(
    `SELECT dialog_id, meeting_id, turn_count
       FROM dialogs
       ${whereSql}
      ORDER BY dialog_id
      LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
    params,
  );

  const { rows: countRows } = await query<{ total: string }>(
    `SELECT count(*)::text AS total FROM dialogs ${whereSql}`,
    params.slice(0, params.length - 2),
  );
  const total = Number(countRows[0]?.total ?? 0);

  return {
    data: rows.map((r) => ({
      dialogId: r.dialog_id,
      meetingId: r.meeting_id,
      turnCount: r.turn_count,
    })),
    pagination: pageMeta(args.limit, args.offset, total, rows.length),
  };
}

interface TurnRow {
  turn_index: number;
  query: string;
  response: string;
  query_type: string;
  is_context_dependent: boolean;
  is_unanswerable: boolean;
  attribution: RawIndexRange[];
}

export async function getDialog(id: string, resolveAttribution: boolean) {
  const { rows: dRows } = await query<{ dialog_id: string; meeting_id: string; turn_count: number }>(
    `SELECT dialog_id, meeting_id, turn_count FROM dialogs WHERE dialog_id = $1`,
    [id],
  );
  const dialog = dRows[0];
  if (!dialog) throw notFound(`dialog '${id}' does not exist`);

  const { rows: turns } = await query<TurnRow>(
    `SELECT turn_index, query, response, query_type,
            is_context_dependent, is_unanswerable, attribution
       FROM dialog_turns
      WHERE dialog_id = $1
      ORDER BY turn_index`,
    [id],
  );

  let segmentsByIndex = new Map<number, { speakerName: string; text: string }>();
  if (resolveAttribution) {
    const needed = new Set<number>();
    for (const t of turns) {
      for (const r of t.attribution ?? []) {
        for (let i = r.startIndex; i <= r.endIndex; i++) needed.add(i);
      }
    }
    if (needed.size > 0) {
      const { rows: segRows } = await query<{
        seg_index: number;
        speaker_name: string;
        text: string;
      }>(
        `SELECT seg_index, speaker_name, text
           FROM transcript_segments
          WHERE meeting_id = $1 AND seg_index = ANY($2::int[])`,
        [dialog.meeting_id, Array.from(needed)],
      );
      segmentsByIndex = new Map(
        segRows.map((s) => [s.seg_index, { speakerName: s.speaker_name, text: s.text }]),
      );
    }
  }

  return {
    dialogId: dialog.dialog_id,
    meetingId: dialog.meeting_id,
    turnCount: dialog.turn_count,
    turns: turns.map((t) => {
      const base = {
        turnIndex: t.turn_index,
        query: t.query,
        response: t.response,
        queryType: t.query_type,
        isContextDependent: t.is_context_dependent,
        isUnanswerable: t.is_unanswerable,
        attribution: t.attribution ?? [],
      };
      if (!resolveAttribution) return base;

      const attributionSegments: { segIndex: number; speakerName: string; text: string }[] = [];
      for (const r of t.attribution ?? []) {
        for (let i = r.startIndex; i <= r.endIndex; i++) {
          const seg = segmentsByIndex.get(i);
          if (seg) attributionSegments.push({ segIndex: i, ...seg });
        }
      }
      return { ...base, attributionSegments };
    }),
  };
}
