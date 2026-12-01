import { useEffect, useId, useRef, type ButtonHTMLAttributes, type HTMLAttributes, type InputHTMLAttributes, type ReactNode, type Ref } from 'react';
import './components.css';

type ButtonVariant = 'default' | 'primary' | 'accent' | 'danger' | 'ghost';

export function Button({ variant = 'default', loading = false, className = '', children, disabled, type = 'button', ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; loading?: boolean; ref?: Ref<HTMLButtonElement> }) {
  return <button {...props} type={type} className={`btn ${variant === 'default' ? '' : variant} ${className}`.trim()} disabled={disabled || loading} aria-busy={loading || undefined}>{loading ? '处理中…' : children}</button>;
}

export function FormField({ label, hint, error, id, className = '', 'aria-describedby': describedBy, ...props }: InputHTMLAttributes<HTMLInputElement> & { label: string; hint?: string; error?: string }) {
  const generatedId = useId();
  const fieldId = id || generatedId;
  const hintId = `${fieldId}-hint`;
  const errorId = `${fieldId}-error`;
  return <div className={`gl-form-field ${className}`}>
    <label className="form-label" htmlFor={fieldId}>{label}</label>
    <input {...props} id={fieldId} className="field" aria-invalid={Boolean(error)} aria-describedby={[describedBy, hint && hintId, error && errorId].filter(Boolean).join(' ') || undefined}/>
    {hint && <p className="form-help" id={hintId}>{hint}</p>}
    {error && <p className="gl-field-error" id={errorId} role="alert">{error}</p>}
  </div>;
}

export function Card({ children, className = '', ...props }: HTMLAttributes<HTMLElement>) {
  return <section {...props} className={`panel panel-pad ${className}`.trim()}>{children}</section>;
}

export function TableContainer({ label, children, className = '' }: { label: string; children: ReactNode; className?: string }) {
  return <div className={`panel table-wrap ${className}`.trim()} role="region" aria-label={label} tabIndex={0}>{children}</div>;
}

export function ChartContainer({ title, description, children, dataTable, className = '' }: { title: string; description: string; children: ReactNode; dataTable: ReactNode; className?: string }) {
  return <section className={`panel panel-pad gl-chart ${className}`.trim()} aria-label={title}>
    <h2 className="section-title">{title}</h2><p className="section-sub">{description}</p>
    <div aria-hidden="true">{children}</div>
    <div className="gl-chart-data"><h3>图表数据</h3>{dataTable}</div>
  </section>;
}

export function StatusBadge({ tone = 'neutral', children }: { tone?: 'neutral' | 'good' | 'warn' | 'bad'; children: ReactNode }) {
  return <span className={`badge ${tone === 'neutral' ? '' : tone}`.trim()}>{children}</span>;
}

const focusable = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
function dialogFocusables(dialog: HTMLElement) {
  return Array.from(dialog.querySelectorAll<HTMLElement>(focusable)).filter(element =>
    element.tabIndex >= 0 && !element.matches(':disabled') && element.getClientRects().length > 0 &&
    getComputedStyle(element).visibility === 'visible' && !element.closest('[inert], [aria-hidden="true"]'));
}

export function ConfirmDialog({ open, title, children, confirmLabel, onConfirm, onCancel, danger = false, busy = false, confirmDisabled = false }: { open: boolean; title: string; children: ReactNode; confirmLabel: string; onConfirm: () => void; onCancel: () => void; danger?: boolean; busy?: boolean; confirmDisabled?: boolean }) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLElement | null>(null);
  const busyRef = useRef(busy);
  const cancelRef = useRef(onCancel);
  busyRef.current = busy;
  cancelRef.current = onCancel;
  useEffect(() => {
    if (!open) return;
    triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const dialog = dialogRef.current;
    const first = dialog ? dialogFocusables(dialog)[0] : undefined;
    (first || dialog)?.focus();
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') { event.preventDefault(); if (!busyRef.current) cancelRef.current(); return; }
      if (event.key !== 'Tab' || !dialog) return;
      const items = dialogFocusables(dialog);
      if (!items.length) { event.preventDefault(); dialog.focus(); return; }
      const current = items.indexOf(document.activeElement as HTMLElement);
      if (event.shiftKey && (current <= 0)) { event.preventDefault(); items[items.length - 1].focus(); }
      else if (!event.shiftKey && (current === items.length - 1 || current < 0)) { event.preventDefault(); items[0].focus(); }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => { document.removeEventListener('keydown', onKeyDown); triggerRef.current?.focus(); };
  }, [open]);
  if (!open) return null;
  return <div className="modal-cover"><div ref={dialogRef} className="modal" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId} tabIndex={-1}>
    <h2 id={titleId}>{title}</h2><div id={descriptionId} className="gl-dialog-body">{children}</div>
    <div className="modal-footer"><Button onClick={onCancel} disabled={busy}>取消</Button><Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} loading={busy} disabled={confirmDisabled}>{confirmLabel}</Button></div>
  </div></div>;
}

export function LoadingState({ label = '正在加载…', className = '', spinner = true }: { label?: string; className?: string; spinner?: boolean }) {
  return <div className={`gl-state gl-loading ${className}`.trim()} role="status" aria-live="polite">{spinner && <span className="gl-spinner" aria-hidden="true"/>}{label}</div>;
}

export function EmptyState({ title, description, action, className = '', role }: { title?: string; description: ReactNode; action?: ReactNode; className?: string; role?: HTMLAttributes<HTMLDivElement>['role'] }) {
  return <div className={`empty gl-state ${className}`.trim()} role={role}>{title && <strong>{title}</strong>}<p>{description}</p>{action}</div>;
}

export function ErrorState({ title = '暂时无法加载', description, onRetry }: { title?: string; description: string; onRetry?: () => void }) {
  return <div className="gl-state notice bad" role="alert"><strong>{title}</strong><p>{description}</p>{onRetry && <Button onClick={onRetry}>重新尝试</Button>}</div>;
}
