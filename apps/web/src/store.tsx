import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { AppSnapshot, BuiltinPalette, EffectMeta, ScanStatus, ServerMessage } from '@roofline/shared';

export class ApiError extends Error {
  status: number;
  constructor(status: number, msg: string) {
    super(msg);
    this.status = status;
  }
}

/** Fired when the server says to sign in (the optional password); the auth gate re-checks. */
export const LOCKED_EVENT = 'roofline:locked';

export async function request<T = AppSnapshot>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: body !== undefined ? { 'content-type': 'application/json' } : {},
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (res.status === 401 && path !== '/api/login') window.dispatchEvent(new Event(LOCKED_EVENT));
  if (!res.ok) throw new ApiError(res.status, json?.error ?? res.statusText);
  return json as T;
}

export interface Catalog {
  version: string | null;
  effects: EffectMeta[];
  builtinPalettes: BuiltinPalette[];
}

interface Store {
  snap: AppSnapshot | null;
  catalog: Catalog | null;
  connected: boolean;
  scan: ScanStatus;
  /** Latest live LED frame (RGB triples). Read inside animation frames, not in render. */
  liveRef: React.RefObject<Uint8Array | null>;
  liveAt: React.RefObject<number>;
  subscribeLive(): () => void;
  /** Call an endpoint that returns a snapshot, and adopt it. Errors are shown as a toast. */
  act(method: string, path: string, body?: unknown): Promise<AppSnapshot | null>;
  call<T>(method: string, path: string, body?: unknown): Promise<T>;
  setSnap(s: AppSnapshot): void;
  error: string | null;
  showError(msg: string | null): void;
  refreshCatalog(): void;
}

const Ctx = createContext<Store | null>(null);

export function StoreProvider({ children }: { children: ReactNode }) {
  const [snap, setSnap] = useState<AppSnapshot | null>(null);
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [connected, setConnected] = useState(false);
  const [scan, setScan] = useState<ScanStatus>({ active: false, frame: -1, totalFrames: 0, seq: 0 });
  const [error, setError] = useState<string | null>(null);
  const liveRef = useRef<Uint8Array | null>(null);
  const liveAt = useRef(0);
  const wsRef = useRef<WebSocket | null>(null);
  const liveCount = useRef(0);
  const errTimer = useRef<number | undefined>(undefined);

  const showError = useCallback((msg: string | null) => {
    setError(msg);
    window.clearTimeout(errTimer.current);
    if (msg) errTimer.current = window.setTimeout(() => setError(null), 6000);
  }, []);

  const refreshCatalog = useCallback(() => {
    request<Catalog>('GET', '/api/catalog').then(setCatalog).catch(() => {});
  }, []);

  useEffect(() => {
    let stopped = false;
    let retry: number | undefined;
    const open = () => {
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${proto}://${location.host}/api/ws`);
      wsRef.current = ws;
      ws.onopen = () => {
        setConnected(true);
        if (liveCount.current > 0) ws.send(JSON.stringify({ live: true }));
      };
      ws.onmessage = (e) => {
        const m = JSON.parse(e.data) as ServerMessage;
        if (m.type === 'snapshot') setSnap(m.snapshot);
        else if (m.type === 'scan') setScan(m.status);
        else if (m.type === 'live') {
          const bin = atob(m.rgb);
          const arr = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
          liveRef.current = arr;
          liveAt.current = performance.now();
        }
      };
      ws.onclose = () => {
        setConnected(false);
        if (wsRef.current === ws) wsRef.current = null;
        if (!stopped) {
          // A refused socket may mean the session ran out: let the auth gate check.
          window.dispatchEvent(new Event(LOCKED_EVENT));
          retry = window.setTimeout(open, 2000);
        }
      };
    };
    open();
    refreshCatalog();
    return () => {
      stopped = true;
      window.clearTimeout(retry);
      wsRef.current?.close();
    };
  }, [refreshCatalog]);

  // Re-fetch the catalog once the controller is known (first run, version change).
  const version = snap?.controller.version;
  useEffect(() => {
    if (version && catalog?.version !== version) refreshCatalog();
  }, [version, catalog?.version, refreshCatalog]);

  const subscribeLive = useCallback(() => {
    liveCount.current++;
    if (liveCount.current === 1) wsRef.current?.readyState === WebSocket.OPEN && wsRef.current.send(JSON.stringify({ live: true }));
    return () => {
      liveCount.current = Math.max(0, liveCount.current - 1);
      if (liveCount.current === 0) wsRef.current?.readyState === WebSocket.OPEN && wsRef.current.send(JSON.stringify({ live: false }));
    };
  }, []);

  const act = useCallback(
    async (method: string, path: string, body?: unknown) => {
      try {
        const res = await request<AppSnapshot | { snapshot: AppSnapshot }>(method, path, body);
        const s = 'snapshot' in res ? res.snapshot : res;
        if (s && 'rooflines' in s) setSnap(s);
        return s;
      } catch (e) {
        showError((e as Error).message);
        return null;
      }
    },
    [showError],
  );

  const call = useCallback(async <T,>(method: string, path: string, body?: unknown) => {
    const res = await request<T>(method, path, body);
    const s = (res as { snapshot?: AppSnapshot })?.snapshot;
    if (s) setSnap(s);
    return res;
  }, []);

  const value = useMemo<Store>(
    () => ({ snap, catalog, connected, scan, liveRef, liveAt, subscribeLive, act, call, setSnap, error, showError, refreshCatalog }),
    [snap, catalog, connected, scan, subscribeLive, act, call, error, showError, refreshCatalog],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): Store {
  const s = useContext(Ctx);
  if (!s) throw new Error('useStore outside StoreProvider');
  return s;
}

/** Snapshot that is guaranteed loaded (screens render a loader until then). */
export function useSnap(): AppSnapshot {
  const { snap } = useStore();
  if (!snap) throw new Error('snapshot not loaded');
  return snap;
}
