import { useState } from 'react';
import { type Api, type Department, type Employee, type Role, type Viewer, type Workspace, canManageCompany, errorMessage, label } from './api.ts';
import { Dialog, Empty, ErrorBox, Field, PanelHeading, StatusPill } from './components.tsx';
import { Icon } from './icons.tsx';
import { Editor } from './task-editor.tsx';

type EditorProps = { api: Api; close(): void; saved(): void };
type OrganizationModal = { kind: 'company' | 'new-company' | 'department' | 'agent' | 'user'; department?: Department; agent?: Employee; person?: Viewer };
const capabilityNames: Record<string, string> = { manual: 'Work done by a person', ai_work: 'AI written work', cash_book: 'Office Cash Book entries', email_draft: 'Email reply drafts' };
export type OpenOrganization = (modal: OrganizationModal) => void;

export function Organization({ workspace, open }: { workspace: Workspace; open: OpenOrganization }) {
  const { viewer, company, departments, agents, accounts: users } = workspace;
  const controls = canManageCompany(viewer.role);
  const canManageEmployee = controls || viewer.role === 'manager' || viewer.role === 'lead';
  const [query, setQuery] = useState('');
  const [showArchived, setShowArchived] = useState(false);
  const visible = departments.filter(item => (!item.archived || showArchived) && (item.name.toLowerCase().includes(query.trim().toLowerCase()) || agents.some(agent => agent.department_id === item.id && agent.name.toLowerCase().includes(query.trim().toLowerCase()))));

  return <>
    <header className="page-heading"><div><h1>Organization</h1><p>{company.name} · {company.manager_name}</p></div>{controls && <div className="toolbar-row">{viewer.role === 'owner' && <button type="button" className="button" onClick={() => open({ kind: 'new-company' })}><Icon name="plus" size={16} /> Company</button>}<button type="button" className="button button-primary" onClick={() => open({ kind: 'company' })}><Icon name="settings" size={16} /> Company settings</button></div>}</header>
    <section className="panel org-panel">
      <PanelHeading title="Departments" subtitle="Browse department folders and their agents.">{controls && <button type="button" className="button" onClick={() => open({ kind: 'department' })}><Icon name="plus" size={16} /> Department</button>}</PanelHeading>
      <div className="filters"><label className="search"><Icon name="search" size={16} /><input aria-label="Search departments" placeholder="Search departments and agents" value={query} onChange={event => setQuery(event.target.value)} /></label><label className="check"><input type="checkbox" checked={showArchived} onChange={event => setShowArchived(event.target.checked)} /> Show archived</label></div>
      {visible.length === 0 && <Empty>No matching departments.</Empty>}
      {visible.map(department => <section className="org-department" key={department.id}>
        <div className="section-title"><h3><Icon name="folder" size={17} /> {department.name} {department.archived ? <StatusPill value="archived" /> : null}</h3><div className="toolbar-row">{controls && <button type="button" className="text-button" onClick={() => open({ kind: 'department', department })}>Edit department</button>}{canManageEmployee && !department.archived && <button type="button" className="text-button" onClick={() => open({ kind: 'agent', department })}><Icon name="plus" size={15} /> Agent</button>}</div></div>
        {agents.filter(agent => agent.department_id === department.id && (!agent.archived || showArchived)).map(agent => <div className="directory-row" key={agent.id}><div><strong>{agent.name}</strong><small>{agent.role || 'Virtual employee'}</small></div><StatusPill value={agent.archived ? 'archived' : agent.enabled ? agent.availability : 'disabled'} />{canManageEmployee && <button type="button" className="text-button" onClick={() => open({ kind: 'agent', agent })}>Edit</button>}</div>)}
        {!agents.some(agent => agent.department_id === department.id && (!agent.archived || showArchived)) && <p className="muted">No agents in this department.</p>}
      </section>)}
    </section>
    {controls && <section className="panel org-panel"><PanelHeading title="Workspace access" subtitle="Set human workspace roles and department scope."><button type="button" className="button" onClick={() => open({ kind: 'user' })}><Icon name="plus" size={16} /> User</button></PanelHeading>{users.length === 0 && <Empty icon="people">No human accounts listed.</Empty>}{users.map(person => <div className="directory-row" key={person.id}><div><strong>{person.name}</strong><small>{person.email}</small></div><StatusPill value={person.role} />{person.role !== 'owner' && <button type="button" className="text-button" onClick={() => open({ kind: 'user', person })}>Edit</button>}</div>)}</section>}
  </>;
}

export function OrganizationEditor({ modal, api, workspace, close, saved, onCompany }: EditorProps & { modal: OrganizationModal; workspace: Workspace; onCompany(id: string): void }) {
  const { department, agent, person } = modal;
  const { company, departments } = workspace;
  const grants = canManageCompany(workspace.viewer.role);
  if (modal.kind === 'company' || modal.kind === 'new-company') {
    const creating = modal.kind === 'new-company';
    return <Editor title={creating ? 'Create company' : 'Company settings'} close={close} onSaved={saved} submit={async form => {
      const result = await api.request<{ id?: string; company?: { id: string } }>(creating ? '/companies' : '/company', creating ? 'POST' : 'PATCH', Object.fromEntries(form));
      const id = result?.id || result?.company?.id;
      if (creating && id) onCompany(id);
    }}><div className="form-grid single-column">
      <Field label="Company name"><input name="name" required defaultValue={creating ? '' : company.name} /></Field>
      <Field label="Time zone"><input name="timezone" required defaultValue={creating ? 'Asia/Kolkata' : company.timezone} /></Field>
      {!creating && <><Field label="Manager agent name"><input name="manager_name" required defaultValue={company.manager_name} /></Field><Field label="Manager instructions"><textarea name="manager_instructions" rows={4} defaultValue={company.manager_instructions} /></Field></>}
    </div></Editor>;
  }
  if (modal.kind === 'department') return <Editor title={department ? 'Edit department' : 'Create department'} close={close} onSaved={saved} submit={async form => {
    await api.request(department ? `/departments/${department.id}` : '/departments', department ? 'PATCH' : 'POST', { name: form.get('name'), archived: form.has('archived') });
  }}><div className="form-grid single-column"><Field label="Department name"><input name="name" required defaultValue={department?.name} /></Field>{department && <label className="check"><input type="checkbox" name="archived" defaultChecked={Boolean(department.archived)} /> Archive department</label>}</div></Editor>;
  if (modal.kind === 'agent') return <Editor title={agent ? 'Edit agent' : 'Create agent'} close={close} onSaved={saved} submit={async form => {
    await api.request(agent ? `/agents/${agent.id}` : '/agents', agent ? 'PATCH' : 'POST', { ...Object.fromEntries([...form].filter(([key]) => key !== 'capability')), ...(grants ? { capabilities: form.getAll('capability') } : {}), enabled: form.has('enabled'), archived: form.has('archived') });
  }}><div className="form-grid">
    <Field label="Agent name"><input name="name" required defaultValue={agent?.name} /></Field>
    <Field label="Department"><select name="department_id" defaultValue={agent?.department_id || department?.id || ''} required><option value="" disabled>Select department</option>{departments.filter(item => !item.archived || item.id === agent?.department_id).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></Field>
    <Field label="Agent role"><input name="role" defaultValue={agent?.role || 'Virtual employee'} /></Field>
    <Field label="Availability"><select name="availability" defaultValue={agent?.availability || 'available'}>{['available', 'busy', 'offline'].map(value => <option key={value} value={value}>{label(value)}</option>)}</select></Field>
    <fieldset className="span-two flat-fieldset capability-set" disabled={!grants}><legend>What this agent can do</legend>{[...new Set([...Object.keys(capabilityNames), ...(agent?.capabilities || [])])].map(key => <label className="check" key={key}><input type="checkbox" name="capability" value={key} defaultChecked={(agent?.capabilities ?? (grants ? ['manual', 'ai_work'] : ['manual'])).includes(key)} /> {capabilityNames[key] || label(key)}</label>)}{!grants && <small className="muted">An Owner or Admin manages these permissions.</small>}</fieldset>
    <div className="span-two"><Field label="Agent instructions"><textarea name="instructions" rows={4} defaultValue={agent?.instructions} /></Field></div>
    <label className="check"><input type="checkbox" name="enabled" defaultChecked={agent ? Boolean(agent.enabled) : true} /> Enabled</label>
    {agent && <label className="check"><input type="checkbox" name="archived" defaultChecked={Boolean(agent.archived)} /> Archive agent</label>}
  </div></Editor>;
  return <UserEditor api={api} departments={departments} person={person} close={close} saved={saved} demo={workspace.demo} />;
}

function UserEditor({ api, person, departments, close, saved, demo }: EditorProps & { person?: Viewer; departments: Department[]; demo: boolean }) {
  const [role, setRole] = useState<Role>(person?.role || 'viewer');
  return <Editor title={person ? 'Edit user access' : 'Create workspace user'} close={close} onSaved={saved} submit={async form => {
    const fields = Object.fromEntries(form);
    await api.request(person ? `/users/${person.id}` : '/users', person ? 'PATCH' : 'POST', { ...fields, department_id: fields.department_id || null, password: fields.password || undefined });
  }}><div className="form-grid single-column">
    <Field label="Name"><input name="name" defaultValue={person?.name} required /></Field><Field label="Email"><input name="email" type="email" defaultValue={person?.email} required /></Field>
    <Field label="Role"><select name="role" value={role} onChange={event => setRole(event.target.value as Role)}>{['admin', 'manager', 'lead', 'viewer', 'auditor'].map(value => <option value={value} key={value}>{label(value)}</option>)}</select></Field>
    <Field label="Department access"><select name="department_id" defaultValue={person?.department_id || ''} required={role === 'lead'}><option value="">Company-wide</option>{departments.filter(dept => !dept.archived).map(dept => <option value={dept.id} key={dept.id}>{dept.name}</option>)}</select></Field>
    {!demo && <Field label={person ? 'New password (optional)' : 'Initial password'}><input name="password" type="password" minLength={12} autoComplete="new-password" required={!person} /></Field>}
  </div></Editor>;
}

export function OpenWorkspace({ workspace, close, open }: { workspace: Workspace; close(): void; open(id: string): void }) {
  const [selected, setSelected] = useState(workspace.company.id);
  return <Dialog title="Open workspace" close={close}>
    <form className="form-grid single-column" onSubmit={event => { event.preventDefault(); open(selected); close(); }}>
      <Field label="Workspace"><select value={selected} onChange={event => setSelected(event.target.value)}>{(workspace.companies.length ? workspace.companies : [workspace.company]).map(company => <option key={company.id} value={company.id}>{company.name}</option>)}</select></Field>
      <p className="muted">Opening the workspace reloads its current assignments, schedules and evidence.</p>
      <div className="editor-footer"><button type="submit" className="button button-primary">Open workspace</button></div>
    </form>
  </Dialog>;
}

export function SimulatedInbox({ api, close, saved, departments }: EditorProps & { departments: Department[] }) {
  const [accepted, setAccepted] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  return <Dialog title="Simulate incoming email" close={close}>
    <form className="form-grid single-column" onSubmit={event => {
      event.preventDefault();
      if (busy) return;
      const fields = Object.fromEntries(new FormData(event.currentTarget));
      setError(''); setAccepted(''); setBusy(true);
      void api.request('/demo/incoming', 'POST', fields).then(() => { setAccepted('Incoming event recorded. Run the matching email draft task to prepare its reply.'); saved(); }, problem => setError(errorMessage(problem))).finally(() => setBusy(false));
    }}>
      <Field label="Department"><select name="department_id" defaultValue={departments.find(department => department.id === 'purchase')?.id || departments.find(department => !department.archived)?.id || ''} required><option value="">Choose department</option>{departments.filter(department => !department.archived).map(department => <option value={department.id} key={department.id}>{department.name}</option>)}</select></Field>
      <Field label="Source ID"><input name="source_id" defaultValue="simulated-quote-001" required /></Field><Field label="Sender"><input name="sender" type="email" defaultValue="supplier@example.test" required /></Field>
      <Field label="Subject"><input name="subject" defaultValue="Quote for office supplies" required /></Field><Field label="Message"><textarea name="body" rows={4} defaultValue="Could you confirm receipt of our quote?" required /></Field>
      <ErrorBox>{error}</ErrorBox>{accepted && <div className="success-note" role="status">{accepted}</div>}
      <div className="editor-footer"><button className="button button-primary" type="submit" disabled={busy}>Record incoming event</button></div>
    </form>
  </Dialog>;
}
