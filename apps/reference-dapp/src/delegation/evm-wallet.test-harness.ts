// SPDX-License-Identifier: AGPL-3.0-only
/** An EVM wallet that exists only in the memory of a test. Apart from `delegation.test-harness.ts`, so a stand-in that runs in a plain Node process can use it (`e2e/privy-emulator.ts`). */
import { memorySignerProvider } from '@defi-workflow-engine/reference-executor';
import { erc4337, erc7710 } from '@defi-workflow-engine/reference-compiler';

const ownerKeys = memorySignerProvider(), word = (v: bigint) => v.toString(16).padStart(64, '0');
/** An EVM wallet of the test (in memory): signs EIP-712 digests as `eth_signTypedData_v4` would. */
export async function evmWallet() {
  const key = await ownerKeys.create('eip155');
  let signatures = 0;
  return { address: key.address, get signatures() { return signatures; },
    async signDigest(digest: string): Promise<string> {
      signatures++;
      const sig = await ownerKeys.signEvmDigest(key.ref, erc7710.bytesOf(digest));
      return '0x' + word(sig.r) + word(sig.s) + (sig.yParity + 27).toString(16);
    },
    /** MASTER-002 (P01): an EIP-1559 transaction signed as an embedded wallet does (its raw bytes and hash; nothing is sent). */
    async signTransaction(tx: erc7710.Eip1559 & { readonly authorization?: erc4337.SignedEip7702Authorization }) {
      signatures++;
      // MASTER-003 (P02): with an authorization, a type-4 transaction that carries exactly it.
      if (tx.authorization) {
        const upgrade = { ...tx, authorization: tx.authorization }, s = await ownerKeys.signEvmDigest(key.ref, erc7710.bytesOf(erc4337.eip7702TransactionSigningHash(upgrade)));
        return erc4337.signedEip7702Transaction(upgrade, s.yParity, s.r, s.s);
      }
      const sig = await ownerKeys.signEvmDigest(key.ref, erc7710.bytesOf(erc7710.eip1559SigningHash(tx)));
      return erc7710.signedEip1559(tx, sig.yParity, sig.r, sig.s);
    } };
}
