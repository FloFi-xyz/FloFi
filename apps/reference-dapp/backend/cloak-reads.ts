// SPDX-License-Identifier: AGPL-3.0-only
/** Standalone staging reader. No database, web session key, request logger or instrumentation. */
import { createServer } from 'node:http';
import { handleReadService } from '../src/server/cloak-rpc.ts';
import { declaredStage, deploymentTenant, publicOrigin } from '../src/server/deployment.ts';

const env = process.env;
if (declaredStage(env) !== 'staging' || !publicOrigin(env) || !deploymentTenant(env) ||
    !/^[a-f0-9]{64}$/.test(env.FLOFI_CLOAK_READ_SECRET ?? '') || !env.GRYLOO_SOLANA_RPC_URL ||
    env.FLOFI_SESSION_SECRET || env.API_AUTH_TOKEN || env.DATABASE_URL || env.DATABASE_MIGRATION_URL) throw new Error('CLOAK_READ_SERVICE_CONFIGURATION_INVALID');

createServer({ requestTimeout: 15_000 }, async (req, res) => {
  try {
    if (req.url !== '/api/privacy/solana-rpc' || !['OPTIONS', 'POST'].includes(req.method ?? '')) {
      res.writeHead(404).end();
      return;
    }
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > 16_384) { res.writeHead(413).end(); return; }
      chunks.push(chunk);
    }
    const request = new Request('https://reader.invalid/api/privacy/solana-rpc', {
      method: req.method!, headers: req.headers as Record<string, string>, body: Buffer.concat(chunks).toString('utf8'),
    });
    const response = await handleReadService(request, env, fetch);
    const body = await response.text();
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(body);
  } catch { res.writeHead(503).end(); }
}).listen(Number(env.PORT ?? 3000), '0.0.0.0');
