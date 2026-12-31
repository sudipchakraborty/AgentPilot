import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { type Api, type Employee, type Identity, type Workspace, createApi, errorMessage, label } from './api.ts';
import { Avatar, Dialog, Empty, ErrorBox, Field } from './components.tsx';
import { Icon } from './icons.tsx';
import { AgentSpace } from './agent-space.tsx';
import { Insights } from './insights.tsx';
import { Overview, Sidebar, type Page } from './office-view.tsx';
import { OpenWorkspace, Organization, OrganizationEditor, SimulatedInbox } from './organization.tsx';
import { AuditLog, Notifications, Reports } from './reporting.tsx';
import { Editor, TaskEditor } from './task-editor.tsx';
import { TaskWorkspace } from './task-workspace.tsx';
import './styles.css';

type Bootstrap = Workspace | { demo: false; viewer: null };
type Modal = 'workspace' | 'export' | 'help' | 'support' | 'incoming' | 'audit';
type OrgModal = Parameters<typeof OrganizationEditor>[0]['modal'];
type Panels = { left: boolean; right: boolean };
const defaults: Identity = { user: '', company: '' };

function loadIdentity(): Identity {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem('agentpilot.identity') || '{}') }; }
  catch { return { ...defaults }; }
}

function loadPanels(): Panels {
  const fallback = { left: false, right: window.innerWidth <= 1170 };
  try { return { ...fallback, ...JSON.parse(localStorage.getItem('agentpilot.panels') || '{}') }; }
  catch { return fallback; }
}

function App() {
  const [identity, setIdentity] = useState(loadIdentity);
  const [data, setData] = useState<Bootstrap>();
  const [page, setPage] = useState<Page>('overview');
  const [employee, setEmployee] = useState('');
  const [task, setTask] = useState<{ id: string; runId?: string }>();
  const [taskEditor, setTaskEditor] = useState<{ employee?: Employee }>();
  const [organizationEditor, setOrganizationEditor] = useState<OrgModal>();
  const [modal, setModal] = useState<Modal>();
  const [sidebar, setSidebar] = useState(false);
  const [collapsed, setCollapsed] = useState(loadPanels);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const sequence = useRef(0);
  const api = useMemo(() => createApi(identity), [identity]);
  const main = useRef<HTMLElement>(null);
  const selectedAgent = data?.viewer && data.agents.find(agent => agent.id === employee);

  const reload = useCallback(async () => {
    const request = ++sequence.current;
    try {
      const value = await api.request<Bootstrap>('/bootstrap');
      if (request === sequence.current) { setData(value); setError(''); }
    } catch (problem) { if (request === sequence.current) setError(errorMessage(problem)); }
  }, [api]);

  useEffect(() => {
    void reload();
    const timer = window.setInterval(() => { if (!document.hidden) void reload(); }, 6000);
    return () => { window.clearInterval(timer); sequence.current += 1; };
  }, [reload]);

  useEffect(() => {
    if (!toast) return;
    const timeout = window.setTimeout(() => setToast(''), 3200);
    return () => window.clearTimeout(timeout);
  }, [toast]);

  function togglePanel(side: keyof Panels) {
    const next = { ...collapsed, [side]: !collapsed[side] };
    setCollapsed(next);
    localStorage.setItem('agentpilot.panels', JSON.stringify(next));
  }

  function navigate(next: Page) {
    setPage(next); setSidebar(false);
    main.current?.scrollTo({ top: 0 });
  }

  function useIdentity(next: Identity) {
    setIdentity(next); setData(undefined); setError(''); setTask(undefined); setModal(undefined); setEmployee(''); navigate('overview');
    localStorage.setItem('agentpilot.identity', JSON.stringify(next));
  }

  function openWorkspace(company: string) {
    if (company === (data?.viewer && data.company.id)) { setModal(undefined); navigate('overview'); void reload(); }
    else useIdentity({ ...identity, company });
  }

  async function logout() {
    try { await api.request('/logout', 'POST'); useIdentity(defaults); }
    catch (problem) { setError(errorMessage(problem)); }
  }

  function save() {
    const form = document.getElementById('workspace-editor');
    if (form instanceof HTMLFormElement) { form.requestSubmit(); return; }
    localStorage.setItem('agentpilot.identity', JSON.stringify(identity));
    setToast('Workspace selection saved. Task changes save in their editor.');
  }

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') { event.preventDefault(); save(); }
    };
    window.addEventListener('keydown', keydown);
    return () => window.removeEventListener('keydown', keydown);
  }, [identity]);

  const openTask = (id: string, runId?: string) => setTask({ id, runId });
  const changed = () => { void reload(); };
  const close = () => setModal(undefined);

  if (!data) return <div className="start-screen"><div className="start-card"><Brand /><h1>{error ? 'Workspace unavailable' : 'Opening workspace'}</h1>{error ? <><ErrorBox>{error}</ErrorBox><div className="toolbar-row"><button className="button button-primary" type="button" onClick={changed}>Retry</button>{(identity.company || identity.user) && <button className="button" onClick={() => useIdentity(defaults)} type="button">Open default workspace</button>}</div></> : <p role="status" className="muted">Loading organization and assignments…</p>}</div></div>;
  if (!data.viewer) return <Login api={api} reload={changed} />;

  return <div className="app-shell">
    <header className="topbar">
      <button className="icon-button sidebar-toggle" type="button" aria-label="Toggle navigation" aria-expanded={sidebar} onClick={() => setSidebar(!sidebar)}><Icon name="menu" /></button>
      <button className="brand-button" onClick={() => navigate('overview')} type="button" aria-label="AgentPilot overview"><Brand /></button>
      <nav className="top-menu" aria-label="Application menu">
        <details className="app-menu"><summary>File <Icon name="down" size={13} /></summary><div className="menu-popover">
          <button type="button" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); setModal('workspace'); }}><Icon name="folder" size={16} /> Open Workspace</button>
          <button type="button" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); save(); }}><Icon name="check" size={16} /> Save <kbd>Ctrl+S</kbd></button>
          <button type="button" onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); setModal('export'); }}><Icon name="download" size={16} /> Export</button>
        </div></details>
        <button type="button" onClick={() => setModal('help')}>Help</button><button type="button" onClick={() => setModal('support')}>Support</button>
      </nav>
      <div className="topbar-right"><button type="button" className="icon-button" title="Refresh workspace" aria-label="Refresh workspace" onClick={changed}><Icon name="refresh" size={17} /></button>
      {data.demo && <span className="demo-badge"><i /> Demo mode</span>}
      <details className="app-menu account-menu"><summary aria-label="Workspace account"><Avatar name={data.viewer.name} /><span><strong>{data.viewer.name}</strong><small>{label(data.viewer.role)}</small></span><Icon name="down" size={14} /></summary><div className="menu-popover">
        {data.demo ? <><small className="menu-hint">Preview a workspace role</small>{data.users.map(user => <button type="button" key={user.id} onClick={event => { event.currentTarget.closest('details')?.removeAttribute('open'); useIdentity({ user: user.id, company: 'demo-company' }); }}><Avatar name={user.name} /> {user.name} <span className="muted">{label(user.role)}</span></button>)}</> : <button type="button" onClick={() => void logout()}>Sign out</button>}
      </div></details></div>
    </header>
    <div className="app-body">
      <Sidebar key={data.company.id} workspace={data} page={page} selectPage={navigate} employee={employee} selectEmployee={id => { setEmployee(id); navigate('agents'); }} addEmployee={() => setOrganizationEditor({ kind: 'agent' })} display={sidebar} collapsed={collapsed.left} toggle={() => { if (sidebar) setSidebar(false); else togglePanel('left'); }} />
      <main ref={main} className="main-area" id="main-content">
        <div className="main-inner">
          <div className="breadcrumb"><button type="button" onClick={() => navigate('overview')}>{data.company.name}</button><Icon name="right" size={13} /><span>{page === 'agents' ? selectedAgent?.name || 'Agents' : page === 'reports' ? 'Performance' : label(page)}</span></div>
          <ErrorBox>{error}</ErrorBox>
          {page === 'overview' && <Overview workspace={data} api={api} openTask={openTask} createTask={() => setTaskEditor({})} changed={changed} selectPage={navigate} />}
          {page === 'agents' && (selectedAgent ? <AgentSpace key={selectedAgent.id} api={api} changed={changed} workspace={data} agent={selectedAgent} openTask={openTask} createTask={() => setTaskEditor({ employee: selectedAgent })} editAgent={() => setOrganizationEditor({ kind: 'agent', agent: selectedAgent })} /> : <Empty icon="people">Choose an agent from the sidebar.</Empty>)}
          {page === 'organization' && <Organization workspace={data} open={setOrganizationEditor} />}
          {page === 'reports' && <Reports api={api} workspace={data} openTask={openTask} />}
          {page === 'notifications' && <Notifications api={api} workspace={data} changed={changed} openTask={openTask} simulate={() => setModal('incoming')} audit={() => setModal('audit')} />}
        </div>
      </main>
      <Insights workspace={data} agent={page === 'agents' ? selectedAgent || undefined : undefined} collapsed={collapsed.right} toggle={() => togglePanel('right')} openTask={openTask} />
    </div>
    {toast && <div className="toast" role="status"><Icon name="check" size={17} /> {toast}</div>}
    {task && <TaskWorkspace key={`${task.id}-${task.runId || ''}`} api={api} workspace={data} taskId={task.id} selectedRunId={task.runId} close={() => setTask(undefined)} changed={changed} />}
    {taskEditor && <TaskEditor api={api} workspace={data} department={taskEditor.employee?.department_id} employee={taskEditor.employee?.id} close={() => setTaskEditor(undefined)} saved={id => { changed(); if (id) openTask(id); }} />}
    {organizationEditor && <OrganizationEditor modal={organizationEditor} api={api} workspace={data} close={() => setOrganizationEditor(undefined)} saved={changed} onCompany={openWorkspace} />}
    {modal === 'workspace' && <OpenWorkspace workspace={data} close={close} open={openWorkspace} />}
    {modal === 'export' && <Editor title="Export task instructions" close={close} action="Download Markdown" submit={async form => { const item = data.tasks.find(value => value.id === form.get('task')); if (item) await api.download(`/tasks/${item.id}/export`, `${item.title}-v${item.version}.md`); }}><Field label="Task"><select name="task" required defaultValue={task?.id || ''}><option value="" disabled>Select task to export</option>{data.tasks.map(item => <option key={item.id} value={item.id}>{item.title} · v{item.version}</option>)}</select></Field><p className="muted">Edit the exported Markdown and use Review import in the task workspace to validate and save a revision.</p></Editor>}
    {modal === 'help' && <Help page={page} close={close} />}
    {modal === 'support' && <Support workspace={data} close={close} refresh={changed} />}
    {modal === 'incoming' && <SimulatedInbox api={api} departments={data.departments} close={close} saved={changed} />}
    {modal === 'audit' && <AuditLog api={api} timezone={data.company.timezone} close={close} />}
  </div>;
}

function Brand() { return <span className="brand"><span className="brand-icon"><Icon name="logo" size={20} /></span><strong>AgentPilot</strong></span>; }

function Login({ api, reload }: { api: Api; reload(): void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return <div className="start-screen"><div className="start-card"><Brand /><h1>Sign in to your workspace</h1><form className="form-grid single-column" onSubmit={event => {
    event.preventDefault();
    const fields = Object.fromEntries(new FormData(event.currentTarget));
    setBusy(true); setError('');
    void api.request('/login', 'POST', fields).then(reload, problem => setError(errorMessage(problem))).finally(() => setBusy(false));
  }}><Field label="Email"><input name="email" type="email" autoComplete="username" required /></Field><Field label="Password"><input name="password" type="password" autoComplete="current-password" required /></Field><ErrorBox>{error}</ErrorBox><button className="button button-primary" type="submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button></form></div></div>;
}

function Help({ page, close }: { page: Page; close(): void }) {
  const context: Record<Page, [string, string]> = {
    overview: ['Preview a Manager command', 'Type a supported command or use voice capture. Preview the proposed change, check who and when, then confirm. Status commands are read-only.'],
    agents: ['Give an agent work', 'Describe the result under New task and assign it. An AI agent works until the result is ready or it needs an answer. Open a task card to follow progress, approve the result, or send it back with feedback. The full view has schedules, files, history and handover.'],
    organization: ['Manage departments and agents', 'Open a department or agent editor to update its settings. Archived records can be included in search. Owners and admins manage company settings and human workspace access.'],
    reports: ['Check how metrics are counted', 'Filter the performance table by local date, department and agent. Select an agent’s row to open supporting records. Metric definitions explain the denominator and date basis.'],
    notifications: ['Review delivery status', 'Open a notice to view its task or mark it read. Select an outbox row to inspect a confirmation. Demo incoming mail goes through the task’s reply-draft review.'],
  };
  return <Dialog title="AgentPilot help" close={close}><div className="help-content"><h3>{context[page][0]}</h3><p>{context[page][1]}</p><h3>Work on a prompt outside AgentPilot</h3><p>Export a task’s Markdown, edit the instructions, then validate the file under Review import. The saved version is checked before the new revision is accepted.</p><h3>Check a run that stopped</h3><p>Open Runs and evidence to see its status, error, next action and supporting files. Review the evidence before marking work verified.</p></div></Dialog>;
}

function Support({ workspace, close, refresh }: { workspace: Workspace; close(): void; refresh(): void }) {
  return <Dialog title="Workspace support" close={close}><div className="help-content"><h3>Diagnostics</h3><dl className="detail-grid"><div><dt>Workspace</dt><dd>{workspace.company.name}</dd></div><div><dt>Time zone</dt><dd>{workspace.company.timezone}</dd></div><div><dt>Worker</dt><dd>{workspace.worker?.online ? 'Online' : 'Offline'}</dd></div><div><dt>Mode</dt><dd>{workspace.demo ? 'Demo' : 'Live'}</dd></div></dl><p>If the worker is offline, verify the API and worker processes are running, then refresh. See the repository README for startup and provider setup.</p><button type="button" className="button" onClick={refresh}><Icon name="refresh" size={16} /> Refresh diagnostics</button></div></Dialog>;
}

createRoot(document.getElementById('root')!).render(<StrictMode><App /></StrictMode>);
