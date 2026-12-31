import { useEffect, useState } from 'react';
import { type Api, type Employee, type Run, type Task, type TaskDetail, type WorkStep, type Workspace, canManageWork, errorMessage, formatDate, isOverdue, label } from './api.ts';
import { Avatar, Empty, ErrorBox, Field, StatusPill } from './components.tsx';
import { Icon } from './icons.tsx';
import { ManagerCommand } from './manager.tsx';

type OpenTask = (id: string, runId?: string) => void;
const order = ['running', 'queued', 'awaiting_review', 'blocked', 'failed', 'assigned', 'draft', 'verified_complete', 'cancelled'];
const closed = ['verified_complete', 'cancelled'];
const startable = ['assigned', 'blocked', 'failed', 'verified_complete'];

/** Everything about one agent: profile, a place to give work, and a collapsible card per task. */
export function AgentSpace({ workspace, agent, api, openTask, createTask, editAgent, changed }: { workspace: Workspace; agent: Employee; api: Api; openTask: OpenTask; createTask(): void; editAgent(): void; changed(): void }) {
  const [filter, setFilter] = useState<'open' | 'done' | 'all'>('open');
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [error, setError] = useState('');
  const [starting, setStarting] = useState(false);
  const writable = canManageWork(workspace.viewer.role);
  const tasks = workspace.tasks.filter(task => task.agent_id === agent.id);
  const counts = { open: tasks.filter(task => !closed.includes(task.state)).length, done: tasks.filter(task => closed.includes(task.state)).length, all: tasks.length };
  const shown = tasks.filter(task => filter === 'all' || closed.includes(task.state) === (filter === 'done')).sort((a, b) => order.indexOf(a.state) - order.indexOf(b.state));
  const ready = tasks.filter(task => task.state === 'assigned' && task.capability !== 'manual' && (task.capability !== 'cash_book' || task.approved_at));
  const department = workspace.departments.find(item => item.id === agent.department_id);

  async function startAll() {
    setStarting(true); setError('');
    try { for (const task of ready) await api.request(`/tasks/${task.id}/run`, 'POST', { expected_version: task.version }); }
    catch (problem) { setError(errorMessage(problem)); }
    finally { setStarting(false); changed(); }
  }

  return <>
    <header className="page-heading agent-heading"><div className="agent-heading-name"><Avatar name={agent.name} large /><div><h1>{agent.name}</h1><p>{agent.role || 'Virtual employee'} · {department?.name || 'Department'}</p></div></div>
      <div className="toolbar-row"><StatusPill value={agent.archived ? 'archived' : agent.enabled ? agent.availability : 'disabled'} />{writable && <button type="button" className="button" onClick={editAgent}><Icon name="edit" size={16} /> Edit agent</button>}</div></header>
    <details className="panel profile-card"><summary><strong>About {agent.name}</strong><span className="tag-row">{agent.capabilities.map(capability => <span key={capability}>{label(capability)}</span>)}</span></summary><p className="muted multiline">{agent.instructions || 'No standing instructions yet. Edit the agent to describe how it should work.'}</p></details>
    {writable && !agent.archived && Boolean(agent.enabled) && <Composer key={agent.id} workspace={workspace} agent={agent} api={api} changed={changed} advanced={createTask} />}
    <div className="section-title task-stack-heading"><h2>Tasks</h2><div className="toolbar-row">
      <div className="segmented" role="group" aria-label="Filter tasks">{(['open', 'done', 'all'] as const).map(value => <button type="button" key={value} aria-pressed={filter === value} onClick={() => setFilter(value)}>{label(value)} {counts[value]}</button>)}</div>
      {writable && ready.length > 1 && <button type="button" className="button" disabled={starting} onClick={() => void startAll()}>Start all {ready.length} ready</button>}
    </div></div>
    <ErrorBox>{error}</ErrorBox>
    <div className="task-stack">{shown.map((task, index) => <TaskCard key={task.id} workspace={workspace} task={task} api={api} openTask={openTask} changed={changed}
      expanded={open[task.id] ?? index === 0} toggle={() => setOpen(current => ({ ...current, [task.id]: !(current[task.id] ?? index === 0) }))} />)}</div>
    {!shown.length && <section className="panel"><Empty icon="tasks">{tasks.length ? 'No tasks in this view.' : `${agent.name} has no tasks yet.`}</Empty></section>}
  </>;
}

function Composer({ workspace, agent, api, changed, advanced }: { workspace: Workspace; agent: Employee; api: Api; changed(): void; advanced(): void }) {
  const aiCapable = agent.capabilities.includes('ai_work');
  const [tab, setTab] = useState<'task' | 'command'>('task');
  const [title, setTitle] = useState('');
  const [prompt, setPrompt] = useState('');
  const [kind, setKind] = useState(aiCapable ? 'ai_work' : 'manual');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function submit() {
    if (busy || !prompt.trim()) return;
    setBusy(true); setError(''); setMessage('');
    try {
      const line = prompt.trim().split(/\r?\n/)[0]!;
      const task = await api.request<Task>('/tasks', 'POST', { title: title.trim() || (line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line), department_id: agent.department_id, agent_id: agent.id, capability: kind, prompt: prompt.trim() });
      setTitle(''); setPrompt('');
      if (kind === 'ai_work') await api.request(`/tasks/${task.id}/run`, 'POST', { expected_version: task.version });
      setMessage(kind === 'ai_work' && workspace.providers.work ? `${agent.name} has the task and will work on it until it is ready for your review.` : `Task assigned to ${agent.name}.`);
    } catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(false); changed(); }
  }

  return <section className="panel composer" aria-label={`Give work to ${agent.name}`}>
    <nav className="tabs" aria-label="Task or command"><button type="button" className={tab === 'task' ? 'selected' : ''} aria-current={tab === 'task' ? 'page' : undefined} onClick={() => setTab('task')}>New task</button><button type="button" className={tab === 'command' ? 'selected' : ''} aria-current={tab === 'command' ? 'page' : undefined} onClick={() => setTab('command')}>Command</button></nav>
    {tab === 'command' ? <ManagerCommand api={api} managerName={`Commands run through ${workspace.company.manager_name}`} afterConfirm={changed} aiEnabled={workspace.providers.ai} agent={agent} department={workspace.departments.find(item => item.id === agent.department_id)?.name} />
      : <form onSubmit={event => { event.preventDefault(); void submit(); }}>
        <Field label={`What should ${agent.name} do?`}><textarea rows={3} maxLength={100_000} value={prompt} disabled={busy} placeholder="Describe the result you want and any details to use." onChange={event => { setPrompt(event.target.value); setMessage(''); }} /></Field>
        <div className="composer-row"><Field label="Title (optional)"><input value={title} maxLength={180} disabled={busy} onChange={event => setTitle(event.target.value)} /></Field>
          <Field label="Who does the work"><select value={kind} disabled={busy} onChange={event => setKind(event.target.value)}>{aiCapable && <option value="ai_work">AI agent, starts now</option>}<option value="manual">A person, tracked here</option></select></Field></div>
        {kind === 'ai_work' && !workspace.providers.work && <p className="setup-note"><Icon name="alert" size={15} /> No AI model is connected, so this task will stop and wait. Set up Ollama or Claude in the .env file (see README), then restart AgentPilot.</p>}
        <ErrorBox>{error}</ErrorBox>{message && <p className="success-note" role="status">{message}</p>}
        <div className="composer-actions"><button type="button" className="text-button" onClick={advanced}>More options</button><button type="submit" className="button button-primary" disabled={busy || !prompt.trim()}>{busy ? 'Assigning…' : 'Assign task'}</button></div>
      </form>}
  </section>;
}

/** Steps of the latest attempt at the deliverable, matching how the worker joins them. */
function currentSteps(steps: WorkStep[]): WorkStep[] {
  const last = steps.at(-1);
  if (!last) return [];
  const before = steps.slice(0, -1);
  return [...before.slice(before.findLastIndex(step => step.status !== 'continue' || step.task_version !== last.task_version) + 1), last];
}

function TaskCard({ workspace, task, api, openTask, changed, expanded, toggle }: { workspace: Workspace; task: Task; api: Api; openTask: OpenTask; changed(): void; expanded: boolean; toggle(): void }) {
  const [detail, setDetail] = useState<TaskDetail>();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const writable = canManageWork(workspace.viewer.role);
  const zone = workspace.company.timezone;
  const working = ['queued', 'running'].includes(task.state);
  const latest: Run | undefined = workspace.runs.find(run => run.task_id === task.id);
  const reviewable = task.state === 'awaiting_review' && task.capability === 'ai_work' && latest?.state === 'awaiting_review';

  useEffect(() => {
    if (!expanded) return;
    let active = true;
    const load = () => api.request<TaskDetail>(`/tasks/${task.id}`).then(value => {
      if (!active) return;
      setDetail(value);
      if (value.task.state !== task.state) changed();
    }, problem => { if (active) setError(errorMessage(problem)); });
    void load();
    const timer = working ? window.setInterval(() => { if (!document.hidden) void load(); }, 2500) : undefined;
    return () => { active = false; window.clearInterval(timer); };
  }, [api, expanded, task.id, task.updated_at, task.state, working]);

  async function act(work: () => Promise<unknown>) {
    setBusy(true); setError('');
    try { await work(); setNote(''); }
    catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(false); changed(); }
  }
  const start = () => api.request(`/tasks/${task.id}/run`, 'POST', { expected_version: task.version });
  const review = (decision: 'approve' | 'reject') => api.request(`/runs/${latest!.id}/review`, 'POST', { decision, note: note.trim() });
  const question = task.state === 'blocked' && task.capability === 'ai_work' && latest?.error === 'The agent needs your input.' ? latest.next_action || 'More details are needed.' : '';
  const answer = async () => {
    const updated = await api.request<Task>(`/tasks/${task.id}`, 'PATCH', { expected_version: task.version, prompt: `${task.prompt}\n\nQuestion: ${question}\nAnswer: ${note.trim()}`.trim() });
    await api.request(`/tasks/${task.id}/run`, 'POST', { expected_version: updated.version });
  };
  const steps = currentSteps(detail?.steps || []);
  const output = steps.map(step => step.output.trim()).filter(Boolean).join('\n\n');
  const needsApproval = task.capability === 'cash_book' && !task.approved_at;

  return <article className={`panel task-card${expanded ? ' task-card-open' : ''}`} aria-label={task.title}>
    <button type="button" className="task-card-head" aria-expanded={expanded} onClick={toggle}><Icon name={expanded ? 'down' : 'right'} size={16} /><span className="task-card-title"><strong>{task.title}</strong><small>{task.capability === 'manual' ? 'Done by a person' : label(task.capability)}{task.priority !== 'normal' ? ` · ${label(task.priority)} priority` : ''}{task.due_at ? ` · Due ${formatDate(task.due_at, zone)}${isOverdue(task) ? ' (overdue)' : ''}` : ''}</small></span><StatusPill value={task.state} /></button>
    {expanded && <div className="task-card-body">
      {(task.prompt || task.objective) !== task.title && (task.prompt || task.objective) && <p className="multiline">{task.prompt || task.objective}</p>}
      {task.acceptance && <p className="muted multiline">Accepted when: {task.acceptance}</p>}
      {['blocked', 'failed'].includes(task.state) && latest && (latest.error || latest.review_note || latest.next_action) && <div className="attention-note"><strong>{latest.review_note ? `Sent back: ${latest.review_note}` : latest.error || 'This task needs attention.'}</strong>{latest.next_action && <span>{latest.next_action}</span>}</div>}
      {working && <p className="working-note" role="status"><i /> {task.state === 'queued' ? 'Waiting for its turn' : steps.length && steps.at(-1)!.status === 'continue' ? `Working. ${steps.length} ${steps.length === 1 ? 'part' : 'parts'} saved so far` : 'Working on it'}</p>}
      {steps.length > 0 && <ol className="step-list">{steps.map(step => <li key={step.id}><span>{step.note || label(step.status)}</span><small>{formatDate(step.created_at, zone)}</small></li>)}</ol>}
      {output && <details className="result-block" open={reviewable || undefined}><summary>{task.state === 'verified_complete' ? 'Approved result' : reviewable ? 'Result to review' : 'Work so far'}</summary><div className="result-text">{output}</div></details>}
      <ErrorBox>{error}</ErrorBox>
      {writable && reviewable && <div className="review-box"><Field label="Feedback (needed to send it back)"><textarea rows={2} maxLength={10_000} value={note} disabled={busy} onChange={event => setNote(event.target.value)} /></Field><div className="toolbar-row"><button type="button" className="button button-primary" disabled={busy || !output} onClick={() => void act(() => review('approve'))}>Approve result</button><button type="button" className="button" disabled={busy || !note.trim()} onClick={() => void act(async () => { await review('reject'); await start(); })}>Send back and redo</button></div></div>}
      {writable && question && <div className="review-box"><Field label="Your answer"><textarea rows={2} maxLength={10_000} value={note} disabled={busy} onChange={event => setNote(event.target.value)} /></Field><div className="toolbar-row"><button type="button" className="button button-primary" disabled={busy || !note.trim()} onClick={() => void act(answer)}>Answer and continue</button></div></div>}
      <div className="toolbar-row">
        {writable && !question && !working && startable.includes(task.state) && task.capability !== 'manual' && !needsApproval && <button type="button" className={`button${task.state === 'verified_complete' ? '' : ' button-primary'}`} disabled={busy} onClick={() => void act(start)}>{task.state === 'assigned' ? 'Start' : task.state === 'verified_complete' ? 'Run again' : 'Start again'}</button>}
        {writable && working && <button type="button" className="button" disabled={busy} onClick={() => { if (window.confirm('Stop this work and cancel the task? Saved parts stay in its history.')) void act(() => api.request(`/tasks/${task.id}/cancel`, 'POST')); }}>Stop and cancel</button>}
        <button type="button" className="button" onClick={() => openTask(task.id)}>{task.state === 'awaiting_review' && !reviewable ? 'Review in full view' : needsApproval && task.state === 'assigned' ? 'Approve in full view' : 'Open full view'}</button>
      </div>
    </div>}
  </article>;
}
