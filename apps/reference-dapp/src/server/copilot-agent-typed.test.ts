// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AI-ORCHESTRATION-001: the agent's typed arguments at the server's boundary: what a call may state beside the interpreter's shapes, what comes out, and what is told to the model. */
import { describe, expect, it } from 'vitest';
import { act } from '../domain/copilot-session.test-harness';
import { COPILOT_OUTPUT_SCHEMA_V2 } from '../domain/copilot-intent-v2';
import { AGENT_FIELDS, AGENT_WORDING, agentToolDefinitions, LEFT_OUT, workflowCall, WORKFLOW_SCHEMAS } from './copilot-agent';

const call = (name: string, args: Record<string, unknown>) => workflowCall(name, JSON.stringify({ language: 'EN', ...args }), null)!;
const read = (name: string, args: Record<string, unknown>) => { const out = call(name, args); if (!out.ok || out.terminal.kind !== 'INTENT') throw new Error(JSON.stringify(out)); return out.terminal; };
const refused = (name: string, args: Record<string, unknown>) => { const out = call(name, args); if (out.ok) throw new Error(JSON.stringify(out)); return out.output as { ok: false; code: string; detail: string }; };
const swap = (fields: Record<string, unknown> = {}) => act.swap({ network: 'BASE', inputAsset: 'USDC', outputAsset: 'ETH', ...fields });
const OTHER_ADDRESS = `0x${'2'.repeat(40)}`;
const send = (fields: Record<string, unknown> = {}) => act.transfer({ network: 'BASE', asset: 'USDC', amount: '5', ...fields });

describe('what a call states beside the intent', () => {
  it('leaves the intent exactly the interpreter\'s shape, and is absent when nothing is stated', () => {
    const plain = read('propose_workflow_steps', { actions: [swap({ amount: '5' })] });
    expect(plain).toEqual({ kind: 'INTENT', intent: expect.objectContaining({ kind: 'ACTION', action: swap({ amount: '5' }) }) });
    const typed = read('propose_workflow_steps', { actions: [{ ...swap(), share: { kind: 'ALL', value: null }, amountSaid: null }], placement: 'NEW' });
    expect(typed.intent).toMatchObject({ action: swap() }); expect(Object.keys((typed.intent as unknown as { action: object }).action)).not.toContain('share');
    expect(typed.typed).toEqual({ steps: [{ share: { kind: 'ALL' } }], placement: 'NEW' });
  });
  it('keeps each step\'s own fields in the order of the steps', () => {
    const { intent, typed } = read('propose_workflow_steps', { actions: [{ ...swap({ amount: '1000' }), amountSaid: 'mil' }, { ...send(), recipientRef: 'NAMED', recipientName: 'Ana' }] });
    expect(intent.kind).toBe('COMPOSITION'); expect(typed).toEqual({ steps: [{ amountSaid: 'mil' }, { recipientRef: 'NAMED', recipientName: 'Ana' }] });
  });
  it.each([['[#2]', { recipientRef: '#2' }], ['#2', { recipientRef: '#2' }], ['SELF', { recipientRef: 'SELF' }], ['CONNECTED_OWNER', { recipientRef: 'SELF' }]])('reads %s in the place of an address as whose wallet it is', (recipient, step) => {
    const { intent, typed } = read('propose_workflow_steps', { actions: [send({ recipient })] });
    expect(intent).toMatchObject({ action: { recipient: null } }); expect(typed).toEqual({ steps: [step] });
  });
  it('the mask of a contact with no number is the name FloFi hid, and two destinations for one payment go back to the model: neither is paid', () => {
    const detail = (name: string, args: Record<string, unknown>) => refused(name, args).detail;
    const bridge = act.bridge({ sourceNetwork: 'BASE', destinationNetwork: 'ARBITRUM', asset: 'USDC', amount: '10' });
    for (const step of [send({ recipient: '[saved recipient]' }), { ...bridge, recipient: '[saved recipient]' }]) expect(read('propose_workflow_steps', { actions: [step] }))
      .toMatchObject({ intent: { action: { recipient: null } }, typed: { steps: [{ recipientRef: 'NAMED', recipientName: '[saved recipient]' }] } });
    expect(detail('propose_workflow_steps', { actions: [{ ...send({ recipient: '[#1]' }), recipientRef: '#2' }] })).toContain('never two');
    for (const recipientRef of ['#1', 'SELF']) {
      expect(detail('propose_workflow_steps', { actions: [{ ...send({ recipient: OTHER_ADDRESS }), recipientRef }] })).toContain('never two');
      expect(detail('change_workflow_step', { mode: 'EDIT', target: {}, changes: { recipient: OTHER_ADDRESS, recipientRef } })).toContain('never two');
      expect(detail('plan_workflow_for_goal', { goal: { source: { network: 'BASE', asset: 'USDC', amount: '5' }, target: { network: 'ARBITRUM', asset: 'USDC', use: 'HOLD' }, recipient: OTHER_ADDRESS, recipientRef } })).toContain('never two');
    }
    // The same one said twice is one.
    expect(read('propose_workflow_steps', { actions: [{ ...send({ recipient: '[#1]' }), recipientRef: '#1' }] }).typed).toEqual({ steps: [{ recipientRef: '#1' }] });
    expect(read('propose_workflow_steps', { actions: [{ ...send({ recipient: '[saved recipient]' }), recipientRef: '#1' }] }).typed).toEqual({ steps: [{ recipientRef: '#1' }] });
  });
  it('reads a change of only a typed field, one payment of a batch, the scope and "all of them"', () => {
    expect(read('change_workflow_step', { mode: 'EDIT', target: { step: null, ordinal: null }, scope: 'PROPOSED', changes: { amountChange: { op: 'INCREASE', value: '10', unit: 'PERCENT' } } }))
      .toMatchObject({ intent: { kind: 'EDIT', changes: { amount: null } }, typed: { scope: 'PROPOSED', change: { amountChange: { op: 'INCREASE', value: '10', unit: 'PERCENT' } } } });
    expect(read('change_workflow_step', { mode: 'EDIT', target: {}, changes: { recipientRef: '#2' }, payment: { op: 'CHANGE', ref: '#1' } }).typed).toEqual({ change: { recipientRef: '#2', payment: { op: 'CHANGE', ref: '#1' } } });
    expect(read('remove_workflow_step', { target: { step: 'SWAP', ordinal: null }, all: true }).typed).toEqual({ all: true });
    expect(read('remove_workflow_step', { target: { step: 'SWAP', ordinal: null }, all: false }).typed).toBeUndefined();
  });
  it('a limit that holds the fees is said of the whole request, only when it is one', () => {
    expect(read('propose_workflow_steps', { actions: [send()], feesIncluded: true }).typed).toMatchObject({ steps: [{ feesIncluded: true }] });
    const goal = { source: { network: 'BASE', asset: 'USDC', amount: '100' }, target: { network: 'BASE', asset: 'ETH', use: 'HOLD' } }; expect(read('plan_workflow_for_goal', { goal, feesIncluded: true }).typed).toEqual({ goal: { feesIncluded: true } });
    for (const feesIncluded of [false, null]) expect(read('plan_workflow_for_goal', { goal, feesIncluded }).typed).toBeUndefined();
    expect(refused('propose_workflow_steps', { actions: [send()], feesIncluded: 'yes' }).code).toBe('ARGUMENTS_INVALID');
  });
  it('BUILD-FLOFI-UFA-008: how long a deposit stays is said of the request, in whole days, on the web only', () => {
    const kept = (horizonDays: unknown) => read('propose_workflow_steps', { actions: [send()], horizonDays }).typed;
    expect(kept(90)).toEqual({ steps: [{ horizonDays: 90 }] }); expect(kept(null)).toBeUndefined();
    for (const horizonDays of ['90', 0, 1.5, 3_651]) expect(refused('propose_workflow_steps', { actions: [send()], horizonDays }).code, String(horizonDays)).toBe('ARGUMENTS_INVALID');
    const seen = (surface: string) => JSON.stringify(agentToolDefinitions({ surface, workflow: true } as never)); expect(seen('WEB')).toContain('"horizonDays"'); for (const surface of ['TELEGRAM', 'WHATSAPP']) expect(seen(surface), surface).not.toContain('horizonDays');
  });
  it('a goal states its protocol, and one that has none is not given Aave', () => {
    const goal = { source: { network: 'SOLANA', asset: 'USDC', amount: '100' }, target: { network: null, asset: null, use: 'SUPPLY' } };
    expect(read('plan_workflow_for_goal', { goal: { ...goal, protocol: 'JUPITER_LEND' } }).typed).toEqual({ goal: { protocol: 'JUPITER_LEND' } });
    expect(read('plan_workflow_for_goal', { goal }).typed).toBeUndefined();
  });
});

describe('what a model is told so it corrects its call', () => {
  it.each([
    ['propose_workflow_steps', { actions: [{ ...swap({ amount: '5' }), share: { kind: 'ALL' } }] }, 'arguments.actions[0]: give one of amount, share'],
    ['change_workflow_step', { mode: 'EDIT', target: {}, changes: { amount: '5', amountChange: { op: 'INCREASE', value: '1', unit: 'TOKEN' } } }, 'arguments.changes: give one of amount, amountChange'],
    ['plan_workflow_for_goal', { goal: { source: { network: 'BASE', asset: 'USDC', amount: '5' }, target: { network: 'BASE', asset: 'ETH', use: 'HOLD' }, share: { kind: 'ALL' } } }, 'arguments.goal: give one of source.amount, share'],
    ['propose_workflow_steps', { actions: [{ ...swap(), share: { kind: 'PERCENT', value: '150' } }] }, 'arguments.actions[0].share.value'],
    ['propose_workflow_steps', { actions: [swap({ amount: '5' }), { ...send(), recipientRef: 'my brother' }] }, 'arguments.actions[1].recipientRef'],
    ['propose_workflow_steps', { actions: [swap({ amount: '5' }), send()], reuse: { from: { step: 'TRANSFER', ordinal: null }, fields: ['recipient'] } }, 'arguments.reuse'],
    ['propose_workflow_steps', { actions: [swap({ amount: '5' })], insert: { position: 'BEFORE', anchor: { step: 'SWAP', ordinal: null } } }, 'arguments.insert'],
  ])('%s %j', (name, args, detail) => { const out = refused(name, args); expect(out.code).toBe('ARGUMENTS_INVALID'); expect(out.detail).toContain(detail); });
  it('never repeats what a private-looking value was', () => {
    expect(refused('propose_workflow_steps', { actions: [{ ...send(), recipientRef: '0x3333333333333333333333333333333333333333' }] }).detail).not.toContain('0x3333');
  });
});

describe('the tools a model sees', () => {
  const tools = agentToolDefinitions({ surface: 'WEB', workflow: true } as never) as readonly { name: string; description: string; parameters: unknown }[], of = (name: string) => JSON.stringify(tools.find(tool => tool.name === name));
  it('offer the typed fields and no place in the middle of the plan', () => {
    for (const field of ['share', 'amountSaid', 'recipientRef', 'recipientName', 'placement']) expect(of('propose_workflow_steps'), field).toContain(`"${field}"`);
    for (const field of ['amountChange', 'payment', 'scope', 'protocol']) expect(of('change_workflow_step'), field).toContain(`"${field}"`);
    expect(of('propose_workflow_steps')).not.toContain('"insert"'); expect(of('plan_workflow_for_goal')).toContain('KAMINO_LEND'); expect(of('plan_workflow_for_goal')).not.toContain('supply it on Aave');
  });
  it('ask for the fields and values the arguments are checked against, no other and none missing: a field is optional when leaving it out is asked about, and said when it is not', () => {
    type Node = Record<string, unknown>;
    const nullable = (node: Node): boolean => Array.isArray(node.type) ? node.type.includes('null') : Array.isArray(node.anyOf) && (node.anyOf as Node[]).some(item => item.type === 'null');
    /** A schema without its wording: `$defs` where they are used, a field that may be null as the value it takes, and which fields have to be stated apart. */
    const shape = (node: unknown, defs: Node, path: string, asked: Map<string, unknown>): unknown => {
      if (Array.isArray(node)) return node.map((item, at) => shape(item, defs, `${path}[${at}]`, asked));
      if (!node || typeof node !== 'object') return node;
      const { description: _description, additionalProperties: _closed, required, $defs: _defs, ...rest } = node as Node; void _description; void _closed; void _defs;
      if (typeof rest.$ref === 'string') return shape(defs[rest.$ref.replace('#/$defs/', '')], defs, path, asked);
      const [choice] = nullable(rest) && Array.isArray(rest.anyOf) ? (rest.anyOf as Node[]).filter(item => item.type !== 'null') : [];
      if (choice) return shape(choice, defs, path, asked);
      if (required) asked.set(path, required);
      return Object.fromEntries(Object.entries(rest).map(([key, value]) => [key, key === 'type' && Array.isArray(value) ? value.find(type => type !== 'null') : key === 'enum' ? (value as unknown[]).filter(item => item !== null)
        : key === 'properties' ? Object.fromEntries(Object.entries(value as Node).map(([name, child]) => [name, shape(child, defs, `${path}.${name}`, asked)])) : shape(value, defs, `${path}.${key}`, asked)]));
    };
    const stated = ['placement', 'outputAsset', 'recipientRef', 'step', 'ordinal'], lists = ['assets', 'deposits'];
    for (const [name, checked] of Object.entries(WORKFLOW_SCHEMAS)) {
      const sent = tools.find(tool => tool.name === name)!.parameters as Node, offered = new Map<string, unknown>(), whole = new Map<string, unknown>(), seen = shape(sent, (sent.$defs ?? {}) as Node, name, offered) as Node, wanted = shape(checked, {}, name, whole) as Node;
      if (name === 'plan_workflow_for_goal') {
        // The position of a goal is the LIQUIDITY step of the other capability: named here, and checked field by field all the same.
        const goal = (node: Node) => (node.properties as { goal: { properties: Node } }).goal.properties; expect(goal(seen).liquidity).toEqual({ type: 'object' }); expect(Object.keys((goal(wanted).liquidity as { properties: Node }).properties)).toContain('rangeUnit'); goal(wanted).liquidity = { type: 'object' };
      }
      expect(seen, name).toEqual(wanted);
      const at = (path: string): Node => path.split('.').slice(1).reduce<Node>((node, part) => { const [, key, index] = /^([^[]+)(?:\[(\d+)\])?$/.exec(part)!, inside = (node.anyOf && nullable(node) ? (node.anyOf as Node[])[0]! : node) as Node, child = (inside.properties as Node | undefined)?.[key!] ?? inside[key!]; return (index === undefined ? child : (child as unknown[])[Number(index)]) as Node; }, checked);
      for (const [path, needed] of offered) {
        const { properties } = ((node: Node) => node.anyOf && nullable(node) ? (node.anyOf as Node[])[0]! : node)(at(path)), changes = path.endsWith('.changes');
        expect(needed, path).toEqual(Object.entries(properties as Record<string, Node>).filter(([field, child]) => stated.includes(field) && !changes || !nullable(child) && !lists.includes(field)).map(([field]) => field));
      }
    }
    expect(read('change_workflow_step', { mode: 'EDIT', target: { step: null, ordinal: null }, changes: { amount: '20' } })).toEqual(read('change_workflow_step', { mode: 'EDIT', scope: null, payment: null, target: { step: null, ordinal: null },
      changes: { ...Object.fromEntries(Object.keys((WORKFLOW_SCHEMAS.change_workflow_step as { properties: { changes: { properties: Node } } }).properties.changes.properties).map(field => [field, field === 'deposits' ? [] : null])), amount: '20' } }));
  });
  it('read a field left out, left empty and null as one thing, for every step there is', () => {
    type Node = Record<string, unknown>;
    const steps = ((WORKFLOW_SCHEMAS.propose_workflow_steps as { properties: { actions: { items: { anyOf: { properties: Record<string, Node> }[] } } } }).properties.actions.items.anyOf);
    for (const { properties } of steps) {
      const kind = (properties.type!.enum as string[])[0]!, fields = Object.keys(properties).filter(field => field !== 'type'), of = (value: unknown) => read('propose_workflow_steps', { actions: [{ type: kind, ...Object.fromEntries(fields.map(field => [field, field === 'deposits' ? [] : value])) }], placement: null });
      expect(read('propose_workflow_steps', { actions: [{ type: kind }] }), kind).toEqual(of(null)); expect(of(''), kind).toEqual(of(null));
    }
    // A choice of a position that names none keeps the one already chosen.
    const position = (select?: unknown) => read('manage_liquidity_position', { operation: 'COLLECT', ...select === undefined ? {} : { select } }).intent; expect(position({})).toEqual(position()); expect(position({ assets: [] })).toEqual(position(null)); expect(position({ ordinal: 'FIRST' })).toMatchObject({ select: { ordinal: 'FIRST', assets: [] } });
    // The position of a goal needs no word for what it is.
    expect(read('plan_workflow_for_goal', { goal: { source: { network: 'BASE', asset: 'USDC', amount: '5' }, target: { network: 'BASE', asset: 'ETH', use: 'LIQUIDITY' }, liquidity: { rangeUnit: 'FULL' } } }).intent).toMatchObject({ kind: 'GOAL', goal: { liquidity: { type: 'LIQUIDITY', rangeUnit: 'FULL', deposits: [] } } });
  });
  it('are asked for in words that speak of leaving out, and of null only where it is stated', () => {
    const wordsOf = (node: unknown, key: string, out: [string, string][]): [string, string][] => { if (Array.isArray(node)) node.forEach(item => wordsOf(item, key, out)); else if (node && typeof node === 'object') for (const [name, value] of Object.entries(node)) if (name === 'description' && typeof value === 'string') out.push([key, value]); else if (name === 'properties') for (const [field, child] of Object.entries(value as object)) wordsOf(child, field, out); else wordsOf(value, key, out); return out; };
    for (const name of Object.keys(WORKFLOW_SCHEMAS)) for (const [field, words] of wordsOf(tools.find(tool => tool.name === name)!.parameters, '', [])) if (/null/i.test(words)) expect(['placement', 'outputAsset', 'recipientRef', 'step', 'ordinal', ''], `${name}.${field}: ${words}`).toContain(field);
    // A wording that no longer applies is a failure, not a longer request.
    const checked = JSON.stringify(WORKFLOW_SCHEMAS); for (const [from] of LEFT_OUT) expect(checked, from).toContain(JSON.stringify(from).slice(1, -1));
  });
  it('never tell it that null fits where it does not, and name no test token', () => {
    for (const tool of tools) { const text = JSON.stringify(tool.parameters); expect(text, tool.name).not.toContain('devUSDC'); for (const [, asset] of text.matchAll(/"asset":\{"type":"string","description":"([^"]*)"/g)) expect(asset).not.toMatch(/null/i); for (const [, amount] of text.matchAll(/"maxAmount":\{[^}]*"description":"((?:[^"\\]|\\.)*)"/g)) expect(amount).not.toMatch(/null/i); }
  });
  it('say in the agent\'s words only what the interpreter\'s still say: a wording that no longer applies is a failure, not a longer request', () => {
    const texts: string[] = []; const collect = (node: unknown): void => { if (Array.isArray(node)) node.forEach(collect); else if (node && typeof node === 'object') for (const [key, value] of Object.entries(node)) if (key === 'description' && typeof value === 'string') texts.push(value); else collect(value); };
    collect(COPILOT_OUTPUT_SCHEMA_V2);
    for (const [from] of AGENT_WORDING) expect(texts.some(text => text.includes(from)), from).toBe(true);
    for (const [start] of AGENT_FIELDS) expect(texts.some(text => text.startsWith(start)), start).toBe(true);
  });
  it('and the interpreter\'s schema has none of them', () => { for (const field of ['"share"', '"amountSaid"', '"recipientRef"', '"amountChange"', '"placement"']) expect(JSON.stringify(COPILOT_OUTPUT_SCHEMA_V2)).not.toContain(field); });
});
