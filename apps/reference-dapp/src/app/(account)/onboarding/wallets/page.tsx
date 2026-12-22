// SPDX-License-Identifier: AGPL-3.0-only
/** BUILD-FLOFI-AUTH-WALLETS-001: `/onboarding/wallets`, legacy entry point and explicit wallet creation from Credentials. */
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { accountState } from '../../../account-action';
import { AddWallets } from '../../../../components/account/add-wallets';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'FloFi · Add wallets', robots: { index: false, follow: false }, referrer: 'no-referrer' };
export default async function AddWalletsPage({ searchParams }: { searchParams: Promise<{ create?: string }> }) {
  const state = await accountState();
  if (!state.account) redirect('/login?returnTo=%2Fonboarding%2Fwallets');
  if ((await searchParams).create !== '1') redirect('/app');
  return <AddWallets state={state}/>;
}
