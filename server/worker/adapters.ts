import { id, one, run, tx, type Db } from '../db.ts';
import { WorkerValidationError } from './schedule.ts';

export interface EvidenceRecord { kind: string; label: string; data: object }

export type AdapterOutcome = { kind: 'evidence'; evidence: EvidenceRecord[] } | { kind: 'no_work'; reason: string };

export interface AdapterContext {
  taskId: string;
  taskVersion: number;
  companyId: string;
  departmentId: string;
  runId: string;
  occurrenceKey: string;
  inputs: string;
  now: string;
}

/** @brief An action runs synchronously inside a fenced SQLite transaction. */
export type ActionAdapter = (db: Db, context: AdapterContext) => AdapterOutcome;

/** @brief A work item needs a human correction; retrying the same input cannot resolve it. */
export class AdapterBlocked extends Error {
  nextAction: string;

  constructor(message: string, nextAction: string) {
    super(message);
    this.nextAction = nextAction;
  }
}

const cashBook = 'Office Cash Book';
const ledgerZone = 'Asia/Kolkata';
const localFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: ledgerZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  second: '2-digit', fractionalSecondDigits: 3, timeZoneName: 'longOffset', hourCycle: 'h23',
});

function localLedgerTimestamp(now: string): string {
  const parts = Object.fromEntries(localFormatter.formatToParts(new Date(now)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}.${parts.fractionalSecond}${parts.timeZoneName.slice(3)}`;
}

function inputObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch {
    // Worker capability inputs use a JSON object with adapter-specific fields.
  }
  throw new AdapterBlocked('The adapter input must be a JSON object.', 'Edit the task inputs and run it again.');
}

function validText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max && !value.includes('\0');
}

/** @brief Write one approved task version to the local INR ledger and read back its monthly total. */
export const cashBookAdapter: ActionAdapter = (db, context) => {
  const { taskId, taskVersion, companyId, departmentId, occurrenceKey, now } = context;
  const { amount_paise, description, book, currency } = inputObject(context.inputs);
  if (typeof amount_paise !== 'number' || !Number.isSafeInteger(amount_paise) || amount_paise <= 0
    || !validText(description, 200) || book !== cashBook || (currency !== undefined && currency !== 'INR')) {
    throw new AdapterBlocked('The Cash Book inputs are invalid.', 'Use a positive integer amount_paise, a description and the Office Cash Book.');
  }
  const actionKey = `${taskId}:cash-book:${taskVersion}`;
  const written = one<{ occurrence_key: string }>(db,
    'SELECT occurrence_key FROM ledger_entries WHERE company_id=? AND department_id=? AND action_key=?', companyId, departmentId, actionKey);
  if (written && written.occurrence_key !== occurrenceKey) {
    return { kind: 'no_work', reason: 'This approved task version already has a Cash Book entry.' };
  }
  const local = localLedgerTimestamp(now);
  const month = local.slice(0, 7);
  run(db, `INSERT INTO ledger_entries(id,company_id,department_id,task_id,occurrence_key,action_key,book,description,
      amount_paise,currency,occurred_at,local_timestamp,time_zone,month)
    VALUES (?,?,?,?,?,?,?,?,?,'INR',?,?,?,?) ON CONFLICT(action_key) DO NOTHING`,
  id(), companyId, departmentId, taskId, occurrenceKey, actionKey, book, description.trim(), amount_paise, now, local, ledgerZone, month);
  const entry = one<{ id: string; month: string; amount_paise: number }>(db, `SELECT id,book,description,amount_paise,
    currency,occurred_at,local_timestamp,time_zone,month FROM ledger_entries
    WHERE company_id=? AND department_id=? AND action_key=?`, companyId, departmentId, actionKey);
  if (!entry || entry.amount_paise !== amount_paise) throw new Error('The ledger entry could not be read back.');
  run(db, `INSERT INTO ledger_monthly_totals(company_id,department_id,book,month,total_paise,entries)
    SELECT company_id,department_id,book,month,SUM(amount_paise),COUNT(*) FROM ledger_entries
    WHERE company_id=? AND department_id=? AND book=? AND month=? GROUP BY company_id,department_id,book,month
    ON CONFLICT(company_id,department_id,book,month) DO UPDATE SET total_paise=excluded.total_paise,entries=excluded.entries`,
  companyId, departmentId, book, entry.month);
  const monthly_total = one(db, `SELECT month,total_paise,entries FROM ledger_monthly_totals
    WHERE company_id=? AND department_id=? AND book=? AND month=?`, companyId, departmentId, book, entry.month);
  if (!monthly_total) throw new Error('The ledger monthly total could not be read back.');
  return { kind: 'evidence', evidence: [{ kind: 'ledger_readback', label: 'Office Cash Book readback', data: { entry, monthly_total } }] };
};

export interface SimulatedEmail { department_id: string; source_id: string; sender: string; subject: string; body: string }

/** @brief Accept a validated local fixture, preserving the first payload for each stable source ID. */
export function putSimulatedEmail(db: Db, companyId: string, input: unknown, now: string) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new WorkerValidationError('An email fixture is required.');
  const { department_id, source_id, sender, subject, body } = input as Partial<SimulatedEmail>;
  if (!validText(department_id, 200) || !validText(source_id, 200) || !validText(sender, 320) || /[\r\n]/.test(sender)
    || !validText(subject, 300) || /[\r\n]/.test(subject) || typeof body !== 'string' || body.length > 20_000) {
    throw new WorkerValidationError('The fixture needs a department, source ID, sender, single-line subject and text body.');
  }
  return tx(db, () => {
    const withinDepartment = one(db, 'SELECT id FROM departments WHERE company_id=? AND id=? AND archived=0', companyId, department_id);
    if (!withinDepartment) throw new WorkerValidationError('Select an active department in this company.');
    const sourceId = source_id.trim();
    const result = run(db, `INSERT INTO simulated_emails(company_id,department_id,source_id,sender,subject,body,received_at)
      VALUES (?,?,?,?,?,?,?) ON CONFLICT(company_id,department_id,source_id) DO NOTHING`,
    companyId, department_id, sourceId, sender.trim(), subject.trim(), body, now);
    return { source_id: sourceId, inserted: Number(result.changes) > 0 };
  });
}

/** @brief Create a local review draft for a single matching, previously unhandled source message. */
export const emailDraftAdapter: ActionAdapter = (db, context) => {
  const { companyId, departmentId, taskId, runId, now } = context;
  const { source_id, subject_contains } = inputObject(context.inputs);
  const exact = typeof source_id === 'string' && validText(source_id, 200);
  const filter = typeof subject_contains === 'string' && validText(subject_contains, 300);
  if (exact === filter || (source_id !== undefined && !exact) || (subject_contains !== undefined && !filter)) {
    throw new AdapterBlocked('Choose a source_id or a subject_contains filter.', 'Edit the local email draft task inputs and try again.');
  }
  const match = exact ? 'm.source_id=?' : 'instr(lower(m.subject),lower(?))>0';
  const source = one<SimulatedEmail>(db, `SELECT m.source_id,m.subject FROM simulated_emails m
    WHERE m.company_id=? AND m.department_id=? AND ${match} AND NOT EXISTS (SELECT 1 FROM reply_drafts d
      WHERE d.company_id=m.company_id AND d.department_id=m.department_id AND d.source_id=m.source_id)
    ORDER BY m.received_at,m.source_id LIMIT 1`, companyId, departmentId, String(exact ? source_id : subject_contains).trim());
  if (!source) return { kind: 'no_work', reason: 'No unhandled local email matched this poll.' };
  const draftId = id();
  const subject = /^re:/i.test(source.subject) ? source.subject : `Re: ${source.subject}`;
  run(db, `INSERT INTO reply_drafts(id,task_id,run_id,company_id,department_id,source_id,subject,body,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, draftId, taskId, runId, companyId, departmentId, source.source_id, subject,
  'Hello,\n\nThank you for your message. We are reviewing your request and will follow up.\n\nOffice team', now, now);
  const draft = one(db, 'SELECT id,source_id,subject,state FROM reply_drafts WHERE id=? AND company_id=?', draftId, companyId);
  if (!draft) throw new Error('The saved reply draft could not be read back.');
  return { kind: 'evidence', evidence: [{ kind: 'reply_draft', label: 'Local reply draft', data: { draft } }] };
};

/** @brief Only these local actions are callable by default; their inputs are validated after claim. */
export const actionAdapters: Readonly<Record<string, ActionAdapter>> = Object.freeze({
  cash_book: cashBookAdapter,
  email_draft: emailDraftAdapter,
});
