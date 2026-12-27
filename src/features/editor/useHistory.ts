import { useCallback, useRef, useState } from 'react';

const LIMIT = 20;

/** Undo / redo over whole edit snapshots. `set` is live (slider drag), `commit` closes one step. */
export function useHistory<T>(initial: T) {
  const [state, setState] = useState(initial);
  const cur = useRef(initial);
  const h = useRef({ past: [] as T[], future: [] as T[], base: initial });
  const [, bump] = useState(0);
  const put = (v: T) => {
    cur.current = v;
    setState(v);
  };

  const commit = useCallback(() => {
    const q = h.current;
    if (q.base === cur.current || JSON.stringify(q.base) === JSON.stringify(cur.current)) return;
    q.past = [...q.past, q.base].slice(-LIMIT);
    q.future = [];
    q.base = cur.current;
    bump((n) => n + 1);
  }, []);
  const set = useCallback((f: (v: T) => T) => put(f(cur.current)), []);
  const apply = useCallback((f: (v: T) => T) => {
    commit();
    put(f(cur.current));
    commit();
  }, [commit]);
  /** Changes the present without a step of its own: undo goes back to what was before the action that led here. */
  const amend = useCallback((f: (v: T) => T) => {
    const closed = h.current.base === cur.current;
    put(f(cur.current));
    if (closed) h.current.base = cur.current;
  }, []);
  const undo = useCallback(() => {
    commit();
    const q = h.current, p = q.past.at(-1);
    if (p === undefined) return;
    q.past = q.past.slice(0, -1);
    q.future = [cur.current, ...q.future];
    q.base = p;
    put(p);
  }, [commit]);
  const redo = useCallback(() => {
    const q = h.current, [n, ...rest] = q.future;
    if (n === undefined) return;
    q.past = [...q.past, cur.current].slice(-LIMIT);
    q.future = rest;
    q.base = n;
    put(n);
  }, []);
  return { state, cur, set, commit, apply, amend, undo, redo, canUndo: h.current.past.length > 0 || h.current.base !== state, canRedo: h.current.future.length > 0 };
}
