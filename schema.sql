-- =====================================================================
-- MISeD Backend — Final PostgreSQL Schema
-- =====================================================================
-- Target: PostgreSQL 14+
--
-- Design principles (see rationale inline):
--   1. Meetings are stored ONCE and shared by many dialogs (dedup on ingest).
--   2. Ordered JSON arrays (transcript segments, dialog turns) become rows
--      keyed by (parent_id, position) so array order + attribution indexes
--      are preserved and range lookups are cheap.
--   3. Fixed-shape metadata -> typed, indexable columns.
--      Variable-shape data (attribution ranges) -> JSONB, read as a unit.
--   4. Cached counts (segment_count, turn_count, ...) for fast list/stats
--      endpoints. Safe because the dataset is write-once at ingestion.
--   5. Summaries + summary jobs support the cached, async summarization API.
--
-- Every table/index below notes which API endpoint(s) it serves.
-- =====================================================================


-- =====================================================================
-- TABLE: meetings
-- Source transcripts. One row per UNIQUE meetingId (deduplicated).
-- Serves: GET /meetings, GET /meeting/:id, GET /stats
-- =====================================================================
CREATE TABLE meetings (
    -- Natural key straight from the dataset (e.g. "Bmr019"). Not a surrogate
    -- id, because meetingId is already unique, stable, and referenced by
    -- dialogs + used as the summary target id.
    meeting_id     TEXT        PRIMARY KEY,

    -- Cached count of transcript_segments for this meeting. Lets /meetings and
    -- /stats avoid a COUNT(*) join per row. Set once at ingest.
    segment_count  INTEGER     NOT NULL CHECK (segment_count >= 0),

    -- Cached count of DISTINCT speaker_name strings in this meeting.
    -- (Note: distinct strings, which may over-count real people due to
    --  unnormalized speaker labels — acceptable for stats/list display.)
    speaker_count  INTEGER     NOT NULL CHECK (speaker_count >= 0),

    -- Cached count of dialogs generated over this meeting. Lets GET /meetings
    -- return dialogCount without a COUNT(*) join to dialogs per row. Set after
    -- all dialogs are ingested (see refresh step at bottom of file).
    dialog_count   INTEGER     NOT NULL DEFAULT 0 CHECK (dialog_count >= 0),

    -- Audit column; when this meeting was loaded.
    ingested_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE  meetings              IS 'Deduplicated source meeting transcripts; one row per unique meetingId.';
COMMENT ON COLUMN meetings.segment_count IS 'Cached number of transcript segments (denormalized for fast list/stats).';
COMMENT ON COLUMN meetings.speaker_count IS 'Cached number of distinct speaker_name strings in the transcript.';
COMMENT ON COLUMN meetings.dialog_count  IS 'Cached number of dialogs derived from this meeting (denormalized for GET /meetings).';


-- =====================================================================
-- TABLE: transcript_segments
-- One ordered row per utterance. seg_index IS the attribution anchor that
-- dialog_turns.attribution ranges point into.
-- Serves: GET /meeting/:id (paginated segments),
--         GET /meeting/:id/speakers, GET /dialog/:id?resolveAttribution=true
-- =====================================================================
CREATE TABLE transcript_segments (
    meeting_id   TEXT    NOT NULL
                 REFERENCES meetings(meeting_id) ON DELETE CASCADE,

    -- The 0-based array position of this utterance within the transcript.
    -- CRITICAL: this is what responseAttribution.indexRanges point to, so it
    -- must exactly match the original array index. Also gives deterministic
    -- ordering (SQL rows are unordered without an explicit sort key).
    seg_index    INTEGER NOT NULL CHECK (seg_index >= 0),

    -- Free-text speaker label exactly as in the dataset (NOT normalized;
    -- e.g. "Professor B", "Project Manager", "Hon. Bill Blair").
    speaker_name TEXT    NOT NULL,

    -- The utterance text.
    text         TEXT    NOT NULL,

    -- Composite PK: uniquely identifies a segment, clusters segments of the
    -- same meeting together, and orders them by position. Makes both
    -- "fetch meeting in order" and "fetch segments BETWEEN a..b" (attribution
    -- resolution) index-only range scans.
    PRIMARY KEY (meeting_id, seg_index)
);

COMMENT ON TABLE  transcript_segments           IS 'One ordered utterance per row; (meeting_id, seg_index) preserves array order and anchors attribution.';
COMMENT ON COLUMN transcript_segments.seg_index IS 'Array position; target of dialog_turns.attribution index ranges.';

-- Speaker roster / per-speaker counts for GET /meeting/:id/speakers and
-- any GROUP BY speaker_name analytics.
CREATE INDEX idx_segments_meeting_speaker
    ON transcript_segments (meeting_id, speaker_name);


-- =====================================================================
-- TABLE: dialogs
-- One row per JSONL record (one Q&A dialog). Never deduplicated.
-- Serves: GET /dialogs, GET /dialog/:id, GET /stats
-- =====================================================================
CREATE TABLE dialogs (
    -- Natural key from the dataset (unique per record).
    dialog_id   TEXT        PRIMARY KEY,

    -- FK to the meeting this dialog was generated over. Many dialogs -> one
    -- meeting. This is the link that lets us store the transcript once.
    meeting_id  TEXT        NOT NULL
                REFERENCES meetings(meeting_id) ON DELETE CASCADE,

    -- Cached number of turns in this dialog (denormalized for /dialogs list
    -- and /stats without counting dialog_turns each time).
    turn_count  INTEGER     NOT NULL CHECK (turn_count >= 0),

    -- Rollup filter flags: "does this dialog contain AT LEAST ONE turn of
    -- kind X?". These precompute the EXISTS(...) that GET /dialogs filters
    -- would otherwise run against dialog_turns, turning the filter into an
    -- index-only scan on dialogs. Derived from this dialog's turns at ingest;
    -- safe to denormalize because the dataset is write-once.
    has_specific_query   BOOLEAN NOT NULL DEFAULT false, -- has a QUERY_TYPE_SPECIFIC turn
    has_general_query    BOOLEAN NOT NULL DEFAULT false, -- has a QUERY_TYPE_GENERAL turn
    has_yes_no_query     BOOLEAN NOT NULL DEFAULT false, -- has a QUERY_TYPE_YES_NO turn
    has_unanswerable     BOOLEAN NOT NULL DEFAULT false, -- has an unanswerable turn
    has_context_dependent BOOLEAN NOT NULL DEFAULT false,-- has a context-dependent turn

    ingested_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE  dialogs            IS 'One Q&A dialog per row; references its source meeting (many dialogs : one meeting).';
COMMENT ON COLUMN dialogs.meeting_id IS 'FK to meetings; the join that shares one transcript across many dialogs.';
COMMENT ON COLUMN dialogs.has_unanswerable IS 'True if any turn is unanswerable; precomputed rollup so GET /dialogs filters avoid a join to dialog_turns.';

-- GET /dialogs?meetingId=... and the dialog -> meeting join.
CREATE INDEX idx_dialogs_meeting ON dialogs (meeting_id);

-- GET /dialogs?queryType=... & ?unanswerable=... : partial indexes so each
-- filter is a small index-only scan (only rows where the flag is true are
-- indexed, keeping the indexes tiny).
CREATE INDEX idx_dialogs_has_specific   ON dialogs (meeting_id) WHERE has_specific_query;
CREATE INDEX idx_dialogs_has_general    ON dialogs (meeting_id) WHERE has_general_query;
CREATE INDEX idx_dialogs_has_yes_no     ON dialogs (meeting_id) WHERE has_yes_no_query;
CREATE INDEX idx_dialogs_has_unanswerable ON dialogs (meeting_id) WHERE has_unanswerable;


-- =====================================================================
-- TABLE: dialog_turns
-- One ordered row per Q&A turn within a dialog.
-- Serves: GET /dialog/:id, GET /dialogs (filters), GET /stats
-- =====================================================================
CREATE TABLE dialog_turns (
    dialog_id            TEXT    NOT NULL
                         REFERENCES dialogs(dialog_id) ON DELETE CASCADE,

    -- 0-based position of the turn within the dialog; preserves order.
    turn_index           INTEGER NOT NULL CHECK (turn_index >= 0),

    -- The user's question about the meeting.
    query                TEXT    NOT NULL,

    -- The gold-standard answer.
    response             TEXT    NOT NULL,

    -- queryMetadata flattened into typed columns (fixed shape + filtered on,
    -- so they become first-class indexable columns rather than JSON).
    query_type           TEXT    NOT NULL
                         CHECK (query_type IN (
                             'QUERY_TYPE_SPECIFIC',
                             'QUERY_TYPE_GENERAL',
                             'QUERY_TYPE_YES_NO')),
    is_context_dependent BOOLEAN NOT NULL,
    is_unanswerable      BOOLEAN NOT NULL,
    -- responseAttribution.indexRanges kept as JSONB: variable-length list,
    -- read together with the turn, rarely queried alone. Shape:
    --   [ {"startIndex": 108, "endIndex": 108}, {"startIndex": 118, "endIndex": 120} ]
    -- For unanswerable turns this is the empty array '[]'.
    attribution          JSONB   NOT NULL DEFAULT '[]'::jsonb,

    PRIMARY KEY (dialog_id, turn_index)
);

COMMENT ON TABLE  dialog_turns             IS 'One Q&A turn per row, ordered by turn_index within a dialog.';
COMMENT ON COLUMN dialog_turns.attribution IS 'JSONB array of {startIndex,endIndex} ranges into transcript_segments.seg_index; [] when unanswerable.';

-- GET /dialogs?queryType=... and GET /stats grouping by query_type.
CREATE INDEX idx_turns_query_type ON dialog_turns (query_type);

-- GET /dialogs?unanswerable=... and answerable/unanswerable stats.
-- Partial index keeps it small (unanswerable turns are the minority).
CREATE INDEX idx_turns_unanswerable ON dialog_turns (dialog_id)
    WHERE is_unanswerable = true;


-- =====================================================================
-- TABLE: summaries
-- Cache of OpenAI-generated summaries for meetings and dialogs.
-- Serves: POST /meeting/:id/summary, POST /dialog/:id/summary
-- =====================================================================
CREATE TABLE summaries (
    id             BIGINT      GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    target_type    TEXT        NOT NULL CHECK (target_type IN ('meeting', 'dialog')),

    -- meeting_id or dialog_id depending on target_type.
    target_id      TEXT        NOT NULL,

    -- Which model produced this (e.g. "gpt-4o-mini").
    model          TEXT        NOT NULL,

    -- Prompt template version, so improving the prompt invalidates old cache
    -- entries rather than silently serving stale summaries.
    prompt_version TEXT        NOT NULL,

    -- The generated summary text.
    summary        TEXT        NOT NULL,

    -- Hash (e.g. SHA-256) of the EXACT input text sent to the model. Kept for
    -- auditing / future-proofing (detect if a transcript was ever corrected),
    -- but intentionally NOT part of the cache key: transcripts are immutable,
    -- so source_hash is functionally determined by target_id and would be
    -- redundant in the unique constraint. Nullable so it can be backfilled.
    source_hash    TEXT,

    -- Optional token accounting from the API response (prompt/completion/total).
    token_usage    JSONB,

    created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),

    -- Cache identity (simplified): one summary per target + model +
    -- prompt_version. Makes writes idempotent under retries. Because the
    -- input for a target is immutable, this uniquely identifies a cache entry.
    UNIQUE (target_type, target_id, model, prompt_version)
);

COMMENT ON TABLE  summaries             IS 'Cache of OpenAI summaries keyed by target + model + prompt_version (idempotent, never re-billed).';
COMMENT ON COLUMN summaries.source_hash IS 'Hash of exact model input; audit/future-proofing only, not part of the cache key (transcripts are immutable).';

-- Fast "latest summary for this target" lookups.
CREATE INDEX idx_summaries_target ON summaries (target_type, target_id, created_at DESC);


-- =====================================================================
-- TABLE: summary_jobs
-- Tracks asynchronous meeting summarization (map-reduce over large
-- transcripts returns 202 + jobId).
-- Serves: POST /meeting/:id/summary (202 path), GET /summaries/:jobId
-- =====================================================================
CREATE TABLE summary_jobs (
    job_id      TEXT        PRIMARY KEY,     -- e.g. "sum_9f2a..."
    target_type TEXT        NOT NULL CHECK (target_type IN ('meeting', 'dialog')),
    target_id   TEXT        NOT NULL,
    status      TEXT        NOT NULL DEFAULT 'PROCESSING'
                CHECK (status IN ('PROCESSING', 'COMPLETED', 'FAILED')),

    -- When COMPLETED, points at the produced summaries row.
    summary_id  BIGINT      REFERENCES summaries(id) ON DELETE SET NULL,

    -- When FAILED, a short reason (e.g. upstream error).
    error       TEXT,

    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMENT ON TABLE summary_jobs IS 'Async job tracking for large-meeting map-reduce summarization; polled via GET /summaries/:jobId.';

-- Concurrency guard: at most ONE in-flight job per target. A second
-- POST /meeting/:id/summary while one is PROCESSING will hit this unique
-- partial index and can be short-circuited to the existing job instead of
-- spawning a duplicate (and double-billing OpenAI).
CREATE UNIQUE INDEX uq_summary_jobs_active
    ON summary_jobs (target_type, target_id)
    WHERE status = 'PROCESSING';

-- Worker poll queue: only PROCESSING rows are ever scanned for pending work,
-- ordered oldest-first. Partial + targeted, unlike a broad low-selectivity
-- index on the 3-value status column.
CREATE INDEX idx_summary_jobs_pending
    ON summary_jobs (created_at)
    WHERE status = 'PROCESSING';


-- =====================================================================
-- OPTIONAL: Full-text search (only add if you build /search).
-- Not required by the core API contract. Uncomment to enable.
-- =====================================================================
-- CREATE INDEX idx_segments_fts ON transcript_segments
--     USING GIN (to_tsvector('english', text));
-- CREATE INDEX idx_turns_query_fts ON dialog_turns
--     USING GIN (to_tsvector('english', query));


-- =====================================================================
-- CONVENIENCE VIEW: dialog -> meeting rollup for /dialogs listings.
-- (Optional; the API can also just join. Provided for clarity.)
-- =====================================================================
CREATE VIEW dialog_overview AS
SELECT d.dialog_id,
       d.meeting_id,
       d.turn_count,
       m.segment_count,
       m.speaker_count
FROM dialogs d
JOIN meetings m ON m.meeting_id = d.meeting_id;

COMMENT ON VIEW dialog_overview IS 'Dialog list rows enriched with parent meeting counts (for GET /dialogs).';


-- =====================================================================
-- MATERIALIZED VIEW: dataset_stats
-- Precomputed aggregates for GET /stats. Because the dataset is write-once,
-- this is computed ONCE after ingestion and simply read thereafter (O(1)),
-- instead of scanning dialog_turns on every /stats request.
-- Refresh only when data changes: REFRESH MATERIALIZED VIEW dataset_stats;
-- =====================================================================
CREATE MATERIALIZED VIEW dataset_stats AS
SELECT
    (SELECT count(*) FROM meetings)             AS total_meetings,
    (SELECT count(*) FROM dialogs)              AS total_dialogs,
    (SELECT count(*) FROM dialog_turns)         AS total_turns,
    (SELECT count(*) FROM transcript_segments)  AS total_segments,
    (SELECT avg(turn_count)::numeric(10,2) FROM dialogs) AS avg_turns_per_dialog,
    (SELECT max(turn_count) FROM dialogs)       AS max_turns_per_dialog,
    (SELECT min(turn_count) FROM dialogs)       AS min_turns_per_dialog,
    (SELECT count(*) FROM dialog_turns WHERE query_type = 'QUERY_TYPE_SPECIFIC') AS turns_specific,
    (SELECT count(*) FROM dialog_turns WHERE query_type = 'QUERY_TYPE_GENERAL')  AS turns_general,
    (SELECT count(*) FROM dialog_turns WHERE query_type = 'QUERY_TYPE_YES_NO')   AS turns_yes_no,
    (SELECT count(*) FROM dialog_turns WHERE is_unanswerable)       AS turns_unanswerable,
    (SELECT count(*) FROM dialog_turns WHERE NOT is_unanswerable)   AS turns_answerable;

COMMENT ON MATERIALIZED VIEW dataset_stats IS 'Precomputed aggregates for GET /stats; refreshed once after ingest (write-once dataset).';


-- =====================================================================
-- POST-INGEST MAINTENANCE
-- Run these ONCE after the JSONL has been fully loaded, to populate the
-- denormalized rollups and the stats matview. (In app code this can live in
-- the ingestion script's finalization step.)
-- =====================================================================

-- 1. Populate meetings.dialog_count from the dialogs table.
-- UPDATE meetings m
-- SET dialog_count = sub.cnt
-- FROM (SELECT meeting_id, count(*) AS cnt FROM dialogs GROUP BY meeting_id) sub
-- WHERE sub.meeting_id = m.meeting_id;

-- 2. Populate the dialogs rollup filter flags from their turns.
-- UPDATE dialogs d
-- SET has_specific_query    = agg.has_specific,
--     has_general_query     = agg.has_general,
--     has_yes_no_query      = agg.has_yes_no,
--     has_unanswerable      = agg.has_unans,
--     has_context_dependent = agg.has_ctx
-- FROM (
--     SELECT dialog_id,
--            bool_or(query_type = 'QUERY_TYPE_SPECIFIC') AS has_specific,
--            bool_or(query_type = 'QUERY_TYPE_GENERAL')  AS has_general,
--            bool_or(query_type = 'QUERY_TYPE_YES_NO')   AS has_yes_no,
--            bool_or(is_unanswerable)                    AS has_unans,
--            bool_or(is_context_dependent)               AS has_ctx
--     FROM dialog_turns GROUP BY dialog_id
-- ) agg
-- WHERE agg.dialog_id = d.dialog_id;

-- 3. Build the stats matview.
-- REFRESH MATERIALIZED VIEW dataset_stats;
