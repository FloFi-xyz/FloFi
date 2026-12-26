// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-INFRA-HARDENING-001 (P01): the transport policy of every PostgreSQL connection FloFi opens (`createDatabase` is the only caller of the
 * driver). A server on another machine is reached over TLS with its certificate chain and host name verified, whatever the connection string
 * leaves open, or not at all.
 *
 * Why here: `pg` 8 reads `sslmode=require` as `verify-full` and warns on every process start that version 9 will read it as "encrypted, not verified".
 * A string without `sslmode` connects in plain text, and `uselibpqcompat` or `no-verify` turn verification off. Naming `verify-full` keeps what production does
 * today, survives the driver's next version and removes the reason for the warning.
 *
 *   another machine   `sslmode=verify-full`; an explicit request for an unverified or plain connection is refused, never upgraded in silence
 *   this machine      unchanged (loopback address, `localhost`, Unix socket): local development and the disposable test databases have no TLS
 *
 * Every other parameter keeps its exact text (pooled or direct host, `options`, `channel_binding`, a custom `sslrootcert`). The string is read with the
 * driver's own rules, and the result is read again before it is used: one that would not say `verify-full` to the driver is refused. Errors carry a code
 * only, never the string.
 */
const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?)$/i;
const NO_HOST = 'empty.invalid';
/** As `pg-connection-string` reads it: encoded again when it holds a space or a stray `%`, and a string with an empty host (`postgres://user@/db`) is not a URL until it has one. */
function read(connectionString: string): URL {
  let text = connectionString, url: URL;
  if (/ |%[^a-f0-9]|%[a-f0-9][^a-f0-9]/i.test(text)) text = encodeURI(text).replace(/%25(\d\d)/g, '%$1');
  try { url = new URL(text, 'postgres://base'); } catch {
    try { url = new URL(text.replace('@/', `@${NO_HOST}/`), 'postgres://base'); } catch { throw new Error('DATABASE_URL_INVALID'); }
  }
  if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') throw new Error('DATABASE_URL_INVALID');
  return url;
}
/** The driver lets a parameter given twice win by order: the last one counts. */
const last = (url: URL, name: string) => url.searchParams.getAll(name).at(-1);
function hostOf(url: URL): string {
  const named = last(url, 'host') || (url.hostname === NO_HOST ? '' : url.hostname);
  try { return decodeURIComponent(named); } catch { throw new Error('DATABASE_URL_INVALID'); }
}

/** `fallbackHost`: where the driver connects when the string names no host (its own rule: PGHOST, else this machine). */
export function verifiedPostgresUrl(connectionString: string, fallbackHost: string | undefined = process.env.PGHOST): string {
  // The driver takes a string that starts with a slash as the path of a Unix socket.
  if (connectionString.startsWith('/')) return connectionString;
  const url = read(connectionString), host = hostOf(url) || fallbackHost || 'localhost';
  if (host.startsWith('/') || LOOPBACK.test(host)) return connectionString;
  // Node's own switch turns verification off for every connection that does not repeat the default, and the driver does not.
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === '0') throw new Error('DATABASE_TLS_REQUIRED');
  // `sslmode` wins over `ssl` in the driver. `allow`, `prefer` and `require` leave verification open, so they get it.
  const mode = last(url, 'sslmode'), refused = mode ? ['disable', 'no-verify'].includes(mode) : ['0', 'false', 'no-verify'].includes(last(url, 'ssl') ?? '');
  if (refused) throw new Error('DATABASE_TLS_REQUIRED');
  const mark = connectionString.indexOf('?'), base = mark < 0 ? connectionString : connectionString.slice(0, mark);
  const kept = (mark < 0 ? [] : connectionString.slice(mark + 1).split('&')).filter(text => {
    // Behind another parameter, so that a stray `?` stays part of the name, as it does for the driver.
    const [name, value] = [...new URLSearchParams(`_&${text}`)][1] ?? [];
    // `sslrootcert=system` is libpq's name for the machine's trusted roots (Neon's `psql` instructions); this driver would open a file of that name.
    // Without it Node verifies against its own public roots.
    return name !== undefined && !['sslmode', 'ssl', 'uselibpqcompat'].includes(name) && !(name === 'sslrootcert' && value === 'system');
  });
  const verified = `${base}?${[...kept, 'sslmode=verify-full'].join('&')}`, result = read(verified);
  // A fragment would hide the parameter from the driver.
  if (url.hash || result.hash || last(result, 'sslmode') !== 'verify-full' || result.searchParams.has('ssl') || result.searchParams.has('uselibpqcompat')
    || hostOf(result) !== hostOf(url)) throw new Error('DATABASE_URL_INVALID');
  return verified;
}
