// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-UNIFIED-COPILOT-001: Saved Recipients on real PostgreSQL, with migration 0028 applied from its SHA-256-pinned, certified fixture
 * (Release A: the build ships through 0027). Tenant and account isolation, one record per address, one name per account (case, accents and
 * punctuation folded), strict validation, the per-account cap, the cascade on account deletion, and the store staying dark (and never creating
 * its table) on a database without the certified 0028.
 *
 * BTC-NATIVE-001 (Bitcoin Address Book): on the schema without 0040 (the certified chain through 39, as production) a BITCOIN create is refused
 * with RECIPIENT_ECOSYSTEM_UNAVAILABLE and writes nothing while EVM and Solana keep working; a ledger that claims 0040 while the CHECKs still
 * refuse Bitcoin maps the 23514 to the same code; with the certified chain applied through 40 a Bitcoin recipient is created, listed, renamed and
 * removed, stored in canonical form (an upper-case Bech32 duplicate is the same record).
 */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CERTIFIED_FORWARD_MIGRATIONS, ensureTenant, forwardMigrationSqlUrl, loadMigrations, migrate, type Database, type Migration } from '@defi-workflow-engine/cloud-runtime';
import { UNIVERSAL_QUOTE_SUBJECTS } from '@defi-workflow-engine/workflow-contracts';
import { createTestDatabase, type TestDatabase } from '../../../../packages/cloud-runtime/test/pg-harness';
import { SAVED_RECIPIENT_ID, SAVED_RECIPIENT_LIMITS } from '../domain/saved-recipients';
import { createAccountStore, type IdentityClaim } from './account-store';
import { BITCOIN_RECIPIENTS_MIGRATION, createRecipientStore, SAVED_RECIPIENTS_MIGRATION } from './recipient-store';

const EVM = '0x52908400098527886e0f7030069857d2e4169ee7', EVM_CHECKSUM = '0x52908400098527886E0F7030069857D2E4169EE7';
const SOL = 'GsWtMd3S5133XPhnfeR1CvPLcLxBSknhVhmaW7fHevBq', SOL_2 = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const ana: IdentityClaim = { kind: 'google', subject: '108234567890123456789', label: 'ana@example.com' };
const bruno: IdentityClaim = { kind: 'email', subject: 'bruno@example.com', label: 'bruno@example.com' };
const evmN = (n: number) => '0x' + n.toString(16).padStart(40, '0');

async function certified0028(): Promise<Migration> {
  const identity = CERTIFIED_FORWARD_MIGRATIONS.flatMap(c => c.migrations).find(m => m.name === 'saved_recipients')!;
  const sql = await readFile(new URL('../../../../packages/cloud-runtime/test/fixtures/0028_saved_recipients.sql', import.meta.url), 'utf8');
  expect(createHash('sha256').update(sql).digest('hex')).toBe(identity.sha256);
  return { ...identity, sql };
}
let t: TestDatabase;
const recipients = (tenant = 'default') => createRecipientStore(t.db, tenant);
const accounts = (tenant = 'default') => createAccountStore(t.db, tenant);
beforeAll(async () => {
  t = await createTestDatabase();
  await ensureTenant(t.db, 'other-tenant');
  // Release A applies the certified 0028 on top of the shipped v27 history; from Release B the harness already applied the shipped 0028
  // (the same certified bytes).
  const all = await loadMigrations(), certified = await certified0028();
  if (all.at(-1)!.version === 28) expect(all.at(-1)!.sha256).toBe(certified.sha256);
  else expect(await migrate(t.db, [...all, certified])).toEqual([28]);
});
afterAll(async () => t?.drop());
beforeEach(async () => { await t.db.query('TRUNCATE flofi_accounts CASCADE'); });

describe('Saved Recipients store (PostgreSQL, certified 0028)', () => {
  it('is available only with the exact certified 0028; the identity it requires is the certificate\'s', async () => {
    expect(SAVED_RECIPIENTS_MIGRATION).toEqual(CERTIFIED_FORWARD_MIGRATIONS.flatMap(c => c.migrations).find(m => m.name === 'saved_recipients'));
    expect(await recipients().available()).toBe(true);
  });

  it('creates EVM and Solana recipients, lists them oldest first, renames and removes them; only canonical public data is stored', async () => {
    const { accountId } = await accounts().signIn(ana);
    const first = await recipients().create(accountId, { label: '  Carteira   da empresa ', address: ` ${EVM_CHECKSUM} `, ecosystem: 'EVM' }, new Date('2026-11-15T10:00:00Z'));
    const second = await recipients().create(accountId, { label: 'Minha Solana', address: SOL, ecosystem: 'SOLANA' }, new Date('2026-11-15T11:00:00Z'));
    expect(first).toMatchObject({ created: true, recipient: { label: 'Carteira da empresa', address: EVM, ecosystem: 'EVM', createdAt: '2026-11-15T10:00:00.000Z' } });
    expect(second).toMatchObject({ created: true, recipient: { label: 'Minha Solana', address: SOL, ecosystem: 'SOLANA' } });
    expect(first.recipient.id).toMatch(SAVED_RECIPIENT_ID);
    expect(await recipients().list(accountId)).toEqual([first.recipient, second.recipient]);
    const stored = (await t.db.query(`SELECT * FROM flofi_account_recipients ORDER BY created_at`)).rows;
    expect(stored.map(row => Object.keys(row).sort())).toEqual(Array(2).fill(['account_id', 'address', 'created_at', 'ecosystem', 'label', 'label_key', 'recipient_id',
      'tenant_id', 'updated_at']));
    expect(stored.map(row => row.label_key)).toEqual(['carteira da empresa', 'minha solana']);

    const renamed = await recipients().rename(accountId, second.recipient.id, 'Solana da Família', new Date('2026-11-15T12:00:00Z'));
    expect(renamed).toMatchObject({ id: second.recipient.id, label: 'Solana da Família', address: SOL, updatedAt: '2026-11-15T12:00:00.000Z',
      createdAt: second.recipient.createdAt });
    // Renaming to another spelling of its own name is allowed (the key is its own).
    expect((await recipients().rename(accountId, second.recipient.id, 'SOLANA DA FAMILIA')).label).toBe('SOLANA DA FAMILIA');
    await recipients().remove(accountId, first.recipient.id);
    expect((await recipients().list(accountId)).map(r => r.id)).toEqual([second.recipient.id]);
    await expect(recipients().remove(accountId, first.recipient.id)).rejects.toThrow('RECIPIENT_NOT_FOUND');
  });

  it('the same address again returns the existing record unchanged (no duplicate, no overwrite), also under its EIP-55 spelling and concurrently', async () => {
    const { accountId } = await accounts().signIn(ana);
    const saved = await recipients().create(accountId, { label: 'Maria', address: EVM, ecosystem: 'EVM' });
    for (const address of [EVM, EVM_CHECKSUM, ` ${EVM.toUpperCase().replace('0X', '0x')}`]) {
      const again = await recipients().create(accountId, { label: 'Someone else', address, ecosystem: 'EVM' });
      expect(again).toEqual({ created: false, recipient: saved.recipient });
    }
    const racing = await Promise.all(Array.from({ length: 6 }, (_, i) => recipients().create(accountId, { label: `Race ${i}`, address: SOL, ecosystem: 'SOLANA' })));
    expect(racing.filter(result => result.created)).toHaveLength(1);
    expect(new Set(racing.map(result => result.recipient.id)).size).toBe(1);
    expect((await recipients().list(accountId)).map(r => [r.label, r.address])).toEqual([['Maria', EVM], [racing.find(r => r.created)!.recipient.label, SOL]]);
  });

  it('refuses a name another recipient of the account already uses, ignoring case, accents, punctuation and spacing', async () => {
    const { accountId } = await accounts().signIn(ana);
    await recipients().create(accountId, { label: 'Maria', address: EVM, ecosystem: 'EVM' });
    const other = await recipients().create(accountId, { label: 'João', address: SOL, ecosystem: 'SOLANA' });
    for (const label of ['maria', 'María', 'MARIA!', '  Maria  ', 'Mária.'])
      await expect(recipients().create(accountId, { label, address: evmN(7), ecosystem: 'EVM' })).rejects.toThrow('RECIPIENT_LABEL_TAKEN');
    await expect(recipients().rename(accountId, other.recipient.id, 'MARÍA')).rejects.toThrow('RECIPIENT_LABEL_TAKEN');
    expect((await recipients().list(accountId)).map(r => r.label)).toEqual(['Maria', 'João']);
  });

  it('refuses malformed addresses, an address of the other ecosystem and names that are invalid or could carry an address, a key or hidden text', async () => {
    const { accountId } = await accounts().signIn(ana);
    const bad: Array<[unknown, unknown]> = [['EVM', SOL], ['SOLANA', EVM], ['EVM', '0x52908400098527886E0F7030069857D2E4169Ee7'], ['EVM', evmN(0)],
      ['SOLANA', '11111111111111111111111111111111'], ['SOLANA', SOL.toLowerCase()], ['BITCOIN', EVM], ['EVM', 42], ['EVM', `${EVM}0`], [undefined, EVM]];
    for (const [ecosystem, address] of bad)
      await expect(recipients().create(accountId, { label: 'Valid', address, ecosystem })).rejects.toThrow('RECIPIENT_ADDRESS_INVALID');
    const labels: unknown[] = ['', '   ', 'x'.repeat(41), `Wallet ${SOL}`, '0x52908400098527886e0f7030069857d2e41', '4111 1111 1111 1111', '!!!', '💸💸',
      'Maria\u202eairaM', 'Ma\u200bria', 'Ma\u0085ria', 42, null];
    for (const label of labels)
      await expect(recipients().create(accountId, { label, address: EVM, ecosystem: 'EVM' })).rejects.toThrow('RECIPIENT_LABEL_INVALID');
    const ok = await recipients().create(accountId, { label: 'Valid', address: EVM, ecosystem: 'EVM' });
    await expect(recipients().rename(accountId, ok.recipient.id, 'Line\nbreak '.repeat(5))).rejects.toThrow('RECIPIENT_LABEL_INVALID');
    await expect(recipients().rename(accountId, 'not-an-id', 'Fine')).rejects.toThrow('RECIPIENT_NOT_FOUND');
    expect(await recipients().list(accountId)).toEqual([ok.recipient]);
  });

  it('caps each account at the shared limit; an address already saved still returns its record at the cap', async () => {
    const { accountId } = await accounts().signIn(ana);
    for (let n = 1; n <= SAVED_RECIPIENT_LIMITS.maxPerAccount; n++) await recipients().create(accountId, { label: `Recipient ${n}`, address: evmN(n), ecosystem: 'EVM' });
    await expect(recipients().create(accountId, { label: 'One too many', address: SOL, ecosystem: 'SOLANA' })).rejects.toThrow('RECIPIENT_LIMIT');
    expect(await recipients().create(accountId, { label: 'Again', address: evmN(1), ecosystem: 'EVM' })).toMatchObject({ created: false, recipient: { label: 'Recipient 1' } });
    expect(await recipients().list(accountId)).toHaveLength(SAVED_RECIPIENT_LIMITS.maxPerAccount);
    // Another account is not affected by this account's cap.
    const other = await accounts().signIn(bruno);
    expect((await recipients().create(other.accountId, { label: 'Recipient 1', address: SOL, ecosystem: 'SOLANA' })).created).toBe(true);
  });

  it('isolates accounts and tenants: another account\'s recipient id is not found, and the same address or name may be saved by each', async () => {
    const a = await accounts().signIn(ana), b = await accounts().signIn(bruno);
    const anas = await recipients().create(a.accountId, { label: 'Maria', address: EVM, ecosystem: 'EVM' });
    // Saving an address is not ownership: Bruno may save the same address under the same name.
    const brunos = await recipients().create(b.accountId, { label: 'Maria', address: EVM, ecosystem: 'EVM' });
    expect(brunos.created).toBe(true); expect(brunos.recipient.id).not.toBe(anas.recipient.id);
    expect(await recipients().list(b.accountId)).toEqual([brunos.recipient]);
    await expect(recipients().rename(b.accountId, anas.recipient.id, 'Mine now')).rejects.toThrow('RECIPIENT_NOT_FOUND');
    await expect(recipients().remove(b.accountId, anas.recipient.id)).rejects.toThrow('RECIPIENT_NOT_FOUND');
    // Another tenant sees nothing and cannot reach Ana's account or her recipient (same account id, other tenant).
    expect(await recipients('other-tenant').list(a.accountId)).toEqual([]);
    await expect(recipients('other-tenant').rename(a.accountId, anas.recipient.id, 'Mine now')).rejects.toThrow('RECIPIENT_NOT_FOUND');
    await expect(recipients('other-tenant').remove(a.accountId, anas.recipient.id)).rejects.toThrow('RECIPIENT_NOT_FOUND');
    await expect(recipients('other-tenant').create(a.accountId, { label: 'X', address: SOL_2, ecosystem: 'SOLANA' })).rejects.toThrow('ACCOUNT_NOT_FOUND');
    await expect(recipients().create('acct_' + '0'.repeat(32), { label: 'X', address: SOL_2, ecosystem: 'SOLANA' })).rejects.toThrow('ACCOUNT_NOT_FOUND');
    await expect(recipients().list('not-an-account')).rejects.toThrow('ACCOUNT_NOT_FOUND');
    expect(await recipients().list(a.accountId)).toEqual([anas.recipient]);
  });

  it('deleting the account deletes its saved recipients (foreign-key cascade), and only its own', async () => {
    const a = await accounts().signIn(ana), b = await accounts().signIn(bruno);
    await recipients().create(a.accountId, { label: 'Maria', address: EVM, ecosystem: 'EVM' });
    await recipients().create(a.accountId, { label: 'Minha Solana', address: SOL, ecosystem: 'SOLANA' });
    const kept = await recipients().create(b.accountId, { label: 'Maria', address: EVM, ecosystem: 'EVM' });
    await accounts().deleteAccount(a.accountId);
    expect((await t.db.query(`SELECT account_id FROM flofi_account_recipients`)).rows).toEqual([{ account_id: b.accountId }]);
    expect(await recipients().list(b.accountId)).toEqual([kept.recipient]);
  });
});

describe('Saved Recipients store without the certified 0028 (production until Release B)', () => {
  it('is unavailable on a v27 database and on a ledger whose 0028 is not the certified one; it never creates its table', async () => {
    // Exactly the v27 history (from Release B the harness default would apply the shipped 0028).
    const v27 = await createTestDatabase({ migrated: false });
    try {
      expect(await migrate(v27.db, (await loadMigrations()).slice(0, 27))).toHaveLength(27);
      const { accountId } = await createAccountStore(v27.db, 'default').signIn(ana);
      const store = createRecipientStore(v27.db, 'default');
      expect(await store.available()).toBe(false);
      await expect(store.list(accountId)).rejects.toThrow('RECIPIENTS_UNAVAILABLE');
      await expect(store.create(accountId, { label: 'Maria', address: EVM, ecosystem: 'EVM' })).rejects.toThrow('RECIPIENTS_UNAVAILABLE');
      await expect(store.rename(accountId, 'rcp_' + 'a'.repeat(26), 'Maria')).rejects.toThrow('RECIPIENTS_UNAVAILABLE');
      await expect(store.remove(accountId, 'rcp_' + 'a'.repeat(26))).rejects.toThrow('RECIPIENTS_UNAVAILABLE');
      // A different 0028 in the ledger (another checksum) does not make it available either (a fresh pool: the answer is cached per pool).
      await v27.db.query(`INSERT INTO schema_migrations (version, name, sha256) VALUES (28, 'saved_recipients', $1)`, ['f'.repeat(64)]);
      expect(await createRecipientStore(v27.open(1), 'default').available()).toBe(false);
      expect((await v27.db.query(`SELECT count(*)::int AS n FROM pg_tables WHERE schemaname = 'public' AND tablename = 'flofi_account_recipients'`)).rows).toEqual([{ n: 0 }]);
    } finally { await v27.drop(); }
  });
});

// ── BTC-NATIVE-001: Bitcoin Mainnet addresses (migration 0040) ──────────────────────────────────────────────────────────────────────────
const BTC_P2WPKH = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4', BTC_P2TR = 'bc1p2zffkaxp5py4fdutfdsrt6t6tcrc5ks09rkfd428hlhf4n5q8tqqwv7ahk';
const BTC_P2PKH = '1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa', BTC_P2SH = '37TWZfPEzpM3eUNqHHL2YKhiQxEpPLiat6';
/** The shipped history, then the base-28 certificate's forward migrations up to `through` (as the certificate tests apply them), SHA-256-checked. */
async function chainThrough(through: number): Promise<Migration[]> {
  const certificate = CERTIFIED_FORWARD_MIGRATIONS.find(c => c.base.version === 28)!;
  const forward = await Promise.all(certificate.migrations.filter(m => m.version <= through).map(async m => {
    const sql = await readFile(forwardMigrationSqlUrl(m), 'utf8');
    expect(createHash('sha256').update(sql).digest('hex'), m.name).toBe(m.sha256);
    return { ...m, sql };
  }));
  return [...(await loadMigrations()).filter(m => m.version <= 28), ...forward];
}
const bitcoinRows = async (db: Database) => (await db.query(`SELECT count(*)::int AS n FROM flofi_account_recipients WHERE ecosystem = 'BITCOIN'`)).rows[0]?.n;

describe('BTC-NATIVE-001 Saved Recipients: Bitcoin before migration 0040 (the certified chain through 39)', () => {
  it('refuses a BITCOIN create with RECIPIENT_ECOSYSTEM_UNAVAILABLE and writes nothing, while EVM and Solana keep working', async () => {
    const v39 = await createTestDatabase({ migrated: false });
    try {
      expect(await migrate(v39.db, await chainThrough(39))).toHaveLength(39);
      const store = createRecipientStore(v39.db, 'default'), { accountId } = await createAccountStore(v39.db, 'default').signIn(ana);
      expect(await store.available()).toBe(true);
      expect(await store.ecosystemAvailable('BITCOIN')).toBe(false);
      expect(await store.ecosystemAvailable('EVM')).toBe(true);
      expect(await store.ecosystemAvailable('SOLANA')).toBe(true);
      for (const address of [BTC_P2WPKH, BTC_P2WPKH.toUpperCase(), BTC_P2PKH])
        await expect(store.create(accountId, { label: 'Cofre frio', address, ecosystem: 'BITCOIN' })).rejects.toThrow('RECIPIENT_ECOSYSTEM_UNAVAILABLE');
      // A malformed Bitcoin address is still the address error (validated first); FloFi's public quote subject is never an address to save.
      for (const address of ['tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx', BTC_P2PKH.toLowerCase(), UNIVERSAL_QUOTE_SUBJECTS.BITCOIN, EVM])
        await expect(store.create(accountId, { label: 'Cofre frio', address, ecosystem: 'BITCOIN' })).rejects.toThrow('RECIPIENT_ADDRESS_INVALID');
      expect(await bitcoinRows(v39.db)).toBe(0);
      const evm = await store.create(accountId, { label: 'Maria', address: EVM, ecosystem: 'EVM' });
      const sol = await store.create(accountId, { label: 'Minha Solana', address: SOL, ecosystem: 'SOLANA' });
      expect([evm.created, sol.created]).toEqual([true, true]);
      expect(await store.list(accountId)).toEqual([evm.recipient, sol.recipient]);
      expect((await v39.db.query(`SELECT count(*)::int AS n FROM flofi_account_recipients`)).rows).toEqual([{ n: 2 }]);
    } finally { await v39.drop(); }
  });

  it('a ledger that claims 0040 while the 0028 CHECKs still refuse Bitcoin maps the check violation (23514) to the same code, nothing written', async () => {
    expect(BITCOIN_RECIPIENTS_MIGRATION).not.toBeNull();
    const forged = await createTestDatabase({ migrated: false });
    try {
      expect(await migrate(forged.db, await chainThrough(28))).toHaveLength(28);
      const { accountId } = await createAccountStore(forged.db, 'default').signIn(ana);
      await forged.db.query(`INSERT INTO schema_migrations (version, name, sha256) VALUES ($1, $2, $3)`,
        [BITCOIN_RECIPIENTS_MIGRATION!.version, BITCOIN_RECIPIENTS_MIGRATION!.name, BITCOIN_RECIPIENTS_MIGRATION!.sha256]);
      // A fresh pool: availability answers are cached per pool.
      const store = createRecipientStore(forged.open(1), 'default');
      expect(await store.ecosystemAvailable('BITCOIN')).toBe(true);
      await expect(store.create(accountId, { label: 'Cofre frio', address: BTC_P2WPKH, ecosystem: 'BITCOIN' })).rejects.toThrow('RECIPIENT_ECOSYSTEM_UNAVAILABLE');
      expect(await bitcoinRows(forged.db)).toBe(0);
      // The same database still saves EVM recipients.
      expect((await store.create(accountId, { label: 'Maria', address: EVM, ecosystem: 'EVM' })).created).toBe(true);
    } finally { await forged.drop(); }
  });
});

describe('BTC-NATIVE-001 Saved Recipients: Bitcoin with the certified chain applied through 0040', () => {
  it('only the exact certified 0040 makes Bitcoin available (a different checksum does not)', async () => {
    expect(BITCOIN_RECIPIENTS_MIGRATION).toEqual(CERTIFIED_FORWARD_MIGRATIONS.flatMap(c => c.migrations).find(m => m.version === 40 && m.name === 'bitcoin_recipients'));
    const other = await createTestDatabase({ migrated: false });
    try {
      expect(await migrate(other.db, await chainThrough(28))).toHaveLength(28);
      await other.db.query(`INSERT INTO schema_migrations (version, name, sha256) VALUES (40, 'bitcoin_recipients', $1)`, ['f'.repeat(64)]);
      expect(await createRecipientStore(other.open(1), 'default').ecosystemAvailable('BITCOIN')).toBe(false);
    } finally { await other.drop(); }
  });

  it('creates, lists, renames and removes Bitcoin recipients in canonical form; an upper-case Bech32 duplicate is the same record', async () => {
    const v40 = await createTestDatabase({ migrated: false });
    try {
      // The production path: exactly schema 39 first, then 0040 alone (the activation step).
      expect(await migrate(v40.db, await chainThrough(39))).toHaveLength(39);
      expect(await migrate(v40.db, await chainThrough(40))).toEqual([40]);
      const store = createRecipientStore(v40.open(2), 'default'), { accountId } = await createAccountStore(v40.db, 'default').signIn(ana);
      expect(await store.ecosystemAvailable('BITCOIN')).toBe(true);
      const cold = await store.create(accountId, { label: 'Cofre frio', address: ` ${BTC_P2WPKH.toUpperCase()} `, ecosystem: 'BITCOIN' }, new Date('2026-11-30T10:00:00Z'));
      const legacy = await store.create(accountId, { label: 'Ana BTC', address: BTC_P2PKH, ecosystem: 'BITCOIN' }, new Date('2026-11-30T11:00:00Z'));
      const taproot = await store.create(accountId, { label: 'Taproot', address: BTC_P2TR, ecosystem: 'BITCOIN' }, new Date('2026-11-30T11:30:00Z'));
      const evm = await store.create(accountId, { label: 'Maria', address: EVM, ecosystem: 'EVM' }, new Date('2026-11-30T12:00:00Z'));
      expect(cold).toMatchObject({ created: true, recipient: { label: 'Cofre frio', address: BTC_P2WPKH, ecosystem: 'BITCOIN' } });
      expect(legacy).toMatchObject({ created: true, recipient: { address: BTC_P2PKH, ecosystem: 'BITCOIN' } });
      expect(taproot.recipient.address).toBe(BTC_P2TR);
      expect((await v40.db.query(`SELECT ecosystem, address FROM flofi_account_recipients ORDER BY created_at`)).rows).toEqual([
        { ecosystem: 'BITCOIN', address: BTC_P2WPKH }, { ecosystem: 'BITCOIN', address: BTC_P2PKH }, { ecosystem: 'BITCOIN', address: BTC_P2TR }, { ecosystem: 'EVM', address: EVM }]);
      // The same address in another spelling (all upper case, or lower case) returns the existing record unchanged: no duplicate, no overwrite.
      for (const address of [BTC_P2WPKH, BTC_P2WPKH.toUpperCase()])
        expect(await store.create(accountId, { label: 'Outro nome', address, ecosystem: 'BITCOIN' })).toEqual({ created: false, recipient: cold.recipient });
      // Base58Check is case-sensitive: another case is another (invalid) address.
      await expect(store.create(accountId, { label: 'Outro nome', address: BTC_P2PKH.toLowerCase(), ecosystem: 'BITCOIN' })).rejects.toThrow('RECIPIENT_ADDRESS_INVALID');
      await expect(store.create(accountId, { label: 'Quote', address: UNIVERSAL_QUOTE_SUBJECTS.BITCOIN, ecosystem: 'BITCOIN' })).rejects.toThrow('RECIPIENT_ADDRESS_INVALID');
      // One name per account across ecosystems.
      await expect(store.create(accountId, { label: 'MARIA', address: BTC_P2SH, ecosystem: 'BITCOIN' })).rejects.toThrow('RECIPIENT_LABEL_TAKEN');
      expect(await store.list(accountId)).toEqual([cold.recipient, legacy.recipient, taproot.recipient, evm.recipient]);
      const renamed = await store.rename(accountId, cold.recipient.id, 'Cofre da família', new Date('2026-11-30T13:00:00Z'));
      expect(renamed).toMatchObject({ id: cold.recipient.id, label: 'Cofre da família', address: BTC_P2WPKH, ecosystem: 'BITCOIN', updatedAt: '2026-11-30T13:00:00.000Z' });
      await store.remove(accountId, legacy.recipient.id);
      expect((await store.list(accountId)).map(r => [r.label, r.ecosystem])).toEqual([['Cofre da família', 'BITCOIN'], ['Taproot', 'BITCOIN'], ['Maria', 'EVM']]);
      // Solana keeps working on schema 40 too.
      expect((await store.create(accountId, { label: 'Minha Solana', address: SOL, ecosystem: 'SOLANA' })).created).toBe(true);
    } finally { await v40.drop(); }
  });
});

