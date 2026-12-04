import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test, { type TestContext } from 'node:test';
import { createManagerService, type ManagerScope } from '../server/manager/index.ts';
import { createOllamaCommandProvider } from '../server/manager/provider.ts';

const scope: ManagerScope = {
  userId: 'human-1', companyId: 'company-1', departmentId: null, role: 'owner', timezone: 'Asia/Kolkata',
  departments: [{ id: 'purchase', name: 'Purchase' }, { id: 'software', name: 'Software' }],
  agents: [
    { id: 'nandini', name: 'Nandini', department_id: 'purchase', capabilities: ['cash_book'] },
    { id: 'oishi', name: 'Oishi', department_id: 'software', capabilities: ['email_draft'] },
  ],
  tasks: [{ id: 'receipts', title: 'Reconcile slips', state: 'blocked', department_id: 'purchase', agent_id: 'nandini', version: 3 }],
};

function fixture(t: TestContext) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec('CREATE TABLE companies (id TEXT PRIMARY KEY); CREATE TABLE users (id TEXT PRIMARY KEY);');
  db.exec("INSERT INTO companies VALUES ('company-1'), ('company-2'); INSERT INTO users VALUES ('human-1'), ('human-2');");
  db.exec(readFileSync(new URL('../server/migrations/003-manager.sql', import.meta.url), 'utf8'));
  let time = new Date('2026-12-04T03:00:00Z');
  return { db, clock: () => time, advance: (ms: number) => { time = new Date(time.getTime() + ms); } };
}

test('Bengali preview uses the selected department and performs a mutation only on confirmation', async t => {
  const manager = createManagerService(fixture(t));
  const response = await manager.preview(scope, 'Purchase বিভাগে Tara নামে এজেন্ট তৈরি করো');
  assert.equal(response.kind, 'proposal');
  assert.equal(response.preview.who, 'Tara · Purchase');
  let count = 0;
  const execute = (action: unknown) => { count++; return action; };
  assert.equal(count, 0);
  assert.deepEqual(manager.confirm(scope, response.id, execute), { type: 'create_agent', name: 'Tara', department_id: 'purchase' });
  assert.throws(() => manager.confirm(scope, response.id, execute), { status: 409 });
  assert.equal(count, 1);
});

test('a command preview cannot be confirmed by another actor or in another company', async t => {
  const manager = createManagerService(fixture(t));
  const response = await manager.preview(scope, 'create company Local Office');
  assert.equal(response.kind, 'proposal');
  const fail = () => assert.fail('executed without permission');
  assert.throws(() => manager.confirm({ ...scope, userId: 'human-2' }, response.id, fail), { status: 404 });
  assert.throws(() => manager.confirm({ ...scope, companyId: 'company-2' }, response.id, fail), { status: 404 });
  assert.throws(() => manager.confirm({ ...scope, role: 'manager' }, response.id, fail), { status: 403 });
  assert.deepEqual(manager.confirm(scope, response.id, action => action), { type: 'create_company', name: 'Local Office' });
});

test('status is read-only and a scoped lead sees only tasks in their own department', async t => {
  const options = fixture(t);
  const manager = createManagerService(options);
  const response = await manager.preview({ ...scope, role: 'lead', departmentId: 'software' }, 'status');
  assert.equal(response.kind, 'status');
  assert.deepEqual(response.tasks, []);
  const after = options.db.prepare('SELECT COUNT(*) AS count FROM manager_proposals').get();
  assert.equal(after?.count, 0);
  const result = await manager.preview({ ...scope, role: 'viewer' }, 'assign File slips to Nandini in Purchase');
  assert.equal(result.kind, 'clarify');
  assert.match(result.message, /role/i);
});

test('duplicate names require a scoped department or an exact ID', async t => {
  const manager = createManagerService(fixture(t));
  const duplicates = { ...scope, agents: [...scope.agents, { id: 'other', name: 'Nandini', department_id: 'software' }] };
  const unclear = await manager.preview(duplicates, 'assign File slips to Nandini');
  assert.equal(unclear.kind, 'clarify');
  assert.match(unclear.message, /Purchase.+Software/);
  const preview = await manager.preview(duplicates, 'assign File slips to Nandini in Purchase');
  assert.equal(preview.kind, 'proposal');
  assert.deepEqual(manager.confirm(duplicates, preview.id, action => action), { type: 'assign_task', title: 'File slips', department_id: 'purchase', agent_id: 'nandini' });
});

test('task changes pin the previewed version and preserve permission on confirmation', async t => {
  const manager = createManagerService(fixture(t));
  const result = await manager.preview(scope, 'update Reconcile slips prompt to Compare against log');
  assert.equal(result.kind, 'proposal');
  assert.throws(() => manager.confirm({ ...scope, tasks: [{ ...scope.tasks[0]!, version: 4 }] }, result.id, () => assert.fail()), { status: 409 });
  assert.throws(() => manager.confirm({ ...scope, role: 'lead', departmentId: 'software' }, result.id, () => assert.fail()), { status: 409 });
  assert.deepEqual(manager.confirm(scope, result.id, action => action), { type: 'edit_task', task_id: 'receipts', expected_version: 3, prompt: 'Compare against log' });
});

test('weekend schedules retain local time, selected weekdays and the company timezone', async t => {
  const manager = createManagerService(fixture(t));
  const result = await manager.preview(scope, 'schedule Reconcile slips weekends 06:00–07:00');
  assert.equal(result.kind, 'proposal');
  assert.match(result.preview.when, /06:00.*07:00.*Asia\/Kolkata/);
  assert.deepEqual(manager.confirm(scope, result.id, action => action), {
    type: 'set_schedule', task_id: 'receipts', expected_version: 3,
    schedule: { mode: 'weekdays', timezone: 'Asia/Kolkata', weekdays: [0, 6], start_time: '06:00', end_time: '07:00' },
  });
});

test('a one-time command resolves the company wall clock rather than the execution host timezone', async t => {
  const manager = createManagerService(fixture(t));
  const result = await manager.preview(scope, 'সময়সূচি Reconcile slips একবার ২০২৬-১২-০৫ ০৬:০০');
  assert.equal(result.kind, 'proposal');
  assert.match(result.preview.when, /06:00.*Asia\/Kolkata/);
  assert.deepEqual(manager.confirm(scope, result.id, action => action), {
    type: 'set_schedule', task_id: 'receipts', expected_version: 3,
    schedule: { mode: 'once', timezone: 'Asia/Kolkata', run_at: '2026-12-05T00:30:00.000Z' },
  });
});

test('local demo action grammar uses typed paise and source ID, and respects employee capability permissions', async t => {
  const manager = createManagerService(fixture(t));
  const chai = await manager.preview(scope, 'add ₹15 chai expense to Office Cash Book');
  assert.equal(chai.kind, 'proposal');
  const chaiAction = manager.confirm(scope, chai.id, action => action);
  assert.equal(chaiAction.type, 'assign_task');
  assert.equal(chaiAction.capability, 'cash_book');
  assert.equal(chaiAction.agent_id, 'nandini');
  assert.deepEqual(chaiAction.inputs, { amount_paise: 1500, description: 'chai', book: 'Office Cash Book' });
  const email = await manager.preview(scope, 'draft reply for email summer-25');
  assert.equal(email.kind, 'proposal');
  const emailAction = manager.confirm(scope, email.id, action => action);
  assert.equal(emailAction.type, 'assign_task');
  assert.equal(emailAction.capability, 'email_draft');
  assert.deepEqual(emailAction.inputs, { source_id: 'summer-25' });
  const prohibited = await manager.preview(scope, 'draft reply for email summer-25 to Nandini in Purchase');
  assert.equal(prohibited.kind, 'clarify');
});

test('speech-style rupee amounts and Bengali currency commands reach the same typed Cash Book adapter', async t => {
  const manager = createManagerService(fixture(t));
  for (const text of ['add 15 rupees chai expense to Office Cash Book', 'অফিস ক্যাশ বুকে ১৫ টাকা চা খরচ যোগ করো']) {
    const result = await manager.preview(scope, text);
    assert.equal(result.kind, 'proposal');
    const action = manager.confirm(scope, result.id, value => value);
    assert.equal(action.type, 'assign_task');
    assert.equal(action.capability, 'cash_book');
    assert.equal(action.inputs.amount_paise, 1500);
  }
});

test('expired proposals and failed operations have distinct transactional results', async t => {
  const options = fixture(t);
  const manager = createManagerService(options);
  const result = await manager.preview(scope, 'create department Accounts');
  assert.equal(result.kind, 'proposal');
  assert.throws(() => manager.confirm(scope, result.id, () => { throw Error('operation rolled back'); }), /rolled back/);
  assert.deepEqual(manager.confirm(scope, result.id, action => action), { type: 'create_department', name: 'Accounts' });
  const expired = await manager.preview(scope, 'create department Engineering');
  assert.equal(expired.kind, 'proposal');
  options.advance(16 * 60 * 1000);
  assert.throws(() => manager.confirm(scope, expired.id, () => assert.fail()), { status: 410 });
});

test('only an explicitly selected AI provider is invoked and its output uses the same command validator', async t => {
  let calls = 0;
  const options = fixture(t);
  const manager = createManagerService({ ...options, ai: { async translate() { calls++; return 'rm -rf /'; } } });
  assert.equal((await manager.preview(scope, 'Can you help?')).kind, 'clarify');
  assert.equal(calls, 0);
  assert.equal((await manager.preview(scope, 'Can you help?', 'ai')).kind, 'clarify');
  assert.equal(calls, 1);
  assert.equal((await createManagerService(options).preview(scope, 'Can you help?', 'ai')).kind, 'unavailable');
});

test('Ollama adapter requests a structured result over loopback and rejects malformed responses', async () => {
  assert.throws(() => createOllamaCommandProvider({ url: 'https://example.com', model: 'fixture' }), /loopback/i);
  const fetcher: typeof fetch = async (url, init) => {
    assert.equal(String(url), 'http://127.0.0.1:11434/api/chat');
    assert.equal(init?.redirect, 'error');
    assert.deepEqual(JSON.parse(String(init?.body)).format.required, ['command']);
    return Response.json({ message: { content: JSON.stringify({ command: 'create department Accounts' }) } });
  };
  const adapter = createOllamaCommandProvider({ url: 'http://127.0.0.1:11434', model: 'fixture', fetcher });
  assert.equal(await adapter.translate('please add accounts'), 'create department Accounts');
  const bad = createOllamaCommandProvider({ url: 'http://localhost:11434', model: 'fixture', fetcher: async () => Response.json({ message: { content: '{"command":42}' } }) });
  await assert.rejects(() => bad.translate('please add accounts'));
});
