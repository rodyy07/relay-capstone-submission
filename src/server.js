import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, now } from './db.js';
import { cancelRun, createWorkflow, decideApproval, getRun, getWorkflow, listApprovals, listRuns, listWorkflows, processQueuedRuns, publishWorkflow, recoverInterruptedRuns, seedWorkflows, startRun, updateWorkflow, webhookSecretMatches } from './workflow.js';
import { HttpError } from './workflow.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const port = Number(process.env.PORT || 3100);
const server = createServer(async (req, res) => {
  try { await route(req, res); }
  catch (error) {
    const status = error.status || 500;
    send(res, status, { error: { message: error.message || 'Internal server error.', code: error.code || 'internal_error' } });
    if (status === 500) console.error(error);
  }
});
function send(res, status, body) { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(body)); }
async function readBody(req) {
  let raw = ''; for await (const part of req) { raw += part; if (raw.length > 1_000_000) throw new HttpError(413, 'Request body is too large.', 'body_too_large'); }
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new HttpError(400, 'Request body must be valid JSON.', 'invalid_json'); }
}
function authorize(req) {
  if (!process.env.DEMO_TOKEN) return;
  if (req.headers.authorization !== `Bearer ${process.env.DEMO_TOKEN}`) throw new HttpError(401, 'Missing or invalid bearer token.', 'unauthorized');
}

async function route(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); const path = url.pathname;
  if (req.method === 'GET' && path === '/') {
    const html = await readFile(join(root, 'public', 'index.html'));
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); return res.end(html);
  }
  if (req.method === 'GET' && path === '/health') return send(res, 200, { status: 'ok', time: now() });
  const webhook = path.match(/^\/hooks\/([^/]+)$/);
  if (webhook && req.method === 'POST') {
    if (!webhookSecretMatches(webhook[1], req.headers['x-relay-secret'])) throw new HttpError(401, 'Missing or invalid X-Relay-Secret.', 'invalid_webhook_secret');
    const input = await readBody(req); return send(res, 202, startRun(webhook[1], input, 'webhook'));
  }
  authorize(req);
  if (req.method === 'GET' && path === '/workflows') return send(res, 200, listWorkflows());
  if (req.method === 'POST' && path === '/workflows') return send(res, 201, createWorkflow(await readBody(req)));
  const workflowMatch = path.match(/^\/workflows\/([^/]+)$/);
  if (workflowMatch && req.method === 'GET') { const workflow = getWorkflow(workflowMatch[1]); if (!workflow) throw new HttpError(404, 'Workflow not found.', 'not_found'); return send(res, 200, workflow); }
  if (workflowMatch && req.method === 'PUT') return send(res, 200, updateWorkflow(workflowMatch[1], await readBody(req)));
  const publish = path.match(/^\/workflows\/([^/]+)\/publish$/);
  if (publish && req.method === 'POST') return send(res, 200, publishWorkflow(publish[1]));
  const trigger = path.match(/^\/workflows\/([^/]+)\/trigger$/);
  if (trigger && req.method === 'POST') { const body = await readBody(req); return send(res, 202, startRun(trigger[1], body.input ?? {}, 'manual')); }
  if (req.method === 'GET' && path === '/runs') return send(res, 200, listRuns());
  const cancel = path.match(/^\/runs\/([^/]+)\/cancel$/);
  if (cancel && req.method === 'POST') return send(res, 200, cancelRun(cancel[1]));
  const run = path.match(/^\/runs\/([^/]+)$/);
  if (run && req.method === 'GET') { const found = getRun(run[1]); if (!found) throw new HttpError(404, 'Run not found.', 'not_found'); return send(res, 200, found); }
  if (req.method === 'GET' && path === '/approvals') return send(res, 200, listApprovals(url.searchParams.get('status') || 'pending'));
  const approval = path.match(/^\/approvals\/([^/]+)\/(approve|reject)$/);
  if (approval && req.method === 'POST') {
    const body = await readBody(req); const decision = approval[2] === 'approve' ? 'approved' : 'rejected';
    return send(res, 200, decideApproval(approval[1], decision, body.decided_by || 'demo-approver'));
  }
  throw new HttpError(404, 'Route not found.', 'not_found');
}

seedWorkflows();
server.listen(port, () => console.log(`Relay listening at http://localhost:${port}`));
let busy = false;
if (process.env.RELAY_WORKER !== '0') {
  recoverInterruptedRuns();
  setInterval(async () => {
    if (busy) return; busy = true;
    try { await processQueuedRuns(); } catch (error) { console.error('Worker error:', error); }
    finally { busy = false; }
  }, 250).unref();
}
function shutdown() { server.close(() => { db.close(); process.exit(0); }); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
