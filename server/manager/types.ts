/** Roles assigned to authenticated human users by the office service. */
export type ManagerRole = 'owner' | 'admin' | 'manager' | 'lead' | 'viewer' | 'auditor';

/** Catalog supplied from authenticated records. The Manager also applies its own department filter. */
export interface ManagerScope {
  userId: string;
  companyId: string;
  departmentId?: string | null;
  role: ManagerRole;
  timezone: string;
  departments: readonly { id: string; name: string; archived?: boolean | number }[];
  agents: readonly {
    id: string; name: string; department_id: string; archived?: boolean | number;
    enabled?: boolean | number; capabilities?: readonly string[] | string;
  }[];
  tasks: readonly { id: string; title: string; state: string; department_id: string; agent_id: string | null; version: number }[];
}

/** Schedule data passed to the office scheduler for authoritative validation and persistence. */
export type ManagerSchedule = { timezone: string } & (
  | { mode: 'manual' }
  | { mode: 'once'; run_at: string }
  | { mode: 'daily'; start_time: string; end_time: string }
  | { mode: 'weekdays'; weekdays: number[]; start_time: string; end_time: string }
  | { mode: 'continuous'; interval_seconds: number }
);

interface Assignment {
  type: 'assign_task'; title: string; department_id: string; agent_id: string;
  objective?: string; acceptance?: string; prompt?: string; due_at?: string;
}

/** The complete set of Manager mutations adapters may propose. All identifiers are resolved server-side. */
export type ManagerAction =
  | { type: 'create_company'; name: string }
  | { type: 'create_department'; name: string }
  | { type: 'create_agent'; name: string; department_id: string }
  | (Assignment & (
    | { capability?: undefined; inputs?: undefined }
    | { capability: 'cash_book'; inputs: { amount_paise: number; description: string; book: 'Office Cash Book' } }
    | { capability: 'email_draft'; inputs: { source_id: string } }
    | { capability: 'ai_work'; inputs?: undefined }
  ))
  | { type: 'assign_existing_task'; task_id: string; expected_version: number; agent_id: string }
  | { type: 'edit_task'; task_id: string; expected_version: number; prompt: string }
  | { type: 'reassign_task'; task_id: string; expected_version: number; agent_id: string }
  | { type: 'set_schedule'; task_id: string; expected_version: number; schedule: ManagerSchedule };

/** Human-readable preview that travels with an opaque confirmation ID. */
export interface ActionPreview {
  action: ManagerAction['type'];
  who: string;
  what: string;
  when: string;
}

export type StatusResult = {
  kind: 'status'; summary: string;
  tasks: { id: string; title: string; state: string }[];
};

/** What the Manager returns to a command panel, including read-only and error outcomes. */
export type ManagerResponse =
  | { kind: 'proposal'; id: string; preview: ActionPreview; expires_at: string }
  | StatusResult
  | { kind: 'clarify' | 'unavailable'; message: string };

/** Provider output is only a supported command candidate requiring normal parsing and confirmation. */
export interface CommandProvider {
  translate(request: string): Promise<string | null>;
}

/** Errors with a transport-neutral status for an HTTP or desktop bridge. */
export class ManagerCommandError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ManagerCommandError';
    this.status = status;
  }
}
