// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-INFRA-HARDENING-001 (P01): a database on another machine is reached over verified TLS or not at all. Loopback only; no real database. */
import { createServer, type AddressInfo } from 'node:net';
import pg from 'pg';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDatabase } from '../src/index.js';
import { verifiedPostgresUrl } from '../src/postgres-tls.js';

/** A made-up login, put together here so that no line of this file looks like a credential. */
const login = ['role', encodeURIComponent('p@ss')].join(':');
const REMOTE = `postgres://${login}@ep-example-pooler.db.example.test/flofi`, BROKEN = `postgres://${login}@[broken/flofi`;
const secure = (query = '', fallback?: string) => verifiedPostgresUrl(REMOTE + query, fallback);
/** What the pinned driver makes of a string: the TLS options it would connect with. */
const driverTls = (connectionString: string) => (new pg.Client({ connectionString }) as unknown as { ssl: unknown }).ssl;
const code = (work: () => unknown) => { try { work(); return 'NO_ERROR'; } catch (error) { return (error as Error).message; } };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('verified PostgreSQL transport', () => {
  it('names verify-full for every string that asks for TLS or leaves it open', () => {
    for (const query of ['', '?', '?sslmode=require', '?sslmode=prefer', '?sslmode=verify-ca', '?sslmode=verify-full', '?sslmode=allow', '?ssl=true', '?ssl=false&sslmode=require', '?sslmode=disable&sslmode=require', '?sslmode=require&uselibpqcompat=true'])
      expect(secure(query), query).toBe(`${REMOTE}?sslmode=verify-full`);
    expect(secure()).not.toContain('??');
  });
  it('keeps every other parameter byte for byte, and the pooled or direct host', () => {
    expect(secure('?options=endpoint%3Dep-1&sslmode=require&channel_binding=require')).toBe(`${REMOTE}?options=endpoint%3Dep-1&channel_binding=require&sslmode=verify-full`);
    expect(secure('?sslrootcert=/etc/ca.pem&sslmode=verify-ca')).toBe(`${REMOTE}?sslrootcert=/etc/ca.pem&sslmode=verify-full`);
    // libpq's word for the system roots is not a file.
    expect(secure('?sslmode=verify-full&sslrootcert=system')).toBe(`${REMOTE}?sslmode=verify-full`);
  });
  it('refuses an explicit request for a plain or unverified connection, however it is written', () => {
    for (const query of ['?sslmode=disable', '?sslmode=no-verify', '?ssl=0', '?ssl=false', '?ssl=no-verify', '?%73slmode=disable', '?sslmode=require&sslmode=disable'])
      expect(code(() => secure(query)), query).toBe('DATABASE_TLS_REQUIRED');
    // A fragment would hide the parameter from the driver.
    for (const query of ['#fragment', '#?host=localhost', '?application_name=a#b']) expect(code(() => secure(query)), query).toBe('DATABASE_URL_INVALID');
    for (const url of ['socket:db.example.test', 'mysql://r@db.example.test/x']) expect(code(() => verifiedPostgresUrl(url)), url).toBe('DATABASE_URL_INVALID');
    // Node's switch would turn off what `verify-full` asks for.
    vi.stubEnv('NODE_TLS_REJECT_UNAUTHORIZED', '0');
    expect(code(() => secure('?sslmode=verify-full'))).toBe('DATABASE_TLS_REQUIRED');
    expect(verifiedPostgresUrl('postgres://flofi@127.0.0.1/x')).toBe('postgres://flofi@127.0.0.1/x');
    vi.unstubAllEnvs();
    expect(code(() => verifiedPostgresUrl(BROKEN))).toBe('DATABASE_URL_INVALID');
  });
  it('leaves this machine alone: loopback, localhost and Unix sockets have no TLS', () => {
    for (const url of ['postgres://flofi@127.0.0.1:5432/postgres', 'postgres://flofi@localhost/x?sslmode=disable', 'postgres://flofi@[::1]:5432/x', '/var/run/postgresql flofi',
      'postgres://flofi@%2Fvar%2Frun%2Fpostgresql/x', 'postgres://flofi@db.example.test/x?host=/var/run/postgresql', 'postgres://flofi@/x', 'postgres:///x'])
      expect(verifiedPostgresUrl(url, undefined), url).toBe(url);
  });
  it('judges the host the driver really connects to', () => {
    // `host` replaces the authority, and the last one counts.
    expect(verifiedPostgresUrl('postgres://r@127.0.0.1/x?host=db.example.test')).toBe('postgres://r@127.0.0.1/x?host=db.example.test&sslmode=verify-full');
    expect(verifiedPostgresUrl('postgres://r@/x?host=localhost&host=db.example.test')).toContain('sslmode=verify-full');
    // The driver sees a parameter named `?host` here, and connects to the authority.
    expect(secure('??host=localhost')).toBe(`${REMOTE}??host=localhost&sslmode=verify-full`);
    for (const url of ['postgres://r@127.0.0.1.example.test/x', 'postgres://r@localhost.example.test/x']) expect(verifiedPostgresUrl(url), url).toContain('sslmode=verify-full');
    // Without a host the driver reads PGHOST.
    vi.stubEnv('PGHOST', 'db.example.test');
    expect(verifiedPostgresUrl('postgres://r@/x')).toBe('postgres://r@/x?sslmode=verify-full');
  });
  it('gives the pinned driver full verification without its deprecation warning', () => {
    const warned = vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined);
    for (const query of ['', '?sslmode=require', '?sslmode=require&uselibpqcompat=true']) {
      const tls = driverTls(secure(query)) as Record<string, unknown>;
      // An empty option set is Node's default: chain and host name are both checked.
      expect({ ...tls }, query).toEqual({});
    }
    expect(warned).not.toHaveBeenCalled();
    // What the policy replaces: without it these connect in plain text or without verification.
    expect(driverTls(REMOTE)).toBe(false);
    expect({ ...driverTls(`${REMOTE}?sslmode=require&uselibpqcompat=true`) as object }).toEqual({ rejectUnauthorized: false });
  });
  it('agrees with the pinned driver on every awkward string: verified, on this machine, or refused', () => {
    vi.spyOn(process, 'emitWarning').mockImplementation(() => undefined);
    const hosts = ['db.example.test', '127.0.0.1', 'localhost', '', 'LOCALHOST', '%31%32%37.0.0.1', '[::1]', '[2001:db8::1]'];
    const tails = ['', '?', '??', '#', '?host=localhost', '??host=localhost', '#?host=localhost', '?host=db.example.test', '?host=localhost&host=db.example.test', '?host=db.example.test&host=127.0.0.1',
      '?host=%2Ftmp', '?ssl=0', '?ssl=no-verify&sslmode=', '?sslmode=disable&sslmode=prefer', '?sslmode=require#&sslmode=disable', '?application_name=@/&sslmode=require', '?uselibpqcompat=true&sslmode=prefer', '? sslmode=disable', '?ssl%6Dode=no-verify',
      '?h%6fst=localhost&application_name=a b', '?h%6fst=localhost', '?application_name=50%&sslmode=require'];
    let verified = 0, local = 0, refused = 0;
    for (const host of hosts) for (const tail of tails) {
      const text = `postgres://role@${host}/flofi${tail}`;
      let driver: { host: string; ssl: unknown };
      // 'Invalid URL': the driver itself takes the string for none, and connects nowhere.
      try { driver = new pg.Client({ connectionString: verifiedPostgresUrl(text, undefined) }) as unknown as typeof driver; }
      catch (error) { expect((error as Error).message, text).toMatch(/^(?:DATABASE_(?:TLS_REQUIRED|URL_INVALID)|Invalid URL)$/); refused++; continue; }
      if (/^(?:localhost|127\.0\.0\.1|\[?::1\]?|\/.*)$/i.test(driver.host)) { local++; continue; }
      expect(driver.ssl && { ...driver.ssl as object }, text).toEqual({}); verified++;
    }
    expect([verified, local, refused].every(count => count > 10), `${verified} ${local} ${refused}`).toBe(true);
  });
  it('never falls back to plain text: a server without TLS receives no role, database or password', async () => {
    const received: Buffer[] = [];
    // The policy exempts loopback, so the driver is given what the policy returns for a remote host, pointed at a local server that refuses TLS.
    const server = createServer(socket => { socket.on('error', () => undefined); socket.on('data', data => { received.push(data); socket.write('N'); }); });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const client = new pg.Client({ connectionString: secure('?sslmode=require').replace('ep-example-pooler.db.example.test', `127.0.0.1:${port}`) });
    client.on('error', () => undefined);
    try {
      await expect(client.connect()).rejects.toThrow('The server does not support SSL connections');
      // One SSLRequest (length 8, code 80877103) and nothing after it.
      expect(Buffer.concat(received).toString('hex')).toBe('0000000804d2162f');
    } finally { await client.end().catch(() => undefined); server.close(); }
  });
  it('is the rule of createDatabase, and its refusals carry a code only', () => {
    expect(code(() => createDatabase({ connectionString: `${REMOTE}?sslmode=disable` }))).toBe('DATABASE_TLS_REQUIRED');
    expect(code(() => createDatabase({ connectionString: BROKEN }))).toBe('DATABASE_URL_INVALID');
  });
});
