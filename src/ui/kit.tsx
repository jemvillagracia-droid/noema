import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';

export function Panel(props: { title?: React.ReactNode; tag?: React.ReactNode; actions?: React.ReactNode; tone?: 'warn' | 'alert'; className?: string; children?: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <section className={`panel ${props.tone || ''} ${props.className || ''}`} style={props.style}>
      {(props.title || props.actions) && (
        <div className="panel-head">
          <div>
            {props.tag && <div className="tag">{props.tag}</div>}
            {props.title && <h3>{props.title}</h3>}
          </div>
          {props.actions && <div className="row">{props.actions}</div>}
        </div>
      )}
      {props.children}
    </section>
  );
}

export function Stat(props: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: 'red' | 'amber' | 'green' }) {
  return (
    <div className={`stat ${props.tone || ''}`}>
      <div className="label">{props.label}</div>
      <div className="value">{props.value}</div>
      {props.hint && <div className="hint">{props.hint}</div>}
    </div>
  );
}

export function Bar(props: { value: number; tone?: 'amber' | 'red' | 'green'; striped?: boolean }) {
  return (
    <div className={`bar ${props.tone || ''} ${props.striped ? 'striped' : ''}`}>
      <i style={{ width: `${Math.max(0, Math.min(1, props.value)) * 100}%` }} />
    </div>
  );
}

export const Loader = () => (
  <span className="loader" aria-label="Processing">
    <i />
    <i />
    <i />
    <i />
  </span>
);

export function Empty(props: { title: string; children?: React.ReactNode }) {
  return (
    <div className="empty">
      <div className="big">{props.title}</div>
      <div style={{ marginTop: 6 }}>{props.children}</div>
    </div>
  );
}

export function Modal(props: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; footer?: React.ReactNode; size?: 'sm' }) {
  useEffect(() => {
    const h = (e: KeyboardEvent) => e.key === 'Escape' && props.onClose();
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [props.onClose]);
  return (
    <div className="modal-back" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className={`modal ${props.size || ''}`} role="dialog" aria-modal="true">
        <div className="modal-head">
          <h3>{props.title}</h3>
          <button className="ghost" onClick={props.onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="modal-body">{props.children}</div>
        {props.footer && <div className="modal-foot">{props.footer}</div>}
      </div>
    </div>
  );
}

export function Tabs<T extends string>(props: { tabs: { id: T; label: React.ReactNode }[]; value: T; onChange: (t: T) => void }) {
  return (
    <div className="tabs" role="tablist">
      {props.tabs.map((t) => (
        <button key={t.id} role="tab" aria-selected={t.id === props.value} className={t.id === props.value ? 'on' : ''} onClick={() => props.onChange(t.id)}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function Seg<T extends string | number>(props: { options: { value: T; label: React.ReactNode }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="seg">
      {props.options.map((o) => (
        <button key={String(o.value)} type="button" className={`sm ${o.value === props.value ? 'on' : ''}`} onClick={() => props.onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Field(props: { label: string; children: React.ReactNode; hint?: React.ReactNode; style?: React.CSSProperties }) {
  return (
    <label className="field" style={props.style}>
      <span>{props.label}</span>
      {props.children}
      {props.hint && <span className="tiny dimmer">{props.hint}</span>}
    </label>
  );
}

export function NumberInput(props: { value: number; onChange: (n: number) => void; min?: number; max?: number; step?: number; style?: React.CSSProperties }) {
  const [txt, setTxt] = useState(String(props.value));
  useEffect(() => setTxt(String(props.value)), [props.value]);
  return (
    <input
      type="number"
      value={txt}
      min={props.min}
      max={props.max}
      step={props.step}
      style={props.style}
      onChange={(e) => {
        setTxt(e.target.value);
        const n = Number(e.target.value);
        if (e.target.value !== '' && Number.isFinite(n)) props.onChange(Math.min(props.max ?? Infinity, Math.max(props.min ?? -Infinity, n)));
      }}
      onBlur={() => setTxt(String(props.value))}
    />
  );
}

// ── toasts & confirm ──
type Toast = { id: number; code: string; text: string; kind: 'info' | 'ok' | 'error' };
type ConfirmReq = { title: string; body: React.ReactNode; confirm: string; danger?: boolean; resolve: (v: boolean) => void };
const Ctx = createContext<{ toast: (code: string, text: string, kind?: Toast['kind']) => void; confirm: (title: string, body: React.ReactNode, confirm?: string, danger?: boolean) => Promise<boolean> }>({
  toast: () => undefined,
  confirm: async () => false,
});
export const useUI = () => useContext(Ctx);

export function UIProvider(props: { children: React.ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [req, setReq] = useState<ConfirmReq | null>(null);
  const toast = useCallback((code: string, text: string, kind: Toast['kind'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, code, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4800);
  }, []);
  const confirm = useCallback((title: string, body: React.ReactNode, c = 'Confirm', danger = false) => new Promise<boolean>((resolve) => setReq({ title, body, confirm: c, danger, resolve })), []);
  return (
    <Ctx.Provider value={{ toast, confirm }}>
      {props.children}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            <div className="code">{t.code}</div>
            <div>{t.text}</div>
          </div>
        ))}
      </div>
      {req && (
        <Modal
          size="sm"
          title={req.title}
          onClose={() => (req.resolve(false), setReq(null))}
          footer={
            <>
              <button onClick={() => (req.resolve(false), setReq(null))}>Cancel</button>
              <button className={req.danger ? 'alert' : 'primary'} onClick={() => (req.resolve(true), setReq(null))} autoFocus>
                {req.confirm}
              </button>
            </>
          }
        >
          <div className="dim">{req.body}</div>
        </Modal>
      )}
    </Ctx.Provider>
  );
}

export function Highlight(props: { text: string; terms: string[] }) {
  const terms = props.terms.filter((t) => t && t.length > 1);
  if (!terms.length) return <>{props.text}</>;
  const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'gi');
  const parts = props.text.split(re);
  return (
    <>
      {parts.map((p, i) => (i % 2 === 1 ? <mark key={i}>{p}</mark> : <React.Fragment key={i}>{p}</React.Fragment>))}
    </>
  );
}

export function TopBar(props: { code: string; title: string; actions?: React.ReactNode; sub?: React.ReactNode }) {
  return (
    <div className="topbar">
      <div>
        <div className="code">{props.code}</div>
        <h1>{props.title}</h1>
        {props.sub && <div className="dim small" style={{ marginTop: 4 }}>{props.sub}</div>}
      </div>
      {props.actions && <div className="actions">{props.actions}</div>}
    </div>
  );
}
