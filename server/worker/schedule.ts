import { one, run, tx, type Db } from '../db.ts';

export type ScheduleMode = 'manual' | 'once' | 'daily' | 'weekdays' | 'continuous';

export interface Schedule {
  task_id: string;
  mode: ScheduleMode;
  timezone: string;
  run_at: string | null;
  end_at: string | null;
  start_time: string | null;
  end_time: string | null;
  weekdays: string;
  interval_seconds: number | null;
  paused: number;
  next_run_at: string | null;
  last_checked_at: string | null;
  updated_at: string;
}

/** @brief A user-supplied work request could not be scheduled. */
export class WorkerValidationError extends Error {
  status: number;
  statusCode: number;

  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
    this.statusCode = status;
  }
}

const dayMs = 86_400_000;
const defaultPollSeconds = 60;
const defaultOneTimeWindow = 15 * 60_000;
const wallFormatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timezone: string): Intl.DateTimeFormat {
  const stored = wallFormatters.get(timezone);
  if (stored) return stored;
  try {
    const value = new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
    wallFormatters.set(timezone, value);
    return value;
  } catch {
    throw new WorkerValidationError('Use a valid IANA time zone, such as Asia/Kolkata.');
  }
}

function wallTime(instant: number, timezone: string): number {
  const fields = Object.fromEntries(formatter(timezone).formatToParts(instant).map(part => [part.type, +part.value]));
  return Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute, fields.second);
}

function localDay(instant: number, timezone: string): number {
  return Math.floor(wallTime(instant, timezone) / dayMs) * dayMs;
}

function minuteOffset(time: string): number {
  const [hours, minutes] = time.split(':').map(Number);
  return (60 * hours + minutes) * 60_000;
}

function toInstant(wall: number, timezone: string): number {
  const milliseconds = ((wall % 1000) + 1000) % 1000;
  const second = wall - milliseconds;
  // Sample both offsets at a daylight saving boundary. Repeated times use the earlier instant.
  const candidates = [second - 2 * dayMs, second, second + 2 * dayMs].map(sample => {
    const instant = second + sample - wallTime(sample, timezone);
    return { instant, local: wallTime(instant, timezone) };
  });
  const exact = candidates.filter(candidate => candidate.local === second);
  if (exact.length) return Math.min(...exact.map(candidate => candidate.instant)) + milliseconds;
  const after = candidates.filter(candidate => candidate.local > second).sort((a, b) => a.local - b.local);
  return after[0].instant + milliseconds;
}

function iso(value: number): string { return new Date(value).toISOString(); }

/** @brief Normalize an ISO instant or local wall time in the given time zone to UTC. */
export function parseScheduleInstant(value: unknown, timezone: string, field = 'Date and time'): string {
  const match = typeof value === 'string' && /^(\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?)(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/.exec(value);
  if (!match) {
    throw new WorkerValidationError(`${field} must use ISO 8601 local time or include an explicit offset.`);
  }
  const local = Date.parse(`${match[1]}Z`);
  if (!Number.isFinite(local) || iso(local).slice(0, 10) !== match[1].slice(0, 10)) {
    throw new WorkerValidationError(`${field} is not a valid date and time.`);
  }
  return iso(match[2] ? Date.parse(match[0]) : toInstant(local, timezone));
}

function hhmm(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new WorkerValidationError(`${field} must use 24-hour HH:mm.`);
  }
  return value;
}

function recurringWindow(schedule: Schedule, day: number) {
  const start = minuteOffset(schedule.start_time!);
  const end = minuteOffset(schedule.end_time!);
  const duration = end > start ? end - start : dayMs + end - start;
  const opens = toInstant(day + start, schedule.timezone);
  const closes = toInstant(day + start + duration, schedule.timezone);
  return { opens, closes: closes <= opens ? opens + duration : closes };
}

function nextRecurring(schedule: Schedule, after: number, includeOpen: boolean): string {
  const today = localDay(after, schedule.timezone);
  const weekdays: number[] = JSON.parse(schedule.weekdays);
  // Start with yesterday to allow the open portion of an overnight window.
  for (let days = -1; days < 8; days++) {
    const day = today + days * dayMs;
    if (schedule.mode === 'weekdays' && !weekdays.includes(new Date(day).getUTCDay())) continue;
    const { opens, closes } = recurringWindow(schedule, day);
    if (opens >= after || (includeOpen && closes > after)) return iso(opens);
  }
  throw new Error('A recurring schedule must contain a valid weekday.');
}

/** @brief Compute the closing instant and following cursor for a persisted schedule occurrence. */
export function occurrenceWindow(schedule: Schedule, scheduled: string, now: string) {
  const cursor = Date.parse(scheduled);
  switch (schedule.mode) {
    case 'once':
      return { end: schedule.end_at!, next: null };
    case 'continuous': {
      const interval = schedule.interval_seconds! * 1000;
      const intervalsElapsed = Math.floor((Date.parse(now) - cursor) / interval);
      return { end: iso(cursor + interval), next: iso(cursor + (intervalsElapsed + 1) * interval) };
    }
    default: {
      const { closes } = recurringWindow(schedule, localDay(cursor, schedule.timezone));
      return { end: iso(closes), next: nextRecurring(schedule, cursor + 1, false) };
    }
  }
}

/** @brief Save a validated schedule and return its persisted cursor and local-time rules. */
export function setSchedule(db: Db, taskId: string, input: unknown, now: string): Schedule {
  return tx(db, () => saveSchedule(db, taskId, input, now));
}

function saveSchedule(db: Db, taskId: string, input: unknown, now: string): Schedule {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new WorkerValidationError('A schedule object is required.');
  if (!one(db, 'SELECT id FROM tasks WHERE id=?', taskId)) throw new WorkerValidationError('Task not found.', 404);
  const current = one<Schedule>(db, 'SELECT * FROM schedules WHERE task_id=?', taskId);
  const patch = input as Record<string, unknown>;
  const source: Record<string, unknown> = { ...current, weekdays: current ? JSON.parse(current.weekdays) : undefined, ...patch };
  const mode = source.mode ?? 'manual';
  if (mode !== 'manual' && mode !== 'once' && mode !== 'daily' && mode !== 'weekdays' && mode !== 'continuous') {
    throw new WorkerValidationError('Choose manual, once, daily, weekdays or continuous.');
  }
  const timezone = source.timezone ?? 'Asia/Kolkata';
  if (typeof timezone !== 'string' || !timezone || /^[+-]/.test(timezone)) throw new WorkerValidationError('A named time zone is required.');
  formatter(timezone);
  const paused = source.paused ?? false;
  if (paused !== true && paused !== false && paused !== 0 && paused !== 1) throw new WorkerValidationError('Paused must be true or false.');
  const schedule: Schedule = {
    task_id: taskId, mode, timezone, run_at: null, end_at: null, start_time: null, end_time: null,
    weekdays: '[]', interval_seconds: null, paused: Number(paused), next_run_at: null,
    last_checked_at: current?.last_checked_at ?? null, updated_at: now,
  };
  if (mode === 'once') {
    schedule.run_at = parseScheduleInstant(source.run_at, timezone, 'Start');
    const start = Date.parse(schedule.run_at);
    const end = Object.hasOwn(patch, 'end_at') ? patch.end_at : current?.run_at === schedule.run_at ? current.end_at : null;
    schedule.end_at = end == null || end === '' ? iso(start + defaultOneTimeWindow) : parseScheduleInstant(end, timezone, 'End');
    if (schedule.end_at <= schedule.run_at) throw new WorkerValidationError('End must follow start.');
    const alreadyRecorded = one(db, 'SELECT id FROM runs WHERE occurrence_key=?', scheduledKey(taskId, schedule.run_at));
    schedule.next_run_at = alreadyRecorded ? null : schedule.run_at;
  }
  if (mode === 'daily' || mode === 'weekdays') {
    schedule.start_time = hhmm(source.start_time, 'Window start');
    schedule.end_time = hhmm(source.end_time, 'Window end');
    if (schedule.start_time === schedule.end_time) throw new WorkerValidationError('Window start and end must differ.');
    if (mode === 'weekdays') {
      const weekdays = source.weekdays;
      if (!Array.isArray(weekdays) || !weekdays.length || weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)) {
        throw new WorkerValidationError('Select at least one weekday. Sunday is 0 and Saturday is 6.');
      }
      schedule.weekdays = JSON.stringify([...new Set(weekdays)].sort());
    }
    schedule.next_run_at = nextRecurring(schedule, Date.parse(now), true);
  }
  if (mode === 'continuous') {
    const interval = source.interval_seconds ?? defaultPollSeconds;
    if (typeof interval !== 'number' || !Number.isInteger(interval) || interval < 15 || interval > 86_400) {
      throw new WorkerValidationError('Polling interval must be 15 to 86,400 whole seconds.');
    }
    schedule.interval_seconds = interval;
    schedule.next_run_at = current?.mode === mode && !current.paused && current.interval_seconds === interval
      ? current.next_run_at ?? now : now;
  }
  db.prepare(`
    INSERT INTO schedules(task_id,mode,timezone,run_at,end_at,start_time,end_time,weekdays,interval_seconds,
      paused,next_run_at,last_checked_at,updated_at)
    VALUES (@task_id,@mode,@timezone,@run_at,@end_at,@start_time,@end_time,@weekdays,@interval_seconds,
      @paused,@next_run_at,@last_checked_at,@updated_at)
    ON CONFLICT(task_id) DO UPDATE SET mode=excluded.mode,timezone=excluded.timezone,run_at=excluded.run_at,
      end_at=excluded.end_at,start_time=excluded.start_time,end_time=excluded.end_time,weekdays=excluded.weekdays,
      interval_seconds=excluded.interval_seconds,paused=excluded.paused,next_run_at=excluded.next_run_at,
      last_checked_at=excluded.last_checked_at,updated_at=excluded.updated_at
  `).run({ ...schedule });
  return schedule;
}

/** @brief A schedule occurrence is stable across edits, restarts and retries. */
export function scheduledKey(taskId: string, scheduled: string): string { return `${taskId}:scheduled:${scheduled}`; }

/** @brief Advance the durable schedule cursor after recording its occurrence. */
export function advanceSchedule(db: Db, taskId: string, next: string | null, now: string) {
  run(db, 'UPDATE schedules SET next_run_at=?,last_checked_at=? WHERE task_id=?', next, now, taskId);
}
