import { moneyInPaise, type Intent } from './grammar.ts';
import { ManagerCommandError, type ActionPreview, type ManagerAction, type ManagerScope, type StatusResult } from './types.ts';

type Department = ManagerScope['departments'][number];
type Agent = ManagerScope['agents'][number];
type Task = ManagerScope['tasks'][number];
type Catalog = Pick<ManagerScope, 'departments' | 'agents' | 'tasks'>;

const mutableRoles = new Set(['owner', 'admin', 'manager', 'lead']);
const days = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function reject(message: string, status = 400): never {
  throw new ManagerCommandError(status, message);
}

function clean(value: string) {
  const text = value.trim();
  if ((text.startsWith('"') && text.endsWith('"')) || (text.startsWith('“') && text.endsWith('”'))) {
    return text.slice(1, -1).trim();
  }
  return text;
}

function field(value: string, name: string, max = 160) {
  const text = clean(value);
  if (!text || text.length > max || /[\r\n\u0000-\u001F]/u.test(text)) {
    reject(`Enter ${name} using 1–${max} characters on one line.`);
  }
  return text;
}

function key(text: string) {
  return text.normalize('NFKC').toLocaleLowerCase('en-IN');
}

function matches(value: string, name: string, id: string) {
  return value.startsWith('#') ? id === value.slice(1) : key(name) === key(value);
}

/** Narrow the supplied catalog before any name matching or choices are shown. */
export function scopedCatalog(scope: ManagerScope): Catalog {
  const visible = (id: string) => scope.departmentId ? id === scope.departmentId : scope.role !== 'lead';
  return {
    departments: scope.departments.filter(department => visible(department.id)),
    agents: scope.agents.filter(agent => visible(agent.department_id)),
    tasks: scope.tasks.filter(task => visible(task.department_id)),
  };
}

function departmentName(catalog: Catalog, departmentId: string) {
  return catalog.departments.find(department => department.id === departmentId)?.name ?? 'Department';
}

function choose<T>(records: readonly T[], description: string, label: (record: T) => string): T {
  if (records.length === 1) return records[0]!;
  if (!records.length) reject(`No ${description} is available in this workspace scope. Check the name or use its #ID.`);
  reject(`Which ${description}? Choose a department or use an exact #ID. ${records.slice(0, 12).map(label).join(' • ')}`);
}

function findDepartment(catalog: Catalog, name: string, activeOnly = true) {
  return choose(catalog.departments.filter(department => (!activeOnly || !department.archived)
    && matches(clean(name), department.name, department.id)), 'department', department => `${department.name} #${department.id}`);
}

function qualified(text: string) {
  if (text.startsWith('"') && text.endsWith('"') && !text.slice(1, -1).includes('"')) return { name: clean(text) };
  const parts = text.match(/^(.+)\s+(?:in|বিভাগে)\s+(.+)$/iu);
  return parts ? { name: clean(parts[1]!), department: parts[2]! } : { name: clean(text) };
}

function findNamed<T extends { id: string; department_id: string }>(catalog: Catalog, records: readonly T[], target: string, label: string, nameOf: (record: T) => string) {
  const { name, department } = qualified(target);
  const departmentId = department && findDepartment(catalog, department, false).id;
  return choose(records.filter(record => (!departmentId || record.department_id === departmentId) && matches(name, nameOf(record), record.id)),
    label, record => `${nameOf(record)} in ${departmentName(catalog, record.department_id)} #${record.id}`);
}

function findAgent(catalog: Catalog, target: string, activeOnly = true) {
  const agents = activeOnly ? catalog.agents.filter(active) : catalog.agents;
  return findNamed(catalog, agents, target, 'employee agent', agent => agent.name);
}

function findTask(catalog: Catalog, target: string) {
  return findNamed(catalog, catalog.tasks, target, 'task', task => task.title);
}

function active(agent: Agent) {
  return !agent.archived && agent.enabled !== false && agent.enabled !== 0;
}

function supports(agent: Agent, capability: string) {
  if (Array.isArray(agent.capabilities)) return agent.capabilities.includes(capability);
  if (typeof agent.capabilities === 'string') {
    try {
      const values: unknown = JSON.parse(agent.capabilities);
      return Array.isArray(values) && values.includes(capability);
    } catch { return false; }
  }
  return false;
}

function eligible(catalog: Catalog, agent: Agent, capability?: string) {
  return active(agent) && catalog.departments.some(department => department.id === agent.department_id && !department.archived)
    && (!capability || supports(agent, capability));
}

function employeeForCapability(catalog: Catalog, capability: string, target?: string) {
  if (target) {
    const agent = findAgent(catalog, target);
    if (!eligible(catalog, agent, capability)) reject(`That employee lacks the ${capability} capability in an active department.`);
    return agent;
  }
  return choose(catalog.agents.filter(agent => eligible(catalog, agent, capability)), `employee agent with the ${capability} capability`,
    agent => `${agent.name} in ${departmentName(catalog, agent.department_id)} #${agent.id}`);
}

function authorize(scope: ManagerScope, action: ManagerAction['type']) {
  if (!mutableRoles.has(scope.role)) reject('Your role is read-only. Status commands are available.', 403);
  if (action === 'create_company' && scope.role !== 'owner') reject('Only an Owner can create a company.', 403);
  if (action === 'create_department' && scope.role !== 'owner' && scope.role !== 'admin') {
    reject('An Owner or Admin can create a department.', 403);
  }
}

function status(catalog: Catalog, raw?: string): StatusResult {
  let records = catalog.tasks;
  let subject = 'this workspace scope';
  if (raw) {
    const explicit = raw.match(/^(task|agent|department)\s+(.+)$/iu);
    const target = explicit ? explicit[2]! : raw;
    const category = explicit?.[1]?.toLowerCase();
    if (category === 'department') {
      const department = findDepartment(catalog, target, false);
      subject = department.name;
      records = records.filter(task => task.department_id === department.id);
    } else if (category === 'task') {
      const task = findTask(catalog, target);
      subject = task.title;
      records = [task];
    } else if (category === 'agent') {
      const agent = findAgent(catalog, target, false);
      subject = agent.name;
      records = records.filter(task => task.agent_id === agent.id);
    } else {
      const { name, department } = qualified(target);
      const departmentId = department && findDepartment(catalog, department, false).id;
      const visible = (record: { department_id: string }) => !departmentId || departmentId === record.department_id;
      const possible: { name: string; id: string; label: string; records: readonly Task[] }[] = [
        ...catalog.agents.filter(agent => visible(agent) && matches(name, agent.name, agent.id)).map(agent => ({ name: agent.name, id: agent.id,
          label: `agent in ${departmentName(catalog, agent.department_id)}`, records: records.filter(task => task.agent_id === agent.id) })),
        ...catalog.tasks.filter(task => visible(task) && matches(name, task.title, task.id)).map(task => ({ name: task.title, id: task.id,
          label: `task in ${departmentName(catalog, task.department_id)}`, records: [task] })),
        ...catalog.departments.filter(dept => !departmentId && matches(name, dept.name, dept.id)).map(dept => ({ name: dept.name, id: dept.id,
          label: 'department', records: records.filter(task => task.department_id === dept.id) })),
      ];
      const chosen = choose(possible, 'status target', entry => `${entry.name} (${entry.label}) #${entry.id}`);
      subject = chosen.name;
      records = chosen.records;
    }
  }
  const count = records.length;
  const totals = new Map<string, number>();
  for (const task of records) totals.set(task.state, (totals.get(task.state) ?? 0) + 1);
  const breakdown = [...totals].map(([state, total]) => `${total} ${state.replaceAll('_', ' ')}`).join(', ');
  return {
    kind: 'status', summary: count ? `${count} ${count === 1 ? 'task' : 'tasks'} for ${subject}. ${breakdown}.` : `No tasks for ${subject}.`,
    tasks: records.map(({ id, title, state }) => ({ id, title, state })),
  };
}

function scheduledWhen(schedule: Extract<ManagerAction, { type: 'set_schedule' }>['schedule']) {
  switch (schedule.mode) {
    case 'manual': return 'Manual start from the task workspace';
    case 'once': {
      const localTime = new Intl.DateTimeFormat('en-GB', { timeZone: schedule.timezone, dateStyle: 'medium', timeStyle: 'short' })
        .format(new Date(schedule.run_at));
      return `Once at ${localTime} (${schedule.timezone})`;
    }
    case 'continuous': return `Every ${schedule.interval_seconds} seconds while the worker is online (${schedule.timezone})`;
    case 'daily': return `Daily ${schedule.start_time}–${schedule.end_time} (${schedule.timezone})`;
    case 'weekdays': return `${schedule.weekdays.map(day => days[day]).join(', ')} ${schedule.start_time}–${schedule.end_time} (${schedule.timezone})`;
  }
}

type Resolved = { action: ManagerAction; preview: ActionPreview };

function proposal(action: ManagerAction, who: string, what: string, when = 'When you confirm'): Resolved {
  return { action, preview: { action: action.type, who, what, when } };
}

function assignment(catalog: Catalog, agent: Agent, title: string): Extract<ManagerAction, { type: 'assign_task' }> {
  if (!eligible(catalog, agent)) reject('Select an enabled employee in an active department.');
  return { type: 'assign_task', title, department_id: agent.department_id, agent_id: agent.id };
}

/** Resolve user-provided names against the scoped catalog before creating a proposal. */
export function resolveCommand(intent: Intent, scope: ManagerScope): StatusResult | Resolved {
  const catalog = scopedCatalog(scope);
  const who = (agent: Agent) => `${agent.name} · ${departmentName(catalog, agent.department_id)}`;
  if (intent.kind === 'status') return status(catalog, intent.target);
  authorize(scope, intent.kind === 'ask_agent' || intent.kind === 'cash_book' || intent.kind === 'email_draft' ? 'assign_task' : intent.kind);
  switch (intent.kind) {
    case 'create_company': {
      const name = field(intent.name, 'a company name');
      return proposal({ type: 'create_company', name }, name, `Create company ${name}`);
    }
    case 'create_department': {
      const name = field(intent.name, 'a department name');
      return proposal({ type: 'create_department', name }, name, `Create department ${name}`);
    }
    case 'create_agent': {
      const department = findDepartment(catalog, intent.department);
      const name = field(intent.name, 'an employee name');
      return proposal({ type: 'create_agent', name, department_id: department.id }, `${name} · ${department.name}`, `Create employee agent ${name}`);
    }
    case 'assign_task': {
      const agent = findAgent(catalog, intent.assignee);
      const title = field(intent.title, 'a task title');
      return proposal(assignment(catalog, agent, title), who(agent), `Assign task ${title}`);
    }
    case 'ask_agent': {
      const agent = employeeForCapability(catalog, 'ai_work', intent.assignee);
      const prompt = intent.request.trim();
      if (!prompt || prompt.length > 12_000 || prompt.includes('\u0000')) reject('Enter a request between 1 and 12,000 characters.');
      const line = prompt.split(/\r?\n/u)[0]!;
      const title = field(line.length > 80 ? line.slice(0, 79).trimEnd() + '…' : line, 'a request');
      return proposal({ ...assignment(catalog, agent, title), capability: 'ai_work', inputs: undefined, prompt }, who(agent), `AI task: ${prompt}`,
        'Starts when you confirm. You review the result.');
    }
    case 'cash_book': {
      const agent = employeeForCapability(catalog, 'cash_book', intent.assignee);
      const amount_paise = moneyInPaise(intent.amount);
      if (!Number.isSafeInteger(amount_paise) || amount_paise < 1) reject('Enter a positive expense amount in rupees and paise.');
      const description = field(intent.description, 'an expense description');
      const amount = `₹${(amount_paise / 100).toFixed(2)}`;
      return proposal({ ...assignment(catalog, agent, `${description} expense · ${amount}`),
        capability: 'cash_book', inputs: { amount_paise, description, book: 'Office Cash Book' },
        objective: `Record the ${description} expense in the local Office Cash Book.`, acceptance: 'Read back the ledger entry and the recalculated month total.' },
      who(agent), `Assign ${amount} for ${description} in the local Office Cash Book`, 'Assign on confirmation. Run after approval.');
    }
    case 'email_draft': {
      const agent = employeeForCapability(catalog, 'email_draft', intent.assignee);
      const source_id = field(intent.sourceId, 'a simulated email ID');
      return proposal({ ...assignment(catalog, agent, `Review reply draft · ${source_id}`), capability: 'email_draft', inputs: { source_id },
        objective: `Prepare an editable reply to simulated email ${source_id}.`, acceptance: 'Read back the draft and source ID for review.' },
      who(agent), `Assign a local reply draft for simulated email ${source_id}`, 'Assign on confirmation. Review the draft after the run.');
    }
    case 'edit_task': {
      const task = findTask(catalog, intent.task);
      const prompt = intent.prompt.trim();
      if (!prompt || prompt.length > 12_000 || prompt.includes('\u0000')) reject('Enter a prompt between 1 and 12,000 characters.');
      return proposal({ type: 'edit_task', task_id: task.id, expected_version: task.version, prompt }, task.title,
        `Update prompt from version ${task.version}: ${prompt}`);
    }
    case 'assign_existing_task':
    case 'reassign_task': {
      const task = findTask(catalog, intent.task);
      const agent = findAgent(catalog, intent.assignee);
      if (task.department_id !== agent.department_id) reject('Choose an employee in the task’s department.');
      if (!eligible(catalog, agent)) reject('Select an enabled employee in an active department.');
      if (intent.kind === 'assign_existing_task') {
        if (task.agent_id || task.state !== 'draft') reject('Choose an unassigned draft, or use a handover for an existing assignment.');
        return proposal({ type: 'assign_existing_task', task_id: task.id, expected_version: task.version, agent_id: agent.id }, who(agent), `Assign draft ${task.title}`);
      }
      if (task.agent_id === agent.id) reject('This employee already owns the assignment.');
      return proposal({ type: 'reassign_task', task_id: task.id, expected_version: task.version, agent_id: agent.id }, who(agent), `Hand over ${task.title}`);
    }
    case 'set_schedule': {
      const task = findTask(catalog, intent.task);
      return proposal({ type: 'set_schedule', task_id: task.id, expected_version: task.version, schedule: intent.schedule }, task.title,
        `Set schedule for ${task.title}`, scheduledWhen(intent.schedule));
    }
  }
}

/** Revalidate approved IDs and task versions using the current scope before dispatch. */
export function validateConfirmation(scope: ManagerScope, action: ManagerAction) {
  authorize(scope, action.type);
  const catalog = scopedCatalog(scope);
  if ('department_id' in action && !catalog.departments.some(dept => dept.id === action.department_id && !dept.archived)) {
    reject('This department is no longer available. Build a new proposal.', 409);
  }
  let task: Task | undefined;
  if ('task_id' in action) {
    task = catalog.tasks.find(record => record.id === action.task_id);
    if (!task || task.version !== action.expected_version) reject('The task changed or is unavailable. Build a new proposal.', 409);
    if (action.type === 'assign_existing_task' && (task.agent_id || task.state !== 'draft')) reject('The draft is already assigned or unavailable.', 409);
  }
  if ('agent_id' in action) {
    const agent = catalog.agents.find(record => record.id === action.agent_id);
    const departmentId = action.type === 'assign_task' ? action.department_id : task?.department_id;
    const capability = action.type === 'assign_task' ? action.capability : undefined;
    if (!agent || agent.department_id !== departmentId || !eligible(catalog, agent, capability)) {
      reject('The proposed employee is no longer eligible. Build a new proposal.', 409);
    }
  }
}
