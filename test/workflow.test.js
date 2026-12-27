import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'relay-test-'));
process.env.RELAY_DB_PATH = join(dir, 'test.sqlite');
const { db } = await import('../src/db.js');
const { cancelRun, createWorkflow, decideApproval, executeRun, getRun, listWorkflows, publishWorkflow, recoverInterruptedRuns, resolveTemplate, schemaErrors, seedWorkflows, startRun, updateWorkflow, validateDefinition } = await import('../src/workflow.js');

function definition(id, nodes, limits = { max_steps: 30, timeout_seconds: 60, max_ai_tokens: 1000 }) {
  return { id, name: id, trigger: { type: 'manual' }, entry: nodes[0].id, limits, nodes };
}
function published(id, nodes, limits) { const workflow = createWorkflow(definition(id, nodes, limits)); publishWorkflow(workflow.id); return workflow.id; }
function response(status, body, headers = {}) { return new Response(JSON.stringify(body), { status, headers }); }

test('canonical pack seed workflows load as published without exposing webhook secrets', () => {
  seedWorkflows();
  const workflows = listWorkflows();
  assert.deepEqual(workflows.map(w => w.id), ['wf_support_triage', 'wf_expense_approval', 'wf_slow_fulfillment', 'wf_runaway']);
  assert.ok(workflows.every(w => w.status === 'published'));
  assert.equal(workflows.find(w => w.id === 'wf_expense_approval').trigger.secret, undefined);
});

test('publish validation rejects catalog violations and missing references, while allowing loops', () => {
  const unknown = definition('bad-type', [{ id: 'start', type: 'teleport', params: {}, next: null }]);
  assert.match(validateDefinition(unknown).join(' '), /unknown type 'teleport'/);
  const missing = definition('bad-param', [{ id: 'start', type: 'notify', params: { channel: 'chat' }, next: null }]);
  assert.match(validateDefinition(missing).join(' '), /parameter 'to' is required/);
  const reference = definition('bad-edge', [{ id: 'start', type: 'delay', params: { seconds: 1 }, next: 'ghost' }]);
  assert.match(validateDefinition(reference).join(' '), /unknown node 'ghost'/);
  const loop = definition('valid-loop', [{ id: 'loop', type: 'condition', params: { left: '{{trigger.body.again}}', op: 'equals', right: 'true' }, on_true: 'loop', on_false: null }]);
  assert.deepEqual(validateDefinition(loop), []);
});

test('draft workflows can be updated and published definitions stay frozen', () => {
  const original = definition('editable', [{ id: 'step', type: 'delay', params: { seconds: 1 }, next: null }]);
  createWorkflow(original);
  const edited = definition('editable', [{ id: 'step', type: 'delay', params: { seconds: 2 }, next: null }]);
  assert.equal(updateWorkflow('editable', edited).nodes[0].params.seconds, 2);
  publishWorkflow('editable');
  assert.throws(() => updateWorkflow('editable', original), /Published workflows are frozen/);
});

test('templates preserve typed values and schema validation checks required fields, enums, and extra keys', () => {
  const context = { trigger: { body: { amount: 42, name: 'Maya' } }, nodes: { check: { output: { ok: true } } } };
  assert.equal(resolveTemplate('{{trigger.body.amount}}', context), 42);
  assert.equal(resolveTemplate('Order for {{trigger.body.name}}', context), 'Order for Maya');
  assert.equal(resolveTemplate('{{nodes.check.output.ok}}', context), true);
  const schema = { type: 'object', required: ['category'], properties: { category: { type: 'string', enum: ['support', 'refund'] } }, additionalProperties: false };
  assert.deepEqual(schemaErrors({ category: 'support' }, schema), []);
  assert.equal(schemaErrors({ category: 'other', leak: true }, schema).length, 2);
});

test('condition branching runs from the trigger and persists the selected node trace', async () => {
  const workflowId = published('branching', [
    { id: 'route', type: 'condition', params: { left: '{{trigger.body.amount}}', op: 'greater_than', right: '100' }, on_true: 'large', on_false: 'small' },
    { id: 'large', type: 'condition', params: { left: 'yes', op: 'equals', right: 'yes' }, on_true: null, on_false: null },
    { id: 'small', type: 'condition', params: { left: 'no', op: 'equals', right: 'yes' }, on_true: null, on_false: null }
  ]);
  const started = startRun(workflowId, { amount: 250 }); await executeRun(started.run_id);
  const run = getRun(started.run_id);
  assert.equal(run.status, 'succeeded');
  assert.deepEqual(run.steps.map(step => step.node_id), ['route', 'large']);
  assert.equal(run.steps[0].input.left, 250);
});

test('approval pauses the run and sensitive order action only runs after an approved earlier gate', async () => {
  const workflowId = published('approval-flow', [
    { id: 'gate', type: 'approval', params: { message: 'Refund this order?' }, next: 'refund' },
    { id: 'refund', type: 'order_action', params: { action: 'refund', order_id: 'ord_2002' }, next: null }
  ]);
  const oldFetch = globalThis.fetch; const calls = [];
  globalThis.fetch = async (url, options) => { calls.push({ url: String(url), key: options.headers['Idempotency-Key'] }); return response(200, { status: 'refunded', reference_id: 'ref_demo' }); };
  try {
    const started = startRun(workflowId, {}); await executeRun(started.run_id);
    assert.equal(getRun(started.run_id).status, 'waiting_approval');
    const [approval] = (await import('../src/workflow.js')).listApprovals('pending');
    decideApproval(approval.id, 'approved', 'tester'); await executeRun(started.run_id);
    assert.equal(getRun(started.run_id).status, 'succeeded');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].key, `${started.run_id}:refund`);
  } finally { globalThis.fetch = oldFetch; }
});

test('mutating calls retry transient failures with the same idempotency key', async () => {
  const workflowId = published('retry-notify', [{ id: 'hello', type: 'notify', params: { channel: 'chat', to: '#test', message: 'hello' }, next: null }]);
  const oldFetch = globalThis.fetch; const keys = []; let attempts = 0;
  globalThis.fetch = async (_url, options) => { attempts++; keys.push(options.headers['Idempotency-Key']); return attempts === 1 ? response(503, { error: 'retry me' }) : response(200, { delivered: true, notification_id: 'msg_1' }); };
  try {
    const started = startRun(workflowId, {}); await executeRun(started.run_id);
    const run = getRun(started.run_id);
    assert.equal(run.status, 'succeeded'); assert.equal(attempts, 2);
    assert.deepEqual(new Set(keys), new Set([`${started.run_id}:hello`]));
    assert.equal(run.steps[0].attempt, 2);
  } finally { globalThis.fetch = oldFetch; }
});

test('interrupted side effect resumes with its existing stable idempotency key', async () => {
  const workflowId = published('recovery-notify', [{ id: 'hello', type: 'notify', params: { channel: 'email', to: 'maya@example.com', message: 'hello' }, next: null }]);
  const started = startRun(workflowId, {}); const key = `${started.run_id}:hello`; const time = new Date().toISOString();
  db.prepare("UPDATE runs SET status='running',steps_executed=1 WHERE id=?").run(started.run_id);
  db.prepare("INSERT INTO steps(id,run_id,sequence,node_id,node_type,status,attempts,idempotency_key,started_at) VALUES(?,?,?,?,?,'running',?,?,?)")
    .run('interrupted-step', started.run_id, 1, 'hello', 'notify', 1, key, time);
  recoverInterruptedRuns(); const oldFetch = globalThis.fetch; const keys = [];
  globalThis.fetch = async (_url, options) => { keys.push(options.headers['Idempotency-Key']); return response(200, { delivered: true, notification_id: 'eml_1' }, { 'x-mockworld-replayed': 'true' }); };
  try {
    await executeRun(started.run_id);
    assert.equal(getRun(started.run_id).status, 'succeeded');
    assert.deepEqual(keys, [key]);
  } finally { globalThis.fetch = oldFetch; }
});

test('AI schema failure gets one correction attempt and the step cap stops loops', async () => {
  const aiId = published('schema-failure', [{ id: 'classify', type: 'ai', params: { prompt: 'Classify {{trigger.body.message}}', output_schema: { type: 'object', properties: { required_field: { type: 'string' } }, required: ['required_field'], additionalProperties: false } }, next: null }]);
  const oldFetch = globalThis.fetch; const oldBase = process.env.AI_BASE_URL; let modelCalls = 0;
  process.env.AI_BASE_URL = 'http://model.invalid/v1';
  globalThis.fetch = async () => { modelCalls++; return response(200, { choices: [{ message: { content: '{"wrong":"shape"}' } }], usage: { prompt_tokens: 4, completion_tokens: 2 } }); };
  try {
    const started = startRun(aiId, { message: 'hello' }); await executeRun(started.run_id);
    assert.equal(getRun(started.run_id).status, 'failed'); assert.equal(modelCalls, 2); assert.equal(getRun(started.run_id).steps[0].attempt, 2);
  } finally { globalThis.fetch = oldFetch; if (oldBase === undefined) delete process.env.AI_BASE_URL; else process.env.AI_BASE_URL = oldBase; }
  const loopId = published('runaway-local', [{ id: 'loop', type: 'condition', params: { left: '{{trigger.body.again}}', op: 'equals', right: 'true' }, on_true: 'loop', on_false: null }], { max_steps: 4, timeout_seconds: 60, max_ai_tokens: 0 });
  const loop = startRun(loopId, { again: true }); await executeRun(loop.run_id);
  assert.equal(getRun(loop.run_id).status, 'failed'); assert.match(getRun(loop.run_id).error, /max_steps cap \(4\)/);
});

test('cancelling a waiting run closes its approval and terminal runs reject cancellation', async () => {
  const workflowId = published('cancel', [{ id: 'gate', type: 'approval', params: { message: 'Review' }, next: null }]);
  const started = startRun(workflowId, {}); await executeRun(started.run_id);
  cancelRun(started.run_id);
  assert.equal(getRun(started.run_id).status, 'cancelled');
  assert.throws(() => cancelRun(started.run_id), /already cancelled/);
});

test.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
