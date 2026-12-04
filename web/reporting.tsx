import { useEffect, useState } from 'react';
import { type Api, type Metric, type Metrics, type Viewer, type Workspace, canManageCompany, canManageWork, errorMessage, formatDate, label } from './api.ts';
import { Dialog, Empty, ErrorBox, Field, PanelHeading, StatusPill } from './components.tsx';
import { Icon } from './icons.tsx';
import { Editor } from './task-editor.tsx';

type OpenTask = (id: string, runId?: string) => void;

function count(row: Metric, key: string) { return Number(row[key] || 0); }
function rate(row: Metric, numerator: string, denominator: string) {
  return count(row, denominator) ? `${Math.round(count(row, numerator) / count(row, denominator) * 100)}% (${count(row, numerator)}/${count(row, denominator)})` : '—';
}
function duration(seconds: unknown) {
  if (seconds === null || seconds === undefined) return '—';
  const value = Math.round(Number(seconds));
  if (value < 60) return `${value} s`;
  if (value < 3600) return `${Math.floor(value / 60)}m ${value % 60}s`;
  return `${Math.floor(value / 3600)}h ${Math.floor(value % 3600 / 60)}m`;
}

export function Reports({ api, workspace, openTask }: { api: Api; workspace: Workspace; openTask: OpenTask }) {
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [department, setDepartment] = useState('');
  const [agent, setAgent] = useState('');
  const [result, setResult] = useState<Metrics>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [drill, setDrill] = useState<Metric>();
  const latestTaskChange = workspace.tasks[0]?.updated_at;
  const runStates = workspace.runs.map(run => `${run.id}:${run.state}:${run.attempts}`).join('|');

  useEffect(() => {
    let active = true;
    setLoading(true); setError('');
    const filters = new URLSearchParams();
    if (from) filters.set('from', from);
    if (to) filters.set('to', to);
    if (department) filters.set('department_id', department);
    if (agent) filters.set('agent_id', agent);
    api.request<Metrics>(`/metrics?${filters.toString()}`).then(value => { if (active) setResult(value); }, problem => { if (active) setError(errorMessage(problem)); }).finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [api, from, to, department, agent, runStates, latestTaskChange]);

  const runIds = new Set(Array.isArray(drill?.run_ids) ? drill.run_ids : []);
  const taskIds = new Set(Array.isArray(drill?.task_ids) ? drill.task_ids : []);
  const matchingRuns = workspace.runs.filter(run => runIds.has(run.id));
  const matchingTasks = workspace.tasks.filter(task => taskIds.has(task.id) && !matchingRuns.some(run => run.task_id === task.id));

  return <>
    <header className="page-heading"><div><h1>Agent performance</h1><p>Review assignments, execution and verified outcomes by employee.</p></div></header>
    <section className="panel report-panel">
      <div className="report-filters form-grid">
        <Field label="From"><input type="date" value={from} max={to || undefined} onChange={event => setFrom(event.target.value)} /></Field>
        <Field label="Through"><input type="date" value={to} min={from || undefined} onChange={event => setTo(event.target.value)} /></Field>
        <Field label="Department"><select value={department} onChange={event => { setDepartment(event.target.value); setAgent(''); }}><option value="">All accessible departments</option>{workspace.departments.map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select></Field>
        <Field label="Employee"><select value={agent} onChange={event => setAgent(event.target.value)}><option value="">All employees</option>{workspace.agents.filter(item => !department || item.department_id === department).map(item => <option value={item.id} key={item.id}>{item.name}</option>)}</select></Field>
      </div>
      <ErrorBox>{error}</ErrorBox>
      {loading ? <p role="status" className="loading-line">Loading performance…</p> : !error && <>
        {result?.rows.length ? <div className="table-scroll"><table><thead><tr>{['Employee', 'Assigned', 'Executed', 'Verified completion', 'On time', 'Avg. finish', 'Failures', 'Retries', 'Blocked time', 'Cancelled'].map(title => <th scope="col" key={title}>{title}</th>)}</tr></thead><tbody>
          {result.rows.map((row, index) => <tr key={`${row.agent_id}-${row.department_id}-${index}`}><th scope="row"><button type="button" className="text-button" onClick={() => setDrill(row)}>{row.agent_name || 'Unassigned'}</button><small>{workspace.departments.find(dept => dept.id === row.department_id)?.name}</small></th><td>{count(row, 'assigned')}</td><td>{count(row, 'executed')}</td><td>{rate(row, 'completion_verified', 'eligible_completion')}</td><td>{rate(row, 'on_time', 'due_verified')}</td><td>{duration(row.average_finish_seconds)}</td><td>{count(row, 'failures')}</td><td>{count(row, 'retries')}</td><td>{duration(row.blocked_seconds)}</td><td>{count(row, 'cancelled')}</td></tr>)}
        </tbody></table></div> : <Empty icon="chart">No performance data for the selected period.</Empty>}
        {result?.definitions && <details className="report-definitions"><summary>Metric definitions and denominators</summary><dl>{Object.entries(result.definitions).map(([key, value]) => <div key={key}><dt>{label(key)}</dt><dd>{value}</dd></div>)}</dl></details>}
      </>}
    </section>
    {drill && <Dialog title={`${drill.agent_name || 'Unassigned'} · Supporting records`} close={() => setDrill(undefined)}>
      {matchingRuns.length === 0 && matchingTasks.length === 0 && <Empty icon="activity">No supporting runs or tasks.</Empty>}
      <ul className="activity-list">{matchingRuns.map(run => <li key={run.id}><button type="button" className="text-button" onClick={() => { setDrill(undefined); openTask(run.task_id, run.id); }}>{workspace.tasks.find(task => task.id === run.task_id)?.title || 'Task run'}</button><StatusPill value={run.state || run.status} /><small>{formatDate(run.scheduled_at || run.started_at, workspace.company.timezone)}</small></li>)}{matchingTasks.map(task => <li key={task.id}><button type="button" className="text-button" onClick={() => { setDrill(undefined); openTask(task.id); }}>{task.title}</button><StatusPill value={task.state} /></li>)}</ul>
    </Dialog>}
  </>;
}

const eventTypes = ['assigned', 'blocked', 'awaiting_review', 'verified_complete', 'failed', 'cancelled'];

export function Notifications({ api, workspace, changed, openTask, simulate, audit }: { api: Api; workspace: Workspace; changed(): void; openTask: OpenTask; simulate(): void; audit(): void }) {
  const [error, setError] = useState('');
  const [settings, setSettings] = useState(false);
  const [preview, setPreview] = useState<Workspace['outbox'][number]>();
  const timezone = workspace.company.timezone;
  const controls = canManageCompany(workspace.viewer.role);

  async function markRead(id: string) {
    try { await api.request(`/notifications/${id}/read`, 'POST'); changed(); }
    catch (problem) { setError(errorMessage(problem)); }
  }

  return <>
    <header className="page-heading"><div><h1>Notifications</h1><p>Review task updates and confirmation delivery.</p></div><div className="toolbar-row">{workspace.demo && canManageWork(workspace.viewer.role) && <button type="button" className="button" onClick={simulate}>Simulate incoming email</button>}{workspace.viewer.role !== 'viewer' && <button type="button" className="button" onClick={audit}>Audit log</button>}{controls && <button type="button" className="button button-primary" onClick={() => setSettings(true)}><Icon name="settings" size={16} /> Notification settings</button>}</div></header>
    <ErrorBox>{error}</ErrorBox>
    <section className="panel report-panel"><PanelHeading title="Activity inbox" subtitle={`${workspace.notifications.filter(item => !item.read_at).length} unread`} />{workspace.notifications.length === 0 && <Empty icon="bell">No notices for this account.</Empty>}
      <ul className="activity-list">{workspace.notifications.map(item => <li key={item.id}><span className={`notice-indicator${item.read_at ? ' read' : ''}`} /><div className="activity-main"><button type="button" className="text-button" onClick={() => openTask(item.task_id)}>{item.title || workspace.tasks.find(task => task.id === item.task_id)?.title || 'Task update'}</button><span>{item.message || label(item.event)}</span></div><small>{formatDate(item.created_at, timezone)}</small>{!item.read_at && <button type="button" className="button" onClick={() => void markRead(item.id)}>Mark read</button>}</li>)}</ul>
    </section>
    <section className="panel report-panel"><PanelHeading title="Confirmation outbox" subtitle={workspace.demo ? 'Local email previews' : 'Authorized confirmation deliveries'} />{workspace.outbox.length === 0 ? <Empty icon="file">No confirmation emails in this scope.</Empty> : <div className="table-scroll"><table><thead><tr><th scope="col">Task / Event</th><th scope="col">Recipient</th><th scope="col">Delivery</th><th scope="col">Attempts</th></tr></thead><tbody>{workspace.outbox.map(item => <tr key={item.id}><td><button className="text-button" type="button" onClick={() => setPreview(item)}>{item.subject || workspace.tasks.find(task => task.id === item.task_id)?.title || 'Task confirmation'}</button><small>{label(item.event)}</small></td><td>{item.recipient_email || item.recipient}</td><td><StatusPill value={item.state || item.status} />{item.error && <small>{item.error}</small>}</td><td>{item.attempts ?? 0}</td></tr>)}</tbody></table></div>}</section>
    {preview && <Dialog title="Confirmation preview" close={() => setPreview(undefined)}><dl className="detail-grid"><div><dt>Recipient</dt><dd>{preview.recipient_email || preview.recipient}</dd></div><div><dt>Delivery</dt><dd><StatusPill value={preview.state || preview.status} /></dd></div><div><dt>Event</dt><dd>{label(preview.event)}</dd></div><div><dt>Sent</dt><dd>{formatDate(preview.sent_at, timezone)}</dd></div></dl><ErrorBox>{preview.error}</ErrorBox>{preview.body && <pre className="payload">{preview.body}</pre>}</Dialog>}
    {settings && <NotificationEditor api={api} workspace={workspace} close={() => setSettings(false)} changed={changed} />}
  </>;
}

function NotificationEditor({ api, workspace, close, changed }: { api: Api; workspace: Workspace; close(): void; changed(): void }) {
  const [recipients, setRecipients] = useState<string[]>(workspace.settings?.recipient_ids || []);
  const [taskId, setTaskId] = useState('');
  const [preview, setPreview] = useState<Viewer[]>();
  const [previewError, setPreviewError] = useState('');
  const [testing, setTesting] = useState(false);

  async function loadPreview() {
    if (!taskId || testing) return;
    setTesting(true); setPreviewError('');
    try { setPreview((await api.request<{ recipients: Viewer[] }>('/settings/notifications/preview', 'POST', { task_id: taskId, recipient_ids: recipients })).recipients); }
    catch (problem) { setPreviewError(errorMessage(problem)); }
    finally { setTesting(false); }
  }

  return <Editor title="Notification settings" close={close} onSaved={changed} submit={async form => {
    await api.request('/settings/notifications', 'PUT', { events: form.getAll('event'), recipient_ids: recipients });
  }}>
    <div className="form-grid single-column"><div><h3>Confirmation events</h3><div className="week-picker">{eventTypes.map(event => <label key={event} className="check"><input type="checkbox" name="event" value={event} defaultChecked={workspace.settings?.events?.includes(event)} /> {label(event)}</label>)}</div></div>
      <Field label="Additional authorized recipients" help="Task owners and requesters receive their own notifications. Use Ctrl or Cmd for more than one recipient."><select multiple size={Math.min(Math.max(workspace.accounts.length, 2), 5)} value={recipients} onChange={event => { setRecipients(Array.from(event.target.selectedOptions, option => option.value)); setPreview(undefined); }}>{workspace.accounts.map(person => <option key={person.id} value={person.id}>{person.name} · {person.email}</option>)}</select></Field>
      <Field label="Preview recipients for task"><select value={taskId} onChange={event => { setTaskId(event.target.value); setPreview(undefined); }}><option value="">Choose task</option>{workspace.tasks.map(task => <option value={task.id} key={task.id}>{task.title}</option>)}</select></Field>
      <div><button className="button" type="button" disabled={!taskId || testing} onClick={() => void loadPreview()}>Preview recipients</button></div><ErrorBox>{previewError}</ErrorBox>{preview && (preview.length ? <ul className="activity-list">{preview.map(person => <li key={person.id}>{person.name}<small>{person.email}</small></li>)}</ul> : <p className="muted">This task has no authorized recipients.</p>)}
    </div>
  </Editor>;
}

export function AuditLog({ api, timezone, close }: { api: Api; timezone: string; close(): void }) {
  type Entry = { id: string; actor?: string; actor_id?: string; action: string; entity?: string; entity_type?: string; entity_id?: string; at?: string; created_at?: string; before_summary?: unknown; after_summary?: unknown };
  const [items, setItems] = useState<Entry[]>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    api.request<Entry[] | { entries: Entry[] }>('/audit').then(value => { if (active) setItems(Array.isArray(value) ? value : value.entries); }, problem => { if (active) setError(errorMessage(problem)); });
    return () => { active = false; };
  }, [api]);
  return <Dialog title="Workspace audit log" close={close} wide><ErrorBox>{error}</ErrorBox>{!items && !error && <p role="status">Loading audit entries…</p>}{items?.length ? items.map(item => <details className="evidence-item" key={item.id}><summary>{label(item.action)} · {formatDate(item.at || item.created_at, timezone)}</summary><dl className="detail-grid"><div><dt>Actor</dt><dd>{item.actor || item.actor_id || 'Worker'}</dd></div><div><dt>Entity</dt><dd>{label(item.entity || item.entity_type)} {item.entity_id}</dd></div></dl>{item.before_summary !== undefined && <p>Before <code>{JSON.stringify(item.before_summary)}</code></p>}{item.after_summary !== undefined && <p>After <code>{JSON.stringify(item.after_summary)}</code></p>}</details>) : items && <Empty icon="file">No recorded activity.</Empty>}</Dialog>;
}
