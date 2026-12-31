import type { ReactNode } from 'react';
import { type Employee, type Metric, type Task, type Workspace, duration, formatDate, isOverdue, label, needsYou } from './api.ts';
import { Empty, PanelHeading } from './components.tsx';
import { Icon } from './icons.tsx';

type OpenTask = (id: string, runId?: string) => void;
const statusOrder = ['running', 'queued', 'awaiting_review', 'blocked', 'failed', 'assigned', 'draft', 'verified_complete', 'cancelled'];

function Tile({ title, value }: { title: string; value: number }) {
  return <div className="metric-tile"><span>{title}</span><strong>{value}</strong></div>;
}

/** Single-hue horizontal bars. Every value is printed, so nothing depends on color. */
function Bars({ rows, empty }: { rows: { key: string; name: string; value: number }[]; empty: string }) {
  const peak = Math.max(...rows.map(row => row.value), 1);
  return rows.length ? <ul className="bar-list">{rows.map(row => <li key={row.key} title={`${row.name}: ${row.value}`}><span>{row.name}</span><strong>{row.value}</strong><i aria-hidden="true"><b style={{ width: `${row.value / peak * 100}%` }} /></i></li>)}</ul> : <p className="muted">{empty}</p>;
}

function Meter({ title, part, whole, empty }: { title: string; part: number; whole: number; empty: string }) {
  const percent = whole ? Math.round(part / whole * 100) : 0;
  return <div className="meter-row" title={whole ? `${title}: ${part} of ${whole}` : empty}><span>{title}</span><strong>{whole ? `${percent}%` : '—'}</strong><i role="meter" aria-label={title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={whole ? `${part} of ${whole}` : empty}><b style={{ width: `${percent}%` }} /></i><small>{whole ? `${part} of ${whole}` : empty}</small></div>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="insight-section"><h3>{title}</h3>{children}</section>;
}

const sum = (rows: Metric[], key: string) => rows.reduce((total, row) => total + Number(row[key] || 0), 0);

/** Right-hand metrics for the selected agent, or for the whole office when no agent is open. */
export function Insights({ workspace, agent, collapsed, toggle, openTask }: { workspace: Workspace; agent?: Employee; collapsed: boolean; toggle(): void; openTask: OpenTask }) {
  if (collapsed) return <aside className="insights rail" aria-label="Metrics"><button type="button" className="icon-button" onClick={toggle} aria-expanded={false} aria-label="Show metrics" title="Show metrics"><Icon name="chart" size={17} /></button></aside>;
  const tasks: Task[] = agent ? workspace.tasks.filter(task => task.agent_id === agent.id) : workspace.tasks;
  const rows = (workspace.metrics?.rows || []).filter(row => !agent || row.agent_id === agent.id);
  const open = tasks.filter(task => !['verified_complete', 'cancelled'].includes(task.state));
  const attention = tasks.filter(needsYou);
  const taskIds = new Set(tasks.map(task => task.id));
  const upcoming = workspace.schedules.filter(schedule => taskIds.has(schedule.task_id) && schedule.next_run_at && !schedule.paused)
    .sort((a, b) => a.next_run_at!.localeCompare(b.next_run_at!)).slice(0, 4);
  const titleOf = (id: string) => tasks.find(task => task.id === id)?.title || 'Task';

  return <aside className="insights" aria-label="Metrics">
    <PanelHeading title={agent ? `${agent.name}’s metrics` : 'Office metrics'}><button type="button" className="icon-button" onClick={toggle} aria-expanded aria-label="Hide metrics" title="Hide metrics"><Icon name="right" size={16} /></button></PanelHeading>
    <div className="metric-tiles"><Tile title="Open" value={open.length} /><Tile title="Needs you" value={attention.length} /><Tile title="Verified" value={tasks.filter(task => task.state === 'verified_complete').length} /><Tile title="Overdue" value={tasks.filter(isOverdue).length} /></div>
    <Section title="Needs you">{attention.length ? <ul className="activity-list">{attention.slice(0, 5).map(task => <li key={task.id}><div className="activity-main"><button type="button" className="text-button" onClick={() => openTask(task.id)}>{task.title}</button><small>{task.state === 'assigned' ? 'Waiting for approval' : label(task.state)}</small></div></li>)}</ul> : <p className="muted">Nothing is waiting for you.</p>}</Section>
    <Section title="Tasks by status"><Bars empty="No tasks yet." rows={statusOrder.map(state => ({ key: state, name: label(state), value: tasks.filter(task => task.state === state).length })).filter(row => row.value)} /></Section>
    <Section title="Results">
      <Meter title="Verified completion" part={sum(rows, 'completion_verified')} whole={sum(rows, 'eligible_completion')} empty="No assignments yet" />
      <Meter title="On time" part={sum(rows, 'on_time')} whole={sum(rows, 'due_verified')} empty="No verified deadlines yet" />
      <dl className="fact-list">{agent && <><div><dt>Average finish</dt><dd>{duration(rows[0]?.average_finish_seconds)}</dd></div><div><dt>Time blocked</dt><dd>{duration(rows[0]?.blocked_seconds)}</dd></div></>}<div><dt>Failed runs</dt><dd>{sum(rows, 'failures')}</dd></div><div><dt>Retries</dt><dd>{sum(rows, 'retries')}</dd></div></dl>
    </Section>
    {!agent && <Section title="Open tasks by agent"><Bars empty="No open assignments." rows={workspace.agents.map(item => ({ key: item.id, name: item.name, value: open.filter(task => task.agent_id === item.id).length })).filter(row => row.value).sort((a, b) => b.value - a.value).slice(0, 8)} /></Section>}
    <Section title="Upcoming runs">{upcoming.length ? <ul className="activity-list">{upcoming.map(schedule => <li key={schedule.task_id}><div className="activity-main"><button type="button" className="text-button" onClick={() => openTask(schedule.task_id)}>{titleOf(schedule.task_id)}</button><small>{formatDate(schedule.next_run_at, schedule.timezone)}</small></div></li>)}</ul> : <p className="muted">Nothing is scheduled.</p>}</Section>
    <Section title="Office systems"><dl className="fact-list"><div><dt>Worker</dt><dd>{workspace.worker?.online ? 'Online' : 'Offline'}</dd></div><div><dt>AI model</dt><dd>{workspace.providers.work || 'Not connected'}</dd></div></dl></Section>
    {!workspace.tasks.length && <Empty icon="chart">Metrics appear once work is assigned.</Empty>}
  </aside>;
}
