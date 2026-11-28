import { useState } from 'react';
import type { DocRecord, Scope, TocNode } from '../types';
import { NumberInput } from './kit';

function contains(node: TocNode, id: string): boolean {
  return node.id === id || node.children.some((c) => contains(c, id));
}

export function ScopeTree(props: { docs: DocRecord[]; value: Scope[]; onChange: (s: Scope[]) => void; compact?: boolean }) {
  const { docs, value } = props;
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const scopeOf = (docId: string) => value.find((s) => s.docId === docId);
  const update = (docId: string, patch: Partial<Scope> | null) => {
    const others = value.filter((s) => s.docId !== docId);
    if (patch === null) return props.onChange(others);
    const cur = scopeOf(docId) || { docId, nodeIds: [] };
    props.onChange([...others, { ...cur, ...patch }].sort((a, b) => docs.findIndex((d) => d.id === a.docId) - docs.findIndex((d) => d.id === b.docId)));
  };

  const isChecked = (doc: DocRecord, path: TocNode[]) => {
    const s = scopeOf(doc.id);
    if (!s) return false;
    if (!s.nodeIds.length) return true;
    return path.some((n) => s.nodeIds.includes(n.id));
  };

  const toggle = (doc: DocRecord, path: TocNode[]) => {
    const node = path[path.length - 1];
    const s = scopeOf(doc.id);
    let ids = new Set(s?.nodeIds || []);
    const wholeDoc = !!s && !s.nodeIds.length;
    if (!isChecked(doc, path)) {
      // add node, drop its descendants
      for (const id of [...ids]) if (contains(node, id)) ids.delete(id);
      ids.add(node.id);
      update(doc.id, { nodeIds: [...ids] });
      return;
    }
    // remove: expand selected ancestors down to the node
    if (wholeDoc) ids = new Set(doc.toc.map((n) => n.id));
    for (let depth = 0; depth < path.length; depth++) {
      const n = path[depth];
      if (ids.has(n.id) && n.id !== node.id) {
        ids.delete(n.id);
        for (const c of n.children) ids.add(c.id);
        if (!n.children.length) ids.delete(n.id);
      }
    }
    ids.delete(node.id);
    if (!ids.size) update(doc.id, null);
    else update(doc.id, { nodeIds: [...ids] });
  };

  const renderNode = (doc: DocRecord, node: TocNode, path: TocNode[]) => {
    const p = [...path, node];
    const key = `${doc.id}:${node.id}`;
    const isOpen = open[key] ?? false;
    const checked = isChecked(doc, p);
    return (
      <div key={node.id}>
        <div className={`node ${node.excluded ? 'excluded' : ''}`}>
          {node.children.length ? (
            <button type="button" className="caret" onClick={() => setOpen({ ...open, [key]: !isOpen })} aria-label={isOpen ? 'Collapse' : 'Expand'}>
              {isOpen ? '▾' : '▸'}
            </button>
          ) : (
            <span className="caret" />
          )}
          <label className="check" style={{ color: 'var(--text)' }}>
            <input type="checkbox" checked={checked} onChange={() => toggle(doc, p)} />
            <span>{node.title}</span>
          </label>
          {node.excluded && <span className="badge" title={node.excludedReason}>skipped</span>}
          <span className="meta">
            {node.pageStart !== null ? `p. ${node.pageStart}${node.pageEnd !== node.pageStart ? `–${node.pageEnd}` : ''}` : ''}
          </span>
        </div>
        {isOpen && node.children.length > 0 && <div className="children">{node.children.map((c) => renderNode(doc, c, p))}</div>}
      </div>
    );
  };

  if (!docs.length) return <div className="dimmer small">No processed documents in the archive yet.</div>;
  return (
    <div className="tree col" style={{ gap: 10 }}>
      {docs.map((doc) => {
        const s = scopeOf(doc.id);
        const whole = !!s && !s.nodeIds.length;
        return (
          <div key={doc.id} style={{ border: '1px solid var(--line)', padding: 10, background: s ? 'rgba(143,92,247,0.05)' : undefined }}>
            <div className="row between">
              <label className="check" style={{ color: 'var(--text)', fontWeight: 600 }}>
                <input type="checkbox" checked={!!s} onChange={() => update(doc.id, s ? null : { nodeIds: [] })} />
                <span>{doc.title}</span>
              </label>
              <span className="row" style={{ gap: 6 }}>
                {s && (
                  <button type="button" className={`xs ${whole ? 'on' : ''}`} onClick={() => update(doc.id, { nodeIds: [] })}>
                    Whole book
                  </button>
                )}
                <button type="button" className="xs ghost" onClick={() => setOpen({ ...open, [doc.id]: !(open[doc.id] ?? !props.compact) })}>
                  {(open[doc.id] ?? !props.compact) ? 'Hide chapters' : 'Pick chapters'}
                </button>
              </span>
            </div>
            {s && (
              <div className="tiny dim" style={{ marginTop: 4 }}>
                {whole ? 'Whole book (front matter, exercises and references are skipped).' : `${s.nodeIds.length} chapter/section(s) selected.`}
              </div>
            )}
            {(open[doc.id] ?? !props.compact) && <div style={{ marginTop: 6 }}>{doc.toc.map((n) => renderNode(doc, n, []))}</div>}
            {s && doc.pageCount ? (
              <div className="row small" style={{ marginTop: 8 }}>
                <span className="dimmer small">Pages</span>
                <NumberInput value={s.pageFrom || 0} min={0} max={doc.pageCount} onChange={(n) => update(doc.id, { pageFrom: n || null })} style={{ width: 80 }} />
                <span className="dimmer">to</span>
                <NumberInput value={s.pageTo || 0} min={0} max={doc.pageCount} onChange={(n) => update(doc.id, { pageTo: n || null })} style={{ width: 80 }} />
                <span className="tiny dimmer">(0 = any, book has {doc.pageCount})</span>
              </div>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
