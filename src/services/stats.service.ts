import { query } from "../db/pool.js";

interface StatsRow {
  total_meetings: string;
  total_dialogs: string;
  total_turns: string;
  total_segments: string;
  avg_turns_per_dialog: string | null;
  max_turns_per_dialog: number | null;
  min_turns_per_dialog: number | null;
  turns_specific: string;
  turns_general: string;
  turns_yes_no: string;
  turns_unanswerable: string;
  turns_answerable: string;
}

interface ExtremeRow {
  meeting_id: string;
  segment_count: number;
}

export async function getStats() {
  const { rows } = await query<StatsRow>(`SELECT * FROM dataset_stats`);
  const s = rows[0];
  if (!s) {
    // Matview empty/not refreshed yet.
    return { totals: { meetings: 0, dialogs: 0, turns: 0, segments: 0 } };
  }

  const { rows: largest } = await query<ExtremeRow>(
    `SELECT meeting_id, segment_count FROM meetings ORDER BY segment_count DESC, meeting_id LIMIT 1`,
  );
  const { rows: smallest } = await query<ExtremeRow>(
    `SELECT meeting_id, segment_count FROM meetings ORDER BY segment_count ASC, meeting_id LIMIT 1`,
  );

  return {
    totals: {
      meetings: Number(s.total_meetings),
      dialogs: Number(s.total_dialogs),
      turns: Number(s.total_turns),
      segments: Number(s.total_segments),
    },
    dialogs: {
      avgTurnsPerDialog: s.avg_turns_per_dialog === null ? null : Number(s.avg_turns_per_dialog),
      maxTurnsPerDialog: s.max_turns_per_dialog,
      minTurnsPerDialog: s.min_turns_per_dialog,
    },
    turnsByQueryType: {
      QUERY_TYPE_SPECIFIC: Number(s.turns_specific),
      QUERY_TYPE_GENERAL: Number(s.turns_general),
      QUERY_TYPE_YES_NO: Number(s.turns_yes_no),
    },
    turnsByAnswerability: {
      answerable: Number(s.turns_answerable),
      unanswerable: Number(s.turns_unanswerable),
    },
    meetingsExtremes: {
      largestMeeting: largest[0]
        ? { meetingId: largest[0].meeting_id, segmentCount: largest[0].segment_count }
        : null,
      smallestMeeting: smallest[0]
        ? { meetingId: smallest[0].meeting_id, segmentCount: smallest[0].segment_count }
        : null,
    },
  };
}
