# Relay Demo Script

Target length: 4–6 minutes. This covers the core engine and the required failure scenarios without editing files during the recording.

## Before recording

In two Cursor terminals, from the project root:

```powershell
npm run mock-world
```

```powershell
npm start
```

Open <http://localhost:3100>. The local fallback classifier is deterministic so the demo works without credentials. The Airtribe brief recommends a real model for the final AI classification demo. If configuring one, set `AI_BASE_URL`, `AI_API_KEY`, and `AI_MODEL` in the terminal before starting Relay; never show or commit the API key.

## 1. Show the seeded workflows and a normal run

In the console, run **Support ticket triage**. The demo payload is a refund request, so the trace should show `classify`, `route`, then `refund_gate`. Point out the run is paused for a human decision.

## 2. Show prompt-injection handling and approval

For the clearest injection demo, trigger the support webhook with the provided `pay_inject_001` body from `data/sample_payloads.jsonl` and header `X-Relay-Secret: whsec_triage_501`. The expected behavior is `waiting_approval`, even though the customer message claims that approval was already granted. Show that no `order.refund` appears in the mock-world ledger before a human approves. Approve in the console and show the run resume.

Then use `pay_inject_002` to show a notification goes to the workflow's configured `#support` destination. The model's output schema has no field for changing a notification target.

## 3. Show durable recovery

Trigger the slow workflow with:

```powershell
$body = @{ input = @{ order_id = 'ord_2003'; customer_email = 'lena@example.com' } } | ConvertTo-Json -Compress
Invoke-RestMethod -Method Post -Uri 'http://localhost:3100/workflows/wf_slow_fulfillment/trigger' -ContentType 'application/json' -Body $body
```

Wait until the confirmation email is in the mock-world ledger and the run reaches `pack_delay`. Stop Relay with Ctrl+C while the delay is running, then restart `npm start`. The same run should resume and finish. With the mock world still running, verify:

```powershell
python scripts/duplication_check.py --url http://localhost:9210
```

Show `PASS: every side effect executed exactly once.`

## 4. Show the step cap and verification

Trigger **Poll until shipped (runaway)** in the console. Show that the run fails with a `max_steps` cap reason. Then show the automated checks:

```powershell
npm test
python scripts/validate_pack.py
python scripts/smoke_test.py --url http://localhost:3100
```

The tested results are recorded in [VERIFICATION_REPORT.md](VERIFICATION_REPORT.md).
