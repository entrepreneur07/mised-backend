import { getMeeting } from "./meetings.service.js";
import { getDialog } from "./dialogs.service.js";
import { complete } from "../lib/openai.js";
import type { RawIndexRange } from "../types.js";

// The exact JSON shape we ask the LLM to return.
const sampleResponse = `{
  "answer": "<concise answer to the question using ONLY the transcript>",
  "segmentIndexes": [30, 31, 34]
}`;

const SYSTEM_PROMPT = `You answer a question about a meeting using ONLY the provided transcript segments.
Each segment is prefixed with its index, like "[12] Speaker: text".
- Base your answer strictly on the transcript. If the answer is not present, say it cannot be found.
- Also return the list of segment indexes you actually used to derive the answer.
Respond with ONLY valid JSON in exactly this shape (no markdown, no prose):
${sampleResponse}`;

interface LlmAnswer {
  answer: string;
  segmentIndexes: number[];
}

// Flatten dataset attribution ranges [{startIndex,endIndex}] into a sorted unique index list.
function flattenRanges(ranges: RawIndexRange[]): number[] {
  const set = new Set<number>();
  for (const r of ranges ?? []) {
    for (let i = r.startIndex; i <= r.endIndex; i++) set.add(i);
  }
  return [...set].sort((a, b) => a - b);
}

// Defensively parse the LLM output into { answer, segmentIndexes }.
// Handles markdown code fences and stray prose around the JSON object.
function parseLlmJson(text: string): LlmAnswer {
  let raw = text.trim();

  // Strip a ```json ... ``` fence if the model added one.
  const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fence?.[1]) raw = fence[1].trim();

  // Otherwise grab the outermost { ... } block.
  if (!raw.startsWith("{")) {
    const start = raw.indexOf("{");
    const end = raw.lastIndexOf("}");
    if (start !== -1 && end !== -1) raw = raw.slice(start, end + 1);
  }

  try {
    const obj = JSON.parse(raw) as { answer?: unknown; segmentIndexes?: unknown };
    return {
      answer: typeof obj.answer === "string" ? obj.answer : "",
      segmentIndexes: Array.isArray(obj.segmentIndexes)
        ? obj.segmentIndexes.filter((n): n is number => Number.isInteger(n))
        : [],
    };
  } catch {
    // If the model didn't return valid JSON, keep the raw text and no indexes.
    return { answer: text.trim(), segmentIndexes: [] };
  }
}

export interface QuestionResult {
  turnIndex: number;
  query: string;
  dataset: { answer: string; segmentIndexes: number[]; attribution: RawIndexRange[] };
  llm: { answer: string; segmentIndexes: number[] };
}

/**
 * For a given dialogId:
 *  1. load the dialog (gold answers + attribution) and its parent meeting transcript,
 *  2. re-ask each turn's query to the LLM grounded ONLY in that transcript,
 *  3. return the dataset (gold) answer + indexes alongside the LLM answer + indexes.
 */
export async function askQuestions(id: string) {
  // 1. Dialog turns carry the gold answer (response) + attribution ranges.
  const dialog = await getDialog(id, false);

  // 2. Full transcript for the parent meeting (segLimit high enough to fetch all).
  const meeting = await getMeeting(dialog.meetingId, {
    segLimit: 2000,
    segOffset: 0,
    includeSegments: true,
  });
  const segments = "segments" in meeting ? meeting.segments : [];

  // Format the transcript once as "[idx] speaker: text" so the LLM can cite indexes.
  const transcriptText = segments
    .map((s) => `[${s.segIndex}] ${s.speakerName}: ${s.text}`)
    .join("\n");

  // 3. Ask each turn's query in parallel (independent LLM calls fan out concurrently).
  const results: QuestionResult[] = await Promise.all(
    dialog.turns.map(async (turn) => {
      const user = `Question: ${turn.query}\n\nTranscript segments:\n${transcriptText}`;
      const completion = await complete(SYSTEM_PROMPT, user, 500);
      const llm = parseLlmJson(completion.text);

      return {
        turnIndex: turn.turnIndex,
        query: turn.query,
        dataset: {
          answer: turn.response,
          attribution: turn.attribution ?? [],
          segmentIndexes: flattenRanges(turn.attribution ?? []),
        },
        llm: {
          answer: llm.answer,
          segmentIndexes: llm.segmentIndexes,
        },
      };
    }),
  );

  return {
    dialogId: dialog.dialogId,
    meetingId: dialog.meetingId,
    turnCount: dialog.turnCount,
    results,
  };
}
