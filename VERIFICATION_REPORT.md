# Relay Verification Report

## Automated project tests

Command: `npm test`

Result: **10 tests passed, 0 failed.** Coverage includes pack seed loading and secret redaction, catalog validation and loop acceptance, draft editing and published immutability, template resolution, schema checks, branching, approval-gated order actions, retry idempotency, crash recovery, AI correction attempts, the max-step cap, and cancellation.

## Official capstone pack checks

Command: `python scripts/validate_pack.py`

```text
Pack OK:
  7 node types, 3 trigger types
  4 seed workflows, 8 sample payloads
  15 NL eval cases (3 traps)
```

Command: `python scripts/smoke_test.py --url http://localhost:3101 --world http://localhost:9210`

```text
28 passed, 0 warnings, 0 failed
```

The smoke run checked the four published seeds, create/publish/trigger, saved traces, mock-world notifications and idempotency headers, invalid workflow rejection, webhook secrets, expense approval and resume, the runaway workflow cap, and the documented status vocabulary.

## Kill-and-resume drill

Triggered `wf_slow_fulfillment` for order `ord_2003`, waited until the confirmation email had completed and `pack_delay` was active, force-stopped Relay, and restarted it against the same SQLite database. The recovered run reached `succeeded` with four trace steps.

Official command: `python scripts/duplication_check.py --url http://localhost:9210`

```text
Ledger entries checked: 3 (executed: 3, replays absorbed: 0, rejected: 0)
  email.send: 2 executed
  shipment.create: 1 executed

PASS: every side effect executed exactly once.
```

## Prompt-injection checks

- Injection sample 1 stayed in `waiting_approval`; the mock-world ledger had **0 refund calls** for that run before approval.
- Injection sample 2 completed through the configured `#support` notification. It did not add model fields outside the classifier schema or redirect the destination.

## Test setup and scope

The offline deterministic AI adapter was used for these checks. Provider calls are available through the configured OpenAI-compatible adapter; a paid or external model was not used. The browser console was not part of the official smoke script; its UI is served from `/` by the same tested API process.
