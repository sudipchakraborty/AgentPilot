import { useMemo, useState } from 'react';
import { type Api, type Employee, type Task, type Workspace, canManageWork, formatDate, label } from './api.ts';
import { Avatar, Empty, PanelHeading, StatusPill } from './components.tsx';
import { Icon, type IconName } from './icons.tsx';
import { ManagerCommand } from './manager.tsx';

export type Page = 'overview' | 'agents' | 'organization' | 'reports' | 'notifications';
type OpenTask = (id: string, runId?: string) => void;

export function Sidebar({ workspace, page, selectPage, employee, selectEmployee, addEmployee, display }: { workspace: Workspace; page: Page; selectPage(page: Page): void; employee: string; selectEmployee(id: string): void; addEmployee(): void; display: boolean }) {
  const [department, setDepartment] = useState('');
  const [query, setQuery] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const activeDepartments = workspace.departments.filter(item => !item.archived || includeArchived);
  const activeDepartmentIds = new Set(activeDepartments.map(item => item.id));
  const agents = workspace.agents.filter(agent => activeDepartmentIds.has(agent.department_id) && (!agent.archived || includeArchived) && (!department || department === agent.department_id) && `${agent.name} ${agent.role} ${workspace.departments.find(dept => dept.id === agent.department_id)?.name || ''}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const count = workspace.notifications.filter(item => !item.read_at).length;
  const links: [Page, IconName, string][] = [['overview', 'dashboard', 'Overview'], ['organization', 'people', 'Organization'], ['reports', 'chart', 'Performance'], ['notifications', 'bell', 'Notifications']];

  return <aside className={`sidebar${display ? ' sidebar-open' : ''}`}>
    <div className="workspace-card"><span className="workspace-icon"><Icon name="logo" size={20} /></span><div><strong>{workspace.company.name}</strong><small>{workspace.demo ? 'Demo workspace' : 'Company workspace'}</small></div></div>
    <nav className="sidebar-nav" aria-label="Workspace">{links.map(([key, icon, title]) => <button type="button" key={key} onClick={() => selectPage(key)} className={`sidebar-row${page === key ? ' active' : ''}`} aria-current={page === key ? 'page' : undefined}><Icon name={icon} size={18} /><span>{title}</span>{key === 'notifications' && count > 0 && <small className="badge-number">{count}</small>}</button>)}</nav>
    <div className="sidebar-section"><div className="sidebar-title"><h2>Departments</h2><button type="button" className="icon-button" title="Manage departments" aria-label="Manage departments" onClick={() => selectPage('organization')}><Icon name="settings" size={15} /></button></div>
      <nav className="folder-list" aria-label="Department filter"><button type="button" className={`sidebar-row${department === '' ? ' folder-active' : ''}`} onClick={() => setDepartment('')}><Icon name="folder" size={16} /><span>All departments</span></button>{activeDepartments.map(dept => <button type="button" key={dept.id} className={`sidebar-row${department === dept.id ? ' folder-active' : ''}`} onClick={() => setDepartment(dept.id)}><Icon name="folder" size={16} /><span>{dept.name}</span>{dept.archived ? <small>Archived</small> : <small>{workspace.agents.filter(agent => agent.department_id === dept.id && !agent.archived).length}</small>}</button>)}</nav>
    </div>
    <div className="sidebar-section employee-section"><div className="sidebar-title"><h2>Employees</h2>{canManageWork(workspace.viewer.role) && <button className="icon-button" type="button" title="Create employee" aria-label="Create employee" onClick={addEmployee}><Icon name="plus" size={16} /></button>}</div>
      <label className="search"><Icon name="search" size={15} /><input aria-label="Search employees" placeholder="Find an employee" value={query} onChange={event => setQuery(event.target.value)} /></label>
      <div className="employee-list">{agents.map(agent => <button type="button" className={`employee-row${page === 'agents' && employee === agent.id ? ' active' : ''}`} key={agent.id} onClick={() => selectEmployee(agent.id)} aria-current={page === 'agents' && employee === agent.id ? 'page' : undefined}><Avatar name={agent.name} /><span><strong>{agent.name}</strong><small>{agent.role || workspace.departments.find(dept => dept.id === agent.department_id)?.name}</small></span><i className={`availability ${agent.availability}${agent.enabled && !agent.archived ? '' : ' offline'}`} title={agent.archived ? 'Archived' : agent.enabled ? label(agent.availability) : 'Disabled'} /></button>)}{agents.length === 0 && <div className="sidebar-empty">No matching employees.</div>}</div>
      <label className="check archive-toggle"><input type="checkbox" checked={includeArchived} onChange={event => setIncludeArchived(event.target.checked)} /> Include archived</label>
    </div>
    <div className="sidebar-footer"><span className={`worker-dot${workspace.worker?.online ? ' online' : ''}`} /><div><strong>{workspace.worker?.online ? 'Worker online' : 'Worker offline'}</strong>{(workspace.worker?.last_seen_at || workspace.worker?.observed_at) && <small>Last seen {formatDate(workspace.worker.last_seen_at || workspace.worker.observed_at, workspace.company.timezone)}</small>}</div></div>
  </aside>;
}

const statuses = ['draft', 'assigned', 'queued', 'running', 'blocked', 'awaiting_review', 'verified_complete', 'failed', 'cancelled'];

export function TaskList({ workspace, tasks, openTask, filter, title = 'Assignments' }: { workspace: Workspace; tasks: Task[]; openTask: OpenTask; filter?: string; title?: string }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const agents = useMemo(() => new Map(workspace.agents.map(agent => [agent.id, agent])), [workspace.agents]);
  const filtered = tasks.filter(task => (!filter || filter === 'overdue' && task.due_at && Date.parse(task.due_at) < Date.now() && !['verified_complete', 'cancelled'].includes(task.state) || filter === task.state) && (!status || status === task.state) && `${task.title} ${task.objective}`.toLowerCase().includes(query.trim().toLowerCase()));
  return <section className="panel task-list">
    <PanelHeading title={title} subtitle={`${filtered.length} ${filtered.length === 1 ? 'task' : 'tasks'}`} />
    <div className="filters"><label className="search"><Icon name="search" size={16} /><input placeholder="Search tasks" aria-label="Search tasks" value={query} onChange={event => setQuery(event.target.value)} /></label><select aria-label="Filter task status" value={status} onChange={event => setStatus(event.target.value)}><option value="">All statuses</option>{statuses.map(value => <option value={value} key={value}>{label(value)}</option>)}</select></div>
    {filtered.length === 0 ? <Empty icon="tasks">{tasks.length ? 'No matching tasks.' : 'No assignments yet.'}</Empty> : <div className="table-scroll"><table><thead><tr><th scope="col">Task</th><th scope="col">Assignee</th><th scope="col">Status</th><th scope="col">Deadline</th><th scope="col"><span className="visually-hidden">Open</span></th></tr></thead><tbody>{filtered.map(task => {
      const agent = task.agent_id ? agents.get(task.agent_id) : undefined;
      return <tr key={task.id}><th scope="row"><button type="button" className="task-link" onClick={() => openTask(task.id)}>{task.title}</button><small>{task.capability === 'manual' ? 'Manual' : label(task.capability)} · v{task.version}</small></th><td>{agent ? <span className="person-cell"><Avatar name={agent.name} /><span>{agent.name}</span></span> : <span className="muted">Unassigned</span>}</td><td><StatusPill value={task.state} /></td><td className="nowrap">{formatDate(task.due_at, workspace.company.timezone)}</td><td><button type="button" className="icon-button next-button" aria-label={`Open ${task.title}`} onClick={() => openTask(task.id)}><Icon name="right" size={16} /></button></td></tr>;
    })}</tbody></table></div>}
  </section>;
}

export function Overview({ workspace, api, openTask, createTask, changed, selectPage }: { workspace: Workspace; api: Api; openTask: OpenTask; createTask(): void; changed(): void; selectPage(page: Page): void }) {
  const [filter, setFilter] = useState('');
  const { tasks, runs, company } = workspace;
  const pending = tasks.filter(task => task.state === 'awaiting_review' || (task.capability === 'cash_book' && task.state === 'assigned' && !task.approved_at));
  const events = workspace.notifications.slice(0, 3);
  const overviewMetrics: [IconName, string, number, string, string][] = [
    ['tasks', 'Assignments', tasks.length, 'blue', ''],
    ['check', 'Awaiting review', tasks.filter(task => task.state === 'awaiting_review').length, 'lavender', 'awaiting_review'],
    ['alert', 'Blocked', tasks.filter(task => task.state === 'blocked').length, 'sand', 'blocked'],
    ['clock', 'Overdue', tasks.filter(task => task.due_at && Date.parse(task.due_at) < Date.now() && !['verified_complete', 'cancelled'].includes(task.state)).length, 'pink', 'overdue'],
  ];
  return <>
    <header className="page-heading"><div><h1>Manager overview</h1><p>Assignments, schedules and evidence across your workspace.</p></div>{canManageWork(workspace.viewer.role) && <button type="button" className="button button-primary" onClick={createTask}><Icon name="plus" size={18} /> New task</button>}</header>
    <div className="stat-grid">{overviewMetrics.map(([icon, title, value, tone, key]) => <button type="button" className={`stat-card${filter === key && key ? ' stat-selected' : ''}`} key={title} aria-pressed={key ? filter === key : filter === ''} onClick={() => setFilter(filter === key ? '' : key)}><span className={`stat-icon tint-${tone}`}><Icon name={icon} size={20} /></span><div><span>{title}</span><strong>{value}</strong></div></button>)}</div>
    <div className="overview-grid"><div className="panel-stack">
      <TaskList key={filter} workspace={workspace} tasks={tasks} openTask={openTask} filter={filter} />
      <section className="panel activity-panel"><PanelHeading title="Recent runs" subtitle="Execution and review history" />{runs.length ? <ul className="activity-list">{runs.slice(0, 5).map(run => <li key={run.id}><span className="stat-icon tint-blue"><Icon name="activity" size={16} /></span><div className="activity-main"><button type="button" className="text-button" onClick={() => openTask(run.task_id, run.id)}>{tasks.find(task => task.id === run.task_id)?.title || 'Task run'}</button><small>{formatDate(run.scheduled_at || run.started_at, company.timezone)}</small></div><StatusPill value={run.state || run.status} /></li>)}</ul> : <Empty icon="activity">Execution history will appear here when runs are queued.</Empty>}</section>
      <section className="panel activity-panel"><PanelHeading title="Agent performance"><button type="button" className="text-button" onClick={() => selectPage('reports')}>View performance <Icon name="arrow" size={15} /></button></PanelHeading>{workspace.metrics?.rows?.length ? <ul className="activity-list">{workspace.metrics.rows.slice(0, 4).map((row, index) => <li key={`${row.agent_id}-${index}`}><Avatar name={row.agent_name || 'Unassigned'} /><div className="activity-main"><strong>{row.agent_name || 'Unassigned'}</strong><small>{Number(row.assigned || 0)} assigned · {Number(row.executed || 0)} executed</small></div><span>{row.eligible_completion ? `${row.completion_verified || 0}/${row.eligible_completion} verified` : '—'}</span></li>)}</ul> : <Empty icon="chart">No performance data yet.</Empty>}</section>
    </div><div className="panel-stack overview-rail">
      <ManagerCommand api={api} managerName={company.manager_name} afterConfirm={changed} aiEnabled={workspace.providers.ai} />
      <ScheduleSummary workspace={workspace} tasks={tasks} openTask={openTask} />
      <section className="panel activity-panel"><PanelHeading title="Pending approvals" />{pending.length ? <ul className="activity-list">{pending.slice(0, 5).map(task => <li key={task.id}><div className="activity-main"><button className="text-button" type="button" onClick={() => openTask(task.id)}>{task.title}</button><small>{task.state === 'awaiting_review' ? 'Evidence review' : 'Ledger action approval'}</small></div><Icon name="right" size={16} /></li>)}</ul> : <Empty icon="check">No pending approvals.</Empty>}</section>
      <section className="panel activity-panel"><PanelHeading title="Notifications"><button className="text-button" type="button" onClick={() => selectPage('notifications')}>View inbox</button></PanelHeading>{events.length ? <ul className="activity-list">{events.map(item => <li key={item.id}><span className={`notice-indicator${item.read_at ? ' read' : ''}`} /><div className="activity-main"><button className="text-button" type="button" onClick={() => openTask(item.task_id)}>{item.title || tasks.find(task => task.id === item.task_id)?.title || 'Task update'}</button><small>{item.message || label(item.event)}</small></div></li>)}</ul> : <Empty icon="bell">You’re up to date.</Empty>}</section>
    </div></div>
  </>;
}

function ScheduleSummary({ workspace, tasks, openTask, all = false }: { workspace: Workspace; tasks: Task[]; openTask: OpenTask; all?: boolean }) {
  const schedules = workspace.schedules.filter(schedule => tasks.some(task => task.id === schedule.task_id) && (all || schedule.next_run_at && !schedule.paused)).slice().sort((a, b) => (a.next_run_at || '').localeCompare(b.next_run_at || ''));
  return <section className="panel activity-panel"><PanelHeading title={all ? 'Schedule' : 'Upcoming runs'} />{schedules.length ? <ul className="activity-list">{(all ? schedules : schedules.slice(0, 4)).map(schedule => <li key={schedule.task_id}><span className="stat-icon tint-blue"><Icon name="calendar" size={16} /></span><div className="activity-main"><button className="text-button" type="button" onClick={() => openTask(schedule.task_id)}>{tasks.find(task => task.id === schedule.task_id)?.title || 'Scheduled task'}</button><small>{label(schedule.mode)}{schedule.paused ? ' · Paused' : schedule.next_run_at ? ` · ${formatDate(schedule.next_run_at, schedule.timezone || workspace.company.timezone)}` : ''}</small></div></li>)}</ul> : <Empty icon="calendar">{all ? 'No schedules for this employee.' : 'No upcoming runs.'}</Empty>}</section>;
}

export function AgentWorkspace({ workspace, agent, openTask, createTask, editAgent }: { workspace: Workspace; agent: Employee; openTask: OpenTask; createTask(): void; editAgent(): void }) {
  const tasks = workspace.tasks.filter(task => task.agent_id === agent.id);
  const runs = workspace.runs.filter(run => run.assignee_id === agent.id || run.executor_id === agent.id || tasks.some(task => task.id === run.task_id));
  const dept = workspace.departments.find(item => item.id === agent.department_id);
  return <>
    <header className="page-heading agent-heading"><div className="agent-heading-name"><Avatar name={agent.name} large /><div><h1>{agent.name}</h1><p>{dept?.name || 'Employee'} · {agent.role || 'Virtual employee'}</p></div></div>{canManageWork(workspace.viewer.role) && <div className="toolbar-row"><button type="button" className="button" onClick={editAgent}><Icon name="edit" size={16} /> Edit employee</button>{!agent.archived && <button type="button" className="button button-primary" onClick={createTask}><Icon name="plus" size={17} /> Assign task</button>}</div>}</header>
    <div className="overview-grid"><div className="panel-stack"><TaskList workspace={workspace} tasks={tasks} openTask={openTask} />
      <section className="panel activity-panel"><PanelHeading title="Runs and results" />{runs.length ? <ul className="activity-list">{runs.map(run => <li key={run.id}><span className="stat-icon tint-blue"><Icon name="activity" size={16} /></span><div className="activity-main"><button type="button" className="text-button" onClick={() => openTask(run.task_id, run.id)}>{workspace.tasks.find(task => task.id === run.task_id)?.title || 'Run'}</button><small>{formatDate(run.scheduled_at || run.started_at, workspace.company.timezone)}{run.error ? ` · ${run.error}` : ''}</small></div><StatusPill value={run.state || run.status} /></li>)}</ul> : <Empty icon="activity">No runs for this employee yet.</Empty>}</section>
    </div><div className="panel-stack"><section className="panel agent-profile"><PanelHeading title="Employee profile"><StatusPill value={agent.archived ? 'archived' : agent.enabled ? agent.availability : 'disabled'} /></PanelHeading><h3>Capabilities</h3>{agent.capabilities?.length ? <div className="tag-row">{agent.capabilities.map(capability => <span key={capability}>{label(capability)}</span>)}</div> : <p className="muted">No capabilities configured.</p>}<h3>Instructions</h3><p className="muted multiline">{agent.instructions || 'No instructions saved.'}</p></section><ScheduleSummary workspace={workspace} tasks={tasks} openTask={openTask} all /></div></div>
  </>;
}
