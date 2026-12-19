// SPDX-License-Identifier: AGPL-3.0-only
// Only loaded by the Cloak Playwright web server. The browser has its own Playwright route allowlist.
// Stop the local Next server (including unrelated dashboard background reads) at the socket boundary.
import { Socket } from 'node:net';

const connect = Socket.prototype.connect;
Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof options === 'object' ? options.host : args[1];
  if (host && !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) throw Error('CLOAK_BROWSER_EXTERNAL_HOST_DENIED');
  return connect.apply(this, args);
};
