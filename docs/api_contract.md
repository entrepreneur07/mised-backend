# MISeD Backend — API Contract (v1)

Base URL: `/api/v1`
Content type: `application/json` (all requests and responses)
Auth: out of scope for this dataset service (add a bearer token later if exposed publicly).

---

## Conventions

### Pagination
List endpoints use `limit` + `offset` and return a `pagination` block.

| Param | Type | Default | Constraints |
|---|---|---|---|
| `limit` | int | 20 | 1–100 |
| `offset` | int | 0 | >= 0 |

```json
"pagination": { "limit": 20, "offset": 0, "total": 137, "returned": 20 }
```

### Standard error shape
Every non-2xx response uses:

```json
{ "error": { "code": "NOT_FOUND", "message": "dialog 'abc' does not exist" } }
```

| HTTP | code | When |
|---|---|---|
| 400 | `BAD_REQUEST` | invalid/missing query params |
| 404 | `NOT_FOUND` | id does not exist |
| 422 | `VALIDATION_ERROR` | param out of allowed range/enum |
| 500 | `INTERNAL_ERROR` | unexpected server failure |
| 502 | `UPSTREAM_ERROR` | OpenAI call failed (summary endpoints) |

### Enums
`query_type`: `QUERY_TYPE_SPECIFIC` | `QUERY_TYPE_GENERAL` | `QUERY_TYPE_YES_NO`

---

## 1. GET /meetings

List meetings (source transcripts), with cached counts. Does **not** return segments.

**Query params**

| Param | Type | Default | Notes |
|---|---|---|---|
| `limit` | int | 20 | pagination |
| `offset` | int | 0 | pagination |
| `sort` | enum | `meeting_id` | `meeting_id` \| `segment_count` \| `speaker_count` |
| `order` | enum | `asc` | `asc` \| `desc` |

**200 Response**

```json
{
  "data": [
    { "meetingId": "Bmr019", "segmentCount": 1319, "speakerCount": 9, "dialogCount": 4 },
    { "meetingId": "ES2005a", "segmentCount": 94, "speakerCount": 4, "dialogCount": 2 }
  ],
  "pagination": { "limit": 20, "offset": 0, "total": 137, "returned": 2 }
}
```

`dialogCount` = number of dialogs derived from this meeting.

---

## 2. GET /meeting/:id

Fetch a single meeting with its transcript. Segments are **paginated** because a meeting can hold 1500+ of them.

**Path params**: `id` — the `meetingId`.

**Query params**

| Param | Type | Default | Notes |
|---|---|---|---|
| `segLimit` | int | 100 | segments per page (1–500) |
| `segOffset` | int | 0 | segment start index |
| `includeSegments` | bool | true | set false to fetch metadata only |

**200 Response**

```json
{
  "meetingId": "Bmr019",
  "segmentCount": 1319,
  "speakerCount": 9,
  "speakers": ["Grad E", "Professor B", "PhD F", "..."],
  "segments": [
    { "segIndex": 0, "speakerName": "Grad E", "text": "OK, we're on." },
    { "segIndex": 1, "speakerName": "Professor B", "text": "And the interesting thing..." }
  ],
  "segmentPagination": { "limit": 100, "offset": 0, "total": 1319, "returned": 100 }
}
```

**404** if `meetingId` unknown.

---

## 3. GET /meeting/:id/speakers  *(supporting endpoint)*

Speaker roster + utterance counts for a meeting.

**200 Response**

```json
{
  "meetingId": "Bmr019",
  "speakers": [
    { "speakerName": "Professor B", "utteranceCount": 303 },
    { "speakerName": "PhD F", "utteranceCount": 297 }
  ]
}
```

---

## 4. GET /dialogs

List dialogs with filtering. Returns dialog-level summaries, **not** full turns.

**Query params**

| Param | Type | Default | Notes |
|---|---|---|---|
| `meetingId` | string | — | filter to dialogs of one meeting |
| `queryType` | enum | — | filter: any turn of that type |
| `unanswerable` | bool | — | filter: has >=1 unanswerable turn |
| `limit` | int | 20 | pagination |
| `offset` | int | 0 | pagination |

**200 Response**

```json
{
  "data": [
    { "dialogId": "004ac0...", "meetingId": "Bmr019", "turnCount": 10 },
    { "dialogId": "1a2b3c...", "meetingId": "ES2005a", "turnCount": 10 }
  ],
  "pagination": { "limit": 20, "offset": 0, "total": 512, "returned": 2 }
}
```

---

## 5. GET /dialog/:id

Fetch a single dialog with all its Q&A turns.

**Path params**: `id` — the `dialogId`.

**Query params**

| Param | Type | Default | Notes |
|---|---|---|---|
| `resolveAttribution` | bool | false | if true, expand each turn's index ranges into the actual supporting transcript segments |

**200 Response (resolveAttribution=false)**

```json
{
  "dialogId": "004ac0...",
  "meetingId": "Bmr019",
  "turnCount": 10,
  "turns": [
    {
      "turnIndex": 0,
      "query": "What did Professor B recommend to do during the discussion of digits?",
      "response": "Professor B recommended running a test...",
      "queryType": "QUERY_TYPE_SPECIFIC",
      "isContextDependent": false,
      "isUnanswerable": false,
      "attribution": [ { "startIndex": 108, "endIndex": 108 }, { "startIndex": 118, "endIndex": 118 } ]
    }
  ]
}
```

**200 Response (resolveAttribution=true)** — each turn additionally carries `attributionSegments`:

```json
{
  "turnIndex": 0,
  "query": "What did Professor B recommend...?",
  "response": "Professor B recommended running a test...",
  "attribution": [ { "startIndex": 108, "endIndex": 108 } ],
  "attributionSegments": [
    { "segIndex": 108, "speakerName": "Professor B", "text": "And the interesting thing is..." }
  ]
}
```

For `isUnanswerable: true` turns, `attribution` is `[]` and `attributionSegments` is `[]`.

**404** if `dialogId` unknown.

---

## 6. GET /stats

Dataset-wide aggregates.

**200 Response**

```json
{
  "totals": {
    "meetings": 137,
    "dialogs": 512,
    "turns": 5120,
    "segments": 214593
  },
  "dialogs": {
    "avgTurnsPerDialog": 10.0,
    "maxTurnsPerDialog": 10,
    "minTurnsPerDialog": 8
  },
  "turnsByQueryType": {
    "QUERY_TYPE_SPECIFIC": 3200,
    "QUERY_TYPE_YES_NO": 1100,
    "QUERY_TYPE_GENERAL": 820
  },
  "turnsByAnswerability": { "answerable": 4600, "unanswerable": 520 },
  "meetings_extremes": {
    "largestMeeting": { "meetingId": "TS3005d", "segmentCount": 1518 },
    "smallestMeeting": { "meetingId": "ES2005a", "segmentCount": 94 }
  }
}
```

---

## 7. POST /meeting/:id/summary

Summarize a full meeting via OpenAI. Result is cached; identical inputs are never re-billed.

**Path params**: `id` — the `meetingId`.

**Request body** (all optional)

```json
{ "model": "gpt-4o-mini", "promptVersion": "v1", "force": false }
```

- `force: true` bypasses the cache and regenerates.

**Behavior**
- Cache hit → `200` with `cached: true`.
- Cache miss, small meeting → generate synchronously → `200`.
- Cache miss, large meeting (map-reduce over many segments) → `202 Accepted` with a `jobId` to poll.

**200 Response**

```json
{
  "targetType": "meeting",
  "targetId": "Bmr019",
  "model": "gpt-4o-mini",
  "promptVersion": "v1",
  "summary": "The meeting focused on evaluating the SRI digits recognition system...",
  "cached": true,
  "createdAt": "2026-07-23T10:15:00Z"
}
```

**202 Response (async for large meetings)**

```json
{ "jobId": "sum_9f2a...", "status": "PROCESSING", "pollUrl": "/api/v1/summaries/sum_9f2a..." }
```

**502** `UPSTREAM_ERROR` if OpenAI fails after retries.

---

## 8. POST /dialog/:id/summary

Summarize a dialog (the Q&A thread). Always small (~10 turns) → synchronous.

**Request body**: same shape as meeting summary.

**200 Response**

```json
{
  "targetType": "dialog",
  "targetId": "004ac0...",
  "model": "gpt-4o-mini",
  "promptVersion": "v1",
  "summary": "The user asked about the digits discussion; key points were...",
  "cached": false,
  "createdAt": "2026-07-23T10:16:00Z"
}
```

---

## 9. GET /summaries/:jobId  *(supports async meeting summaries)*

Poll an async summarization job.

**200 Response (in progress)**

```json
{ "jobId": "sum_9f2a...", "status": "PROCESSING" }
```

**200 Response (done)**

```json
{
  "jobId": "sum_9f2a...",
  "status": "COMPLETED",
  "result": {
    "targetType": "meeting",
    "targetId": "Bmr019",
    "summary": "...",
    "cached": false,
    "createdAt": "2026-07-23T10:18:00Z"
  }
}
```

`status`: `PROCESSING` | `COMPLETED` | `FAILED`.

---

## Endpoint summary

| # | Method | Path | Purpose |
|---|---|---|---|
| 1 | GET | `/meetings` | list meetings |
| 2 | GET | `/meeting/:id` | one meeting + paginated segments |
| 3 | GET | `/meeting/:id/speakers` | speaker roster + counts |
| 4 | GET | `/dialogs` | list/filter dialogs |
| 5 | GET | `/dialog/:id` | one dialog + turns (+ optional attribution resolve) |
| 6 | GET | `/stats` | dataset-wide aggregates |
| 7 | POST | `/meeting/:id/summary` | summarize a meeting (cached, async if large) |
| 8 | POST | `/dialog/:id/summary` | summarize a dialog (cached, sync) |
| 9 | GET | `/summaries/:jobId` | poll async summary job |
