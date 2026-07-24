# MISeD Dataset Format

**Source:** `https://raw.githubusercontent.com/google-research-datasets/MISeD/refs/heads/main/mised/train.jsonl`
**MISeD** = **M**eeting **I**nformation-**Se**eking **D**ialogs.

## What the dataset is (in one line)

A reading-comprehension corpus for meetings: each record pairs **one meeting transcript** (the passage) with **one Q&A dialog** about it (questions + gold answers + proof of where each answer came from). It is used to train/evaluate models that answer questions about long meetings and *cite the exact lines* that justify each answer.

---

## File format

- **JSON Lines (`.jsonl`)**: one complete JSON object per line. There is no outer array; each line is an independent record.
- Each line can be **very large** (hundreds of KB) because the *entire* meeting transcript is embedded inline in every record. Always **stream line-by-line**; never load the whole file into memory.
- The published file has a 2-line header (`Source URL:` / `Title:`) before the JSON lines begin (in the copy we inspected).

---

## Top-level structure

Each record (line) has exactly three keys:

```json
{
  "dialogId": "004ac02783ba442e8eeb307ea45ee97c",
  "meeting":  { ... },
  "dialog":   { ... }
}
```

| Key | Type | Meaning |
|---|---|---|
| `dialogId` | string | Unique id of this record (primary key). |
| `meeting` | object | The source meeting transcript (the "passage"). |
| `dialog` | object | The Q&A session about that meeting. |

---

## `meeting` object

```json
"meeting": {
  "meetingId": "Bmr019",
  "transcriptSegments": [
    { "text": "OK, we're on.", "speakerName": "Grad E" },
    { "text": "And the interesting thing is...", "speakerName": "Professor B" }
    // ... up to ~1500 segments
  ]
}
```

| Field | Type | Meaning |
|---|---|---|
| `meetingId` | string | Identifier of the meeting (e.g. `Bmr019`). **Not unique across the file** — one meeting is reused by many dialogs. |
| `transcriptSegments` | array of objects | The full transcript, in chronological order. **Array index is meaningful** (it is the attribution anchor). |
| `transcriptSegments[].text` | string | The utterance text. |
| `transcriptSegments[].speakerName` | string | Free-text speaker label. **Not normalized** (see edge cases). |

---

## `dialog` object

```json
"dialog": {
  "dialogTurns": [
    {
      "query": "What did Professor B recommend to do during the discussion of digits?",
      "response": "Professor B recommended running a test to determine whether...",
      "responseAttribution": {
        "indexRanges": [
          { "startIndex": 108, "endIndex": 108 },
          { "startIndex": 118, "endIndex": 118 }
        ]
      },
      "queryMetadata": {
        "queryType": "QUERY_TYPE_SPECIFIC",
        "isContextDependent": false,
        "isUnanswerable": false
      }
    }
    // ... ~10 turns per dialog
  ]
}
```

| Field | Type | Meaning |
|---|---|---|
| `dialogTurns` | array of objects | Ordered list of Q&A turns (≈10 in the observed sample). |
| `dialogTurns[].query` | string | A question a user asks about the meeting. |
| `dialogTurns[].response` | string | The gold-standard answer. |
| `dialogTurns[].responseAttribution` | object | Where in the transcript the answer is grounded. |
| `responseAttribution.indexRanges` | array of objects | List of **inclusive** ranges into `transcriptSegments`. |
| `indexRanges[].startIndex` | int | First supporting segment index (inclusive). |
| `indexRanges[].endIndex` | int | Last supporting segment index (inclusive). |
| `dialogTurns[].queryMetadata` | object | Labels describing the question. |
| `queryMetadata.queryType` | enum string | `QUERY_TYPE_SPECIFIC` \| `QUERY_TYPE_GENERAL` \| `QUERY_TYPE_YES_NO`. |
| `queryMetadata.isContextDependent` | bool | Whether the question depends on earlier turns (a follow-up). |
| `queryMetadata.isUnanswerable` | bool | Whether the transcript actually contains the answer. |

---

## How attribution works (the key idea)

`indexRanges` point back into `transcriptSegments` **by array index**. To reconstruct the evidence for an answer:

```
for each range { startIndex, endIndex } in indexRanges:
    for i from startIndex to endIndex (inclusive):
        supporting_segment = transcriptSegments[i]
```

Worked example — the query above maps to:

```
seg[108] Professor B: "And the interesting thing is that even though, yes, it's a digits task..."
seg[118] Professor B: "But I think one thing is that, uh, I would presume Have you ever t..."
```

Ranges can be **multiple** (evidence scattered across the meeting) and **multi-segment** (e.g. `{start: 5, end: 8}` = segments 5,6,7,8 together).

---

## Relationships & cardinality

```
meetingId  1 ─────< many  dialogId
(one meeting is the source for many dialogs)

dialogId 1 ── 1 meeting object   (embedded)
dialogId 1 ── 1 dialog object
meeting  1 ── many transcriptSegments
dialog   1 ── many dialogTurns
turn     1 ── many indexRanges (0..N)
```

- `dialogId` is **unique per record**.
- `meetingId` **repeats** across records; every record embeds a full copy of its meeting's transcript.
- For a given `meetingId`, the `transcriptSegments` are **identical** (same content, same order, same indices) in every record that references it — this is required for the index-based attribution to stay valid.

---

## Edge cases & gotchas (important for ingestion)

1. **Transcript duplication.** The same meeting transcript is physically repeated in every dialog built on it. Deduplicate on `meetingId` at ingest (store the meeting once).
2. **Unanswerable turns.** When `isUnanswerable = true`, the `response` states the answer isn't in the meeting and `indexRanges` is typically **empty** (`[]`). Code and schema must handle empty attribution.
3. **Unnormalized `speakerName`.** Speaker labels are free text and vary by source corpus:
   - Anonymized academic: `"Professor B"`, `"PhD F"`, `"Grad E"`
   - Meeting roles: `"Project Manager"`, `"Industrial Designer"`, `"Marketing"`
   - Full names/titles: `"Hon. Chrystia Freeland (Deputy Prime Minister...)"`
   The **same person may appear under multiple variants** (e.g. `"Hon. Bill Blair (Minister...)"` and `"Hon. Bill Blair"`), so distinct `speakerName` strings ≠ distinct real people.
4. **Wide range of sizes.** Observed meetings ranged ~94 to ~1518 segments and 4 to 80+ distinct speaker strings. Do not assume a small, fixed transcript size — paginate.
5. **Index base.** `startIndex`/`endIndex` are 0-based positions into `transcriptSegments`.

---

## Minimal annotated skeleton

```jsonc
{
  "dialogId": "<unique id>",                    // primary key of the record
  "meeting": {
    "meetingId": "<id, reused across dialogs>",
    "transcriptSegments": [                     // ordered; index = attribution anchor
      { "text": "<utterance>", "speakerName": "<free-text label>" }
    ]
  },
  "dialog": {
    "dialogTurns": [                            // ~10 Q&A turns
      {
        "query": "<question about the meeting>",
        "response": "<gold answer>",
        "responseAttribution": {
          "indexRanges": [                      // [] if unanswerable
            { "startIndex": 0, "endIndex": 0 }  // inclusive range into transcriptSegments
          ]
        },
        "queryMetadata": {
          "queryType": "QUERY_TYPE_SPECIFIC",   // SPECIFIC | GENERAL | YES_NO
          "isContextDependent": false,          // depends on earlier turns?
          "isUnanswerable": false               // answer present in transcript?
        }
      }
    ]
  }
}
```

---

## Reading-comprehension analogy

| Exam concept | MISeD field |
|---|---|
| The passage | `meeting.transcriptSegments` |
| The questions | `dialogTurns[].query` |
| The answer key | `dialogTurns[].response` |
| "Cite the line that proves it" | `responseAttribution.indexRanges` |
| Trick questions with no answer | `isUnanswerable: true` |
| Follow-up questions | `isContextDependent: true` |
