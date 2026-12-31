export type Role = 'owner' | 'admin' | 'manager' | 'lead' | 'viewer' | 'auditor';
export type Status = 'draft' | 'assigned' | 'queued' | 'running' | 'blocked' | 'awaiting_review' | 'verified_complete' | 'failed' | 'cancelled';
export interface Viewer { id: string; name: string; role: Role; department_id: string | null; email?: string }
export interface Company { id: string; name: string; timezone: string; manager_name: string; manager_instructions?: string }
export interface Department { id: string; name: string; archived: number | boolean; path?: string }
export interface Employee { id: string; name: string; department_id: string; role: string; instructions: string; availability: string; capabilities: string[]; enabled: number | boolean; archived: number | boolean }
export interface Task {
  id: string; title: string; department_id: string; agent_id: string | null; requester_id: string; owner_id: string;
  objective: string; inputs: object; acceptance: string; priority: string; capability: string; budget_seconds: number;
  due_at: string | null; dependencies: string[]; output_requirements: string; prompt: string; state: Status;
  version: number; assigned_at: string | null; approved_at: string | null; created_at: string; updated_at: string;
}
export interface Schedule {
  task_id: string; mode: 'manual' | 'once' | 'daily' | 'weekdays' | 'continuous'; timezone: string;
  run_at?: string | null; end_at?: string | null; start_time?: string | null; end_time?: string | null;
  weekdays?: number[] | null; interval_seconds?: number | null; paused?: number | boolean; next_run_at?: string | null;
}
export interface Run {
  id: string; task_id: string; state?: string; status?: string; error?: string | null; next_action?: string | null;
  agent_id?: string | null; executor_id?: string | null; assignee_id?: string | null; attempts?: number;
  occurrence_at?: string; scheduled_at?: string; started_at?: string | null; ended_at?: string | null;
  finished_at?: string | null; review_note?: string | null; reviewer_id?: string | null;
  attempts_detail?: { id: string; attempt: number; state: string; started_at: string; finished_at: string | null; error: string | null }[];
}
export interface Evidence { id: string; run_id: string; task_id?: string; kind: string; label?: string; data?: unknown; created_at?: string; checksum?: string; artifact_id?: string }
export interface Artifact { id: string; task_id: string; run_id?: string; name?: string; filename?: string; checksum?: string; sha256?: string }
export interface Draft { id: string; task_id: string; run_id: string; source_id: string; subject: string; body: string; state: 'pending_review' | 'approved' | 'rejected'; version: number }
export interface Notice { id: string; task_id: string; event?: string; title?: string; message?: string; created_at: string; read_at?: string | null }
export interface MailPreview { id: string; task_id: string; event?: string; recipient_email?: string; recipient?: string; subject?: string; body?: string; status?: string; state?: string; created_at?: string; available_at?: string; sent_at?: string; attempts?: number; error?: string }
export interface TaskVersion { version: number; prompt: string; created_at?: string; actor_id?: string }
export interface WorkStep { id: string; run_id: string; task_version: number; status: 'continue' | 'done' | 'blocked'; output: string; note: string; created_at: string }
export interface Handover { id: string; created_at: string; completed: string; remaining: string; blockers: string; original_prompt: string; evidence_ids?: string[]; from_agent_id?: string; to_agent_id?: string }
export interface TaskDetail { task: Task; versions: TaskVersion[]; handovers: Handover[]; schedule: Schedule | null; runs: Run[]; steps: WorkStep[]; evidence: Evidence[]; artifacts: Artifact[]; drafts: Draft[] }
export interface Metric { agent_id: string | null; agent_name?: string; department_id?: string; department_name?: string; [field: string]: string | number | string[] | null | undefined }
export interface Metrics { definitions: Record<string, string> | string[]; rows: Metric[] }
export interface Settings { events: string[]; recipient_ids: string[] }
export interface Worker { online?: boolean; observed_at?: string; last_seen_at?: string; worker_id?: string }
export interface Workspace {
  demo: boolean; users: Viewer[]; accounts: Viewer[]; companies: Company[]; viewer: Viewer; company: Company; departments: Department[]; agents: Employee[];
  tasks: Task[]; schedules: Schedule[]; runs: Run[]; evidence: Evidence[]; drafts: Draft[]; notifications: Notice[];
  outbox: MailPreview[]; metrics?: Metrics; worker: Worker | null; settings: Settings; providers: { ai: boolean; work: string | null; smtp: boolean };
}
export interface Identity { user: string; company: string }
export type Api = ReturnType<typeof createApi>;

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

/** Creates an API client scoped to the selected workspace and optional demo identity. */
export function createApi(identity: Identity) {
  const scope: Record<string, string> = {};
  if (identity.user) scope['x-demo-user'] = identity.user;
  if (identity.company) scope['x-company-id'] = identity.company;

  async function response(path: string, method = 'GET', body?: unknown) {
    const headers = body === undefined ? scope : { ...scope, 'Content-Type': 'application/json' };
    const result = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store' });
    if (!result.ok) {
      const problem = await result.json().catch(() => ({}));
      throw new ApiError(result.status, problem.error || `Request failed (${result.status}).`);
    }
    return result;
  }

  return {
    async request<T = void>(path: string, method?: string, body?: unknown): Promise<T> {
      const result = await response(path, method, body);
      return (result.headers.get('content-type')?.includes('application/json') ? await result.json() : undefined) as T;
    },
    async download(path: string, name: string) {
      const result = await response(path);
      const url = URL.createObjectURL(await result.blob());
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    },
  };
}

export const canManageWork = (role: Role) => ['owner', 'admin', 'manager', 'lead'].includes(role);
export const canManageCompany = (role: Role) => ['owner', 'admin'].includes(role);
export const label = (text?: string | null) => text ? text.replaceAll('_', ' ').replace(/\b\w/g, first => first.toUpperCase()).replace(/\bAi\b/g, 'AI') : '—';
export const isOverdue = (task: Task) => Boolean(task.due_at) && Date.parse(task.due_at!) < Date.now() && !['verified_complete', 'cancelled'].includes(task.state);
/** Work that waits for a person: a review, an answer, a failed run or a ledger approval. */
export const needsYou = (task: Task) => ['awaiting_review', 'blocked', 'failed'].includes(task.state) || (task.capability === 'cash_book' && task.state === 'assigned' && !task.approved_at);

export function duration(seconds: unknown) {
  if (seconds === null || seconds === undefined) return '—';
  const value = Math.round(Number(seconds));
  if (value < 60) return `${value} s`;
  if (value < 3600) return `${Math.floor(value / 60)}m ${value % 60}s`;
  return `${Math.floor(value / 3600)}h ${Math.floor(value % 3600 / 60)}m`;
}
export const errorMessage = (error: unknown) => error instanceof Error ? error.message : 'Something went wrong. Try again.';

export function formatDate(value?: string | null, timezone = 'Asia/Kolkata', includeYear = false) {
  if (!value || Number.isNaN(Date.parse(value))) return '—';
  return new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: includeYear ? 'numeric' : undefined, hour: '2-digit', minute: '2-digit', timeZone: timezone }).format(new Date(value));
}

/** Projects a UTC instant onto the wall clock used by a datetime-local input. */
export function toLocalInput(value?: string | null, timezone = 'Asia/Kolkata') {
  if (!value || Number.isNaN(Date.parse(value))) return '';
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value)).map(part => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
}

/** Resolves a wall-clock date entered in the selected company time zone into UTC. */
export function toInstant(value: string, timezone: string): string | null {
  if (!value) return null;
  const desired = Date.parse(`${value}:00Z`);
  if (!Number.isFinite(desired)) throw new Error('Enter a valid date and time.');
  let candidate = desired;
  for (let pass = 0; pass < 4; pass += 1) {
    const projected = toLocalInput(new Date(candidate).toISOString(), timezone);
    if (projected === value) return new Date(candidate).toISOString();
    candidate += desired - Date.parse(`${projected}:00Z`);
  }
  throw new Error('This wall-clock time does not exist in the selected time zone.');
}
