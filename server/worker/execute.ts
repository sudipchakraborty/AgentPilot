import { createHash } from 'node:crypto';
import { id, one, run, tx, type Db } from '../db.ts';
import { AdapterBlocked } from './adapters.ts';
import { adapterOf, changeTask, checkWork, failClaim, finishRun, nowOf, workerIdOf,
  type Claim, type WorkerOptions, type WorkTask } from './queue.ts';

class ExecutionTimedOut extends Error {}
class NoWork extends Error {}

/** @brief Execute an owned lease and commit adapter effects with independent readback evidence. */
export function executeClaim(db: Db, claim: Claim, options: WorkerOptions = {}): boolean {
  return tx(db, () => {
    const started = nowOf(options);
    const current = one<Claim>(db, `SELECT * FROM runs WHERE id=? AND state='running' AND worker_id=?
      AND attempts=? AND lease_until=? AND lease_until>?`, claim.id, workerIdOf(options), claim.attempts, claim.lease_until, started);
    if (!current) return false;
    const task = one<WorkTask>(db, 'SELECT * FROM tasks WHERE id=?', current.task_id)!;
    const blocked = checkWork(db, task, current, options);
    if (blocked) {
      finishRun(db, current, 'blocked', started, options, 'blocked', ...blocked);
      changeTask(db, task, current, 'blocked', started, options, blocked[0]);
      return true;
    }
    let finished: string;
    try {
      finished = tx(db, () => {
        const result = adapterOf(task.capability, options)!(db, {
          taskId: task.id, taskVersion: current.task_version, companyId: task.company_id,
          departmentId: task.department_id, runId: current.id,
          occurrenceKey: current.occurrence_key, inputs: current.input_snapshot!, now: started,
        });
        const observed = nowOf(options);
        if (observed >= current.lease_until) throw new ExecutionTimedOut();
        if (result.kind === 'no_work') throw new NoWork(result.reason);
        if (result.kind !== 'evidence' || !result.evidence.length) {
          throw new AdapterBlocked('Execution produced no evidence.', 'Check adapter configuration and submit a new run.');
        }
        for (const evidence of result.evidence) {
          if (!evidence.kind || !evidence.label || !evidence.data || typeof evidence.data !== 'object') {
            throw new AdapterBlocked('Execution produced invalid evidence.', 'Check adapter configuration and submit a new run.');
          }
          const data = JSON.stringify(evidence.data);
          run(db, `INSERT INTO evidence(id,run_id,task_id,kind,label,data,checksum,created_at) VALUES (?,?,?,?,?,?,?,?)`,
            id(), current.id, task.id, evidence.kind, evidence.label, data, createHash('sha256').update(data).digest('hex'), observed);
        }
        const completed = nowOf(options);
        if (completed >= current.lease_until) throw new ExecutionTimedOut();
        return completed;
      });
    } catch (error) {
      const at = nowOf(options);
      if (error instanceof NoWork) {
        finishRun(db, current, 'no_work', at, options, 'no_work', error.message);
        changeTask(db, task, current, current.previous_task_state ?? 'assigned', at, options);
      } else if (error instanceof AdapterBlocked) {
        finishRun(db, current, 'blocked', at, options, 'blocked', error.message, error.nextAction);
        changeTask(db, task, current, 'blocked', at, options, error.message);
      } else {
        failClaim(db, task, current, at, options, error instanceof ExecutionTimedOut);
      }
      return true;
    }
    finishRun(db, current, 'awaiting_review', finished, options, 'succeeded');
    changeTask(db, task, current, 'awaiting_review', finished, options);
    return true;
  });
}
