import { Tier } from '@chronos/contracts/payments';
import { DomainError } from '@chronos/service-kit';
import { Controller, Inject } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import { z } from 'zod';
import type { Tier as PlanTier } from './revenuecat.js';
import type { PaymentsRuntime } from './runtime.js';
import { PAYMENTS_RUNTIME } from './webhook.controller.js';

const TIER: Record<PlanTier, Tier> = {
  free: Tier.TIER_FREE,
  plus: Tier.TIER_PLUS,
  premium: Tier.TIER_PREMIUM,
};

const get = z.object({ accountId: z.uuid() });

/** gRPC API of the payments service (packages/contracts/proto/chronos/payments/v1). */
@Controller()
export class PaymentsController {
  readonly #runtime: PaymentsRuntime;

  constructor(@Inject(PAYMENTS_RUNTIME) runtime: PaymentsRuntime) {
    this.#runtime = runtime;
  }

  @GrpcMethod('PaymentsService', 'GetEntitlement')
  async getEntitlement(request: unknown): Promise<object> {
    const parsed = get.safeParse(request);
    if (!parsed.success) throw new DomainError('invalid_argument', 'Invalid request.');
    const plan = await this.#runtime.store.get(parsed.data.accountId.toLowerCase());
    return { tier: TIER[plan.tier], ...(plan.expiresAt ? { expiresAt: plan.expiresAt } : {}) };
  }
}
