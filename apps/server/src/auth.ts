// Optional password for the whole app (ROOFLINE_PASSWORD). Off unless set.
//
// Signing in sets a signed, HttpOnly session cookie: `v1.<expires ms>.<HMAC>`. The HMAC key is
// derived from a random per-install secret (kept in the database, so sessions survive restarts)
// and the password, so changing the password signs every device out. Sessions are stateless:
// signing out clears this browser's cookie only.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const SESSION_COOKIE = 'roofline_session';
const SESSION_DAYS = 365;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60_000;

export interface Auth {
  required: boolean;
  /** True when the request's cookies hold a valid session (or no password is set). */
  isSignedIn(cookieHeader: string | undefined): boolean;
  /** Check a password from `ip`. `retryAfter` (seconds) when too many attempts failed. */
  signIn(password: unknown, ip: string): { ok: true; cookie: (secure: boolean) => string } | { ok: false; retryAfter?: number };
  signOutCookie(secure: boolean): string;
}

const digest = (s: string) => createHash('sha256').update(s).digest();
const b64url = (b: Buffer) => b.toString('base64url');

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}

export function createAuth(opts: { password?: string; secret: () => string; now?: () => number }): Auth {
  const now = opts.now ?? Date.now;
  const password = opts.password ?? '';
  if (!password) {
    return {
      required: false,
      isSignedIn: () => true,
      signIn: () => ({ ok: true, cookie: () => '' }),
      signOutCookie: () => '',
    };
  }
  const key = createHmac('sha256', opts.secret()).update(password).digest();
  const sign = (payload: string) => b64url(createHmac('sha256', key).update(payload).digest());
  const failures = new Map<string, number[]>();

  const cookie = (value: string, maxAge: number, secure: boolean) =>
    `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

  return {
    required: true,
    isSignedIn(header) {
      const token = parseCookies(header)[SESSION_COOKIE];
      const m = token?.match(/^(v1\.(\d+))\.([\w-]+)$/);
      if (!m || Number(m[2]) < now()) return false;
      const expected = Buffer.from(sign(m[1]));
      const got = Buffer.from(m[3]);
      return got.length === expected.length && timingSafeEqual(got, expected);
    },
    signIn(given, ip) {
      const t = now();
      const recent = (failures.get(ip) ?? []).filter((f) => t - f < FAILURE_WINDOW_MS);
      if (recent.length >= MAX_FAILURES) return { ok: false, retryAfter: Math.ceil((recent[0] + FAILURE_WINDOW_MS - t) / 1000) };
      if (typeof given === 'string' && timingSafeEqual(digest(given), digest(password))) {
        failures.delete(ip);
        const payload = `v1.${t + SESSION_DAYS * 86_400_000}`;
        return { ok: true, cookie: (secure) => cookie(`${payload}.${sign(payload)}`, SESSION_DAYS * 86_400, secure) };
      }
      recent.push(t);
      failures.set(ip, recent);
      return { ok: false };
    },
    signOutCookie: (secure) => cookie('', 0, secure),
  };
}

/** A random secret, created once per install. */
export function newSecret(): string {
  return randomBytes(32).toString('base64url');
}
