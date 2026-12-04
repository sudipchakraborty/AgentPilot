import { all, id, one, run, tx } from './db.ts';
import type { Db } from './db.ts';
import { canSee, userColumns } from './model.ts';
import type { Viewer } from './model.ts';

export const notificationEvents = ['assigned', 'blocked', 'awaiting_review', 'verified_complete', 'failed', 'cancelled'] as const;
const labels: Record<string, string> = {
  assigned: 'A task was assigned.',
  blocked: 'A task is blocked.',
  awaiting_review: 'A task is ready for review.',
  verified_complete: 'A task was verified.',
  failed: 'A task execution failed.',
  cancelled: 'A task was cancelled.',
};
type ScopedTask = { id: string; company_id: string; department_id: string; requester_id: string; owner_id: string };

export function notificationSettings(db: Db, companyId: string) {
  const policy = one<{ events: string; recipient_ids: string }>(db, 'SELECT events,recipient_ids FROM notification_settings WHERE company_id=?', companyId);
  return policy ? { events: JSON.parse(policy.events) as string[], recipient_ids: JSON.parse(policy.recipient_ids) as string[] }
    : { events: [...notificationEvents] as string[], recipient_ids: [] as string[] };
}

/** Resolve only explicitly selected or task-owned recipients with current access. */
export function recipients(db: Db, task: ScopedTask, extra = notificationSettings(db, task.company_id).recipient_ids): Viewer[] {
  const wanted = new Set([task.requester_id, task.owner_id, ...extra]);
  return all<Viewer>(db, 'SELECT ' + userColumns + ' FROM users WHERE company_id=? ORDER BY name', task.company_id)
    .filter(user => wanted.has(user.id) && canSee(user, task.company_id, task.department_id));
}

/** Persist deduplicated transition notices and email jobs in the caller's transaction. */
export function notify(db: Db, task: ScopedTask, event: string, key: string, at: string, preview: boolean): void {
  if (!labels[event] || !notificationSettings(db, task.company_id).events.includes(event)) return;
  for (const user of recipients(db, task)) {
    const noticeId = id();
    const created = run(db, 'INSERT OR IGNORE INTO notifications (id,task_id,recipient_id,event,event_key,message,created_at) VALUES (?,?,?,?,?,?,?)',
      noticeId, task.id, user.id, event, task.id + ':' + key, labels[event], at);
    if (!created.changes) continue;
    const state = preview ? 'preview' : 'pending';
    run(db, 'INSERT INTO outbox (id,notification_id,state,available_at) VALUES (?,?,?,?)', id(), noticeId, state, at);
    run(db, 'INSERT INTO audit VALUES (?,?,?,?,?,?,?,?,?)', id(), task.company_id, task.department_id,
      'notification-policy', 'notification.created', noticeId, at, '{}', JSON.stringify({ event, delivery: state }));
  }
}

export type Delivery = { to: string; subject: string; text: string; messageId: string };
type NoticeJob = { id: string; notification_id: string; task_id: string; recipient_id: string; message: string; attempts: number };

/** Deliver one durable email job using the injected transport. SMTP ambiguity is recorded for review. */
export async function deliverOne(db: Db, send: (message: Delivery) => Promise<void>, clock: () => Date): Promise<boolean> {
  const now = clock().toISOString();
  const lease = id();
  const job = tx(db, () => {
    const stale = all<NoticeJob>(db, `SELECT o.*,n.task_id FROM outbox o JOIN notifications n ON n.id=o.notification_id
      WHERE o.state='delivering' AND o.lease_until<=?`, now);
    for (const expired of stale) {
      run(db, "UPDATE outbox SET state='uncertain',error='Delivery timed out. Check the mail server before retrying.',lease_token=NULL,lease_until=NULL WHERE id=?", expired.id);
      auditDelivery(db, expired, 'uncertain', now);
    }
    const next = one<NoticeJob>(db, `SELECT o.*,n.task_id,n.recipient_id,n.message FROM outbox o JOIN notifications n ON n.id=o.notification_id
      WHERE o.state IN ('pending','retrying') AND o.available_at<=? ORDER BY o.available_at,o.id LIMIT 1`, now);
    if (next) run(db, "UPDATE outbox SET state='delivering',attempts=attempts+1,lease_token=?,lease_until=? WHERE id=?",
      lease, new Date(Date.parse(now) + 120_000).toISOString(), next.id);
    return next;
  });
  if (!job) return false;
  const task = one<ScopedTask>(db, 'SELECT * FROM tasks WHERE id=?', job.task_id);
  const user = one<Viewer>(db, 'SELECT ' + userColumns + ' FROM users WHERE id=?', job.recipient_id);
  let state = 'sent';
  let error: string | null = null;
  if (!task || !user || !canSee(user, task.company_id, task.department_id) || !recipients(db, task).some(recipient => recipient.id === user.id)) {
    state = 'cancelled';
    error = 'Recipient access or routing changed.';
  } else {
    try {
      await send({ to: user.email, subject: 'AgentPilot task update', text: job.message + '\nOpen AgentPilot to review the task.',
        messageId: '<' + job.notification_id + '@agentpilot.local>' });
    } catch (failure) {
      // A connect or authentication failure precedes submission. A transport disconnect can follow acceptance.
      const code = (failure as { code?: string }).code ?? '';
      const beforeSubmission = ['ECONNECTION', 'EDNS', 'EAUTH', 'EENVELOPE'].includes(code);
      state = beforeSubmission ? (job.attempts < 2 ? 'retrying' : 'failed') : 'uncertain';
      error = beforeSubmission ? 'SMTP rejected the connection or envelope. Check transport settings.' : 'SMTP delivery could not be confirmed. Check the mail server before retrying.';
    }
  }
  const finished = clock().toISOString();
  tx(db, () => {
    const updated = run(db, 'UPDATE outbox SET state=?,error=?,available_at=?,lease_token=NULL,lease_until=NULL,sent_at=? WHERE id=? AND lease_token=?',
      state, error, new Date(Date.parse(finished) + 30_000 * 2 ** job.attempts).toISOString(), state === 'sent' ? finished : null, job.id, lease);
    if (updated.changes) auditDelivery(db, job, state, finished);
  });
  return true;
}

function auditDelivery(db: Db, job: NoticeJob, state: string, at: string): void {
  const task = one<ScopedTask>(db, 'SELECT * FROM tasks WHERE id=?', job.task_id);
  if (task) run(db, 'INSERT INTO audit VALUES (?,?,?,?,?,?,?,?,?)', id(), task.company_id, task.department_id,
    'outbox-worker', 'notification.' + state, job.id, at, '{}', JSON.stringify({ state }));
}
