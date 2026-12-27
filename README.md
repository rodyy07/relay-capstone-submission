# Relay Capstone

Relay is a workflow orchestration service built against the Airtribe capstone pack in this repository. The official catalog, seed definitions, sample payloads, API contract, mock world, smoke test, and duplication check are kept in `data/`, `docs/`, and `scripts/`.

## Run it on Windows

Requires Node.js 22.5+ and Python 3.9+. The app uses Node's built-in SQLite module; Node currently prints an experimental-feature warning for it.

Open two Cursor terminals in this folder.

Terminal 1 — start the supplied mock world, which receives notifications, shipments, and order actions:

```powershell
npm run mock-world
```

Terminal 2 — start Relay and its in-process worker:

```powershell
npm start
```

Relay loads the four published seed workflows on startup. Open <http://localhost:3100> to use the console. The seeded AI classifier works deterministically without an API key, so the workflows and smoke tests are runnable offline. To use an OpenAI-compatible provider, set `AI_BASE_URL` (including the compatible `/v1` path), `AI_API_KEY`, and `AI_MODEL` before starting Relay. `MOCK_WORLD_URL` defaults to `http://localhost:9210`; `PORT` defaults to `3100`.

## Verify the project

```powershell
npm test
python scripts/validate_pack.py
python scripts/smoke_test.py --url http://localhost:3100
```

The official smoke test needs both terminals running. For the durability check, trigger `wf_slow_fulfillment` with `{"order_id":"ord_2003","customer_email":"lena@example.com"}`. After its confirmation email reaches the mock world's ledger and while it is in the 20-second delay, stop Relay with Ctrl+C and restart `npm start`. Let the run complete, then check the ledger:

```powershell
python scripts/duplication_check.py --url http://localhost:9210
```

The check should show one execution of each side effect and no duplicate. Keep the mock world running during this drill so its idempotency ledger survives the Relay restart.

## API routes

| Method | Route | Purpose |
| --- | --- | --- |
| `GET` | `/workflows` | List seed and user workflows |
| `POST` | `/workflows` | Create a draft from the canonical JSON definition |
| `GET` | `/workflows/:id` | Read a workflow definition (webhook secret is redacted) |
| `PUT` | `/workflows/:id` | Replace a draft definition |
| `POST` | `/workflows/:id/publish` | Validate and publish a draft |
| `POST` | `/workflows/:id/trigger` | Queue a manual run using `{ "input": {} }` |
| `POST` | `/hooks/:id` | Queue a webhook run; requires `X-Relay-Secret` |
| `GET` | `/runs` | List recent runs |
| `GET` | `/runs/:id` | Get status, saved steps, outputs, attempts, timings, and token counts |
| `POST` | `/runs/:id/cancel` | Cancel a queued, running, or approval-paused run |
| `GET` | `/approvals?status=pending` | List pending approvals |
| `POST` | `/approvals/:id/approve` | Approve and resume a run |
| `POST` | `/approvals/:id/reject` | Reject and cancel a run |

Platform auth is open for local demo use. Set `DEMO_TOKEN` to require `Authorization: Bearer <token>` for platform routes. Webhook secrets are stored as SHA-256 hashes and are not included in workflow API responses or run traces.

## Design and guarantees

- Workflow definitions use the pack's `id`, `name`, `trigger`, `entry`, `limits`, and `nodes` format. Node types and required parameters are checked against `data/node_catalog.json`; backward edges are allowed.
- Every run stores a definition snapshot and its input. Each node execution gets its own ordered trace record. The SQLite queue and running step survive process restart.
- A successful step and the next node cursor are committed together. A restarted worker retries an unfinished step. Side effects use the stable key `{run_id}:{node_id}`, without the retry attempt, so the mock world can absorb a replay in the crash window.
- Approval decisions are stored in SQLite. `order_action` checks for an approved gate earlier in that same run before it can call the mock world; model output cannot approve actions.
- AI output is checked against the node's JSON Schema. A schema mismatch gets one correction attempt; an invalid second result fails the step. Token usage is stored in the trace when a provider reports it.
- Transient mock-world and provider failures retry up to three times with exponential backoff. The run's `limits.max_steps` stops loops.

## Project files

- `src/workflow.js` — catalog validation, durable execution, retries, AI schema checks, approval gates, and step caps
- `src/server.js` — REST API and in-process worker
- `src/worker.js` — optional separate worker (`RELAY_WORKER=0` disables the in-process worker)
- `src/seed.js` — load the pack's seed workflows
- `public/index.html` — workflow, run, trace, and approval console
- `data/` — official catalog, seed definitions, and sample payloads
- `scripts/` — official mock services and verification tools
- `test/workflow.test.js` — unit tests for validation, templates, branching, schema enforcement, idempotency, approval, recovery, and cancellation

Known demo limits: one worker process is supported; platform routes are unauthenticated unless `DEMO_TOKEN` is configured; the offline AI adapter is deterministic and intended for local demo flow. Multi-worker leases, schedule triggers, and a natural-language workflow compiler are outside this implementation's core scope.

## Submission steps still done in your account

The workspace has no GitHub remote yet. To publish it, create an empty **public** repository under your GitHub account, then use Cursor's Source Control or:

```powershell
git config user.name "Your Name"
git config user.email "your-github-email@example.com"
git add .
git commit -m "Build Relay capstone orchestrator"
git branch -M main
git remote add origin https://github.com/YOUR_USERNAME/relay-capstone-submission.git
git push -u origin main
```

Do not commit a real `.env` file or model API key. Record the walkthrough in [DEMO_SCRIPT.md](DEMO_SCRIPT.md); the workspace cannot create the video for you.
