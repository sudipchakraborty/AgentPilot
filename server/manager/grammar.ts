import { parseScheduleInstant, WorkerValidationError } from '../worker/schedule.ts';
import type { ManagerSchedule } from './types.ts';

export type Intent =
  | { kind: 'status'; target?: string }
  | { kind: 'create_company' | 'create_department'; name: string }
  | { kind: 'create_agent'; name: string; department: string }
  | { kind: 'assign_task'; title: string; assignee: string }
  | { kind: 'ask_agent'; assignee: string; request: string }
  | { kind: 'assign_existing_task'; task: string; assignee: string }
  | { kind: 'edit_task'; task: string; prompt: string }
  | { kind: 'reassign_task'; task: string; assignee: string }
  | { kind: 'set_schedule'; task: string; schedule: ManagerSchedule }
  | { kind: 'cash_book'; amount: string; description: string; assignee?: string }
  | { kind: 'email_draft'; sourceId: string; assignee?: string };

type CommandMatch = { pattern: RegExp; parse: (parts: RegExpMatchArray) => Intent };

const commandPatterns: readonly CommandMatch[] = [
  { pattern: /^status(?:\s+(.+))?$/iu, parse: p => ({ kind: 'status', target: p[1] }) },
  { pattern: /^(?:স্থিতি|অবস্থা)(?:\s+(.+))?$/u, parse: p => ({ kind: 'status', target: p[1] }) },
  { pattern: /^(.+?)\s+এর\s+(?:অবস্থা|স্থিতি)(?:\s+(?:দেখাও|বলো))?$/u, parse: p => ({ kind: 'status', target: p[1] }) },
  { pattern: /^create company\s+(.+)$/iu, parse: p => ({ kind: 'create_company', name: p[1]! }) },
  { pattern: /^(.+?)\s+নামে কোম্পানি তৈরি (?:করো|করুন)$/u, parse: p => ({ kind: 'create_company', name: p[1]! }) },
  { pattern: /^create department\s+(.+)$/iu, parse: p => ({ kind: 'create_department', name: p[1]! }) },
  { pattern: /^(.+?)\s+নামে বিভাগ তৈরি (?:করো|করুন)$/u, parse: p => ({ kind: 'create_department', name: p[1]! }) },
  { pattern: /^create agent\s+(.+?)\s+in\s+(.+)$/iu, parse: p => ({ kind: 'create_agent', name: p[1]!, department: p[2]! }) },
  { pattern: /^(.+?)\s+বিভাগে\s+(.+?)\s+নামে এজেন্ট তৈরি (?:করো|করুন)$/u, parse: p => ({ kind: 'create_agent', name: p[2]!, department: p[1]! }) },
  { pattern: /^ask\s+(.+?)\s+to\s+([\s\S]+)$/iu, parse: p => ({ kind: 'ask_agent', assignee: p[1]!, request: p[2]! }) },
  { pattern: /^(.+?)\s+কে\s+বলো\s+([\s\S]+)$/u, parse: p => ({ kind: 'ask_agent', assignee: p[1]!, request: p[2]! }) },
  { pattern: /^assign existing\s+(.+?)\s+to\s+(.+)$/iu, parse: p => ({ kind: 'assign_existing_task', task: p[1]!, assignee: p[2]! }) },
  { pattern: /^assign\s+(.+?)\s+to\s+(.+)$/iu, parse: p => ({ kind: 'assign_task', title: p[1]!, assignee: p[2]! }) },
  { pattern: /^(.+?)\s+কাজটি\s+(.+?)\s+কে\s+দাও$/u, parse: p => ({ kind: 'assign_task', title: p[1]!, assignee: p[2]! }) },
  { pattern: /^(?:edit|update)\s+(.+?)\s+prompt\s+to\s+([\s\S]+)$/iu, parse: p => ({ kind: 'edit_task', task: p[1]!, prompt: p[2]! }) },
  { pattern: /^(.+?)\s+এর প্রম্পট বদলে\s+([\s\S]+)\s+করো$/u, parse: p => ({ kind: 'edit_task', task: p[1]!, prompt: p[2]! }) },
  { pattern: /^reassign\s+(.+?)\s+to\s+(.+)$/iu, parse: p => ({ kind: 'reassign_task', task: p[1]!, assignee: p[2]! }) },
  { pattern: /^(.+?)\s+কাজটি\s+(.+?)\s+কে\s+হস্তান্তর করো$/u, parse: p => ({ kind: 'reassign_task', task: p[1]!, assignee: p[2]! }) },
  { pattern: /^add\s+₹\s*([0-9০-৯]+(?:\.[0-9০-৯]{1,2})?)\s+(.+?)\s+expense\s+to\s+Office Cash Book(?:\s+for\s+(.+))?$/iu, parse: p => ({ kind: 'cash_book', amount: p[1]!, description: p[2]!, assignee: p[3] }) },
  { pattern: /^add\s+([0-9]+(?:\.[0-9]{1,2})?)\s+rupees?\s+(.+?)\s+expense\s+to\s+Office Cash Book(?:\s+for\s+(.+))?$/iu, parse: p => ({ kind: 'cash_book', amount: p[1]!, description: p[2]!, assignee: p[3] }) },
  { pattern: /^অফিস ক্যাশ বুকে\s+([0-9০-৯]+(?:\.[0-9০-৯]{1,2})?)\s+টাকা\s+(.+?)\s+খরচ যোগ (?:করো|করুন)$/u, parse: p => ({ kind: 'cash_book', amount: p[1]!, description: p[2]! }) },
  { pattern: /^draft reply for email\s+([\w.:-]+)(?:\s+to\s+(.+))?$/iu, parse: p => ({ kind: 'email_draft', sourceId: p[1]!, assignee: p[2] }) },
];

const weekdays = new Map([
  ['sun', 0], ['sunday', 0], ['রবিবার', 0],
  ['mon', 1], ['monday', 1], ['সোমবার', 1],
  ['tue', 2], ['tuesday', 2], ['মঙ্গলবার', 2],
  ['wed', 3], ['wednesday', 3], ['বুধবার', 3],
  ['thu', 4], ['thursday', 4], ['বৃহস্পতিবার', 4],
  ['fri', 5], ['friday', 5], ['শুক্রবার', 5],
  ['sat', 6], ['saturday', 6], ['শনিবার', 6],
]);

function asciiDigits(value: string) {
  return value.replace(/[০-৯]/gu, digit => String(digit.charCodeAt(0) - '০'.charCodeAt(0)));
}

/** Convert decimal rupees into paise without floating point rounding. */
export function moneyInPaise(value: string) {
  const [whole = '', decimals = ''] = asciiDigits(value).split('.');
  return Number(whole) * 100 + Number(decimals.padEnd(2, '0'));
}

function parseSchedule(text: string, timezone: string): Intent | undefined {
  const request = text.match(/^schedule\s+(.+)$/iu) ?? text.match(/^সময়সূচি\s+(.+)$/u);
  if (!request) return;
  const body = request[1]!;
  const manual = body.match(/^(.+?)\s+(?:manual|ম্যানুয়াল)$/iu);
  if (manual) return { kind: 'set_schedule', task: manual[1]!, schedule: { mode: 'manual', timezone } };

  const once = body.match(/^(.+?)\s+(?:once|একবার)\s+([0-9০-৯-]+)[T ]([0-9০-৯:]+)(Z|[+-]\d{2}:\d{2})?$/iu);
  if (once) {
    const runAt = `${asciiDigits(once[2]!)}T${asciiDigits(once[3]!)}${once[4]?.toUpperCase() ?? ''}`;
    try {
      return { kind: 'set_schedule', task: once[1]!, schedule: { mode: 'once', timezone, run_at: parseScheduleInstant(runAt, timezone) } };
    } catch (error) {
      if (!(error instanceof WorkerValidationError)) throw error;
      return undefined;
    }
  }

  const continuous = body.match(/^(.+?)\s+(?:continuously|continuous|অবিরত)(?:\s+(?:every|প্রতি)\s+([0-9০-৯]+)\s+(?:seconds?|সেকেন্ড))?$/iu);
  if (continuous) {
    const interval = continuous[2] ? Number(asciiDigits(continuous[2])) : 60;
    if (!Number.isSafeInteger(interval) || interval < 15 || interval > 86_400) return;
    return { kind: 'set_schedule', task: continuous[1]!, schedule: { mode: 'continuous', timezone, interval_seconds: interval } };
  }

  const window = body.match(/^(.+?)\s+(daily|weekends|weekdays\s+.+?|প্রতিদিন|সাপ্তাহিক ছুটি|বার\s+.+?)\s+([0-9০-৯:]+)\s*[-–—]\s*([0-9০-৯:]+)$/iu);
  if (!window) return;
  const task = window[1]!;
  const days = window[2]!.toLowerCase();
  const start_time = asciiDigits(window[3]!);
  const end_time = asciiDigits(window[4]!);
  const validTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
  if (!validTime.test(start_time) || !validTime.test(end_time) || start_time === end_time) return;
  if (days === 'daily' || days === 'প্রতিদিন') {
    return { kind: 'set_schedule', task, schedule: { mode: 'daily', timezone, start_time, end_time } };
  }
  const selected = days === 'weekends' || days === 'সাপ্তাহিক ছুটি' ? [0, 6]
    : days.replace(/^(?:weekdays|বার)\s+/u, '').split(/[,/\s]+/u).map(day => weekdays.get(day));
  const unique = [...new Set(selected.filter(day => day !== undefined))].sort();
  if (!unique.length || selected.includes(undefined)) return;
  return { kind: 'set_schedule', task, schedule: { mode: 'weekdays', timezone, weekdays: unique, start_time, end_time } };
}

/** Parse exact allowlisted English or Bengali command syntax. */
export function parseCommand(text: string, timezone: string): Intent | undefined {
  for (const { pattern, parse } of commandPatterns) {
    const match = text.match(pattern);
    if (match) return parse(match);
  }
  return parseSchedule(text, timezone);
}
