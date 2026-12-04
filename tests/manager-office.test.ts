import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { openDb, one } from '../server/db.ts';
import { createManagerService } from '../server/manager/index.ts';
import { executeManagerAction, managerScope } from '../server/manager/office-integration.ts';
import type { Viewer } from '../server/model.ts';
import { Office } from '../server/office.ts';
import { seedDemo } from '../server/seed.ts';
import { queueNow, saveSchedule, workerOptions } from '../server/work-control.ts';
import { tickWorker } from '../server/worker/index.ts';
import { Workspace } from '../server/workspace.ts';

function fixture(t: TestContext) {
  const directory = mkdtempSync(join(tmpdir(), 'agentpilot-manager-'));
  const file = join(directory, 'demo.sqlite');
  const clock = () => new Date('2026-12-04T03:00:00Z');
  const workspace = new Workspace(join(directory, 'workspace'));
  let db = openDb(file);
  seedDemo(db, workspace, clock);
  let office = new Office(db, workspace, { clock, demo: true });
  let manager = createManagerService({ db, clock });
  t.after(() => {
    db.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return {
    get db() { return db; }, get office() { return office; }, clock,
    owner: office.demoActor('demo-owner'), lead: office.demoActor('demo-lead'),
    reopen() {
      db.close();
      db = openDb(file);
      office = new Office(db, workspace, { clock, demo: true });
      manager = createManagerService({ db, clock });
    },
    preview(viewer: Viewer, text: string) { return manager.preview(managerScope(office, viewer), text); },
    confirm(viewer: Viewer, proposal: string) {
      return manager.confirm(() => managerScope(office, viewer), proposal, action =>
        executeManagerAction(office, viewer, action, (actor, taskId, input) => saveSchedule(office, actor, taskId, input)));
    },
    async command(viewer: Viewer, text: string) {
      const preview = await this.preview(viewer, text);
      assert.equal(preview.kind, 'proposal', 'message' in preview ? preview.message : undefined);
      return this.confirm(viewer, preview.id);
    },
  };
}

test('through Manager, create a company, department, employee and versioned work that survives reopening', async t => {
  const f = fixture(t);
  const counts = one<{ count: number }>(f.db, 'SELECT COUNT(*) AS count FROM companies')?.count;
  const companyPreview = await f.preview(f.owner, 'create company Pilot Test Office');
  assert.equal(companyPreview.kind, 'proposal');
  assert.equal(one<{ count: number }>(f.db, 'SELECT COUNT(*) AS count FROM companies')?.count, counts);
  f.confirm(f.owner, companyPreview.id);
  const company = f.office.memberships(f.owner).find(member => f.office.company(member).name === 'Pilot Test Office');
  assert.ok(company);
  assert.ok(f.office.company(company).manager_id);
  await f.command(company, 'create department Quality');
  await f.command(company, 'create agent Mina in Quality');
  await f.command(company, 'assign Reconcile receipts to Mina in Quality');
  await f.command(company, 'update Reconcile receipts prompt to Attach reviewed receipts.');
  await f.command(company, 'schedule Reconcile receipts weekends 06:00–07:00');
  const [task] = f.office.tasks(company);
  assert.ok(task);
  assert.equal(f.office.agent(company, task.agent_id!).name, 'Mina');
  const schedule = f.office.detail(company, task.id).schedule;
  assert.ok(schedule && 'next_run_at' in schedule);
  assert.equal(schedule.next_run_at, '2026-12-05T00:30:00.000Z');
  f.reopen();
  const persisted = f.office.detail(company, task.id);
  assert.equal(persisted.task.version, 2);
  assert.equal(persisted.task.prompt, 'Attach reviewed receipts.');
  assert.deepEqual(persisted.versions.map(version => version.version), [2, 1]);
  assert.equal(f.office.tasks(f.owner).some(record => record.id === task.id), false);
});

test('Manager handover of a blocked Nandini assignment retains the original prompt and checksummed evidence', async t => {
  const f = fixture(t);
  await f.command(f.lead, 'assign Validate Vendor Ledger to Nandini in Purchase');
  await f.command(f.lead, 'edit Validate Vendor Ledger prompt to Check bank references.');
  const task = f.office.tasks(f.lead).find(item => item.title === 'Validate Vendor Ledger');
  assert.ok(task);
  const work = f.office.submitManual(f.lead, task.id, { filename: 'first-pass.txt', content_base64: Buffer.from('Verified five rows.').toString('base64') });
  const run = work.runs.find(item => item.state === 'awaiting_review');
  assert.ok(run);
  f.office.review(f.lead, run.id, { decision: 'reject', note: 'Rows 6 and 7 still require bank references.' });
  assert.equal(f.office.task(f.lead, task.id).state, 'blocked');
  await f.command(f.lead, 'reassign Validate Vendor Ledger to Oishi in Purchase');
  const next = f.office.detail(f.lead, task.id);
  assert.equal(next.task.agent_id, 'oishi');
  assert.equal(next.task.version, 3);
  assert.equal(next.handovers.length, 1);
  const [handover] = next.handovers;
  assert.ok(handover && 'blockers' in handover && 'original_prompt' in handover);
  assert.match(String(handover.blockers), /Rows 6 and 7/);
  assert.equal(handover.original_prompt, 'Check bank references.');
  assert.deepEqual(handover.evidence_ids, work.evidence.map(item => item.id));
  assert.equal(next.evidence[0]?.checksum, work.evidence[0]?.checksum);
  assert.equal(next.runs[0]?.assignee_id, 'nandini');
});

test('Manager assigns an existing draft without changing its identity or prompt', async t => {
  const f = fixture(t);
  const draft = f.office.saveTask(f.lead, { title: 'Existing vendor draft', department_id: 'purchase', prompt: 'Read every receipt.' });
  await f.command(f.lead, 'assign existing Existing vendor draft to Nandini in Purchase');
  const assigned = f.office.task(f.lead, draft.id);
  assert.equal(assigned.version, draft.version + 1);
  assert.equal(assigned.state, 'assigned');
  assert.equal(assigned.agent_id, 'nandini');
  assert.equal(assigned.prompt, 'Read every receipt.');
  assert.equal(f.office.tasks(f.lead).filter(item => item.title === draft.title).length, 1);
});

test('confirmed Manager Cash Book and reply-draft tasks run only after ordinary execution approval', async t => {
  const f = fixture(t);
  await f.command(f.owner, 'add ₹15 chai expense to Office Cash Book');
  await f.command(f.owner, 'draft reply for email demo-supply-001');
  const tasks = f.office.tasks(f.owner);
  const chai = tasks.find(item => item.capability === 'cash_book');
  const email = tasks.find(item => item.title === 'Review reply draft · demo-supply-001');
  assert.ok(chai && email);
  assert.equal(chai.approved_at, null);
  assert.equal(email.approved_at, null);
  assert.equal(one<{ count: number }>(f.db, 'SELECT COUNT(*) AS count FROM ledger_entries')?.count, 0);
  assert.equal(one<{ count: number }>(f.db, 'SELECT COUNT(*) AS count FROM reply_drafts')?.count, 0);
  for (const task of [chai, email]) {
    f.office.approve(f.owner, task.id, task.version);
    queueNow(f.office, f.owner, task.id, task.version);
    tickWorker(f.db, workerOptions(f.office, 'manager-integration-worker'));
    const saved = f.office.detail(f.owner, task.id);
    assert.ok(saved.evidence.length > 0);
    assert.equal(saved.task.state, 'awaiting_review');
  }
  assert.equal(one<{ amount_paise: number }>(f.db, 'SELECT amount_paise FROM ledger_entries')?.amount_paise, 1500);
  const draft = f.office.detail(f.owner, email.id).drafts[0];
  assert.equal(draft?.state, 'pending_review');
  assert.equal(draft?.source_id, 'demo-supply-001');
});
