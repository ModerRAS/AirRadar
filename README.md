# AirRadar — self-hosted anime airing schedule index

AirRadar answers one question for [MiruPlay](https://github.com/ModerRAS/MiruPlay):
**when does the current anime season air in Japan?** It collects the season list
from the official Bangumi API, searches the web through pluggable providers,
fetches and parses schedule pages, cross-checks independent sources and
publishes a small JSON schedule with a JST weekday + clock time.

- No third-party app backend, no headless browser, no database server.
- Rules-first extraction plus a tool-calling search agent (`AGENT_MODE`, default
  `true` whenever the LLM settings are present) with hard per-subject/run budgets;
  `AGENT_MODE=false` restores the fixed templates + one-shot batched LLM fallback.
- Memory-capped Docker Swarm service (128 MB deploy limit) with a tiny HTTP API
  and an embedded weekly timetable web page (Bangumi covers + Chinese titles).
- MIT licensed; the repository contains **no secrets**.

## How it works

```
Bangumi API ──▶ subject list (season, id/name/name_cn/air_date/images)
      ├─▶ search providers (Brave / Tavily / DeepSeek, ordered fallback)
      ├─▶ snippets + candidate URLs
      ├─▶ HTTP fetch (rate limited, 4 concurrent, 15 s timeout, 200 KB cap, disk cache)
      ├─▶ HTML -> plain text
      ├─▶ rule extraction (JP/ZH/EN patterns) ──▶ agent tools (default) or batched LLM fallback
      ├─▶ cross-source verification (independence = domain) ──▶ confidence + review queue
      └─▶ /data/state.json, /data/schedule/<season>.json, /data/review.{json,md}
```

The service is a **resident web service** (Swarm service with
restart_policy: any + healthcheck). The collector is **not a separate daemon**:
the same process runs a tokio interval timer (`REFRESH_HOURS`, jitter ±10%),
exposes `POST /admin/refresh`, and supports a one-shot `--once` CLI mode for
manual jobs and debugging.

## Web timetable & HTTP API

The binary serves a web timetable at `/` (for example
`http://localhost:8080/`). Pick a season to see every published row laid out
Monday to Sunday in JST, with its Bangumi cover, Chinese title (original title
underneath), airtime and confidence badges. The page supports search, an
airtime-status filter, a mobile day switcher and `?season=2026-fall` links.
It is plain HTML/CSS/JS compiled into the Rust binary with `include_str!` — no
Node build step and no extra static volume. Covers are loaded directly from
Bangumi; a broken or missing image falls back to a generated monogram tile.

| Method | Path | Description |
| --- | --- | --- |
| GET | `/` | Weekly timetable web page (Chinese UI, JST) |
| GET | `/health` | Liveness + version + uptime (no auth) |
| GET | `/api/schedule/latest` | Most recently published schedule |
| GET | `/api/schedule?season=2026-fall` | Schedule for a specific season |
| GET | `/api/seasons` | Published seasons for the picker, newest first |
| GET | `/api/status` | Last run, next run, provider/cache stats, data version |
| POST | `/admin/refresh[?season=2026-fall]` | Trigger a background collection (202) |

`POST /admin/refresh` requires `Authorization: Bearer $ADMIN_TOKEN`; it returns
401 when the token is missing/invalid, 400 for an invalid season, 409 while
another run is active and 202 when accepted. See [docs/api.md](docs/api.md) for
the full payload schema and examples.

Minimal client use:

```bash
curl -fsS https://schedule.example.com/api/schedule/latest
```

## Quick start (local)

```bash
# Rust 1.85+ (developed with 1.99); no database or browser required.
cargo test
cargo run -- --once --max-subjects 3      # one collection, pretty JSON summary
cargo run                                 # web service on :8080, timetable at /
curl -fsS http://127.0.0.1:8080/health
```

Configuration is environment based; copy `.env.example` for a full reference.
Data is written to `DATA_DIR` (default `./data`, gitignored).

## Configuration

Every secret supports the docker-secret pattern: set `NAME_FILE=/path/to/file`
instead of `NAME` (whitespace-only files are treated as unset).

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `8080` | HTTP listen port |
| `DATA_DIR` | `./data` | State, schedule, review, history, LLM cache |
| `CACHE_DIR` | `$DATA_DIR/cache` | Fetched page cache |
| `LOG_LEVEL` | `info` | `error`, `warn`, `info`, `debug` (stdout only) |
| `ADMIN_TOKEN` / `ADMIN_TOKEN_FILE` | unset | Bearer token for `/admin/refresh`; unset disables the endpoint |
| `BANGUMI_UA` | `AirRadar/0.2.0 (+repo URL)` | User-Agent for api.bgm.tv (required by Bangumi) |
| `FETCH_UA` | `BANGUMI_UA` | User-Agent for fetched pages |
| `SEASON_OVERRIDE` | current JST season | Force a season, e.g. `2026-fall` |
| `SEASON_PADDING_DAYS` | `10` | Broadcast window starts this many days before the calendar season start (fall starts Sep 21) |
| `REFRESH_HOURS` | `6` | Collection interval (fractional allowed) |
| `MAX_SUBJECTS_PER_RUN` | `120` | Processing window per run; a typical season is covered in one run (still rotates by last-checked) |
| `INCLUDE_PLATFORMS` | `TV,WEB` | Bangumi platforms to include (`ALL` = no filter) |
| `SEARCH_PROVIDER_ORDER` | `brave,tavily,deepseek` | Search backends in fallback order; only providers with a key are enabled |
| `SEARCH_QUERIES_PER_SUBJECT` | `3` | Search queries issued per subject (third uses `site:` official/Chinese site) |
| `MAX_SEARCH_CALLS` | `10` | Fixed-pipeline search-query budget per run (ignored when `AGENT_MODE=true`); already precise subjects skip searching |
| `SEARCH_FALLBACK_ON_EMPTY` | `false` | Also try the next provider when a provider returns zero results |
| `SEARCH_TIMEOUT_SECS` | `20` | Per search request timeout |
| `BRAVE_API_KEY` / `_FILE` | unset | Brave Search API key |
| `TAVILY_API_KEY` / `_FILE` | unset | Tavily Search API key |
| `DEEPSEEK_API_KEY` / `_FILE` | unset | DeepSeek **search** key (independent from the OpenCode Go LLM key) |
| `DEEPSEEK_SEARCH_URL` | `https://api.deepseek.com/v1/tools/search` | Official DeepSeek server-side Search API (`/chat/completions` keeps the legacy prompt search) |
| `DEEPSEEK_SEARCH_COUNT` | `12` | Results per DeepSeek search query (1-50) |
| `DEEPSEEK_SEARCH_MODEL` | `deepseek-chat` | Only for legacy `/chat/completions` prompt search |
| `LLM_BASE_URL` | unset | OpenAI-compatible LLM base URL (agent tools, or extraction fallback when `AGENT_MODE=false`) |
| `LLM_API_KEY` / `_FILE` | unset | LLM key for the agent/fallback (OpenCode Go subscription key; independent from search keys) |
| `LLM_MODEL` | unset | LLM model for the agent/fallback (all three of LLM_BASE_URL/LLM_API_KEY/LLM_MODEL must be set) |
| `LLM_SESSION_ID` | empty | OpenCode Go session id; when empty a stable id is generated and persisted in `DATA_DIR/llm-session-id` |
| `LLM_BATCH_SIZE` | `8` | Subjects per LLM request |
| `MAX_LLM_CALLS` | `40` | Batched LLM-fallback request budget per run (non-agent mode) |
| `LLM_MAX_INPUT_CHARS` | `1200` | Text sent per subject to the LLM |
| `AGENT_MODE` | `true` | Let the LLM drive `search`/`fetch`/`submit` tools for unresolved subjects; requires all three `LLM_*` settings, otherwise the fixed pipeline runs. Set `false` for the fixed templates + one-shot batched LLM fallback |
| `AGENT_MAX_SEARCHES_PER_SUBJECT` | `4` | Hard search-tool limit for one subject's agent session |
| `AGENT_MAX_SEARCHES_PER_RUN` | `40` | Hard search-tool limit shared by all agent sessions in one run |
| `AGENT_MAX_FETCHES_PER_SUBJECT` | `3` | Hard fetch-tool limit for one subject's agent session (re-fetching an already fetched URL is free) |
| `AGENT_MAX_FETCHES_PER_RUN` | `30` | Hard fetch-tool limit shared by one run |
| `AGENT_MAX_LLM_CALLS_PER_SUBJECT` | `8` | Hard model-turn limit for one subject's agent loop |
| `AGENT_MAX_LLM_CALLS_PER_RUN` | `60` | Hard model-turn limit shared by one run |
| `AGENT_TIMEOUT_SECS` | `120` | Wall-clock deadline for one subject's agent session |
| `AGENT_MEMORY` | `true` | Remember rejected submits, failed searches/fetches and unresolved conclusions per subject across runs |
| `AGENT_MEMORY_ITEMS` | `4` | Most recent remembered issues injected into one subject's prompt (clamped 1-8) |
| `FETCH_TIMEOUT_SECS` | `15` | Page fetch timeout |
| `FETCH_CONCURRENCY` | `4` | Max concurrent page fetches (clamped 1-8) |
| `FETCH_MIN_INTERVAL_MS` | `300` | Global minimum interval between page fetches |
| `FETCH_MAX_BYTES` | `204800` | Downloaded bytes per page |
| `FETCH_PAGES_PER_SUBJECT` | `3` | Candidate pages fetched per subject |
| `ENABLE_OFFICIAL_SITE` | `true` | Also fetch the official website from the Bangumi infobox |
| `CACHE_MAX_BYTES` | `268435456` | Page cache budget (256 MB, LRU eviction) |
| `CACHE_TTL_HOURS` | `72` | Cache entry freshness (`0` = never expire) |
| `HISTORY_KEEP` | `10` | Published history versions kept on disk |
| `STATE_RETENTION_SEASONS` | `4` | Seasons retained in `state.json` |
| `PUBLISH_MEDIUM` | `true` | `false` publishes only high-confidence rows and sends medium to review |
| `PUBLISH_WEEKDAY_ONLY` | `true` | Publish weekday-only rows (`time: null`, `timeKnown: false`, confidence `unknown`) for subjects without a verified time |
| `MAX_CANDIDATES_PER_SUBJECT` | `40` | Cap on stored candidate observations |

### Credentials: search vs LLM (independent)

AirRadar uses two independent credential sets and never mixes them:

| Purpose | Variables |
| --- | --- |
| Web search / discovery (snippets, URLs, pages) | `SEARCH_PROVIDER_ORDER`, `DEEPSEEK_API_KEY` (+ `DEEPSEEK_SEARCH_URL`, `DEEPSEEK_SEARCH_COUNT`), `BRAVE_API_KEY`, `TAVILY_API_KEY` |
| LLM extraction fallback (rules failed) | `LLM_BASE_URL`, `LLM_API_KEY`, `LLM_MODEL`, `LLM_SESSION_ID` |

Example setup with DeepSeek search + OpenCode Go LLM:

```bash
# search: its own DeepSeek key; official server-side Search API
SEARCH_PROVIDER_ORDER=deepseek
DEEPSEEK_API_KEY=<DeepSeek API key>
DEEPSEEK_SEARCH_URL=https://api.deepseek.com/v1/tools/search
DEEPSEEK_SEARCH_COUNT=12

# LLM fallback: OpenCode Go subscription (never the DeepSeek search key)
LLM_BASE_URL=https://opencode.ai/inference/go/v1
LLM_API_KEY=<OpenCode Go subscription key>
LLM_MODEL=<OpenCode Go model id>
LLM_SESSION_ID=                     # optional; auto-generated when empty
```

The search router only reads the search keys; the LLM client only reads
`LLM_*`. Setting one group never enables the other.

### DeepSeek official Search API

DeepSeek search uses the official server-side API by default:

- `POST https://api.deepseek.com/v1/tools/search` with `{query, count, need_content, ori_question}`;
  results provide real `title`/`url` plus `summary`/`content`, which are used as evidence.
- Page content is always fetched by the built-in HTTP fetcher, which extracts the main
  article text (readability-style block scoring) before rule/LLM extraction;
  `DEEPSEEK_API_KEY` is used only for search.
- `DEEPSEEK_API_KEY` is never used as an LLM key.
- A URL containing `/chat/completions` keeps the legacy prompt-based search for
  backwards compatibility; the default is the official tools API.

### OpenCode Go (LLM for agent mode or extraction fallback)

- Base URL: `https://opencode.ai/inference/go/v1` (OpenAI-compatible
  `/chat/completions`; the Anthropic-style base is not used by AirRadar).
- Auth: `Authorization: Bearer $LLM_API_KEY`.
- Session header: the OpenCode Go gateway **requires**
  `x-opencode-session: <sessionId>` on every request and answers HTTP 400
  without it. AirRadar adds the header automatically when the endpoint host
  contains `opencode.ai` (other OpenAI-compatible endpoints do not get it).
- Session id resolution: explicit `LLM_SESSION_ID` → persisted
  `DATA_DIR/llm-session-id` → generated once and written atomically. The id is
  stable across restarts and redeploys because `/data` is a Docker volume.
  It is a routing id, not a secret, and is never printed with a key.
- Enable the agent (or fallback) with all three of
  `LLM_BASE_URL`/`LLM_API_KEY`/`LLM_MODEL`. Agent budgets bound cost by default;
  when `AGENT_MODE=false`, `MAX_LLM_CALLS` and `LLM_BATCH_SIZE` bound the
  one-shot batched fallback.

### Agent mode (`AGENT_MODE=true`, default)

In agent mode the LLM is no longer a one-shot JSON extractor. Subjects already
precisely confirmed in saved state are still skipped; every other selected
subject gets a bounded tool-calling session against the same LLM endpoint
instead of the fixed query templates. Agent mode is on by default; set
`AGENT_MODE=false` to use the fixed templates plus the one-shot batched LLM
fallback. Agent mode alone is not enough: all three of
`LLM_BASE_URL`/`LLM_API_KEY`/`LLM_MODEL` must be configured, otherwise AirRadar
keeps the fixed rule-first pipeline. The agent tools are:

| Tool | Result / validation |
| --- | --- |
| `search(query)` | Calls the configured search router and returns title, URL, snippet and provider (max 10 results, snippets capped at 400 chars). Every response carries `budget.subject` and `budget.run` as `{limit,used,remaining,exhausted}`. |
| `fetch(url)` | Fetches one http(s) URL (blocked hosts rejected), returns normalized page text (up to 9000 chars shown, `truncated` flagged), status and `budget`. Re-fetching a URL already fetched in the same subject session returns the cached result without consuming budget. |
| `submit(args)` | The only exit. Accepts either a complete `weekday` (1-7, JST) + `time` (HH:MM JST) with source quotes, or an explicit unresolved conclusion (`weekday=null, time=null, sources=[]`). |

**Hard budgets and visible usage.** Search and fetch both have a per-subject
cap and a shared per-run cap. A valid call consumes one unit even if the
provider fails or returns nothing. A rejected call (invalid arguments, blocked
host, or an already exhausted budget) consumes nothing. When a cap is reached
the tool does not silently return an empty list: it returns `ok:false` with an
actionable message, for example:

```json
{
  "ok": false,
  "error": "search_limit_exhausted",
  "message": "Search limit reached for this subject: 4 of 4 searches already used and 0 remain. Do not call search again for this subject. ... call submit ...",
  "results": [],
  "budget": {
    "subject": {"limit": 4, "used": 4, "remaining": 0, "exhausted": true},
    "run": {"limit": 40, "used": 4, "remaining": 36, "exhausted": false}
  }
}
```

The same accounting is attached to every successful and failed search/fetch
response, so the model always sees the remaining quota before choosing its next
step. Other search errors are `search_failed` (all providers failed) and
`search_unavailable` (no provider configured); a failed fetch returns
`fetch_failed`. The run-wide error `search_limit_exhausted` says the limit is
shared by the entire run and tells the model to finish with the evidence it
already has.

**Verbatim evidence only.** `submit` only records a slot candidate when every
`sources[i].url` was actually returned by `search` or `fetch` in that same
session, and every `sources[i].quote` (8-300 chars, whitespace normalized)
occurs verbatim inside that URL's returned snippet or fetched page text. A
paraphrased quote, invented URL or misremembered time is rejected with
`quote_not_found` / `url_not_in_evidence` and a retry prompt. Accepted sources
keep their real domain/provider attribution, so one domain still counts once;
the existing cross-source verifier decides confidence, conflicts and
publication exactly as in the rules path. Late-night source notation such as
Saturday 25:15 is normalized by the server to Sunday 01:15 (day shift +1).
Deterministic extractors still run on the returned snippets/pages as a safety
net, and an agent timeout/error never deletes previously published state.

**Cross-run memory.** With `AGENT_MEMORY=true` (default) the agent keeps a
small per-subject history in a SQLite database, `DATA_DIR/agent-memory.db`
(bundled SQLite, WAL mode): rejected submit errors, failed search queries,
failed fetches (with the failing URL/domain), no-tool-call turns, request
failures, timeouts, and explicit unresolved conclusions. On the next run the
most recent `AGENT_MEMORY_ITEMS` (default 4) issues are injected into that
subject's prompt, marked as untrusted notes, so the model avoids repeating the
same dead URL, bad query or quote mistake. Identical issues are upserted and
only bump an attempt counter; entries are trimmed to the newest per subject and
expire after 120 days. A corrupt database is moved aside
(`agent-memory.corrupt-<timestamp>.db`) and recreated; persistence failures
never fail a run. An `agent-memory.json` left by an earlier build is imported
once and renamed to `agent-memory.json.migrated`. Set `AGENT_MEMORY=false` to
start every subject without history.

## Season naming

Seasons follow the Japanese calendar quarters in **JST (UTC+9, no DST)**:

| Label | Months |
| --- | --- |
| `YYYY-winter` | January - March |
| `YYYY-spring` | April - June |
| `YYYY-summer` | July - September |
| `YYYY-fall` | October - December (alias `autumn` accepted when parsing) |

The current season is derived from the current date in JST, e.g. 2026-11-18 is
`2026-fall`.

**Broadcast window.** Anime premieres often start a few days before the
calendar quarter (fall shows start in late September). AirRadar queries
`[season.start() - SEASON_PADDING_DAYS, season.end_exclusive())`, so with the
default 10 days the 2026-fall window starts on **2026-09-21** (2026-09-20 is
excluded). The published `seasonStart` field reports this broadcast-window
start, not the calendar quarter start. The same padding applies symmetrically
to winter/spring/summer windows and to the /calendar fallback filter.


## Published data

`/data/schedule/<season>.json` (and `latest.json`, plus `/data/history/`) is
served verbatim by the API. Field names are camelCase:

```json
{
  "schemaVersion": 1,
  "generatedAt": "2026-11-18T05:30:00Z",
  "season": "2026-fall",
  "seasonStart": "2026-09-21",
  "seasonEnd": "2026-12-31",
  "timezone": "Asia/Tokyo",
  "itemCount": 1,
  "items": [
    {
      "subjectId": 393010,
      "name": "探偵はもう、死んでいる。 Season 2",
      "nameCn": "侦探已经死了。 第二季",
      "airDate": "2026-10-07",
      "weekday": 3,
      "time": "23:00",
      "timeKnown": true,
      "timezone": "Asia/Tokyo",
      "confidence": "high",
      "disputed": false,
      "sources": [
        { "url": "https://example.com/schedule", "domain": "example.com", "provider": "brave" }
      ],
      "updatedAt": "2026-11-18T04:00:00Z"
    }
  ]
}
```

`weekday` is the **actual JST calendar day** (`1` = Monday ... `7` = Sunday) and
`time` is `HH:MM` JST when known. Late-night Japanese notation is normalised to
the real clock time: `土曜 25:15` and `土曜 深夜1:15` both become **Sunday 01:15**.
Clients convert JST to the user's local time zone.

Weekday-only rows (Bangumi has a weekday but no verified clock time) are
published with `"time": null`, `"timeKnown": false` and
`"confidence": "unknown"` when `PUBLISH_WEEKDAY_ONLY=true` (default). The
`timeKnown` field defaults to `true` when missing, so older payloads stay
compatible; clients should render such rows as "time unknown" under the
weekday.

Rows published under the disputed policy have `"disputed": true` and
`"confidence": "low"`: the winning slot is backed by at least two independent
domains and the dissent is strictly smaller. Ties and single-source conflicts
stay in the review queue.

## Data quality & confidence

1. **Discovery**: Bangumi `POST /v0/search/subjects` (empty keyword + `air_date`
   range + `type=2`), falling back to `GET /calendar`. Only
   `id/name/name_cn/air_date/images/platform/infobox` are used.
2. **Evidence**: DeepSeek official search results (real URLs + summary/content),
   search result titles + snippets (extracted independently of page fetches, so
   a failed fetch can still yield a time), locally fetched pages, and the subject's
   official website. Transient HTTP failures get one retry; failure categories and
   sampled domains are reported in `/api/status.lastRun.fetch`. The optional LLM
   fallback only runs for subjects that the rules could not resolve.
3. **Independence = source domain**. A snippet and a page from the same domain
   count once; `llm` counts as one source.
4. **Confidence**: two or more independent domains agreeing -> `high`; exactly
   one -> `medium`; a winning slot backed by >= 2 independent domains where the
   dissent is strictly smaller -> published as `low` with `disputed: true`
   (ties and single-source conflicts stay in review). Subjects with no verified
   time are published as weekday-only rows with confidence `unknown` when
   `PUBLISH_WEEKDAY_ONLY=true` (default), so the whole season is listed; set it
   to `false` to keep them in the review queue instead. Remaining conflicts and
   unresolved rows are written to `/data/review.json` + `/data/review.md`
   (human readable). Set `PUBLISH_MEDIUM=false` to hold medium-confidence rows
   for review too.
5. **Coverage**: the Bangumi search is paginated until the full broadcast
   window is collected (the API returns ~20 items per page; earlier versions
   stopped after 4 pages, capping runs at ~80 subjects). The default
   `MAX_SUBJECTS_PER_RUN=120` then selects the whole season in one run
   (min(platform-eligible season size, 120)); if a season is larger, the
   remaining subjects rotate in on later runs (least-recently-checked first).
   A subject with no new evidence keeps its previous resolution (`carriedOver`
   in `state.json`).
6. **Bounded state**: only the current and previous `STATE_RETENTION_SEASONS`
   seasons are kept in `state.json`; history is pruned to `HISTORY_KEEP`.

## Resource budget

| Resource | Target | How |
| --- | --- | --- |
| Runtime memory | 128 MiB Swarm limit (`docker-stack.yml`) | small Rust binary, 2 tokio workers, bounded concurrency (4 fetches), streams released after each run |
| Idle RSS | far below the limit | no browser/database; idle working set was ~10-20 MB in local verification |
| Disk | < 1 GB | cache 256 MB LRU, history <= 10 versions, state <= 4 seasons, logs on stdout (Docker json-file 10 MB x 3), image ~90 MB |
| Network | polite | 300 ms minimum interval, 15 s timeout, 200 KB/page, per-domain failure backoff, HTTP 429 pause, one retry for transient errors |

The larger default processing window does not raise memory: page fetch
concurrency stays capped by `FETCH_CONCURRENCY` (4) and the page cache is
bounded by `CACHE_MAX_BYTES` (256 MB), so a full-season run still fits the
128 MB Swarm limit.

## Deployment (Docker Swarm + Traefik + GitHub Actions)

The repository ships:

- `Dockerfile` — multi-stage, Debian bookworm slim, non-root uid 10001,
  `HEALTHCHECK` via `airradar --healthcheck`, `EXPOSE 8080`.
- `docker-stack.yml` — 1 replica, `restart_policy: any`, rolling update
  (`start-first`, rollback), healthcheck, 128 MB limit / 32 MB reservation,
  external `traefik-public` network, Traefik router labels, external docker
  secrets, named volume `/data`, json-file log rotation.
- `.github/workflows/docker.yml` — tests + build & push to
  `ghcr.io/moderras/airradar` (`latest` + `sha-<commit>`).
- `.github/workflows/deploy.yml` — build -> push GHCR -> SSH to the VPS ->
  create/rotate docker secrets -> `docker stack deploy --with-registry-auth`.
  It also runs every 10 minutes (and on push/manual dispatch) to re-apply
  `production` environment variables and detect changed secrets via
  `/opt/airradar/.secret-fingerprints` (automatic rotation on mismatch).
  It also passes `LLM_SESSION_ID`, `LLM_BATCH_SIZE`, `PUBLISH_WEEKDAY_ONLY` and the
  DeepSeek search settings (`DEEPSEEK_SEARCH_URL`, `DEEPSEEK_SEARCH_COUNT`) when
  configured (search and LLM credentials stay independent).

Full step-by-step instructions: [docs/deploy.md](docs/deploy.md).

### GitHub environment `production` - secrets

| Secret | Required | Purpose |
| --- | --- | --- |
| `SSH_HOST` | yes | VPS host/IP of the Swarm manager |
| `SSH_USER` | yes | SSH user with docker access (usually `root` or a docker-group user) |
| `SSH_KEY` | yes | Private SSH key (OpenSSH format) for that user |
| `SSH_PORT` | no | SSH port. **Must be set if your SSH port is not 22** (default 22) |
| `GHCR_USER` | no | GHCR username for the remote `docker login` (default: repository owner) |
| `GHCR_TOKEN` | private image: yes | PAT with `read:packages`; only needed if the GHCR package is private |
| `TRAEFIK_HOST` | yes | Public hostname, e.g. `schedule.example.com` (used in the Traefik `Host()` rule) |
| `TRAEFIK_ENTRYPOINTS` | no | Traefik entrypoint (default `websecure`) |
| `TRAEFIK_CERTRESOLVER` | no | Traefik cert resolver (default `letsencrypt`) |
| `TRAEFIK_NETWORK` | no | External Traefik network (default `traefik-public`) |
| `ADMIN_TOKEN` | yes | Bearer token for `/admin/refresh` (long random string) |
| `BRAVE_API_KEY` | recommended | Brave Search key (at least one search provider is strongly recommended) |
| `TAVILY_API_KEY` | optional | Tavily Search key |
| `DEEPSEEK_API_KEY` | optional | DeepSeek **search** key (independent from the OpenCode Go LLM key) |
| `LLM_API_KEY` | optional | OpenCode Go / OpenAI-compatible extraction key (independent from search keys) |

### GitHub environment `production` - variables (optional)

| Variable | Default | Purpose |
| --- | --- | --- |
| `STACK_NAME` | `airradar` | Docker stack name |
| `DEPLOY_PATH` | `/opt/airradar` | Remote directory for `docker-stack.yml` + deploy script |
| `TRAEFIK_HOST` / `TRAEFIK_ENTRYPOINTS` / `TRAEFIK_CERTRESOLVER` / `TRAEFIK_NETWORK` | - | May be variables instead of secrets |
| `BANGUMI_UA` | AirRadar default UA | Bangumi User-Agent |
| `REFRESH_HOURS` | `6` | Collection interval |
| `MAX_SUBJECTS_PER_RUN` | `120` | Processing window (full season in one run) |
| `MAX_SEARCH_CALLS` / `MAX_LLM_CALLS` | `10` / `40` | Per-run API budgets |
| `SEASON_PADDING_DAYS` | `10` | Broadcast window padding before the calendar season |
| `PUBLISH_WEEKDAY_ONLY` | `true` | Publish weekday-only (time unknown) rows |
| `LLM_BATCH_SIZE` | `8` | Subjects per LLM request |
| `SEARCH_PROVIDER_ORDER` | `brave,tavily,deepseek` | Search fallback order (for DeepSeek-only search use `deepseek`) |
| `SEARCH_QUERIES_PER_SUBJECT` | `3` | Queries per subject; third uses `site:` official/Chinese site |
| `DEEPSEEK_SEARCH_URL` / `DEEPSEEK_SEARCH_COUNT` | official tools defaults / `12` | DeepSeek server-side search endpoint and result count |
| `DEEPSEEK_SEARCH_MODEL` | `deepseek-chat` | Only for legacy `/chat/completions` search |
| `INCLUDE_PLATFORMS` | `TV,WEB` | Bangumi platform filter |
| `SEASON_OVERRIDE` | empty | Force a season |
| `LLM_BASE_URL` / `LLM_MODEL` | empty | LLM fallback endpoint/model, e.g. OpenCode Go base (key stays a secret) |
| `LLM_SESSION_ID` | empty | Optional OpenCode Go session id; auto-generated and persisted when empty |
| `LOG_LEVEL` | `info` | Log verbosity |
| `CACHE_MAX_BYTES` / `HISTORY_KEEP` | `268435456` / `10` | Disk caps |

`docker-stack.yml` interpolates ${TRAEFIK_HOST}, ${TRAEFIK_ENTRYPOINTS},
${TRAEFIK_CERTRESOLVER} and ${TRAEFIK_NETWORK} at deploy time and
references five **external docker secrets**: `airradar_admin_token`,
`airradar_brave_api_key`, `airradar_tavily_api_key`,
`airradar_deepseek_api_key`, `airradar_llm_api_key`. `deploy-vps.sh` creates
missing secrets idempotently (optional keys get a whitespace placeholder that
AirRadar treats as unset).

## Rollback

- **GitHub Actions**: run the `deploy` workflow with
  `workflow_dispatch` -> `image_tag = sha-<previous commit>` (images are tagged
  `sha-<7 chars>` on every build; `latest` is a moving tag). The workflow skips
  the build and deploys the existing image.
- **Manual**: `SCHEDULE_IMAGE=ghcr.io/moderras/airradar:sha-<abc1234> bash
  scripts/deploy-vps.sh` on the VPS, or `docker service update --image ...`.
- Docker Swarm also keeps the previous task when a rolling update fails
  (`failure_action: rollback`), but the image tag points at `latest`, so prefer
  the explicit `image_tag` rollback.

## Development

```bash
cargo fmt --check          # formatting (optional locally)
cargo test                 # unit + HTTP integration tests (no network)
cargo build --release
cargo run -- --once --max-subjects 3   # real network: Bangumi + web pages
cargo run -- --probe-url https://example.com/page   # fetch one page, print slots
cargo run -- --healthcheck             # same probe Docker uses
```

Tests live next to the modules (extraction, verification, storage, cache,
config, season, provider parsers, scheduler) and in `tests/api.rs` (axum handlers
via `tower::oneshot`). Search/LLM/HTTP are covered by parser tests and fixtures;
no API keys or network access are needed for the test suite.

## License

MIT - see [LICENSE](LICENSE).
