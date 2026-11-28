import { useEffect, useState } from 'react';
import type { ExamConfig } from '../types';

export function parseHash(): { path: string[]; query: URLSearchParams } {
  const h = window.location.hash.replace(/^#\/?/, '');
  const [p, q] = h.split('?');
  return { path: p ? p.split('/').map(decodeURIComponent) : [], query: new URLSearchParams(q || '') };
}

export function useRoute() {
  const [r, setR] = useState(parseHash);
  useEffect(() => {
    const h = () => {
      setR(parseHash());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', h);
    return () => window.removeEventListener('hashchange', h);
  }, []);
  return r;
}

export function go(path: string) {
  window.location.hash = path.startsWith('#') ? path : `#/${path.replace(/^\//, '')}`;
}

// A hand-off slot for pre-filling the generator from other modules (blueprint, recommendations, TOP 1).
let pending: Partial<ExamConfig> & { _from?: string; _blueprint?: { id: string; slots: { scope: ExamConfig['scopes'][0]; topic: string; count: number; bloom: Record<string, number> }[] } } = {};
export function setPendingConfig(c: typeof pending) {
  pending = c;
}
export function takePendingConfig() {
  const p = pending;
  pending = {};
  return p;
}

export type Route = ReturnType<typeof parseHash>;
