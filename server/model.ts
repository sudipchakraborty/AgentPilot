export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type Body = Record<string, unknown>;
export const roles = ['owner', 'admin', 'manager', 'lead', 'viewer', 'auditor'] as const;
export type Role = typeof roles[number];
export type Viewer = { id: string; company_id: string; department_id: string | null; name: string; email: string; role: Role };
export type Company = { id: string; name: string; timezone: string; manager_id: string; manager_name: string; manager_instructions: string };
export type Department = { id: string; company_id: string; name: string; archived: number };
export type Agent = { id: string; company_id: string; department_id: string; name: string; role: string; capabilities: string[]; instructions: string; availability: string; enabled: number; archived: number };
export type Task = {
  id: string; company_id: string; department_id: string; agent_id: string | null; requester_id: string; owner_id: string;
  title: string; objective: string; inputs: Record<string, Json>; acceptance: string; priority: string; capability: string;
  budget_seconds: number; due_at: string | null; assigned_at: string | null; state: string; approved_at: string | null;
  version: number; dependencies: string[]; output_requirements: string; created_at: string; updated_at: string; prompt: string;
};
export type TaskRow = Omit<Task, 'inputs' | 'dependencies'> & { inputs: string; dependencies: string };
export type Clock = () => Date;
export const systemClock: Clock = () => new Date();

export class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export const bad = (message: string): never => { throw new HttpError(400, message); };
export const conflict = (message: string): never => { throw new HttpError(409, message); };
export function found<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new HttpError(404, label + ' not found.');
  return value;
}

/** Validate a structured JSON object for the API boundary. */
export function bodyOf(value: unknown, label = 'Body'): Body {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return bad(label + ' must be an object.');
  return value as Body;
}

export function stringOf(value: unknown, label: string, limit = 200, required = true): string {
  if (typeof value !== 'string' || value.length > limit || value.includes('\0') || (required && !value.trim())) {
    return bad(label + ' must be ' + (required ? 'non-empty ' : '') + 'text up to ' + limit + ' characters.');
  }
  return value;
}

export function listOf(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length > 1000) return bad(label + ' must be an array of up to 1,000 values.');
  return [...new Set(value.map(item => stringOf(item, label).trim()))];
}

export function enumOf<const T extends readonly string[]>(value: unknown, choices: T, label: string): T[number] {
  if (typeof value !== 'string' || !choices.includes(value)) return bad('Invalid ' + label + '. Choose ' + choices.join(', ') + '.');
  return value as T[number];
}

export function boolOf(value: unknown, label: string): number {
  if (value === true || value === 1) return 1;
  if (value === false || value === 0) return 0;
  return bad(label + ' must be true or false.');
}

export function intOf(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) return bad(label + ' is outside the supported range.');
  return value;
}

export function instantOf(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T.+(?:Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))) {
    return bad(label + ' must be an ISO date and time with an offset.');
  }
  return new Date(value).toISOString();
}

export function timezoneOf(value: unknown): string {
  const zone = stringOf(value, 'Time zone', 100);
  try {
    if (/^[+-]/.test(zone)) throw new RangeError('Use a named time zone.');
    new Intl.DateTimeFormat('en', { timeZone: zone });
  } catch {
    return bad('Use a valid IANA time zone.');
  }
  return zone;
}

/** Department-scoped identities retain their scope for reading and mutation alike. */
export function canSee(viewer: Viewer, companyId: string, departmentId: string | null): boolean {
  return viewer.company_id === companyId && (!viewer.department_id || viewer.department_id === departmentId);
}

export function requireRole(viewer: Viewer, allowed: readonly Role[]): void {
  if (!allowed.includes(viewer.role)) throw new HttpError(403, 'Your role does not allow this action.');
}

export const organizationRoles = ['owner', 'admin'] as const;
export const workRoles = ['owner', 'admin', 'manager', 'lead'] as const;
export const userColumns = 'id,company_id,department_id,name,email,role';
