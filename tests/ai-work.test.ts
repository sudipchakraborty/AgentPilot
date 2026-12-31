import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { all, one, openDb, run } from '../server/db.ts';
import { createManagerService } from '../server/manager/index.ts';
import { executeManagerAction, managerScope } from '../server/manager/office-integration.ts';
import { Office } from '../server/office.ts';
import { seedDemo } from '../server/seed.ts';
import { cancelWork, queueNow, workerOptions } from '../server/work-control.ts';
import { tickWorker, workNextTask, type WorkModel } from '../server/worker/index.ts';
import { maxSteps } from '../server/worker/ai.ts';
import { configuredWorkModel, ollamaWorkModel, WorkModelSetupError, type WorkRequest, type WorkStep } from '../server/worker/models.ts';
import { Workspace } from '../server/workspace.ts';

type Reply = Partial<WorkStep> | Error | (() => void);

function fixture(t: TestContext, replies: Reply[]) {
  const folder = mkdtempSync(join(tmpdir(), 'agentpilot-ai-'));
  const db = openDb(join(folder, 'office.sqlite'));
  t.after(() => { db.close(); rmSync(folder, { recursive: true, force: true }); });
  let now = new Date('2026-12-31T04:00:00Z');
  const clock = () => now;
  const workspace = new Workspace(join(folder, 'workspace'));
  seedDemo(db, workspace, clock);
  const office = new Office(db, workspace, { demo: true, clock });
  const owner = office.demoActor('demo-owner');
  const requests: WorkRequest[] = [];
  const model: WorkModel = { label: 'fixture', async step(request) {
    requests.push(request);
    const reply = replies.shift() ?? { status: 'done', output: 'Default result' };
    if (reply instanceof Error) throw reply;
    if (typeof reply === 'function') { reply(); return { status: 'done', output: 'Too late', note: '' }; }
    return { status: 'done', output: '', note: '', ...reply };
  } };
  const options = workerOptions(office, 'ai-worker', model);
  return {
    db, office, owner, requests, options, clock,
    advance(seconds: number) { now = new Date(now.getTime() + seconds * 1000); },
    add(input = {}) { return office.saveTask(owner, { title: 'Write brief', department_id: 'purchase', agent_id: 'nandini', capability: 'ai_work', prompt: 'Summarize the policy.', ...input }); },
    queue(id: string) { return queueNow(office, owner, id, office.task(owner, id).version); },
    work() { return workNextTask(db, options); },
    state(id: string) { return office.task(owner, id).state; },
    latest(id: string) { return one<{ id: string; state: string; error: string; next_action: string; attempts: number }>(db, 'SELECT * FROM runs WHERE task_id=? ORDER BY rowid DESC', id)!; },
  };
}

test('an agent continues through several parts, submits one file, and never approves its own work', async t => {
  const app = fixture(t, [{ status: 'continue', output: 'Part one' }, { status: 'done', output: 'Part two' }]);
  const task = app.add();
  assert.equal(task.budget_seconds, 900);
  app.queue(task.id);
  assert.equal(tickWorker(app.db, app.options), 0, 'the fast lane leaves AI work alone');
  assert.equal(await app.work(), true);
  assert.equal(app.state(task.id), 'awaiting_review');
  const detail = app.office.detail(app.owner, task.id);
  assert.equal(app.office.artifact(app.owner, detail.artifacts[0]!.id).data.toString(), 'Part one\n\nPart two\n');
  assert.match(app.requests[0]!.system, /You are Nandini, Purchase Coordinator/);
  assert.match(app.requests[0]!.system, /Check purchase records/);
  assert.match(app.requests[1]!.messages[1]!.content, /Part one/);
  app.office.review(app.owner, app.latest(task.id).id, { decision: 'approve' });
  assert.equal(app.state(task.id), 'verified_complete');
  assert.equal(all(app.db, "SELECT id FROM audit WHERE before_json LIKE '%Part one%' OR after_json LIKE '%Part one%' OR after_json LIKE '%Summarize%'").length, 0);
});

test('rejected work is redone with the feedback, and approved results feed dependent tasks', async t => {
  const app = fixture(t, [{ output: 'First version' }, { output: 'Second version' }, { output: 'Follow-up' }]);
  const task = app.add();
  app.queue(task.id); await app.work();
  app.office.review(app.owner, app.latest(task.id).id, { decision: 'reject', note: 'Mention the deadline.' });
  app.advance(1); app.queue(task.id); await app.work();
  assert.match(app.requests[1]!.messages[0]!.content, /First version[\s\S]*Mention the deadline\./);
  assert.equal(app.requests[1]!.messages.length, 1, 'a finished attempt is not continued');
  app.office.review(app.owner, app.latest(task.id).id, { decision: 'approve' });
  const next = app.add({ title: 'Email the brief', dependencies: [task.id] });
  app.queue(next.id); await app.work();
  assert.match(app.requests[2]!.messages[0]!.content, /Second version/);
  assert.doesNotMatch(app.requests[2]!.messages[0]!.content, /First version/);
});

test('a dropped connection retries from the last saved part', async t => {
  const app = fixture(t, [{ status: 'continue', output: 'Saved part' }, new Error('socket secret'), { output: 'Ending' }]);
  const task = app.add();
  app.queue(task.id); await app.work();
  assert.equal(app.latest(task.id).state, 'retrying');
  assert.doesNotMatch(app.latest(task.id).error, /secret/);
  app.advance(10); await app.work();
  assert.match(app.requests[2]!.messages[1]!.content, /Saved part/);
  const [file] = app.office.detail(app.owner, task.id).artifacts;
  assert.equal(app.office.artifact(app.owner, file!.id).data.toString(), 'Saved part\n\nEnding\n');
});

test('a crashed worker releases its task after a short lease, and its late answer is discarded', async t => {
  let recovered = false;
  const app = fixture(t, [() => {
    app.advance(61);
    tickWorker(app.db, { ...app.options, workerId: 'other' });
    recovered = app.latest(task.id).state === 'retrying';
  }]);
  const task = app.add();
  app.queue(task.id); await app.work();
  assert.equal(recovered, true);
  assert.equal(app.latest(task.id).state, 'retrying');
  assert.equal(all(app.db, 'SELECT id FROM work_steps').length, 0);
});

test('questions, setup problems, a missing model and the step limit stop with a next action', async t => {
  const app = fixture(t, [{ status: 'blocked', note: 'Which vendor?' }, new WorkModelSetupError('The configured Ollama model is not installed.'),
    ...Array.from({ length: maxSteps }, () => ({ status: 'continue' as const, output: 'More' })), { output: 'End' }]);
  const task = app.add();
  app.queue(task.id); await app.work();
  assert.equal(app.latest(task.id).next_action, 'Which vendor?');
  app.queue(task.id); await app.work();
  assert.match(app.latest(task.id).error, /not installed/);
  app.queue(task.id); await app.work();
  assert.match(app.latest(task.id).error, /paused after/);
  app.queue(task.id); await app.work();
  assert.equal(app.state(task.id), 'awaiting_review');
  assert.equal(app.requests.at(-1)!.messages.length, 1 + maxSteps * 2, 'restarting continues the saved parts');
  const other = app.add({ title: 'No model' });
  app.queue(other.id);
  await workNextTask(app.db, workerOptions(app.office, 'plain'));
  assert.match(app.latest(other.id).error, /No AI model is connected/);
});

test('cancelling during generation discards the answer', async t => {
  const app = fixture(t, [() => { cancelWork(app.office, app.owner, task.id); }]);
  const task = app.add();
  app.queue(task.id); await app.work();
  assert.equal(app.state(task.id), 'cancelled');
  assert.equal(app.office.detail(app.owner, task.id).artifacts.length, 0);
});

test('the ask command starts AI work only after confirmation and needs the capability', async t => {
  const app = fixture(t, []);
  const manager = createManagerService({ db: app.db, clock: app.clock });
  const scope = () => managerScope(app.office, app.owner);
  const before = app.office.tasks(app.owner).length;
  const preview = await manager.preview(scope(), 'ask Nandini to draft a vendor checklist');
  assert.equal(preview.kind, 'proposal');
  assert.equal(app.office.tasks(app.owner).length, before);
  if (preview.kind !== 'proposal') return;
  manager.confirm(scope, preview.id, action => executeManagerAction(app.office, app.owner, action, () => undefined));
  const task = app.office.tasks(app.owner).find(item => item.title === 'draft a vendor checklist')!;
  assert.deepEqual([task.capability, task.state, task.prompt], ['ai_work', 'queued', 'draft a vendor checklist']);
  run(app.db, `UPDATE agents SET capabilities='["manual"]' WHERE id='nandini'`);
  assert.equal((await manager.preview(scope(), 'ask Nandini to draft it')).kind, 'clarify');
});

test('Ollama steps are streamed from loopback only, and a Claude key alone does not enable Claude', async () => {
  assert.throws(() => ollamaWorkModel({ url: 'https://example.com', model: 'x' }), /loopback/);
  assert.equal(configuredWorkModel({ ANTHROPIC_API_KEY: 'fixture' }), undefined);
  assert.equal(configuredWorkModel({ AGENTPILOT_AI_PROVIDER: 'claude', ANTHROPIC_API_KEY: 'fixture' })?.label, 'Claude · claude-opus-5-6');
  const request = { system: 's', messages: [{ role: 'user' as const, content: 'u' }] };
  const reply = (text: string, status = 200) => ollamaWorkModel({ url: 'http://127.0.0.1:11434', model: 'x', fetcher: async () => new Response(text, { status }) }).step(request, new AbortController().signal);
  const half = JSON.stringify({ message: { content: '{"status":"done","output":"ok",' } }) + '\n';
  const rest = JSON.stringify({ message: { content: '"note":"n"}' }, done: true, done_reason: 'stop' });
  assert.deepEqual(await reply(half + rest), { status: 'done', output: 'ok', note: 'n' });
  await assert.rejects(reply(half), /ended early/);
  await assert.rejects(reply(rest), SyntaxError);
  await assert.rejects(reply('', 404), WorkModelSetupError);
});
