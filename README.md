# MISeD Backend

TypeScript + Fastify + PostgreSQL backend for the [MISeD](https://github.com/google-research-datasets/MISeD) meeting question-answering dataset.

It ingests the JSONL dataset (deduplicating repeated meetings), exposes read APIs over meetings / dialogs / stats, and provides a **cached, map-reduce OpenAI summarization** API.

---

## Run it in 5 commands

**Prerequisites:** Node.js 20+ and Docker Desktop (running). That's all — Postgres runs in a container, so nothing to install locally.

```bash
git clone <your-repo-url> && cd mised-backend
npm install
cp .env.example .env      # optional: paste an OpenAI key for the /summary endpoints
npm run db:up             # starts Postgres 16 in Docker (creates the 'mised' db)
npm run setup             # creates the schema + ingests the full dataset (~10s)
npm start                 # -> http://localhost:3000
```

`.env.example` already points at the Docker database, so no edits are needed to run the read APIs. The OpenAI key is **only** required for the two `/summary` endpoints.

### Verify

```bash
curl http://localhost:3000/health
curl 'http://localhost:3000/api/v1/stats'
curl 'http://localhost:3000/api/v1/meetings?limit=3'
```

You should see 157 meetings / 303 dialogs in `/stats`.

---

## Test with Postman

1. Import `postman_collection.json`.
2. Ensure the server is running (`npm start`); the collection's `baseUrl` defaults to `http://localhost:3000`.
3. Run **List Meetings** and **List Dialogs** first — their test scripts auto-capture `{{meetingId}}` / `{{dialogId}}`, so every detail and summary request works with no copy-pasting IDs.
4. **Summarize Meeting** auto-captures `{{jobId}}` when a large meeting returns `202`; then run **Poll Summary Job**.

---

## API

All endpoints are under the `/api/v1` prefix (health check is at the root `/health`).

| Method | Path | Description |
|---|---|---|
| GET | `/meetings` | list meetings (`limit`, `offset`, `sort`, `order`) |
| GET | `/meeting/:id` | meeting + paginated segments (`segLimit`, `segOffset`, `includeSegments`) |
| GET | `/meeting/:id/speakers` | speaker roster + utterance counts |
| GET | `/dialogs` | list / filter dialogs (`meetingId`, `queryType`, `unanswerable`, `limit`, `offset`) |
| GET | `/dialog/:id` | dialog + turns (`resolveAttribution=true` expands supporting segments) |
| GET | `/stats` | dataset-wide aggregates (served from a materialized view) |
| POST | `/meeting/:id/summary` | summarize a meeting (cached; returns `202` + job for large meetings) |
| POST | `/dialog/:id/summary` | summarize a dialog (cached, synchronous) |
| GET | `/summaries/:jobId` | poll an async meeting-summary job |

Summary request body (all optional): `{ "model": "...", "promptVersion": "...", "force": false }`.

Full request/response details: [docs/api_contract.md](docs/api_contract.md).

---

## How it works

- **Ingestion** streams `train.jsonl` line by line, deduplicates meetings (the same transcript is repeated across many dialogs), batch-inserts segments/turns, then refreshes the `dataset_stats` materialized view.
- **Schema** ([schema.sql](schema.sql)) is the single source of truth — normalized tables with composite keys, cached counts, boolean rollup flags on dialogs, and partial indexes. Applied verbatim by the migrate script (no ORM).
- **Summarization** is cached by `(target, model, promptVersion)`. Small inputs summarize synchronously; meetings over `SUMMARY_TOKEN_BUDGET` tokens run an async map-reduce job (chunk → summarize chunks in parallel → reduce).

Design docs: [docs/dataset_format.md](docs/dataset_format.md) · [docs/api_contract.md](docs/api_contract.md).

---

## npm scripts

| Script | What it does |
|---|---|
| `npm run db:up` / `db:down` | start / stop the Docker Postgres |
| `npm run setup` | `migrate:fresh` + `seed` (full reset + load) — the one you usually want |
| `npm run migrate:fresh` | drop everything, then apply `schema.sql` |
| `npm run seed` | ingest the full dataset from the source URL |
| `npm run ingest -- <path-or-url>` | ingest from a specific file or URL |
| `npm start` / `npm run dev` | run the server (dev = watch mode) |
| `npm run typecheck` | `tsc --noEmit` |

---

## Using a local Postgres instead of Docker

Skip `npm run db:up`, then:

```bash
createdb mised
# in .env, switch DATABASE_URL to your local instance, e.g.:
#   DATABASE_URL=postgres://localhost:5432/mised
npm run setup && npm start
```

---

## Troubleshooting

- **Can't connect to Postgres** — with Docker, check `docker ps` shows `mised-postgres` as healthy and rerun `npm run db:up`. Only one Postgres can own port 5432 at a time.
- **`relation ... does not exist`** — run `npm run setup` (or `npm run migrate:fresh`).
- **Empty `/stats`** — run `npm run seed`; it refreshes the `dataset_stats` materialized view at the end.
- **`OPENAI_API_KEY is not configured` (on /summary)** — add a valid key to `.env`. All read endpoints work without it.
- **Port 3000 in use** — change `PORT` in `.env`, or free it: `lsof -ti tcp:3000 | xargs kill`.
