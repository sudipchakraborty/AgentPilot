import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Worker } from 'node:worker_threads';
import {
  cancelTaskRuns, claimNextRun, enqueueManual, executeClaim, maintainQueue,
  putSimulatedEmail, readWorkerHeartbeat, setSchedule, tickWorker,
} from '../server/worker/index.ts';

const kolkata = 'Asia/Kolkata';
const saturday = '2026-12-05T00:30:00.000Z';
const chai = JSON.stringify({ amount_paise: 1500, description: 'chai', book: 'Office Cash Book' });

function fixture(t: TestContext, at = saturday) {
  const dir = mkdtempSync(join(tmpdir(), 'agentpilot-worker-'));
  const file = join(dir, 'test.sqlite');
  const db = new DatabaseSync(file, { timeout: 5000 });
  t.after(() => { db.close(); rmSync(dir, { recursive: true, force: true }); });
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE companies (id TEXT PRIMARY KEY);
    CREATE TABLE departments (id TEXT PRIMARY KEY, company_id TEXT, archived INTEGER);
    CREATE TABLE agents (id TEXT PRIMARY KEY, company_id TEXT, department_id TEXT, enabled INTEGER,
      archived INTEGER, availability TEXT, capabilities TEXT);
    CREATE TABLE tasks (id TEXT PRIMARY KEY, company_id TEXT, department_id TEXT, agent_id TEXT,
      inputs TEXT, capability TEXT, budget_seconds INTEGER, due_at TEXT, assigned_at TEXT,
      state TEXT, approved_at TEXT, version INTEGER, dependencies TEXT, updated_at TEXT);
    INSERT INTO companies VALUES ('demo');
    INSERT INTO departments VALUES ('purchase','demo',0);
    INSERT INTO agents VALUES ('nandini','demo','purchase',1,0,'available','["cash_book","email_draft"]');
  `);
  db.exec(readFileSync(new URL('../server/migrations/002-worker.sql', import.meta.url), 'utf8'));
  let now = at;
  const clock = () => new Date(now);
  const options = { clock, workerId: 'worker-a' };
  return {
    db, file, options,
    at(iso: string) { now = iso; },
    add(id: string, capability = 'cash_book', inputs = chai, approved: string | null = now) {
      db.prepare(`INSERT INTO tasks VALUES (?,'demo','purchase','nandini',?,?,20,NULL,?,'assigned',?,1,'[]',?)`)
        .run(id, inputs, capability, now, approved, now);
    },
    schedule(id: string, input: Record<string, unknown>) { return setSchedule(db, id, input, now); },
    run(id: string) { return enqueueManual(db, id, now); },
    tick() { return tickWorker(db, options); },
    rows(sql: string) { return db.prepare(sql).all().map(row => ({ ...row })); },
  };
}

test('one-time run writes one ledger entry with verified readback and a Kolkata timestamp', t => {
  const f = fixture(t, '2026-12-05T00:29:00.000Z');
  f.add('chai');
  f.schedule('chai', { mode: 'once', timezone: kolkata, run_at: '2026-12-05T06:00:00+05:30' });
  f.tick();
  assert.equal(f.rows('SELECT id FROM runs').length, 0);
  f.at(saturday);
  f.tick(); f.tick();
  assert.deepEqual(f.rows('SELECT amount_paise,currency,time_zone,local_timestamp FROM ledger_entries'), [
    { amount_paise: 1500, currency: 'INR', time_zone: kolkata, local_timestamp: '2026-12-05T06:00:00.000+05:30' },
  ]);
  assert.deepEqual(f.rows('SELECT month,total_paise FROM ledger_monthly_totals'), [{ month: '2026-12', total_paise: 1500 }]);
  assert.deepEqual(f.rows('SELECT state,attempts,executor_id FROM runs'), [{ state: 'awaiting_review', attempts: 1, executor_id: 'nandini' }]);
  const [row] = f.rows('SELECT kind,data,checksum FROM evidence');
  assert.equal(row.kind, 'ledger_readback');
  assert.equal(JSON.parse(String(row.data)).entry.amount_paise, 1500);
  assert.match(String(row.checksum), /^[a-f\d]{64}$/);
  assert.deepEqual(f.rows('SELECT next_run_at FROM schedules'), [{ next_run_at: null }]);
});

test('day windows use Kolkata wall time and weekend dates skip weekdays', t => {
  const f = fixture(t, '2026-12-04T02:00:00.000Z');
  f.add('weekends');
  f.schedule('weekends', { mode: 'weekdays', timezone: kolkata, weekdays: [0, 6], start_time: '06:00', end_time: '07:00' });
  assert.deepEqual(f.rows('SELECT next_run_at FROM schedules'), [{ next_run_at: saturday }]);
  f.at('2026-12-05T01:00:00.000Z');
  f.tick();
  assert.deepEqual(f.rows('SELECT scheduled_at, window_end_at FROM runs'), [
    { scheduled_at: saturday, window_end_at: '2026-12-05T01:30:00.000Z' },
  ]);
  assert.deepEqual(f.rows('SELECT next_run_at FROM schedules'), [{ next_run_at: '2026-12-06T00:30:00.000Z' }]);
  f.at('2026-12-06T00:30:00.000Z');
  f.tick();
  assert.deepEqual(f.rows('SELECT next_run_at FROM schedules'), [{ next_run_at: '2026-12-12T00:30:00.000Z' }]);
  assert.deepEqual(f.rows('SELECT state FROM runs ORDER BY scheduled_at'), [{ state: 'awaiting_review' }, { state: 'skipped' }]);
});

test('a closed daily window is recorded as missed and never executed', t => {
  const f = fixture(t, '2026-12-04T23:30:00.000Z');
  f.add('daily');
  f.schedule('daily', { mode: 'daily', timezone: kolkata, start_time: '06:00', end_time: '07:00' });
  f.at('2026-12-05T01:30:00.000Z');
  f.tick();
  assert.deepEqual(f.rows('SELECT state,attempts FROM runs'), [{ state: 'missed', attempts: 0 }]);
  assert.deepEqual(f.rows('SELECT next_run_at FROM schedules'), [{ next_run_at: '2026-12-06T00:30:00.000Z' }]);
  assert.deepEqual(f.rows('SELECT id FROM ledger_entries'), []);
});

test('scheduled manual work records a reminder without executing or changing the task', t => {
  const f = fixture(t);
  f.add('manual', 'manual', '{}');
  f.schedule('manual', { mode: 'daily', timezone: kolkata, start_time: '06:00', end_time: '07:00' });
  f.tick();
  assert.deepEqual(f.rows('SELECT state,attempts,next_action FROM runs'), [
    { state: 'no_work', attempts: 0, next_action: 'Complete the manual work and submit an output file for review.' },
  ]);
  assert.deepEqual(f.rows('SELECT state FROM tasks'), [{ state: 'assigned' }]);
  assert.deepEqual(f.rows('SELECT id FROM evidence'), []);
});

test('continuous polling reports bounded next runs, no work and worker heartbeat', t => {
  const f = fixture(t);
  f.add('email', 'email_draft', JSON.stringify({ subject_contains: 'quote' }));
  f.schedule('email', { mode: 'continuous', timezone: kolkata, interval_seconds: 60 });
  f.tick();
  assert.deepEqual(f.rows('SELECT state FROM runs'), [{ state: 'no_work' }]);
  assert.deepEqual(f.rows('SELECT next_run_at FROM schedules'), [{ next_run_at: '2026-12-05T00:31:00.000Z' }]);
  assert.equal(readWorkerHeartbeat(f.db, saturday)?.online, true);
  f.at('2026-12-05T01:30:00.000Z');
  assert.equal(readWorkerHeartbeat(f.db, f.options.clock().toISOString())?.online, false);
  f.tick(); f.tick();
  assert.deepEqual(f.rows('SELECT state FROM runs ORDER BY scheduled_at'), [{ state: 'no_work' }, { state: 'missed' }]);
  assert.deepEqual(f.rows('SELECT next_run_at FROM schedules'), [{ next_run_at: '2026-12-05T01:31:00.000Z' }]);
});

test('atomic claims select one worker across concurrent SQLite connections', { timeout: 8000 }, async t => {
  const f = fixture(t);
  f.add('shared');
  const { id } = f.run('shared');
  const script = `
    import { parentPort, workerData } from 'node:worker_threads';
    import { DatabaseSync } from 'node:sqlite';
    import { claimNextRun } from ${JSON.stringify(new URL('../server/worker/index.ts', import.meta.url).href)};
    const db = new DatabaseSync(workerData.file, { timeout: 5000 });
    parentPort.on('message', () => {
      const result = claimNextRun(db, { workerId: workerData.workerId, clock: () => new Date(workerData.at) });
      parentPort.postMessage(result?.id ?? null);
      db.close();
      parentPort.close();
    });
  `;
  const workers = ['one', 'two'].map(workerId => new Worker(new URL(`data:text/javascript,${encodeURIComponent(script)}`), {
    workerData: { workerId, file: f.file, at: saturday },
  }));
  t.after(() => Promise.all(workers.map(worker => worker.terminate())));
  const claims = workers.map(worker => new Promise((resolve, reject) => {
    worker.once('message', resolve);
    worker.once('error', reject);
  }));
  workers.forEach(worker => worker.postMessage('claim'));
  assert.deepEqual((await Promise.all(claims)).sort(), [id, null].sort());
  assert.deepEqual(f.rows('SELECT count(*) AS n FROM run_attempts'), [{ n: 1 }]);
});

test('restart recovers an expired claim and retries with the same occurrence key', t => {
  const f = fixture(t);
  f.add('restart');
  const firstRun = f.run('restart');
  assert.equal(f.run('restart').id, firstRun.id);
  const stale = claimNextRun(f.db, f.options)!;
  f.at('2026-12-05T00:30:21.000Z');
  const restarted = { ...f.options, workerId: 'replacement' };
  maintainQueue(f.db, restarted);
  assert.deepEqual(f.rows('SELECT state FROM runs'), [{ state: 'retrying' }]);
  assert.equal(claimNextRun(f.db, restarted), undefined);
  assert.equal(executeClaim(f.db, stale, f.options), false);
  f.at('2026-12-05T00:30:26.000Z');
  const reclaimed = claimNextRun(f.db, restarted)!;
  assert.equal(reclaimed.id, firstRun.id);
  assert.equal(reclaimed.occurrence_key, stale.occurrence_key);
  executeClaim(f.db, reclaimed, restarted);
  assert.deepEqual(f.rows('SELECT state FROM run_attempts ORDER BY attempt'), [{ state: 'timed_out' }, { state: 'succeeded' }]);
  assert.deepEqual(f.rows('SELECT count(*) AS n FROM ledger_entries'), [{ n: 1 }]);
});

test('matching source events create one editable draft and duplicate deliveries create no work', t => {
  const f = fixture(t);
  f.add('email', 'email_draft', JSON.stringify({ subject_contains: 'quote' }));
  const event = { department_id: 'purchase', source_id: 'test-mail-01', sender: 'requester@example.invalid', subject: 'Quote request', body: 'Please send the quote.' };
  putSimulatedEmail(f.db, 'demo', event, saturday);
  putSimulatedEmail(f.db, 'demo', event, saturday);
  f.run('email'); f.tick();
  assert.deepEqual(f.rows('SELECT source_id,state FROM reply_drafts'), [{ source_id: event.source_id, state: 'pending_review' }]);
  assert.deepEqual(f.rows('SELECT state FROM runs'), [{ state: 'awaiting_review' }]);
  assert.deepEqual(f.rows('SELECT kind FROM evidence'), [{ kind: 'reply_draft' }]);
  f.db.exec("UPDATE tasks SET state='verified_complete' WHERE id='email'; UPDATE runs SET state='verified_complete'");
  f.add('other-email', 'email_draft', JSON.stringify({ source_id: event.source_id }));
  f.run('other-email'); f.tick();
  assert.deepEqual(f.rows("SELECT state FROM runs WHERE task_id='other-email'"), [{ state: 'no_work' }]);
  assert.deepEqual(f.rows('SELECT count(*) AS n FROM reply_drafts'), [{ n: 1 }]);
});

test('worker evidence and source lookup retain department scope', t => {
  const f = fixture(t);
  f.db.exec(`INSERT INTO departments VALUES ('software','demo',0);
    INSERT INTO agents VALUES ('dev','demo','software',1,0,'available','["cash_book","email_draft"]');`);
  f.add('private-chai');
  f.db.exec("UPDATE tasks SET department_id='software',agent_id='dev' WHERE id='private-chai'");
  f.run('private-chai'); f.tick();
  f.add('chai');
  f.run('chai'); f.tick();
  const [receipt] = f.rows("SELECT data FROM evidence WHERE task_id='chai'");
  assert.equal(JSON.parse(String(receipt.data)).monthly_total.total_paise, 1500);
  assert.deepEqual(f.rows('SELECT department_id,total_paise FROM ledger_monthly_totals ORDER BY department_id'), [
    { department_id: 'purchase', total_paise: 1500 }, { department_id: 'software', total_paise: 1500 },
  ]);
  f.add('private-email', 'email_draft', JSON.stringify({ source_id: 'private-mail' }));
  putSimulatedEmail(f.db, 'demo', { department_id: 'software', source_id: 'private-mail', sender: 'dev@example.invalid',
    subject: 'Internal software request', body: 'Private fixture.' }, saturday);
  f.run('private-email'); f.tick();
  assert.deepEqual(f.rows('SELECT id FROM reply_drafts'), []);
  assert.deepEqual(f.rows("SELECT state FROM runs WHERE task_id='private-email'"), [{ state: 'no_work' }]);
});

test('one Cash Book approval produces one write even after a new occurrence', t => {
  const f = fixture(t);
  f.add('approved-chai');
  f.run('approved-chai'); f.tick();
  f.db.exec("UPDATE tasks SET state='verified_complete'; UPDATE runs SET state='verified_complete'");
  f.at('2026-12-05T00:50:00.000Z');
  f.run('approved-chai'); f.tick();
  assert.deepEqual(f.rows('SELECT state FROM runs ORDER BY scheduled_at'), [{ state: 'verified_complete' }, { state: 'no_work' }]);
  assert.deepEqual(f.rows('SELECT state FROM tasks'), [{ state: 'verified_complete' }]);
  assert.deepEqual(f.rows('SELECT count(*) AS n FROM ledger_entries'), [{ n: 1 }]);
});

test('expired action rolls back the local side effect and stops after three attempts', t => {
  const f = fixture(t);
  f.add('timeout');
  f.db.exec('CREATE TABLE temporary_effect (value TEXT)');
  const options = { ...f.options, adapters: { cash_book: (db: DatabaseSync) => {
    db.exec("INSERT INTO temporary_effect VALUES ('uncommitted')");
    f.at(new Date(f.options.clock().getTime() + 21_000).toISOString());
    return { kind: 'evidence' as const, evidence: [{ kind: 'test', label: 'Readback', data: { saved: true } }] };
  } } };
  f.run('timeout');
  tickWorker(f.db, options);
  f.at('2026-12-05T00:30:26.000Z'); tickWorker(f.db, options);
  f.at('2026-12-05T00:30:57.000Z'); tickWorker(f.db, options);
  assert.deepEqual(f.rows('SELECT state,attempts FROM runs'), [{ state: 'failed', attempts: 3 }]);
  assert.deepEqual(f.rows('SELECT state FROM run_attempts ORDER BY attempt'), Array.from({ length: 3 }, () => ({ state: 'timed_out' })));
  assert.deepEqual(f.rows('SELECT value FROM temporary_effect'), []);
  assert.deepEqual(f.rows('SELECT id FROM evidence'), []);
});

test('local one-time input and overnight windows resolve against the schedule time zone', t => {
  const f = fixture(t, '2026-12-05T19:15:00.000Z');
  f.add('overnight');
  f.schedule('overnight', { mode: 'weekdays', timezone: kolkata, weekdays: [6], start_time: '23:00', end_time: '01:00' });
  assert.deepEqual(f.rows('SELECT next_run_at FROM schedules'), [{ next_run_at: '2026-12-05T17:30:00.000Z' }]);
  f.tick();
  assert.deepEqual(f.rows('SELECT window_end_at,state FROM runs'), [{ window_end_at: '2026-12-05T19:30:00.000Z', state: 'awaiting_review' }]);
  f.add('local');
  const once = f.schedule('local', { mode: 'once', timezone: kolkata, run_at: '2026-12-06T06:00', end_at: '2026-12-06T07:00' });
  assert.equal(once.run_at, '2026-12-06T00:30:00.000Z');
  assert.equal(once.end_at, '2026-12-06T01:30:00.000Z');
  assert.throws(() => f.schedule('local', { run_at: '2026-02-30T06:00' }), /valid date/);
  const rescheduled = f.schedule('local', { run_at: '2026-12-08T06:00' });
  assert.equal(rescheduled.run_at, '2026-12-08T00:30:00.000Z');
  assert.equal(rescheduled.end_at, '2026-12-08T00:45:00.000Z');
});

test('worker blocks unapproved action, unknown capability and adapters unable to produce evidence', t => {
  const f = fixture(t);
  f.add('approval', 'cash_book', chai, null);
  f.add('unknown', 'other', '{}');
  f.add('no-evidence');
  f.run('approval'); f.run('unknown'); f.run('no-evidence');
  tickWorker(f.db, { ...f.options, adapters: { cash_book: () => ({ kind: 'evidence', evidence: [] }) } });
  assert.deepEqual(f.rows('SELECT id,state FROM tasks ORDER BY id'), [
    { id: 'approval', state: 'blocked' }, { id: 'no-evidence', state: 'blocked' },
    { id: 'unknown', state: 'blocked' },
  ]);
  assert.deepEqual(f.rows('SELECT id FROM evidence'), []);
  assert.deepEqual(f.rows('SELECT id FROM ledger_entries'), []);
});

test('pausing a schedule and cancelling a claim prevent the local side effect', t => {
  const f = fixture(t);
  f.add('cancel');
  f.schedule('cancel', { mode: 'daily', timezone: kolkata, start_time: '06:00', end_time: '07:00', paused: true });
  f.tick();
  assert.deepEqual(f.rows('SELECT id FROM runs'), []);
  f.run('cancel');
  const claim = claimNextRun(f.db, f.options)!;
  cancelTaskRuns(f.db, 'cancel', saturday);
  assert.equal(executeClaim(f.db, claim, f.options), false);
  assert.deepEqual(f.rows('SELECT state FROM runs'), [{ state: 'cancelled' }]);
  assert.deepEqual(f.rows('SELECT id FROM ledger_entries'), []);
});
