import { useMemo, useState } from 'react';
import { type Api, type Employee, type Task, type Workspace, canManageWork, formatDate, isOverdue, label } from './api.ts';
import { Avatar, Empty, PanelHeading, StatusPill } from './components.tsx';
import { Icon, type IconName } from './icons.tsx';
import { ManagerCommand } from './manager.tsx';

export type Page = 'overview' | 'agents' | 'organization' | 'reports' | 'notifications';
type OpenTask = (id: string, runId?: string) => void;

export function Sidebar({ workspace, page, selectPage, employee, selectEmployee, addEmployee, display, collapsed, toggle }: { workspace: Workspace; page: Page; selectPage(page: Page): void; employee: string; selectEmployee(id: string): void; addEmployee(): void; display: boolean; collapsed: boolean; toggle(): void }) {
  const [department, setDepartment] = useState('');
  const [query, setQuery] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const departments = workspace.departments.filter(item => !item.archived || includeArchived);
  const departmentName = (id: string) => workspace.departments.find(item => item.id === id)?.name || '';
  const agents = workspace.agents.filter(agent => departments.some(item => item.id === agent.department_id) && (!agent.archived || includeArchived) && (!department || department === agent.department_id) && `${agent.name} ${agent.role} ${departmentName(agent.department_id)}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const count = workspace.notifications.filter(item => !item.read_at).length;
  const writable = canManageWork(workspace.viewer.role);
  const links: [Page, IconName, string][] = [['overview', 'dashboard', 'Overview'], ['organization', 'people', 'Organization'], ['reports', 'chart', 'Performance'], ['notifications', 'bell', 'Notifications']];
  const status = (agent: Employee) => agent.archived ? 'Archived' : !agent.enabled ? 'Disabled' : workspace.tasks.some(task => task.agent_id === agent.id && task.state === 'running') ? 'Working now' : label(agent.availability);
  const selected = (id: string) => page === 'agents' && employee === id;

  if (collapsed && !display) return <aside className="sidebar rail" aria-label="Agents">
    <button type="button" className="icon-button" onClick={toggle} aria-expanded={false} aria-label="Show agents" title="Show agents"><Icon name="right" size={16} /></button>
    {writable && <button type="button" className="icon-button" onClick={addEmployee} aria-label="Create agent" title="Create agent"><Icon name="plus" size={16} /></button>}
    <div className="rail-agents">{agents.map(agent => <button type="button" key={agent.id} className={`rail-agent${selected(agent.id) ? ' active' : ''}`} onClick={() => selectEmployee(agent.id)} aria-label={agent.name} title={`${agent.name} · ${status(agent)}`} aria-current={selected(agent.id) ? 'page' : undefined}><Avatar name={agent.name} /></button>)}</div>
  </aside>;

  return <aside className={`sidebar${display ? ' sidebar-open' : ''}`} aria-label="Agents">
    <div className="workspace-card"><div><strong>{workspace.company.name}</strong><small>{workspace.demo ? 'Demo workspace' : 'Company workspace'}</small></div><button type="button" className="icon-button collapse-button" onClick={toggle} aria-expanded aria-label="Hide agents" title="Hide agents"><Icon name="left" size={16} /></button></div>
    <nav className="sidebar-nav" aria-label="Workspace">{links.map(([key, icon, title]) => <button type="button" key={key} onClick={() => selectPage(key)} className={`sidebar-row${page === key ? ' active' : ''}`} aria-current={page === key ? 'page' : undefined}><Icon name={icon} size={18} /><span>{title}</span>{key === 'notifications' && count > 0 && <small className="badge-number">{count}</small>}</button>)}</nav>
    <div className="sidebar-section employee-section"><div className="sidebar-title"><h2>Agents</h2><small>{agents.length}</small></div>
      {writable && <button className="button button-primary create-agent" type="button" onClick={addEmployee}><Icon name="plus" size={16} /> Create agent</button>}
      <label className="search"><Icon name="search" size={15} /><input aria-label="Search agents" placeholder="Find an agent" value={query} onChange={event => setQuery(event.target.value)} /></label>
      {departments.length > 1 && <select className="department-filter" aria-label="Filter by department" value={department} onChange={event => setDepartment(event.target.value)}><option value="">All departments</option>{departments.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select>}
      <div className="employee-list">{agents.map(agent => {
        const open = workspace.tasks.filter(task => task.agent_id === agent.id && !['verified_complete', 'cancelled'].includes(task.state)).length;
        return <button type="button" className={`employee-row${selected(agent.id) ? ' active' : ''}`} key={agent.id} onClick={() => selectEmployee(agent.id)} aria-current={selected(agent.id) ? 'page' : undefined}><Avatar name={agent.name} /><span><strong>{agent.name}</strong><small>{agent.role || departmentName(agent.department_id)}</small></span>{open > 0 && <small title={`${open} open tasks`}>{open}</small>}<i className={`availability ${status(agent) === 'Working now' ? 'working' : agent.availability}${agent.enabled && !agent.archived ? '' : ' offline'}`} title={status(agent)} /></button>;
      })}{agents.length === 0 && <div className="sidebar-empty">No matching agents.</div>}</div>
      <label className="check archive-toggle"><input type="checkbox" checked={includeArchived} onChange={event => setIncludeArchived(event.target.checked)} /> Include archived</label>
    </div>
    <div className="sidebar-footer"><span className={`worker-dot${workspace.worker?.online ? ' online' : ''}`} /><div><strong>{workspace.worker?.online ? 'Worker online' : 'Worker offline'}</strong></div></div>
  </aside>;
}

const statuses = ['draft', 'assigned', 'queued', 'running', 'blocked', 'awaiting_review', 'verified_complete', 'failed', 'cancelled'];

export function TaskList({ workspace, tasks, openTask, filter, title = 'Assignments' }: { workspace: Workspace; tasks: Task[]; openTask: OpenTask; filter?: string; title?: string }) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState('');
  const agents = useMemo(() => new Map(workspace.agents.map(agent => [agent.id, agent])), [workspace.agents]);
  const filtered = tasks.filter(task => (!filter || filter === 'overdue' && isOverdue(task) || filter === task.state) && (!status || status === task.state) && `${task.title} ${task.objective}`.toLowerCase().includes(query.trim().toLowerCase()));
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
  const events = workspace.notifications.slice(0, 3);
  const cards: [IconName, string, number, string, string][] = [
    ['tasks', 'Assignments', tasks.length, 'blue', ''],
    ['check', 'Awaiting review', tasks.filter(task => task.state === 'awaiting_review').length, 'lavender', 'awaiting_review'],
    ['alert', 'Blocked', tasks.filter(task => task.state === 'blocked').length, 'sand', 'blocked'],
    ['clock', 'Overdue', tasks.filter(isOverdue).length, 'pink', 'overdue'],
  ];
  return <>
    <header className="page-heading"><div><h1>Office overview</h1><p>Give work to your agents, then review what they finish.</p></div>{canManageWork(workspace.viewer.role) && <button type="button" className="button button-primary" onClick={createTask}><Icon name="plus" size={18} /> New task</button>}</header>
    <div className="stat-grid">{cards.map(([icon, title, value, tone, key]) => <button type="button" className={`stat-card${filter === key && key ? ' stat-selected' : ''}`} key={title} aria-pressed={key ? filter === key : filter === ''} onClick={() => setFilter(filter === key ? '' : key)}><span className={`stat-icon tint-${tone}`}><Icon name={icon} size={20} /></span><div><span>{title}</span><strong>{value}</strong></div></button>)}</div>
    <div className="panel-stack">
      <ManagerCommand api={api} managerName={company.manager_name} afterConfirm={changed} aiEnabled={workspace.providers.ai} />
      <TaskList key={filter} workspace={workspace} tasks={tasks} openTask={openTask} filter={filter} />
      <div className="pair-grid">
        <section className="panel activity-panel"><PanelHeading title="Recent runs" />{runs.length ? <ul className="activity-list">{runs.slice(0, 5).map(run => <li key={run.id}><div className="activity-main"><button type="button" className="text-button" onClick={() => openTask(run.task_id, run.id)}>{tasks.find(task => task.id === run.task_id)?.title || 'Task run'}</button><small>{formatDate(run.scheduled_at || run.started_at, company.timezone)}</small></div><StatusPill value={run.state || run.status} /></li>)}</ul> : <Empty icon="activity">Runs appear here once agents start work.</Empty>}</section>
        <section className="panel activity-panel"><PanelHeading title="Latest updates"><button className="text-button" type="button" onClick={() => selectPage('notifications')}>View all</button></PanelHeading>{events.length ? <ul className="activity-list">{events.map(item => <li key={item.id}><span className={`notice-indicator${item.read_at ? ' read' : ''}`} /><div className="activity-main"><button className="text-button" type="button" onClick={() => openTask(item.task_id)}>{item.title || tasks.find(task => task.id === item.task_id)?.title || 'Task update'}</button><small>{item.message || label(item.event)}</small></div></li>)}</ul> : <Empty icon="bell">You’re up to date.</Empty>}</section>
      </div>
    </div>
  </>;
}
