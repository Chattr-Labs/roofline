import { afterEach, describe, expect, it } from 'vitest';
import { rmSync } from 'node:fs';
import WebSocket from 'ws';
import { createAuth, SESSION_COOKIE } from '../src/auth.ts';
import { startTestApp } from './helpers.ts';

describe('session tokens', () => {
  let clock = 1_000_000;
  const make = (password = 'hunter2', secret = 's3cret') => createAuth({ password, secret: () => secret, now: () => clock });
  const signIn = (a: ReturnType<typeof make>, pw = 'hunter2', ip = '1.2.3.4') => {
    const r = a.signIn(pw, ip);
    if (!r.ok) throw new Error('sign-in failed');
    return r.cookie(false).split(';')[0];
  };

  it('no password: nothing is locked', () => {
    const a = createAuth({ secret: () => 'x' });
    expect(a.required).toBe(false);
    expect(a.isSignedIn(undefined)).toBe(true);
  });

  it('a signed-in cookie works until it expires, or the password or secret changes', () => {
    const a = make();
    const cookie = signIn(a);
    expect(a.isSignedIn(cookie)).toBe(true);
    expect(a.isSignedIn(`other=1; ${cookie}`)).toBe(true);
    expect(make('changed').isSignedIn(cookie)).toBe(false);
    expect(make('hunter2', 'new secret').isSignedIn(cookie)).toBe(false);
    clock += 366 * 86_400_000;
    expect(a.isSignedIn(cookie)).toBe(false);
    clock = 1_000_000;
  });

  it('rejects tampered and malformed cookies', () => {
    const a = make();
    const cookie = signIn(a);
    const [, value] = cookie.split('=');
    const [v, exp, sig] = value.split('.');
    expect(a.isSignedIn(`${SESSION_COOKIE}=${v}.${Number(exp) + 1}.${sig}`)).toBe(false);
    expect(a.isSignedIn(`${SESSION_COOKIE}=${v}.${exp}.${sig.slice(0, -1)}`)).toBe(false);
    expect(a.isSignedIn(`${SESSION_COOKIE}=garbage`)).toBe(false);
    expect(a.isSignedIn(undefined)).toBe(false);
  });

  it('wrong passwords fail, and ten in fifteen minutes lock that address out', () => {
    const a = make();
    expect(a.signIn('nope', '1.2.3.4').ok).toBe(false);
    expect(a.signIn(42, '1.2.3.4').ok).toBe(false);
    for (let i = 0; i < 8; i++) a.signIn('nope', '1.2.3.4');
    const locked = a.signIn('hunter2', '1.2.3.4');
    expect(locked.ok).toBe(false);
    expect(!locked.ok && locked.retryAfter).toBeGreaterThan(0);
    expect(a.signIn('hunter2', '5.6.7.8').ok).toBe(true);
    clock += 15 * 60_000 + 1;
    expect(a.signIn('hunter2', '1.2.3.4').ok).toBe(true);
    clock = 1_000_000;
  });

  it('many addresses guessing slows everyone to one attempt a second, without locking out the right password', () => {
    const a = make();
    for (let i = 0; i < 50; i++) expect(a.signIn('nope', `10.0.${i >> 8}.${i & 255}`).ok).toBe(false);
    expect(a.signIn('nope', '10.1.0.1')).toEqual({ ok: false }); // first attempt this second is checked
    const throttled = a.signIn('hunter2', '10.1.0.2');
    expect(throttled.ok).toBe(false);
    expect(!throttled.ok && throttled.retryAfter).toBe(1);
    clock += 1000;
    expect(a.signIn('hunter2', '10.1.0.2').ok).toBe(true);
    clock += 15 * 60_000;
    expect(a.signIn('hunter2', '10.1.0.3').ok).toBe(true);
    expect(a.signIn('hunter2', '10.1.0.4').ok).toBe(true); // window passed: no throttle
    clock = 1_000_000;
  });

  it('cookies are HttpOnly, SameSite=Lax, and Secure over HTTPS', () => {
    const r = make().signIn('hunter2', 'ip');
    if (!r.ok) throw new Error();
    expect(r.cookie(false)).toMatch(/HttpOnly; SameSite=Lax; Max-Age=\d+$/);
    expect(r.cookie(true)).toMatch(/; Secure$/);
  });
});

describe('ROOFLINE_PASSWORD on the server', () => {
  let t: Awaited<ReturnType<typeof startTestApp>>;
  afterEach(async () => {
    await t?.close();
  });

  const login = (password: string) =>
    fetch(`${t.base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password }) });

  it('without a password everything is open', async () => {
    t = await startTestApp({ seed: false });
    expect(await t.api('GET', '/api/auth')).toEqual({ required: false, signedIn: true });
    expect((await fetch(`${t.base}/api/snapshot`)).status).toBe(200);
  });

  it('locks the API and the WebSocket until signed in', async () => {
    t = await startTestApp({ seed: false, password: 'lights' });
    expect((await fetch(`${t.base}/api/snapshot`)).status).toBe(401);
    expect((await fetch(`${t.base}/api/looks`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
    expect((await fetch(`${t.base}/api/health`)).status).toBe(200);
    expect(await t.api('GET', '/api/auth')).toEqual({ required: true, signedIn: false });
    // Spellings the router treats as /api/snapshot must be locked too.
    for (const path of ['/%61pi/snapshot', '/api/%73napshot', '/api/snapshot/', '/api/health/../snapshot']) {
      const r = await fetch(new Request(`${t.base}${path}`));
      expect([r.status, path]).toEqual([401, path]);
    }
    expect((await fetch(`${t.base}/api/%zz`)).status).toBe(400); // undecodable: refused before routing

    const ws = new WebSocket(`${t.base.replace('http', 'ws')}/api/ws`);
    const refused = await new Promise<number>((r) => ws.on('unexpected-response', (_req, res) => r(res.statusCode ?? 0)).on('error', () => r(-1)));
    expect(refused).toBe(401);

    expect((await login('wrong')).status).toBe(401);
    const ok = await login('lights');
    expect(ok.status).toBe(200);
    const cookie = ok.headers.get('set-cookie')!.split(';')[0];
    expect((await fetch(`${t.base}/api/snapshot`, { headers: { cookie } })).status).toBe(200);
    expect(await (await fetch(`${t.base}/api/auth`, { headers: { cookie } })).json()).toEqual({ required: true, signedIn: true });

    const ws2 = new WebSocket(`${t.base.replace('http', 'ws')}/api/ws`, { headers: { cookie } });
    const first = await new Promise<string>((r, j) => ws2.on('message', (m) => r(String(m))).on('error', j));
    expect(JSON.parse(first).type).toBe('snapshot');
    ws2.close();

    const out = await fetch(`${t.base}/api/logout`, { method: 'POST' });
    expect(out.headers.get('set-cookie')).toMatch(/Max-Age=0/);
  });

  it('TRUST_PROXY: the sign-in limit counts visitors behind a proxy separately', async () => {
    const { configFromEnv } = await import('../src/app.ts');
    expect(configFromEnv({ TRUST_PROXY: '1' }).trustProxy).toBe(1);
    expect(() => configFromEnv({ TRUST_PROXY: 'true' })).toThrow(/fake their address/);
    expect(configFromEnv({ TRUST_PROXY: '10.0.0.2, 10.0.0.3' }).trustProxy).toEqual(['10.0.0.2', '10.0.0.3']);
    expect(configFromEnv({}).trustProxy).toBeUndefined();
    t = await startTestApp({ seed: false, password: 'lights', trustProxy: 1 });
    const from = (ip: string, password: string) =>
      fetch(`${t.base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': ip }, body: JSON.stringify({ password }) });
    for (let i = 0; i < 10; i++) await from('203.0.113.9', 'guess');
    expect((await from('203.0.113.9', 'lights')).status).toBe(429);
    expect((await from('198.51.100.4', 'lights')).status).toBe(200);
  });

  it('sessions survive a restart', async () => {
    t = await startTestApp({ seed: false, password: 'lights' });
    const cookie = (await login('lights')).headers.get('set-cookie')!.split(';')[0];
    const dataDir = t.dataDir;
    await t.close(true);
    t = await startTestApp({ seed: false, password: 'lights', dataDir });
    expect((await fetch(`${t.base}/api/snapshot`, { headers: { cookie } })).status).toBe(200);
    await t.close(true);
    t = await startTestApp({ seed: false, password: 'changed', dataDir });
    expect((await fetch(`${t.base}/api/snapshot`, { headers: { cookie } })).status).toBe(401);
    await t.close();
    rmSync(dataDir, { recursive: true, force: true });
    t = undefined as never;
  });
});
