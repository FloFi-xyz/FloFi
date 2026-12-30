// SPDX-License-Identifier: AGPL-3.0-only
'use server';
/**
 * BUILD-FLOFI-AUTOMATION-SOLANA-003 (ADR-0014): server actions of scheduled Solana payments. Each goes through `server/scheduled-payment-operation.ts`, which verifies the owner's HttpOnly wallet session. None signs:
 * the owner's own wallet does, in the browser, and what it returns is accepted only if it is exactly what it was asked for.
 */
import type { WorkflowOwner } from '../domain/saved-workflow';
import type { OverviewView, PaymentInput, PlanView, PreviewView, StatusView, WalletStepView } from '../scheduled-payments/views';
import { scheduledPaymentOperation, scheduledPaymentsAvailable } from '../server/scheduled-payment-operation';

type Result<T> = { ok: true; value: T } | { ok: false; code: string };
export async function scheduledPaymentsEnabled(): Promise<boolean> { return scheduledPaymentsAvailable(); }
export async function scheduledPaymentOverview(owner: WorkflowOwner): Promise<Result<OverviewView>> { return scheduledPaymentOperation('overview', [], owner); }
export async function scheduledPaymentPreview(owner: WorkflowOwner, input: PaymentInput): Promise<Result<PreviewView>> { return scheduledPaymentOperation('preview', [input], owner); }
export async function scheduledPaymentCreate(owner: WorkflowOwner, input: PaymentInput): Promise<Result<PlanView>> { return scheduledPaymentOperation('create', [input], owner); }
export async function scheduledPaymentPrepare(owner: WorkflowOwner, planId: string, one: boolean): Promise<Result<WalletStepView>> { return scheduledPaymentOperation('prepare', [planId, one], owner); }
export async function scheduledPaymentSubmit(owner: WorkflowOwner, planId: string, version: number, signed: readonly string[]): Promise<Result<PlanView>> { return scheduledPaymentOperation('submit', [planId, version, signed], owner); }
export async function scheduledPaymentStatus(owner: WorkflowOwner, planId: string): Promise<Result<StatusView>> { return scheduledPaymentOperation('status', [planId], owner); }
export async function scheduledPaymentPause(owner: WorkflowOwner, planId: string): Promise<Result<PlanView>> { return scheduledPaymentOperation('pause', [planId], owner); }
export async function scheduledPaymentResume(owner: WorkflowOwner, planId: string): Promise<Result<PlanView>> { return scheduledPaymentOperation('resume', [planId], owner); }
export async function scheduledPaymentStop(owner: WorkflowOwner, planId: string): Promise<Result<PlanView>> { return scheduledPaymentOperation('stop', [planId], owner); }
