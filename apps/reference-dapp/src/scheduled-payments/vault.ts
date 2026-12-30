// SPDX-License-Identifier: AGPL-3.0-only
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): signed payments at rest. A signed payment is a cheque: whoever holds it can send it, though only as it was signed, once and inside its window. So it is stored
 * under AES-256-GCM with a key only the API and the worker have (FLOFI_SCHEDULED_PAYMENTS_KEY), bound to its deployment, owner, plan and place: a row copied over another one does not open. It is erased as
 * soon as the payment is over or cancelled. Losing the key loses no money: those payments are not made, and their owner takes the deposits back.
 */
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from 'node:crypto';

export type PaymentPlace = { readonly owner: string; readonly planId: string; readonly index: number };
export type PaymentVault = { readonly seal: (at: PaymentPlace, raw: string) => string; readonly open: (at: PaymentPlace, sealed: string) => string };
export function paymentVault(secret: Uint8Array, tenantId: string): PaymentVault {
  if (secret.length !== 32) throw new Error('SCHEDULED_PAYMENT_KEY_INVALID');
  const key = Buffer.from(hkdfSync('sha256', secret, 'flofi', 'flofi/scheduled-payments/v1', 32)), id = createHash('sha256').update(key).digest('hex').slice(0, 8);
  const aad = (at: PaymentPlace) => Buffer.from(JSON.stringify(['flofi/scheduled-payment', tenantId, at.owner, at.planId, at.index]), 'utf8');
  return {
    seal(at, raw) {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(aad(at));
      const body = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
      return `v1.${id}.${Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url')}`;
    },
    open(at, sealed) {
      const [version, by, body] = sealed.split('.'), bytes = Buffer.from(body ?? '', 'base64url');
      if (version === 'v1' && by !== id) throw new Error('SCHEDULED_PAYMENT_KEY_CHANGED');
      if (version !== 'v1' || bytes.length < 29) throw new Error('SCHEDULED_PAYMENT_SEALED_INVALID');
      try {
        const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12), { authTagLength: 16 });
        decipher.setAAD(aad(at)); decipher.setAuthTag(bytes.subarray(12, 28));
        return Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8');
      } catch { throw new Error('SCHEDULED_PAYMENT_SEALED_INVALID'); }
    },
  };
}
