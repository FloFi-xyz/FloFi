// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Explicit MOCKED offline Solana Devnet RPC + Orca Whirlpool on loopback. No public transport; never DEVNET_EXECUTED evidence.
 * BUILD-SOLANA-MAINNET-001: `/mainnet-rpc` and `/mainnet-control` serve a separate MOCKED loopback of the mainnet-beta Orca SOL/USDC profile
 * (its genesis, pool, mints and vaults; synthetic price). Never public or mainnet evidence.
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001: `seed` writes positions opened outside FloFi, `trade` models more pool trading (fee accrual), and
 * `position` / `balances` (mainnet only) read the MOCKED state, for the Orca position-management browser suite. The RPC answers
 * `getTokenAccountsByOwner`, so the Dashboard's position scan reads `/mainnet-rpc` like a node.
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: `/kamino-rpc` (+ `/kamino-control`) serve the MOCKED Kamino Lend chain (seeded with real Main Market bytes,
 * PUBLIC_READ_ONLY snapshot; in-process program emulation), `/jupiter-lend-rpc` (+ `/jupiter-lend-control`) the MOCKED Jupiter Lend chain (synthetic
 * market state on the mock clock, which follows the wall clock so server-side simulation and the chain agree) and `/jupiter-lend-api` its loopback
 * of the official Lend API `POST /borrow/operate-instructions`. Closed replay only: never a public network, never mainnet evidence.
 */
import { createServer } from 'node:http';
import { Buffer } from 'node:buffer';
import { ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY, createMockedJupiterLendChain, createMockedKaminoChain, createMockedMeteoraChain, createMockedSolanaDevnetOrca,
  orcaPositionAddress } from '../../../packages/reference-compiler/dist/index.js';
import { JUPITER_LEND_MAINNET, KAMINO_LEND_MAINNET } from '../../../packages/action-registry/dist/index.js';

const json = value => JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v);
/**
 * BUILD-FLOFI-LIQUIDITY-LIFECYCLE-001 test controls (loopback only, every input validated). `seed`: positions opened outside FloFi for `owner`
 * (the owner's Token-2022 associated account holds the position token, amount 1; `delegate` names an approved delegate, which FloFi does not
 * manage); `trade`: more pool trading, so each position with liquidity accrues `fees` at its next checkpoint; `position` / `balances` read the
 * MOCKED state. Nothing here signs, sends or reaches a public network.
 */
const UINT = /^(0|[1-9][0-9]{0,37})$/;
const units = value => { if (typeof value !== 'string' || !UINT.test(value)) throw new Error('MOCK_CONTROL_DENIED'); return value; };
function seedPositions(chain, value) {
  if (typeof value.owner !== 'string' || !Array.isArray(value.positions) || value.positions.length < 1 || value.positions.length > 4) throw new Error('MOCK_CONTROL_DENIED');
  return value.positions.map(p => {
    if (!p || typeof p !== 'object' || p.delegate !== undefined && typeof p.delegate !== 'string') throw new Error('MOCK_CONTROL_DENIED');
    return chain.seedPosition({ owner: value.owner, liquidity: BigInt(units(p.liquidity)), tickLower: p.tickLower, tickUpper: p.tickUpper,
      feeOwedA: BigInt(units(p.feeOwedA ?? '0')), feeOwedB: BigInt(units(p.feeOwedB ?? '0')), ...p.delegate ? { delegate: p.delegate } : {} });
  });
}
function positionOf(chain, mint) {
  if (typeof mint !== 'string') throw new Error('MOCK_CONTROL_DENIED');
  const position = chain.state.positions.get(orcaPositionAddress(mint));
  if (!position) return null;
  const token = [...chain.state.tokens2022.values()].find(t => t.mint === mint) ?? null;
  return { liquidity: position.liquidity, feeOwedA: position.feeOwedA, feeOwedB: position.feeOwedB, tokenOwner: token?.owner ?? null, tokenAmount: token?.amount ?? null,
    delegate: token?.delegate ?? null };
}
function balancesOf(chain, owner) {
  if (typeof owner !== 'string') throw new Error('MOCK_CONTROL_DENIED');
  return { lamports: chain.state.lamports.get(owner) ?? 0n, usdc: chain.state.tokens.get(chain.ata(owner, ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY.token1.mint))?.amount ?? 0n };
}
/**
 * BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001 test controls for the two MOCKED lending chains (loopback only, every input validated). `reset`: a fresh
 * chain (optional `send` mode / `confirmationDelay` / `failSimulation`) and the owner's SOL, USDC and USDT; `seed`: a Kamino obligation or a Jupiter
 * Lend vault position opened outside FloFi; `advance`: more blocks; `sent` / `balances`: read the MOCKED state. Nothing signs or sends.
 */
const SEND_MODES = ['OK', 'RPC_ERROR_AFTER_LANDING', 'RPC_ERROR_DROPPED', 'DROPPED'];
const lendingOptions = value => {
  const options = value ?? {};
  if (typeof options !== 'object' || Object.keys(options).some(k => !['send', 'confirmationDelay', 'failSimulation'].includes(k)) ||
      options.send !== undefined && !SEND_MODES.includes(options.send) || options.confirmationDelay !== undefined && !Number.isSafeInteger(options.confirmationDelay) ||
      options.failSimulation !== undefined && typeof options.failSimulation !== 'boolean') throw new Error('MOCK_CONTROL_DENIED');
  return { ...options };
};
// Kamino reserves and Jupiter Lend Earn markets both name their asset; the pinned SOL / USDC / USDT mints only.
const lendingMint = (profile, symbol) => profile.markets.find(m => m.asset?.symbol === symbol).asset.mint;
const KAMINO_MARKET = id => {
  const market = KAMINO_LEND_MAINNET.markets.find(m => m.id === id);
  if (!market) throw new Error('MOCK_CONTROL_DENIED');
  return market.reserve;
};
function lendingControl(protocol, chain, value) {
  const owner = value.owner;
  if (value.action === 'sent') return chain.state.sent.length;
  if (value.action === 'advance') { if (!Number.isSafeInteger(value.blocks) || value.blocks < 0 || value.blocks > 10_000) throw new Error('MOCK_CONTROL_DENIED'); chain.advance(value.blocks); return true; }
  if (typeof owner !== 'string' || !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(owner)) throw new Error('MOCK_CONTROL_DENIED');
  const profile = protocol === 'kamino' ? KAMINO_LEND_MAINNET : JUPITER_LEND_MAINNET, usdc = lendingMint(profile, 'USDC'), usdt = lendingMint(profile, 'USDT');
  if (value.action === 'balances') {
    const token = mint => protocol === 'kamino' ? chain.tokenBalance(chain.ata(owner, mint)) : chain.tokenAmount(chain.ata(owner, mint));
    return { lamports: chain.lamports(owner), usdc: token(usdc) ?? 0n, usdt: token(usdt) ?? 0n };
  }
  if (value.action === 'fund') {
    chain.fundWallet(owner, BigInt(units(value.lamports ?? '5000000000')));
    if (value.usdc !== undefined) chain.fundToken(owner, usdc, BigInt(units(value.usdc)));
    if (value.usdt !== undefined) chain.fundToken(owner, usdt, BigInt(units(value.usdt)));
    return true;
  }
  if (value.action === 'seed' && protocol === 'kamino') {
    const list = (items, field) => { if (items === undefined) return []; if (!Array.isArray(items) || items.length > 4) throw new Error('MOCK_CONTROL_DENIED');
      return items.map(item => ({ reserve: KAMINO_MARKET(item?.marketId), [field]: BigInt(units(item?.amount)) })); };
    return chain.seedObligation(owner, { deposits: list(value.deposits, 'liquidity'), borrows: list(value.borrows, 'amount') });
  }
  if (value.action === 'seed' && protocol === 'jupiter') {
    if (![1, 2].includes(value.vaultId)) throw new Error('MOCK_CONTROL_DENIED');
    return chain.createPosition(owner, value.vaultId, { collateral: BigInt(units(value.collateral)), ...value.debt === undefined ? {} : { debt: BigInt(units(value.debt)) } });
  }
  throw new Error('MOCK_CONTROL_DENIED');
}
if (process.argv.includes('--serve')) {
  let options = {}, env = createMockedSolanaDevnetOrca(options);
  let mainnetOptions = { liquidityProfile: ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY }, mainnet = createMockedSolanaDevnetOrca(mainnetOptions);
  // BUILD-SOLANA-MULTI-PROTOCOL-LENDING-001: created on first use, so the other suites sharing this harness pay nothing for them.
  let kamino = null, jupiterLend = null;
  const kaminoChain = (options = {}) => kamino ??= createMockedKaminoChain(options);
  const jupiterLendChain = (options = {}) => {
    jupiterLend ??= createMockedJupiterLendChain({ ...options, nowSeconds: Math.floor(Date.now() / 1000) });
    const wall = Math.floor(Date.now() / 1000) - Number(jupiterLend.state.now);
    if (wall > 0) jupiterLend.advanceTime(wall);
    return jupiterLend;
  };
  // BUILD-FLOFI-CLAIM-AND-YIELD-AUTOMATION-001: the registered Meteora pool, with synthetic bins; created on first use.
  let meteora = null; const meteoraChain = () => meteora ??= createMockedMeteoraChain();
  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'GET' && req.url === '/') { res.end('MOCKED Solana Devnet / Orca harness'); return; }
      let body = ''; for await (const chunk of req) { body += chunk.toString(); if (Buffer.byteLength(body) > 1_048_576) throw new Error('MOCK_INPUT_TOO_LARGE'); }
      const value = JSON.parse(body);
      if (req.url === '/kamino-control' || req.url === '/jupiter-lend-control') {
        const protocol = req.url === '/kamino-control' ? 'kamino' : 'jupiter';
        if (value.action === 'reset') {
          const options = lendingOptions(value.options);
          if (protocol === 'kamino') { kamino = null; kaminoChain(options); } else { jupiterLend = null; jupiterLendChain(options); }
        }
        const chain = protocol === 'kamino' ? kaminoChain() : jupiterLendChain();
        const result = value.action === 'reset' ? (value.owner === undefined ? true : lendingControl(protocol, chain, { ...value, action: 'fund' }))
          : lendingControl(protocol, chain, value);
        res.setHeader('content-type', 'application/json'); res.end(json({ result })); return;
      }
      if (req.url?.startsWith('/jupiter-lend-api/')) {
        // The official Lend API loopback: the mock builds init_position? + operate from the MOCKED state like the official builder (FloFi verifies it).
        res.setHeader('content-type', 'application/json');
        try { res.end(json(await jupiterLendChain().jupiterLendApi(req.url.slice('/jupiter-lend-api'.length), value))); }
        catch (cause) { res.statusCode = cause?.status === 404 ? 404 : 400; res.end(json({ error: 'MOCK_LEND_API_REFUSED' })); }
        return;
      }
      if (req.url === '/kamino-rpc' || req.url === '/jupiter-lend-rpc') {
        res.setHeader('content-type', 'application/json');
        try {
          const result = await (req.url === '/kamino-rpc' ? kaminoChain() : jupiterLendChain()).rpc(value.method, value.params ?? []);
          res.end(json({ jsonrpc: '2.0', id: value.id, result }));
        } catch (cause) { res.end(json({ jsonrpc: '2.0', id: value.id, error: { code: cause?.rpc ?? -32000, message: String(cause?.message ?? 'MOCK_RPC_DENIED') } })); }
        return;
      }
      if (req.url === '/meteora-control') {
        let result = true;
        if (value.action === 'reset') { meteora = null; meteoraChain().fund(value.owner, BigInt(value.lamports ?? '3000000000'), BigInt(value.usdc ?? '50000000')); }
        else if (value.action === 'seed') result = meteoraChain().seedPosition({ owner: value.owner, tickLower: meteoraChain().activeBin - 20, tickUpper: meteoraChain().activeBin + 20, amountX: BigInt(units(value.amountX)), amountY: BigInt(units(value.amountY)), feeX: BigInt(units(value.feeX)), feeY: BigInt(units(value.feeY)) });
        else if (value.action === 'sent') result = meteoraChain().state.sent.length;
        else if (value.action === 'exists') result = meteoraChain().state.world.positions.has(value.address);
        else throw new Error('MOCK_CONTROL_DENIED');
        res.setHeader('content-type', 'application/json'); res.end(json({ result })); return;
      }
      if (req.url === '/meteora-rpc') {
        res.setHeader('content-type', 'application/json');
        try { res.end(json({ jsonrpc: '2.0', id: value.id, result: await meteoraChain().rpc(value.method, value.params ?? []) })); }
        catch (cause) { res.end(json({ jsonrpc: '2.0', id: value.id, error: { code: cause?.rpc ?? -32000, message: String(cause?.message ?? 'MOCK_RPC_DENIED') } })); }
        return;
      }
      if (req.url === '/control' || req.url === '/mainnet-control') {
        const onMainnet = req.url === '/mainnet-control';
        let result = true;
        if (value.action === 'reset') {
          if (onMainnet) { mainnetOptions = { ...value.options ?? {}, liquidityProfile: ORCA_WHIRLPOOLS_MAINNET_LIQUIDITY }; mainnet = createMockedSolanaDevnetOrca(mainnetOptions); }
          else { options = { ...value.options ?? {} }; env = createMockedSolanaDevnetOrca(options); }
          (onMainnet ? mainnet : env).fund(value.owner, BigInt(value.lamports ?? '3000000000'), BigInt(value.devUsdc ?? '50000000'));
        } else if (value.action === 'advance') (onMainnet ? mainnet : env).advance(Number(value.blocks));
        else if (value.action === 'set') Object.assign(onMainnet ? mainnetOptions : options, value.options ?? {});
        else if (value.action === 'sent') result = (onMainnet ? mainnet : env).state.sent.length;
        else if (value.action === 'seed') result = seedPositions(onMainnet ? mainnet : env, value);
        else if (value.action === 'trade') {
          // MOCKED pool trading since every position's last fee checkpoint: each position with liquidity accrues `fees` (or the current
          // accrueFees) once more at its next checkpoint.
          if (value.fees !== undefined) Object.assign(onMainnet ? mainnetOptions : options, { accrueFees: { a: units(value.fees?.a), b: units(value.fees?.b) } });
          (onMainnet ? mainnet : env).trade();
        } else if (value.action === 'position') result = positionOf(onMainnet ? mainnet : env, value.mint);
        else if (value.action === 'balances' && onMainnet) result = balancesOf(mainnet, value.owner);
        else throw new Error('MOCK_CONTROL_DENIED');
        res.setHeader('content-type', 'application/json'); res.end(json({ result })); return;
      }
      if (req.url !== '/rpc' && req.url !== '/mainnet-rpc') throw new Error('MOCK_PATH_DENIED');
      try {
        const result = await (req.url === '/mainnet-rpc' ? mainnet : env).rpc(value.method, value.params ?? []);
        res.setHeader('content-type', 'application/json'); res.end(json({ jsonrpc: '2.0', id: value.id, result }));
      } catch (cause) {
        res.setHeader('content-type', 'application/json');
        res.end(json({ jsonrpc: '2.0', id: value.id, error: { code: cause?.rpc ?? -32000, message: String(cause?.message ?? 'MOCK_RPC_DENIED') } }));
      }
    } catch { res.statusCode = 400; res.end(json({ error: 'MOCK_HARNESS_DENIED' })); }
  });
  server.listen(8552, '127.0.0.1');
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => server.close(() => process.exit(0)));
}
