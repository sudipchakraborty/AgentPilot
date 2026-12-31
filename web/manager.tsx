import { useEffect, useRef, useState } from 'react';
import type { ManagerResponse } from '../server/manager/types.ts';
import { type Api, type Employee, errorMessage, label } from './api.ts';
import { ErrorBox, StatusPill } from './components.tsx';
import { Icon } from './icons.tsx';
import { nativeSpeechProvider, type SpeechLocale, type SpeechProvider } from './voice.ts';

export function ManagerCommand({ api, managerName, afterConfirm, aiEnabled, agent, department, speech = nativeSpeechProvider() }: { api: Api; managerName: string; afterConfirm(): void; aiEnabled: boolean; agent?: Employee; department?: string; speech?: SpeechProvider }) {
  const [command, setCommand] = useState('');
  const [provider, setProvider] = useState('local');
  const [preview, setPreview] = useState<ManagerResponse>();
  const [error, setError] = useState('');
  const [voiceError, setVoiceError] = useState('');
  const [message, setMessage] = useState('');
  const [working, setWorking] = useState(false);
  const [showSpeech, setShowSpeech] = useState(false);
  const [allowed, setAllowed] = useState(false);
  const [locale, setLocale] = useState<SpeechLocale>('en-IN');
  const [recording, setRecording] = useState(false);
  const capture = useRef<ReturnType<SpeechProvider['listen']> | null>(null);
  const name = agent ? `${agent.name}${department ? ` in ${department}` : ''}` : 'Nandini in Purchase';
  const examples = agent ? [`status ${name}`, `ask ${name} to draft a weekly status update`, `assign Reconcile slips to ${name}`]
    : ['status', 'ask Nandini to draft a vendor checklist', 'create agent Mina in Purchase', 'assign Reconcile slips to Nandini in Purchase', 'add ₹15 chai expense to Office Cash Book', 'Nandini এর অবস্থা দেখাও'];
  const proposal = preview?.kind === 'proposal' ? preview : undefined;

  useEffect(() => () => capture.current?.abort(), []);

  function edit(value: string) {
    setCommand(value);
    setPreview(undefined);
    setMessage('');
  }

  function startVoice() {
    if (!allowed || working || capture.current) return;
    setVoiceError('');
    try {
      capture.current = speech.listen(locale, {
        transcript: edit,
        error: setVoiceError,
        end() { capture.current = null; setRecording(false); },
      });
      setRecording(true);
    } catch (problem) { setVoiceError(errorMessage(problem)); }
  }

  function stopVoice() { capture.current?.stop(); }

  async function previewCommand() {
    if (!command.trim() || working || recording) return;
    setWorking(true);
    setError('');
    setMessage('');
    setPreview(undefined);
    try { setPreview(await api.request<ManagerResponse>('/commands/preview', 'POST', { text: command, provider })); }
    catch (problem) { setError(errorMessage(problem)); }
    finally { setWorking(false); }
  }

  async function confirm() {
    if (!proposal || working || recording) return;
    setWorking(true);
    setError('');
    try {
      const result = await api.request<{ message?: string }>('/commands/confirm', 'POST', { id: proposal.id });
      setPreview(undefined);
      setMessage(result?.message || 'Manager command confirmed.');
      afterConfirm();
    } catch (problem) { setError(errorMessage(problem)); }
    finally { setWorking(false); }
  }

  return <section className="panel manager-panel">
    <div className="manager-heading"><span className="manager-icon"><Icon name="bot" size={21} /></span><div><h2>Manager command</h2><p>{managerName}</p></div></div>
    <form onSubmit={event => { event.preventDefault(); void previewCommand(); }}>
      <label className="visually-hidden" htmlFor="manager-command">Command or transcript</label>
      <textarea id="manager-command" rows={3} placeholder="Ask for status or assign work…" value={command} onChange={event => edit(event.target.value)} disabled={working} />
      <div className="command-actions">
        <button className={`icon-button${showSpeech ? ' is-active' : ''}`} aria-label="Voice settings" aria-expanded={showSpeech} type="button" onClick={() => { if (showSpeech) stopVoice(); setShowSpeech(!showSpeech); }}><Icon name="mic" size={17} /></button>
        <select aria-label="Command provider" value={provider} onChange={event => { setProvider(event.target.value); setPreview(undefined); }} disabled={working}><option value="local">Local commands</option><option value="ai">{aiEnabled ? 'Configured AI' : 'AI (setup required)'}</option></select>
        <button className="button button-primary" type="submit" disabled={!command.trim() || working || recording}>Preview <Icon name="arrow" size={16} /></button>
      </div>
    </form>
    {showSpeech && <div className="voice-panel">
      <label className="check"><input type="checkbox" checked={allowed} onChange={event => { setAllowed(event.target.checked); if (!event.target.checked) { capture.current?.abort(); capture.current = null; setRecording(false); } }} /> Allow browser speech recognition</label>
      <p>Speech may use your browser’s connected service. Release to stop, then edit the transcript before previewing.</p>
      <div className="toolbar-row"><select aria-label="Speech language" value={locale} disabled={recording} onChange={event => setLocale(event.target.value as SpeechLocale)}><option value="en-IN">English (India)</option><option value="bn-IN">বাংলা (ভারত)</option></select>
        <button type="button" className={`button${recording ? ' button-recording' : ''}`} disabled={!allowed || !speech.available} onPointerDown={event => { if (event.button !== 0) return; event.currentTarget.setPointerCapture(event.pointerId); startVoice(); }} onPointerUp={stopVoice} onPointerCancel={stopVoice} onBlur={stopVoice} onKeyDown={event => { if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) { event.preventDefault(); startVoice(); } }} onKeyUp={event => { if (event.key === ' ' || event.key === 'Enter') { event.preventDefault(); stopVoice(); } }}><Icon name="mic" size={15} /> {recording ? 'Listening…' : 'Hold to talk'}</button></div>
      <ErrorBox>{voiceError || (!speech.available ? 'Speech provider is unavailable in this browser. You can type a command above.' : '')}</ErrorBox>
    </div>}
    <ErrorBox>{error}</ErrorBox>
    {message && <p role="status" className="success-note">{message}</p>}
    {preview && <div className="command-preview" role="region" aria-label={proposal ? 'Proposed action' : 'Manager response'}>
      <strong>{proposal ? 'Review proposed action' : 'Manager response'}</strong>
      {(preview.kind === 'clarify' || preview.kind === 'unavailable') && <p>{preview.message}</p>}
      {preview.kind === 'status' && <><p>{preview.summary}</p>{preview.tasks.length > 0 && <ul>{preview.tasks.map(task => <li key={task.id}>{task.title} <StatusPill value={task.state} /></li>)}</ul>}</>}
      {proposal && <>
        <dl>{Object.entries(proposal.preview).map(([key, value]) => <div key={key}><dt>{label(key)}</dt><dd>{key === 'action' ? label(value) : value}</dd></div>)}</dl>
        <div className="toolbar-row"><button type="button" className="button" onClick={() => setPreview(undefined)} disabled={working}>Dismiss</button><button type="button" className="button button-primary" onClick={() => void confirm()} disabled={working || recording}>Confirm action</button></div>
      </>}
    </div>}
    <details className="command-examples"><summary>Command examples</summary><ul>{examples.map(example => <li key={example}><button type="button" className="text-button" onClick={() => edit(example)}>{example}</button></li>)}</ul></details>
  </section>;
}
