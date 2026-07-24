import { query } from "../db/pool.js";
import { notFound } from "../lib/errors.js";
import { pageMeta } from "../lib/pagination.js";

const SORT_COLUMNS = {
  meeting_id: "meeting_id",
  segment_count: "segment_count",
  speaker_count: "speaker_count",
} as const;

export type MeetingSort = keyof typeof SORT_COLUMNS;
export type SortOrder = "asc" | "desc";

interface ListArgs {
  limit: number;
  offset: number;
  sort: MeetingSort;
  order: SortOrder;
}

export async function listMeetings(args: ListArgs) {
  const col = SORT_COLUMNS[args.sort];
  const dir = args.order === "desc" ? "DESC" : "ASC";

  const { rows } = await query<{
    meeting_id: string;
    segment_count: number;
    speaker_count: number;
    dialog_count: number;
  }>(
    `SELECT meeting_id, segment_count, speaker_count, dialog_count
       FROM meetings
      ORDER BY ${col} ${dir}
      LIMIT $1 OFFSET $2`,
    [args.limit, args.offset],
  );

  const { rows: countRows } = await query<{ total: string }>(
    `SELECT count(*)::text AS total FROM meetings`,
  );
  const total = Number(countRows[0]?.total ?? 0);

  return {
    data: rows.map((r) => ({
      meetingId: r.meeting_id,
      segmentCount: r.segment_count,
      speakerCount: r.speaker_count,
      dialogCount: r.dialog_count,
    })),
    pagination: pageMeta(args.limit, args.offset, total, rows.length),
  };
}

interface GetArgs {
  segLimit: number;
  segOffset: number;
  includeSegments: boolean;
}

export async function getMeeting(id: string, args: GetArgs) {
  const { rows } = await query<{
    meeting_id: string;
    segment_count: number;
    speaker_count: number;
    dialog_count: number;
  }>(
    `SELECT meeting_id, segment_count, speaker_count, dialog_count
       FROM meetings WHERE meeting_id = $1`,
    [id],
  );
  const meeting = rows[0];
  if (!meeting) throw notFound(`meeting '${id}' does not exist`);

  const { rows: speakerRows } = await query<{ speaker_name: string }>(
    `SELECT DISTINCT speaker_name
       FROM transcript_segments WHERE meeting_id = $1
      ORDER BY speaker_name`,
    [id],
  );

  const base = {
    meetingId: meeting.meeting_id,
    segmentCount: meeting.segment_count,
    speakerCount: meeting.speaker_count,
    dialogCount: meeting.dialog_count,
    speakers: speakerRows.map((s) => s.speaker_name),
  };

  if (!args.includeSegments) return base;

  const { rows: segRows } = await query<{
    seg_index: number;
    speaker_name: string;
    text: string;
  }>(
    `SELECT seg_index, speaker_name, text
       FROM transcript_segments
      WHERE meeting_id = $1
      ORDER BY seg_index
      LIMIT $2 OFFSET $3`,
    [id, args.segLimit, args.segOffset],
  );

  return {
    ...base,
    segments: segRows.map((s) => ({
      segIndex: s.seg_index,
      speakerName: s.speaker_name,
      text: s.text,
    })),
    segmentPagination: pageMeta(
      args.segLimit,
      args.segOffset,
      meeting.segment_count,
      segRows.length,
    ),
  };
}

export async function getSpeakers(id: string) {
  const { rows: exists } = await query(
    `SELECT 1 FROM meetings WHERE meeting_id = $1`,
    [id],
  );
  if (exists.length === 0) throw notFound(`meeting '${id}' does not exist`);

  const { rows } = await query<{ speaker_name: string; utterance_count: string }>(
    `SELECT speaker_name, count(*)::text AS utterance_count
       FROM transcript_segments
      WHERE meeting_id = $1
      GROUP BY speaker_name
      ORDER BY count(*) DESC, speaker_name ASC`,
    [id],
  );

  return {
    meetingId: id,
    speakers: rows.map((r) => ({
      speakerName: r.speaker_name,
      utteranceCount: Number(r.utterance_count),
    })),
  };
}
