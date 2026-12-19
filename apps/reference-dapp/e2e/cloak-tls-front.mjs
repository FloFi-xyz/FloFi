// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-PRIVACY-010 P10: a loopback-only TLS front for the Cloak browser suite's app server. The staging variant is exercised the way a
 * deployment serves it: over https, under a name that is not this machine's (playwright.cloak.config.ts explains why). It forwards every
 * request to the app on 127.0.0.1 with the browser's Host and `x-forwarded-proto: https`, and listens on 127.0.0.1 only.
 * The key pair and its self-signed certificate are generated in memory for this run and never written; the browser context that uses them
 * ignores certificate errors, so nothing is added to any trust store.
 */
import { Buffer } from 'node:buffer';
import { createSign, generateKeyPairSync, randomBytes } from 'node:crypto';
import { request } from 'node:http';
import { createServer } from 'node:https';

const port = Number(process.env.FLOFI_CLOAK_TLS_PORT), target = Number(process.env.FLOFI_CLOAK_TLS_TARGET_PORT);
if (!Number.isSafeInteger(port) || !Number.isSafeInteger(target)) throw new Error('CLOAK_TLS_FRONT_PORTS_REQUIRED');

const der = (tag, ...parts) => {
  const body = Buffer.concat(parts), size = body.length;
  const length = size < 128 ? [size] : size < 256 ? [0x81, size] : [0x82, size >> 8, size & 255];
  return Buffer.concat([Buffer.from([tag, ...length]), body]);
};
const utc = date => der(0x17, Buffer.from(date.toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
function selfSigned(name) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const ecdsaSha256 = der(0x30, der(0x06, Buffer.from('2a8648ce3d040302', 'hex')));
  const subject = der(0x30, der(0x31, der(0x30, der(0x06, Buffer.from('550403', 'hex')), der(0x0c, Buffer.from(name)))));
  const serial = randomBytes(8);
  serial[0] = serial[0] & 0x7f | 0x01;
  const now = Date.now();
  const body = der(0x30, der(0xa0, der(0x02, Buffer.from([2]))), der(0x02, serial), ecdsaSha256, subject,
    der(0x30, utc(new Date(now - 3_600_000)), utc(new Date(now + 86_400_000))), subject, publicKey.export({ type: 'spki', format: 'der' }));
  const signature = createSign('sha256').update(body).sign(privateKey);
  const certificate = der(0x30, body, ecdsaSha256, der(0x03, Buffer.from([0]), signature));
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    cert: `-----BEGIN CERTIFICATE-----\n${certificate.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n` };
}

createServer(selfSigned('flofi-cloak-e2e'), (incoming, outgoing) => {
  if (incoming.url === '/__cloak-tls-front') { outgoing.writeHead(204).end(); return; }
  const forward = request({ host: '127.0.0.1', port: target, method: incoming.method, path: incoming.url,
    headers: { ...incoming.headers, 'x-forwarded-proto': 'https',
      // Exercise canonical production host checks. The socket destination stays pinned to loopback.
      ...process.env.VERCEL_ENV === 'production' ? { host: 'flofi.xyz', 'x-forwarded-host': 'flofi.xyz',
        ...incoming.headers.origin ? { origin: 'https://flofi.xyz' } : {} } : {} } }, response => {
    outgoing.writeHead(response.statusCode ?? 502, response.headers);
    response.pipe(outgoing);
  });
  forward.on('error', () => { if (!outgoing.headersSent) outgoing.writeHead(502); outgoing.end(); });
  incoming.pipe(forward);
}).listen(port, '127.0.0.1');
