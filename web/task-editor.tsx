import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { type Api, type Schedule, type Task, type Workspace, errorMessage, label, toInstant, toLocalInput } from './api.ts';
import { Dialog, ErrorBox, Field } from './components.tsx';

type Submit = (form: FormData) => Promise<void>;

/** Provides a consistent save and dirty-state contract for workspace forms. */
export function Editor({ title, close, children, submit, action = 'Save', wide = false, onSaved }: { title: string; close(): void; children: ReactNode; submit: Submit; action?: string; wide?: boolean; onSaved?(): void }) {
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!dirty) return;
    const guard = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [dirty]);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    try { await submit(form); setDirty(false); close(); onSaved?.(); }
    catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(false); }
  }

  return <Dialog title={title} close={() => { if (!busy) close(); }} wide={wide} dirty={dirty}>
    <form id="workspace-editor" className="editor" onSubmit={event => void save(event)} onChange={() => setDirty(true)}>
      <fieldset disabled={busy} className="flat-fieldset">{children}</fieldset>
      <ErrorBox>{error}</ErrorBox>
      <div className="editor-footer"><span aria-live="polite" className={dirty ? 'dirty' : 'muted'}>{dirty ? 'Unsaved changes' : ''}</span><button type="button" className="button" disabled={busy} onClick={() => { if (!dirty || window.confirm('Discard unsaved changes?')) close(); }}>Cancel</button><button className="button button-primary" disabled={busy} type="submit">{busy ? 'Saving…' : action}</button></div>
    </form>
  </Dialog>;
}

function string(form: FormData, key: string) { return String(form.get(key) ?? ''); }

const capabilities = [
  ['manual', 'Manual evidence'],
  ['ai_work', 'AI written work'],
  ['cash_book', 'Office Cash Book'],
  ['email_draft', 'Simulated email draft'],
];

export function TaskEditor({ api, workspace, task, department, employee, close, saved }: { api: Api; workspace: Workspace; task?: Task; department?: string; employee?: string; close(): void; saved(id: string): void }) {
  const { company, departments, agents, tasks } = workspace;
  const [departmentId, setDepartmentId] = useState(task?.department_id || department || departments.find(item => !item.archived)?.id || '');
  const [agentId, setAgentId] = useState(task?.agent_id || employee || '');
  const [capability, setCapability] = useState(task?.capability || 'manual');
  const [inputs, setInputs] = useState(JSON.stringify(task?.inputs || {}, null, 2));
  const created = useRef<string | undefined>(undefined);
  const openedVersion = useRef(task?.version);
  const scopedAgents = agents.filter(agent => agent.department_id === departmentId && (!agent.archived || agent.id === agentId));

  async function submit(form: FormData) {
    let parsed: unknown;
    try { parsed = JSON.parse(inputs || '{}'); }
    catch { throw new Error('Adapter inputs must be valid JSON.'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Adapter inputs must be a JSON object.');
    const payload = {
      title: string(form, 'title'), department_id: departmentId, agent_id: agentId || null,
      objective: string(form, 'objective'), inputs: parsed, acceptance: string(form, 'acceptance'), priority: string(form, 'priority'),
      capability, budget_seconds: Number(form.get('budget_seconds')), due_at: toInstant(string(form, 'due_at'), company.timezone),
      dependencies: form.getAll('dependencies').map(String), output_requirements: string(form, 'output_requirements'),
      prompt: string(form, 'prompt'), expected_version: openedVersion.current, requester_id: string(form, 'requester_id') || undefined,
    };
    const result = await api.request<{ id?: string; task?: Task }>(task ? `/tasks/${task.id}` : '/tasks', task ? 'PATCH' : 'POST', payload);
    created.current = task?.id || result?.id || result?.task?.id;
  }

  return <Editor title={task ? `Edit task · v${openedVersion.current}` : 'Create task'} close={close} submit={submit} onSaved={() => saved(created.current || '')} wide>
    <div className="form-grid">
      <div className="span-two"><Field label="Task title"><input name="title" required maxLength={180} defaultValue={task?.title} autoFocus /></Field></div>
      <Field label="Department"><select name="department_id" required value={departmentId} disabled={Boolean(task)} onChange={event => { setDepartmentId(event.target.value); setAgentId(''); }}><option value="">Choose department</option>{departments.filter(item => !item.archived || item.id === departmentId).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
      <Field label="Agent" help={task?.agent_id ? 'Use Handover to change an existing assignment.' : undefined}><select name="agent_id" value={agentId} disabled={Boolean(task?.agent_id)} onChange={event => setAgentId(event.target.value)}><option value="">Unassigned draft</option>{scopedAgents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}{agent.enabled ? '' : ' · Disabled'}</option>)}</select></Field>
      {!task && workspace.accounts.length > 1 && <div className="span-two"><Field label="Requester"><select key={departmentId} name="requester_id" defaultValue={workspace.viewer.id}>{workspace.accounts.filter(account => !account.department_id || account.department_id === departmentId).map(account => <option value={account.id} key={account.id}>{account.name}</option>)}</select></Field></div>}
      <Field label="Priority"><select name="priority" defaultValue={task?.priority || 'normal'}>{['low', 'normal', 'high', 'urgent'].map(priority => <option key={priority} value={priority}>{label(priority)}</option>)}</select></Field>
      <Field label="Deadline" help={company.timezone}><input name="due_at" type="datetime-local" defaultValue={toLocalInput(task?.due_at, company.timezone)} /></Field>
      <div className="span-two"><Field label="Objective"><textarea name="objective" rows={2} defaultValue={task?.objective} /></Field></div>
      <div className="span-two"><Field label="Instructions and prompt"><textarea name="prompt" rows={5} defaultValue={task?.prompt} /></Field></div>
      <Field label="Acceptance criteria"><textarea name="acceptance" rows={2} defaultValue={task?.acceptance} /></Field>
      <Field label="Output and evidence requirements"><textarea name="output_requirements" rows={2} defaultValue={task?.output_requirements} /></Field>
      <Field label="Capability" help="Choose an adapter configured for this agent."><input name="capability" list="task-capabilities" required value={capability} onChange={event => setCapability(event.target.value)} /><datalist id="task-capabilities">{capabilities.map(([key, title]) => <option key={key} value={key}>{title}</option>)}</datalist></Field>
      <Field label="Time budget (seconds)"><input name="budget_seconds" type="number" min={1} max={86400} required key={task ? 'saved' : capability === 'ai_work' ? 'ai' : 'local'} defaultValue={task?.budget_seconds || (capability === 'ai_work' ? 900 : 60)} /></Field>
      <Field label="Adapter inputs (JSON)" help={capability === 'cash_book' ? '{"amount_paise":1500,"description":"chai","book":"Office Cash Book"}' : capability === 'email_draft' ? '{"subject_contains":"quote"} or {"source_id":"simulated-quote-001"}' : undefined}><textarea name="inputs" className="mono" rows={4} value={inputs} onChange={event => setInputs(event.target.value)} /></Field>
      <Field label="Dependencies" help="Use Ctrl or Cmd to select multiple tasks."><select name="dependencies" multiple size={4} defaultValue={task?.dependencies || []}>{tasks.filter(item => item.id !== task?.id && item.department_id === departmentId).map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></Field>
    </div>
  </Editor>;
}

const week = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function ScheduleEditor({ api, task, schedule, timezone, close, saved }: { api: Api; task: Task; schedule: Schedule | null; timezone: string; close(): void; saved(): void }) {
  const [mode, setMode] = useState<Schedule['mode']>(schedule?.mode || 'manual');
  const [zone, setZone] = useState(schedule?.timezone || timezone);
  const [weekdays, setWeekdays] = useState(schedule?.weekdays?.length ? schedule.weekdays : [0, 6]);
  const timed = mode === 'daily' || mode === 'weekdays';

  async function submit(form: FormData) {
    await api.request(`/tasks/${task.id}/schedule`, 'PUT', {
      mode, timezone: zone, paused: form.has('paused'),
      ...(mode === 'once' ? { run_at: toInstant(string(form, 'run_at'), zone), end_at: toInstant(string(form, 'end_at'), zone) } : {}),
      ...(timed ? { start_time: string(form, 'start_time'), end_time: string(form, 'end_time') } : {}),
      ...(mode === 'weekdays' ? { weekdays } : {}),
      ...(mode === 'continuous' ? { interval_seconds: Number(form.get('interval_seconds')) } : {}),
    });
  }

  return <Editor title="Edit schedule" close={close} submit={submit} onSaved={saved}>
    <div className="form-grid">
      <Field label="Schedule mode"><select name="mode" value={mode} onChange={event => setMode(event.target.value as Schedule['mode'])}><option value="manual">Manual</option><option value="once">One-time</option><option value="daily">Daily</option><option value="weekdays">Selected weekdays</option><option value="continuous">Continuous monitoring</option></select></Field>
      <Field label="Time zone"><input name="timezone" value={zone} onChange={event => setZone(event.target.value)} required placeholder="Asia/Kolkata" /></Field>
      {mode === 'once' && <><Field label="Start at"><input name="run_at" type="datetime-local" defaultValue={toLocalInput(schedule?.run_at, schedule?.timezone || timezone)} required /></Field><Field label="Window end (optional)"><input name="end_at" type="datetime-local" defaultValue={toLocalInput(schedule?.end_at, schedule?.timezone || timezone)} /></Field></>}
      {timed && <><Field label="Window start"><input name="start_time" type="time" defaultValue={schedule?.start_time || '06:00'} required /></Field><Field label="Window end"><input name="end_time" type="time" defaultValue={schedule?.end_time || '07:00'} required /></Field></>}
      {mode === 'weekdays' && <div className="span-two week-picker" aria-label="Run on weekdays">{week.map((day, index) => <label key={day} className="check"><input type="checkbox" name="weekdays" value={index} checked={weekdays.includes(index)} onChange={() => setWeekdays(current => current.includes(index) ? current.filter(value => value !== index) : [...current, index])} />{day}</label>)}</div>}
      {mode === 'continuous' && <Field label="Polling interval (seconds)" help="Polls while the worker is online."><input name="interval_seconds" type="number" min={15} max={86400} defaultValue={schedule?.interval_seconds || 60} required /></Field>}
      <div className="span-two"><label className="check"><input name="paused" type="checkbox" defaultChecked={Boolean(schedule?.paused)} /> Pause schedule</label></div>
    </div>
  </Editor>;
}

export function HandoverEditor({ api, workspace, task, close, saved }: { api: Api; workspace: Workspace; task: Task; close(): void; saved(): void }) {
  const openedVersion = useRef(task.version);
  return <Editor title="Reassign with handover" close={close} action="Reassign task" onSaved={saved} submit={async form => {
    await api.request(`/tasks/${task.id}/reassign`, 'POST', { agent_id: string(form, 'agent_id'), expected_version: openedVersion.current, completed: string(form, 'completed'), remaining: string(form, 'remaining'), blockers: string(form, 'blockers') });
  }}>
    <div className="form-grid single-column">
      <Field label="Receiving agent"><select name="agent_id" required defaultValue=""><option value="" disabled>Choose agent</option>{workspace.agents.filter(agent => agent.department_id === task.department_id && agent.id !== task.agent_id && !agent.archived && agent.enabled).map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></Field>
      <Field label="Completed work"><textarea name="completed" rows={2} required /></Field>
      <Field label="Remaining steps"><textarea name="remaining" rows={2} required /></Field>
      <Field label="Blockers"><textarea name="blockers" rows={2} required /></Field>
      <p className="muted">The original prompt and evidence references are retained in the handover.</p>
    </div>
  </Editor>;
}
