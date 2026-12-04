import { useEffect, useState } from 'react';
import { type Api, type Draft, type Run, type TaskDetail, type Workspace, canManageWork, errorMessage, formatDate, label } from './api.ts';
import { Dialog, Empty, ErrorBox, Field, StatusPill } from './components.tsx';
import { Icon } from './icons.tsx';
import { Editor, HandoverEditor, ScheduleEditor, TaskEditor } from './task-editor.tsx';

type Sheet = 'edit' | 'schedule' | 'handover' | 'manual' | 'import' | 'review' | 'draft';
type Tab = 'Details' | 'Runs and evidence' | 'History';

export function TaskWorkspace({ api, workspace, taskId, close, changed, selectedRunId }: { api: Api; workspace: Workspace; taskId: string; close(): void; changed(): void; selectedRunId?: string }) {
  const [detail, setDetail] = useState<TaskDetail>();
  const [tab, setTab] = useState<Tab>(selectedRunId ? 'Runs and evidence' : 'Details');
  const [sheet, setSheet] = useState<Sheet>();
  const [selectedRun, setSelectedRun] = useState<Run>();
  const [draftAtReview, setDraftAtReview] = useState<Draft>();
  const [selectedDraft, setSelectedDraft] = useState<Draft>();
  const [error, setError] = useState('');
  const [operation, setOperation] = useState('');
  const [refetch, setRefetch] = useState(0);
  const timezone = workspace.company.timezone;
  const writable = canManageWork(workspace.viewer.role);
  const task = detail?.task;
  const taskState = workspace.tasks.find(item => item.id === taskId)?.state;
  const taskVersion = workspace.tasks.find(item => item.id === taskId)?.version;

  useEffect(() => {
    let mounted = true;
    api.request<TaskDetail>(`/tasks/${taskId}`).then(result => { if (mounted) setDetail(result); }, problem => { if (mounted) setError(errorMessage(problem)); });
    return () => { mounted = false; };
  }, [api, taskId, refetch, taskState, taskVersion]);

  function saved() {
    setError('');
    setRefetch(current => current + 1);
    changed();
  }

  async function act(action: 'approve' | 'run' | 'cancel') {
    if (action === 'cancel' && !window.confirm('Cancel this task and its pending runs?')) return;
    setOperation(action);
    setError('');
    try { await api.request(`/tasks/${taskId}/${action}`, 'POST', action === 'cancel' ? undefined : { expected_version: task?.version }); saved(); }
    catch (problem) { setError(errorMessage(problem)); }
    finally { setOperation(''); }
  }

  async function download(path: string, filename: string) {
    setError('');
    try { await api.download(path, filename); }
    catch (problem) { setError(errorMessage(problem)); }
  }

  const employee = workspace.agents.find(agent => agent.id === task?.agent_id);
  const department = workspace.departments.find(item => item.id === task?.department_id);
  const active = detail?.runs.some(run => ['queued', 'running', 'retrying'].includes(run.state || ''));
  const cancelled = task?.state === 'cancelled';
  const awaitingReview = task?.state === 'awaiting_review';
  const editable = writable && !active && !cancelled && !awaitingReview;
  const latestVerification = detail?.runs.find(run => run.state === 'verified_complete')?.scheduled_at || '';
  const currentManualReminder = detail?.schedule && !detail.schedule.paused && detail.schedule.mode !== 'manual' && detail.runs.some(run => run.state === 'no_work' && (run.scheduled_at || '') > latestVerification);
  const closeSheet = () => setSheet(undefined);

  return <>
    <Dialog title={task?.title || 'Task workspace'} close={close} drawer>
      {!detail && !error && <p className="muted" role="status">Loading assignment…</p>}
      <ErrorBox>{error}</ErrorBox>
      {!detail && error && <button type="button" className="button" onClick={() => { setError(''); setRefetch(value => value + 1); }}>Retry</button>}
      {detail && task && <>
        <div className="task-meta"><StatusPill value={task.state} /><span>{department?.name || 'Department'}{employee ? ` · ${employee.name}` : ''}</span><span className="version-tag">v{task.version}</span></div>
        <div className="task-action-row">
          {editable && <button type="button" className="button" onClick={() => setSheet('edit')}><Icon name="edit" size={15} /> Edit task</button>}
          {editable && task.agent_id && task.capability === 'cash_book' && !task.approved_at && <button type="button" className="button button-primary" disabled={Boolean(operation)} onClick={() => void act('approve')}>Approve ledger action</button>}
          {editable && task.agent_id && task.capability !== 'manual' && (task.capability !== 'cash_book' || task.approved_at) && <button type="button" className="button button-primary" disabled={Boolean(operation)} onClick={() => void act('run')}>Queue run</button>}
          {editable && task.agent_id && task.capability === 'manual' && (task.state !== 'verified_complete' || currentManualReminder) && <button type="button" className="button button-primary" onClick={() => setSheet('manual')}><Icon name="upload" size={15} /> Add manual evidence</button>}
          {writable && !cancelled && task.state !== 'verified_complete' && <button type="button" className="button" disabled={Boolean(operation)} onClick={() => void act('cancel')}>Cancel task</button>}
        </div>
        <nav className="tabs" aria-label="Task workspace sections">{(['Details', 'Runs and evidence', 'History'] as Tab[]).map(value => <button type="button" key={value} className={tab === value ? 'selected' : ''} aria-current={tab === value ? 'page' : undefined} onClick={() => setTab(value)}>{value}</button>)}</nav>
        {tab === 'Details' && <>
          {task.objective && <section className="detail-section"><h3>Objective</h3><p className="multiline">{task.objective}</p></section>}
          <section className="detail-section"><h3>Assignment</h3><dl className="detail-grid">
            <div><dt>Priority</dt><dd>{label(task.priority)}</dd></div><div><dt>Capability</dt><dd>{task.capability === 'manual' ? 'Manual work' : label(task.capability)}</dd></div>
            <div><dt>Assigned</dt><dd>{formatDate(task.assigned_at, timezone)}</dd></div><div><dt>Deadline</dt><dd>{formatDate(task.due_at, timezone)}</dd></div>
            <div><dt>Requester</dt><dd>{[workspace.viewer, ...workspace.accounts, ...workspace.users].find(person => person.id === task.requester_id)?.name || task.requester_id}</dd></div><div><dt>Owner</dt><dd>{[workspace.viewer, ...workspace.accounts, ...workspace.users].find(person => person.id === task.owner_id)?.name || task.owner_id}</dd></div>
            <div><dt>Time budget</dt><dd>{task.budget_seconds} s</dd></div><div><dt>Task ID</dt><dd className="mono short-id" title={task.id}>{task.id}</dd></div>
          </dl>{editable && task.agent_id && <button type="button" className="button" onClick={() => setSheet('handover')}><Icon name="people" size={15} /> Handover</button>}</section>
          <section className="detail-section"><div className="section-title"><h3>Schedule</h3>{writable && !cancelled && <button className="text-button" type="button" onClick={() => setSheet('schedule')}>Edit schedule</button>}</div><dl className="detail-grid">
            <div><dt>Mode</dt><dd>{label(detail.schedule?.mode || 'manual')}{detail.schedule?.paused ? ' · Paused' : ''}</dd></div><div><dt>Next run</dt><dd>{formatDate(detail.schedule?.next_run_at, detail.schedule?.timezone || timezone)}</dd></div>
            {(detail.schedule?.start_time || detail.schedule?.run_at) && <div><dt>Window</dt><dd>{detail.schedule.start_time ? `${detail.schedule.start_time}–${detail.schedule.end_time || ''}` : `${formatDate(detail.schedule.run_at, detail.schedule.timezone)}${detail.schedule.end_at ? ` – ${formatDate(detail.schedule.end_at, detail.schedule.timezone)}` : ''}`}</dd></div>}
            <div><dt>Time zone</dt><dd>{detail.schedule?.timezone || timezone}</dd></div>
          </dl></section>
          <section className="detail-section"><div className="section-title"><h3>Instructions · v{task.version}</h3><div className="toolbar-row"><button className="text-button" type="button" onClick={() => void download(`/tasks/${task.id}/export`, `${task.title}-v${task.version}.md`)}><Icon name="download" size={15} /> Export</button>{editable && <button className="text-button" type="button" onClick={() => setSheet('import')}><Icon name="upload" size={15} /> Review import</button>}</div></div><pre className="payload">{task.prompt || 'No prompt saved.'}</pre></section>
          <section className="detail-section"><h3>Verification requirements</h3><dl className="detail-grid"><div><dt>Acceptance criteria</dt><dd className="multiline">{task.acceptance || '—'}</dd></div><div><dt>Required evidence</dt><dd className="multiline">{task.output_requirements || '—'}</dd></div></dl>{task.dependencies?.length ? <p className="muted">Dependencies · {task.dependencies.map(id => workspace.tasks.find(item => item.id === id)?.title || id).join(', ')}</p> : null}{task.inputs && Object.keys(task.inputs).length > 0 && <details><summary>Adapter inputs</summary><pre className="payload">{JSON.stringify(task.inputs, null, 2)}</pre></details>}</section>
        </>}
        {tab === 'Runs and evidence' && <>
          {detail.runs.length === 0 && <Empty icon="activity">There are no runs for this task yet.</Empty>}
          {detail.runs.map(run => {
            const state = run.state || run.status;
            const linkedEvidence = detail.evidence.filter(item => item.run_id === run.id);
            const files = detail.artifacts.filter(item => item.run_id === run.id);
            const executor = workspace.agents.find(agent => agent.id === run.executor_id)?.name || [workspace.viewer, ...workspace.accounts, ...workspace.users].find(person => person.id === run.executor_id)?.name || run.executor_id;
            const assignee = workspace.agents.find(agent => agent.id === run.assignee_id)?.name;
            return <section key={run.id} className={`detail-section run-card${run.id === selectedRunId ? ' run-highlight' : ''}`}>
              <div className="section-title"><h3>{formatDate(run.scheduled_at || run.started_at, timezone)}</h3><StatusPill value={state} /></div>
              <dl className="detail-grid"><div><dt>Assignee</dt><dd>{assignee || '—'}</dd></div><div><dt>Executor</dt><dd>{executor || '—'}</dd></div><div><dt>Started</dt><dd>{formatDate(run.started_at, timezone)}</dd></div><div><dt>Finished</dt><dd>{formatDate(run.finished_at || run.ended_at, timezone)}</dd></div><div><dt>Attempts</dt><dd>{run.attempts ?? 0}</dd></div><div><dt>Run ID</dt><dd className="mono short-id" title={run.id}>{run.id}</dd></div></dl>
              <ErrorBox>{run.error}</ErrorBox>{run.next_action && <p className="muted">{run.next_action}</p>}
              {run.review_note && <p className="review-note">{run.review_note}</p>}
              {run.attempts_detail?.length ? <details className="evidence-item"><summary>Execution attempts</summary><ul className="activity-list">{run.attempts_detail.map(attempt => <li key={attempt.id}><div className="activity-main"><strong>Attempt {attempt.attempt}</strong><small>{formatDate(attempt.started_at, timezone)}{attempt.finished_at ? ` – ${formatDate(attempt.finished_at, timezone)}` : ''}</small>{attempt.error && <small>{attempt.error}</small>}</div><StatusPill value={attempt.state} /></li>)}</ul></details> : null}
              {linkedEvidence.map(item => <details className="evidence-item" key={item.id}><summary>{item.label || label(item.kind)} · {item.id.slice(0, 8)}</summary>{item.checksum && <p className="mono wrap">SHA-256 {item.checksum}</p>}<pre className="payload">{JSON.stringify(item.data ?? {}, null, 2)}</pre></details>)}
              {files.map(file => <button key={file.id} className="text-button" type="button" onClick={() => void download(`/artifacts/${file.id}`, file.filename || file.name || 'evidence')}><Icon name="download" size={15} /> {file.filename || file.name || 'Download evidence'}</button>)}
              {writable && state === 'awaiting_review' && <button className="button button-primary" type="button" onClick={() => { setSelectedRun(run); setDraftAtReview(detail.drafts.find(draft => draft.run_id === run.id)); setSheet('review'); }}>Review evidence</button>}
            </section>;
          })}
          {detail.artifacts.filter(item => !detail.runs.some(run => item.run_id === run.id)).map(file => <button key={file.id} className="text-button" type="button" onClick={() => void download(`/artifacts/${file.id}`, file.filename || file.name || 'evidence')}>{file.filename || file.name || 'Download evidence'}</button>)}
          {detail.drafts.map(draft => <section key={draft.id} className="detail-section run-card"><div className="section-title"><h3>Reply draft · v{draft.version}</h3><StatusPill value={draft.state} /></div><p><strong>{draft.subject}</strong></p><p className="muted">Source ID · {draft.source_id}</p><pre className="payload">{draft.body}</pre>{writable && draft.state === 'pending_review' && <button className="button" type="button" onClick={() => { setSelectedDraft(draft); setSheet('draft'); }}>Edit reply draft</button>}</section>)}
        </>}
        {tab === 'History' && <>
          <section className="detail-section"><h3>Prompt versions</h3>{detail.versions.length === 0 && <Empty icon="file">No prompt revisions.</Empty>}{detail.versions.map(version => <details className="evidence-item" key={version.version}><summary>Version {version.version}{version.created_at ? ` · ${formatDate(version.created_at, timezone)}` : ''}</summary><pre className="payload">{version.prompt || 'Empty prompt'}</pre></details>)}</section>
          <section className="detail-section"><h3>Handovers</h3>{detail.handovers.length === 0 && <Empty icon="people">No handovers recorded.</Empty>}{detail.handovers.map(handover => <details className="evidence-item" key={handover.id}><summary>{formatDate(handover.created_at, timezone)} · {workspace.agents.find(agent => agent.id === handover.to_agent_id)?.name || 'Receiving employee'}</summary><dl className="detail-grid"><div><dt>Completed</dt><dd className="multiline">{handover.completed}</dd></div><div><dt>Remaining</dt><dd className="multiline">{handover.remaining}</dd></div><div><dt>Blockers</dt><dd className="multiline">{handover.blockers}</dd></div><div><dt>Evidence IDs</dt><dd>{(handover.evidence_ids || []).join(', ') || '—'}</dd></div></dl><h4>Original prompt</h4><pre className="payload">{handover.original_prompt}</pre></details>)}</section>
        </>}
      </>}
    </Dialog>
    {task && detail && sheet === 'edit' && <TaskEditor api={api} workspace={workspace} task={task} close={closeSheet} saved={saved} />}
    {task && detail && sheet === 'schedule' && <ScheduleEditor api={api} task={task} timezone={timezone} schedule={detail.schedule} close={closeSheet} saved={saved} />}
    {task && sheet === 'handover' && <HandoverEditor api={api} workspace={workspace} task={task} close={closeSheet} saved={saved} />}
    {task && sheet === 'manual' && <Editor title="Submit manual evidence" close={closeSheet} action="Submit for review" onSaved={() => { setTab('Runs and evidence'); saved(); }} submit={async form => {
      const file = form.get('evidence');
      if (!(file instanceof File) || !file.size) throw new Error('Choose a file with work evidence.');
      if (file.size > 1_000_000) throw new Error('Choose an evidence file below 1 MB.');
      const content_base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(',')[1]);
        reader.onerror = () => reject(new Error('Could not read the selected file.'));
        reader.readAsDataURL(file);
      });
      await api.request(`/tasks/${task.id}/manual`, 'POST', { filename: file.name, content_base64 });
    }}><Field label="Evidence file"><input name="evidence" type="file" required /></Field></Editor>}
    {task && sheet === 'import' && <ImportPrompt api={api} taskId={task.id} close={closeSheet} saved={saved} />}
    {sheet === 'review' && selectedRun && <Editor title="Review execution evidence" close={closeSheet} action="Record decision" onSaved={saved} submit={async form => { await api.request(`/runs/${selectedRun.id}/review`, 'POST', { decision: form.get('decision'), note: form.get('note'), expected_draft_version: draftAtReview?.version }); }}><div className="form-grid single-column">{draftAtReview && <div><h3>Reply draft · v{draftAtReview.version}</h3><p><strong>{draftAtReview.subject}</strong></p><pre className="payload">{draftAtReview.body}</pre></div>}<Field label="Decision"><select name="decision" required defaultValue="" autoFocus><option value="" disabled>Choose a decision</option><option value="approve">Approve verified evidence</option><option value="reject">Reject evidence</option></select></Field><Field label="Review note"><textarea name="note" rows={4} /></Field></div></Editor>}
    {sheet === 'draft' && selectedDraft && <Editor title="Edit reply draft" close={closeSheet} action="Save draft" onSaved={saved} submit={async form => { await api.request(`/drafts/${selectedDraft.id}`, 'PATCH', { subject: form.get('subject'), body: form.get('body'), expected_version: selectedDraft.version }); }}><div className="form-grid single-column"><Field label="Subject"><input name="subject" defaultValue={selectedDraft.subject} required /></Field><Field label="Draft reply"><textarea name="body" rows={8} defaultValue={selectedDraft.body} required /></Field></div></Editor>}
  </>;
}

function ImportPrompt({ api, taskId, close, saved }: { api: Api; taskId: string; close(): void; saved(): void }) {
  const [markdown, setMarkdown] = useState('');
  const [preview, setPreview] = useState<{ prompt: string; objective: string; acceptance: string; output_requirements: string; expected_version: number; base_version: number; changed: boolean }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  function update(value: string) { setMarkdown(value); setPreview(undefined); setError(''); }
  async function submit(save: boolean) {
    setBusy(true);
    setError('');
    try {
      if (save) { await api.request(`/tasks/${taskId}/import`, 'POST', { markdown }); close(); saved(); }
      else setPreview(await api.request(`/tasks/${taskId}/import/preview`, 'POST', { markdown }));
    } catch (problem) { setError(errorMessage(problem)); }
    finally { setBusy(false); }
  }

  return <Dialog title="Review prompt import" close={close} wide dirty={Boolean(markdown)}>
    <div className="form-grid single-column">
      <Field label="Open exported Markdown"><input type="file" accept=".md,.markdown,.txt,text/plain,text/markdown" disabled={busy} onChange={event => { const file = event.target.files?.[0]; if (file) void file.text().then(update, () => setError('Could not read the Markdown file.')); }} /></Field>
      <Field label="Versioned Markdown" help="Keep the task and base version fields from the exported file."><textarea rows={9} className="mono" value={markdown} disabled={busy} onChange={event => update(event.target.value)} /></Field>
      <ErrorBox>{error}</ErrorBox>
      {preview && <section className="command-preview" aria-label="Import preview"><strong>{preview.changed ? `Review instructions from v${preview.base_version}` : 'This file matches the saved prompt.'}</strong><dl><div><dt>Objective</dt><dd className="multiline">{preview.objective || '—'}</dd></div><div><dt>Acceptance criteria</dt><dd className="multiline">{preview.acceptance || '—'}</dd></div><div><dt>Output requirements</dt><dd className="multiline">{preview.output_requirements || '—'}</dd></div></dl><pre className="payload">{preview.prompt}</pre></section>}
      <div className="editor-footer"><button type="button" className="button" disabled={!markdown.trim() || busy} onClick={() => void submit(false)}>Validate and preview</button><button type="button" className="button button-primary" disabled={!preview?.changed || busy} onClick={() => void submit(true)}>Import reviewed prompt</button></div>
    </div>
  </Dialog>;
}
