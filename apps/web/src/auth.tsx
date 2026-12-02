// Optional password (ROOFLINE_PASSWORD on the server). Without one, the gate is invisible.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { LOCKED_EVENT, request } from './store.tsx';

interface AuthState {
  required: boolean;
  signOut(): Promise<void>;
}
const Ctx = createContext<AuthState>({ required: false, signOut: async () => {} });
export const useAuth = () => useContext(Ctx);

type Status = { checked: false } | { checked: true; required: boolean; signedIn: boolean };

export function AuthGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<Status>({ checked: false });
  const check = useCallback(() => {
    request<{ required: boolean; signedIn: boolean }>('GET', '/api/auth')
      .then((r) => setStatus({ checked: true, ...r }))
      // Server unreachable: carry on, and the app shows "Connecting…" until it is back.
      .catch(() => setStatus((s) => (s.checked ? s : { checked: true, required: false, signedIn: true })));
  }, []);
  useEffect(() => {
    check();
    const locked = () => check();
    window.addEventListener(LOCKED_EVENT, locked);
    return () => window.removeEventListener(LOCKED_EVENT, locked);
  }, [check]);
  const signOut = useCallback(async () => {
    await request('POST', '/api/logout').catch(() => {});
    setStatus({ checked: true, required: true, signedIn: false });
  }, []);

  const required = status.checked && status.required;
  const value = useMemo(() => ({ required, signOut }), [required, signOut]);
  if (!status.checked) return null;
  if (status.required && !status.signedIn) return <SignIn onDone={check} />;
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

function SignIn({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await request('POST', '/api/login', { password });
      onDone();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  };
  return (
    <div className="signin">
      <form className="panel signin-card" onSubmit={submit}>
        <h1>Roofline</h1>
        <p className="hint">This Roofline asks for a password.</p>
        {/* Lets password managers save the password against something. */}
        <input type="text" name="username" autoComplete="username" value="roofline" readOnly hidden />
        <label className="label" htmlFor="signin-password">
          Password
        </label>
        <input
          id="signin-password"
          className="input"
          type="password"
          autoComplete="current-password"
          autoFocus
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          aria-invalid={!!error}
          aria-describedby={error ? 'signin-error' : undefined}
        />
        {error && (
          <p id="signin-error" className="signin-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary" type="submit" disabled={busy || !password}>
          {busy ? 'Signing in…' : 'Sign in'}
        </button>
      </form>
    </div>
  );
}
