// SPDX-License-Identifier: AGPL-3.0-only
/**
 * `/login` (BUILD-FLOFI-AUTH-WALLETS-001; Privy since BUILD-FLOFI-PRIVY-UX-001). A verified FloFi session continues to the app (or to adding
 * wallets); everyone else signs in with Privy. Disconnect lands here (`accountSignOut`).
 */
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { accountState } from '../../account-action';
import { safeReturnPath } from '../../../accounts/account-session';
import { SignInV2 } from '../../../appv2/login';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'FloFi · Sign in', robots: { index: false, follow: false }, referrer: 'no-referrer' };
type Search = Promise<Record<string, string | string[] | undefined>>;
const one = (value: string | string[] | undefined) => typeof value === 'string' ? value : undefined;

export default async function LoginPage({ searchParams }: { searchParams: Search }) {
  const params = await searchParams, state = await accountState();
  const returnTo = safeReturnPath(one(params.returnTo) ?? '/app');
  const error = one(params.error), code = error && /^[A-Z][A-Z0-9_]{2,80}$/.test(error) ? error : null;
  // BUILD-FLOFI-IDENTITY-RECOVERY-UX-001: a step-up (`reauth=1`) or the second half of a duplicate-account move (`move=1`, with this browser's own
  // sealed move intent) asks for a sign-in even with a valid session.
  // The move mode comes from the URL, or from this tab after a Google return: that is a cross-site navigation, which never carries the SameSite=Strict intent
  // cookie, while the sign-in itself (a same-site server action) does, and the server checks the intent there (`privySignIn`).
  // A private step-up never falls through to ordinary sign-up if the initiating session expired.
  const reauth = one(params.reauth) === '1' && (state.account !== null || one(params.privateAccess) === '1');
  const moveAsked = one(params.move) === '1';
  const returningFromOAuth = params.privy_oauth_code !== undefined || params.privy_oauth_state !== undefined;
  // A returning, still-valid session goes straight on, unless the page shows an error. A return from Google is this tab's to place: a step-up, a move or a link of
  // Sign-in methods left with an account open, and only the tab kept which (BUILD-FLOFI-PRODUCT-FIX-010, `accounts/oauth-return.ts`); with none, the page goes on itself.
  if (state.account && !code && !reauth && !moveAsked && !returningFromOAuth) redirect(returnTo);
  const mode = reauth ? 'reauth' : moveAsked ? 'move' : null;
  // The approved Login design is the presentation of this page (owner authorization of 2026-12-05): the same sign-in screen — its state, its
  // actions, this page and its policy are unchanged — drawn by `SignInV2`.
  return <SignInV2 state={state} initialError={code} returnTo={returnTo} returningFromOAuth={returningFromOAuth} mode={mode}/>;
}
