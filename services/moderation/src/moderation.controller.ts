import { REPORT_LIMITS } from '@chronos/contracts/chat';
import { ReportCategory } from '@chronos/contracts/moderation';
import { DomainError } from '@chronos/service-kit';
import { Controller, Inject } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import { z } from 'zod';
import type { Category } from './reports/report-store.js';
import type { ModerationRuntime } from './runtime.js';

export const MODERATION_RUNTIME = Symbol('MODERATION_RUNTIME');

const INVALID = 'Invalid request.';
const CATEGORY = new Map<number, Category>([
  [ReportCategory.REPORT_CATEGORY_SCAM, 'scam'],
  [ReportCategory.REPORT_CATEGORY_HARASSMENT, 'harassment'],
  [ReportCategory.REPORT_CATEGORY_OUTING_THREAT, 'outing_threat'],
  [ReportCategory.REPORT_CATEGORY_FAKE, 'fake'],
  [ReportCategory.REPORT_CATEGORY_UNDERAGE, 'underage'],
  [ReportCategory.REPORT_CATEGORY_OTHER, 'other'],
]);

const submit = z
  .object({
    reportId: z.uuid(),
    reporterAccountId: z.uuid(),
    subjectAccountId: z.uuid(),
    matchId: z.union([z.uuid(), z.literal('')]).default(''),
    category: z.number().int(),
    evidence: z
      .object({
        keyId: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
        // At least the 32-byte encapsulated key plus an authentication tag.
        ciphertext: z
          .instanceof(Buffer)
          .refine((b) => b.length > 32 && b.length <= REPORT_LIMITS.maxEvidenceBytes),
      })
      .nullish(),
  })
  .refine((r) => r.reporterAccountId !== r.subjectAccountId)
  .refine((r) => CATEGORY.has(r.category));

/** gRPC API of the moderation service (packages/contracts/proto/chronos/moderation/v1). */
@Controller()
export class ModerationController {
  readonly #runtime: ModerationRuntime;

  constructor(@Inject(MODERATION_RUNTIME) runtime: ModerationRuntime) {
    this.#runtime = runtime;
  }

  @GrpcMethod('ModerationService', 'SubmitReport')
  async submitReport(request: unknown): Promise<object> {
    const parsed = submit.safeParse(request);
    if (!parsed.success) throw new DomainError('invalid_argument', INVALID);
    const r = parsed.data;
    const category = CATEGORY.get(r.category);
    if (!category) throw new DomainError('invalid_argument', INVALID);
    const stored = await this.#runtime.store.submit({
      id: r.reportId,
      reporterId: r.reporterAccountId,
      subjectId: r.subjectAccountId,
      matchId: r.matchId === '' ? undefined : r.matchId,
      category,
      evidence: r.evidence ?? undefined,
    });
    // Someone else's report id: refused without saying whose it is.
    if (!stored) throw new DomainError('invalid_argument', INVALID);
    return { reportId: stored.id, status: 1, createdAt: stored.createdAt };
  }
}
