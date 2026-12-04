import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createOfficeServer } from '../server/api.ts';
import { all, openDb } from '../server/db.ts';
import { Office } from '../server/office.ts';
import { seedDemo, seedLive } from '../server/seed.ts';
import { Workspace } from '../server/workspace.ts';
import { deliverOne } from '../server/notifications.ts';
import { tickWorker } from '../server/worker/index.ts';
import { workerOptions } from '../server/work-control.ts';

async function fixture(demo: boolean) {
  let now = new Date('2026-12-05T00:30:00.000Z');
  const clock = () => now;
  const folder = mkdtempSync(join(tmpdir(), 'agentpilot-http-'));
  const db = openDb(join(folder, 'office.sqlite'));
  const workspace = new Workspace(join(folder, 'workspace'));
  if (demo) seedDemo(db, workspace, clock);
  else seedLive(db, workspace, { email: 'office-owner@example.test', password: 'local-fixture-pass', company: 'Fixture Office' });
  const office = new Office(db, workspace, { demo, clock });
  const server = createOfficeServer(office, { env: {} }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert(address && typeof address === 'object');
  const endpoint = 'http://127.0.0.1:' + address.port + '/api';
  const request = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) => fetch(endpoint + path, {
    method, headers: body === undefined ? headers : { ...headers, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { office, request, advance: (seconds: number) => { now = new Date(now.getTime() + seconds * 1000); },
    async close() { await new Promise<void>(resolve => server.close(() => resolve())); db.close(); rmSync(folder, { recursive: true, force: true }); } };
}

async function reply(response: Response, status = 200) {
  const value = await response.json();
  assert.equal(response.status, status, JSON.stringify(value));
  return value;
}

test('HTTP scopes tasks, artifacts, notifications, metrics and a read-only command', async () => {
  const app = await fixture(true);
  try {
    const purchaseLead = { 'x-demo-user': 'demo-lead' };
    const software = { 'x-demo-user': 'demo-viewer' };
    const owner = await reply(await app.request('/bootstrap'));
    assert.equal(owner.company.timezone, 'Asia/Kolkata');
    assert.equal(owner.agents.find((item: { id: string }) => item.id === 'nandini').name, 'Nandini');
    const task = await reply(await app.request('/tasks', 'POST', { title: 'Scoped work', department_id: 'purchase', agent_id: 'nandini',
      requester_id: 'demo-lead', due_at: '2026-12-05T06:15:00+05:30', prompt: 'Private details' }));
    const ownerTask = owner.tasks.find((item: { agent_id: string }) => item.agent_id === 'nandini');
    const updated = await reply(await app.request('/tasks/' + ownerTask.id, 'PATCH', { expected_version: ownerTask.version, prompt: 'Lead edit' }, purchaseLead));
    assert.equal(updated.requester_id, 'demo-owner');
    await reply(await app.request('/settings/notifications', 'PUT', { events: ['awaiting_review','verified_complete'], recipient_ids: ['demo-viewer'] }));
    const preview = await reply(await app.request('/settings/notifications/preview', 'POST', { task_id: task.id }));
    assert.deepEqual(preview.recipients.map((user: { id: string }) => user.id).sort(), ['demo-lead','demo-owner']);
    app.advance(120);
    const detail = await reply(await app.request('/tasks/' + task.id + '/manual', 'POST',
      { filename: 'checks.txt', content_base64: Buffer.from('Scoped manual checklist').toString('base64') }, purchaseLead));
    assert.equal(detail.task.state, 'awaiting_review');
    assert.equal(detail.runs[0].executor_id, 'demo-lead');
    assert.equal(detail.runs[0].assignee_id, 'nandini');
    const artifactId = detail.artifacts[0].id;
    assert.equal(await (await app.request('/artifacts/' + artifactId, 'GET', undefined, purchaseLead)).text(), 'Scoped manual checklist');
    await reply(await app.request('/artifacts/' + artifactId, 'GET', undefined, software), 404);
    await reply(await app.request('/tasks/' + task.id, 'GET', undefined, software), 404);
    await reply(await app.request('/metrics?department_id=purchase', 'GET', undefined, software), 404);
    await reply(await app.request('/tasks', 'POST', { title: 'Unauthorized', department_id: 'software' }, software), 403);
    await reply(await app.request('/tasks', 'POST', { title: 'Unauthorized', department_id: 'purchase' }, { origin: 'https://example.test' }), 403);
    const status = await reply(await app.request('/commands/preview', 'POST', { text: 'status' }, software));
    assert.equal(status.kind, 'status');
    assert.ok(status.tasks.every((item: { id: string }) => item.id !== task.id));
    assert.equal(all(app.office.db, 'SELECT id FROM manager_proposals').length, 0);
    app.advance(60);
    const reviewUrl = '/runs/' + detail.runs[0].id + '/review';
    await reply(await app.request(reviewUrl, 'POST', { decision: 'approve' }));
    await reply(await app.request(reviewUrl, 'POST', { decision: 'approve' }));
    const notices = await reply(await app.request('/bootstrap'));
    const sent = notices.outbox.filter((row: { task_id: string; event: string }) => row.task_id === task.id && row.event === 'verified_complete');
    assert.equal(sent.length, 2);
    assert.deepEqual(sent.map((row: { recipient_id: string }) => row.recipient_id).sort(), ['demo-lead','demo-owner']);
    assert.ok(sent.every((row: { state: string; body: string }) => row.state === 'preview' && !row.body.includes('Private')));
    const freshSoftware = await reply(await app.request('/bootstrap', 'GET', undefined, software));
    assert.ok(freshSoftware.outbox.every((row: { task_id: string }) => row.task_id !== task.id));
    assert.ok(freshSoftware.evidence.every((row: { task_id: string }) => row.task_id !== task.id));
    const report = await reply(await app.request('/metrics?from=2026-12-05&to=2026-12-05&agent_id=nandini'));
    assert.deepEqual(report.rows.map((item: Record<string, number>) => [item.assigned, item.executed, item.human_executed,
      item.verified, item.eligible_completion, item.on_time, item.due_verified, item.average_finish_seconds]), [[2,1,1,1,2,1,1,120]]);
  } finally { await app.close(); }
});

test('HTTP approval pins task/draft revisions and subsequent no-work does not send a second confirmation', async () => {
  const app = await fixture(true);
  try {
    const base = await reply(await app.request('/bootstrap'));
    const draftTask = base.tasks.find((item: { capability: string }) => item.capability === 'email_draft');
    await reply(await app.request('/tasks/' + draftTask.id, 'PATCH', { expected_version: draftTask.version, prompt: 'Review the source.' }));
    await reply(await app.request('/tasks/' + draftTask.id + '/approve', 'POST', { expected_version: draftTask.version }), 409);
    await reply(await app.request('/tasks/' + draftTask.id + '/approve', 'POST', { expected_version: draftTask.version + 1 }));
    await reply(await app.request('/tasks/' + draftTask.id + '/run', 'POST', { expected_version: draftTask.version }), 409);
    const queued = await reply(await app.request('/tasks/' + draftTask.id + '/run', 'POST', { expected_version: draftTask.version + 1 }));
    assert.equal(tickWorker(app.office.db, workerOptions(app.office)), 1);
    const detail = await reply(await app.request('/tasks/' + draftTask.id));
    const draft = detail.drafts[0];
    assert.equal(draft.version, 1);
    await reply(await app.request('/drafts/' + draft.id, 'PATCH', { body: 'Edited draft text', expected_version: 1 }));
    await reply(await app.request('/drafts/' + draft.id, 'PATCH', { body: 'Stale draft text', expected_version: 1 }), 409);
    await reply(await app.request('/runs/' + queued.id + '/review', 'POST', { decision: 'approve', expected_draft_version: 1 }), 409);
    await reply(await app.request('/runs/' + queued.id + '/review', 'POST', { decision: 'approve', expected_draft_version: 2 }));
    app.advance(1);
    await reply(await app.request('/tasks/' + draftTask.id + '/run', 'POST', { expected_version: draftTask.version + 1 }));
    tickWorker(app.office.db, workerOptions(app.office));
    const latest = await reply(await app.request('/bootstrap'));
    const notices = latest.outbox.filter((row: { task_id: string; event: string }) => row.task_id === draftTask.id && row.event === 'verified_complete');
    assert.equal(notices.length, 1);
    assert.equal(latest.drafts[0].body, 'Edited draft text');
    assert.equal(latest.drafts[0].state, 'approved');
    assert.ok(latest.runs.some((item: { task_id: string; state: string }) => item.task_id === draftTask.id && item.state === 'no_work'));
  } finally { await app.close(); }
});

test('live mode uses a local sign-in and a durable, retrying email confirmation outbox', async () => {
  const app = await fixture(false);
  try {
    const loginless = await reply(await app.request('/bootstrap', 'GET', undefined, { 'x-demo-user': 'demo-owner' }));
    assert.equal(loginless.viewer, null);
    await reply(await app.request('/metrics'), 401);
    const auth = await app.request('/login', 'POST', { email: 'office-owner@example.test', password: 'local-fixture-pass' });
    assert.equal(auth.status, 200);
    const session = auth.headers.get('set-cookie');
    assert.match(session ?? '', /HttpOnly; SameSite=Strict/);
    const headers = { cookie: session!.split(';')[0] };
    const owner = (await reply(await app.request('/bootstrap', 'GET', undefined, headers))).viewer;
    const dept = await reply(await app.request('/departments', 'POST', { name: 'Local' }, headers));
    const agent = await reply(await app.request('/agents', 'POST', { name: 'Employee', department_id: dept.id }, headers));
    const task = await reply(await app.request('/tasks', 'POST', { title: 'Private fixture task', department_id: dept.id, agent_id: agent.id }, headers));
    let calls = 0;
    assert.equal(await deliverOne(app.office.db, async () => { calls++; throw Object.assign(new Error(), { code: 'ECONNECTION' }); }, app.office.clock), true);
    assert.equal(await deliverOne(app.office.db, async () => { calls++; }, app.office.clock), false);
    app.advance(31);
    assert.equal(await deliverOne(app.office.db, async message => {
      calls++;
      assert.equal(message.to, owner.email);
      assert.ok(!message.text.includes(task.title));
      assert.match(message.messageId, /@agentpilot\.local>$/);
    }, app.office.clock), true);
    assert.equal(await deliverOne(app.office.db, async () => { calls++; }, app.office.clock), false);
    assert.equal(calls, 2);
    await reply(await app.request('/logout', 'POST', undefined, headers));
    await reply(await app.request('/metrics', 'GET', undefined, headers), 401);
  } finally { await app.close(); }
});

test('retry attempts and terminal failures remain visible on the day after the run starts', async () => {
  const app = await fixture(true);
  try {
    const base = await reply(await app.request('/bootstrap'));
    const task = base.tasks.find((item: { capability: string }) => item.capability === 'email_draft');
    app.advance(18 * 3600 - 2);
    const queued = await reply(await app.request('/tasks/' + task.id + '/run', 'POST', { expected_version: task.version }));
    const failingAdapter = () => { throw new Error('Fixture pre-save failure'); };
    const options = { ...workerOptions(app.office), adapters: { email_draft: failingAdapter } };
    tickWorker(app.office.db, options);
    app.advance(5);
    tickWorker(app.office.db, options);
    app.advance(10);
    tickWorker(app.office.db, options);
    const report = await reply(await app.request('/metrics?from=2026-12-06&to=2026-12-06&agent_id=oishi'));
    const row = report.rows[0];
    assert.equal(row.failures, 1);
    assert.equal(row.retries, 2);
    assert.equal(row.executed, 0);
    assert.ok(row.run_ids.includes(queued.id));
  } finally { await app.close(); }
});
