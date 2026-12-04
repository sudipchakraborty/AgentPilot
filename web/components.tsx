import { useEffect, useRef, type ReactNode } from 'react';
import { label } from './api.ts';
import { Icon, type IconName } from './icons.tsx';

export function StatusPill({ value }: { value?: string | null }) {
  return <span className={`status status-${value || 'none'}`}><i />{label(value)}</span>;
}

export function Avatar({ name, large = false }: { name: string; large?: boolean }) {
  const initials = name.trim().split(/\s+/).slice(0, 2).map(word => Array.from(word)[0]).join('').toUpperCase();
  const colors = ['blue', 'lavender', 'green', 'pink', 'sand'];
  const color = colors[Array.from(name).reduce((sum, letter) => sum + letter.codePointAt(0)!, 0) % colors.length];
  return <span aria-hidden="true" className={`avatar avatar-${color}${large ? ' avatar-large' : ''}`}>{initials || '?'}</span>;
}

export function Empty({ icon = 'folder', children }: { icon?: IconName; children: ReactNode }) {
  return <div className="empty"><Icon name={icon} size={22} /><span>{children}</span></div>;
}

export function Field({ label: title, help, children }: { label: string; help?: string; children: ReactNode }) {
  return <label className="field"><span>{title}</span>{children}{help && <small>{help}</small>}</label>;
}

export function ErrorBox({ children }: { children?: ReactNode }) {
  return children ? <div className="error-box" role="alert"><Icon name="alert" size={16} /><span>{children}</span></div> : null;
}

/** Native dialog with focus trapping, Escape handling, and a shared discard guard. */
export function Dialog({ title, children, close, wide = false, dirty = false, drawer = false }: { title: string; children: ReactNode; close(): void; wide?: boolean; dirty?: boolean; drawer?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  function dismiss() {
    if (!dirty || window.confirm('Discard unsaved changes?')) close();
  }
  useEffect(() => {
    const node = dialog.current;
    if (!node) return;
    node.showModal();
    return () => node.close();
  }, []);

  return <dialog ref={dialog} className={`dialog${wide ? ' dialog-wide' : ''}${drawer ? ' dialog-drawer' : ''}`} onCancel={event => { event.preventDefault(); dismiss(); }} aria-label={title}>
    <div className="dialog-heading"><h2>{title}</h2><button type="button" className="icon-button" onClick={dismiss} aria-label="Close dialog"><Icon name="close" /></button></div>
    <div className="dialog-body">{children}</div>
  </dialog>;
}

export function PanelHeading({ title, subtitle, children }: { title: string; subtitle?: string; children?: ReactNode }) {
  return <div className="panel-heading"><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{children}</div>;
}
