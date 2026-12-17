import { REPORT_LIMITS } from '@chronos/contracts/chat';
import {
  Action as ProtoAction,
  Reason as ProtoReason,
  ReportCategory,
  ReportStatus,
  Severity as ProtoSeverity,
} from '@chronos/contracts/moderation';
import { DomainError } from '@chronos/service-kit';
import { Controller, Inject } from '@nestjs/common';
import { GrpcMethod } from '@nestjs/microservices';
import { z } from 'zod';
import type { Category, Severity } from './reports/report-store.js';
import {
  type Action,
  DEFAULT_PAGE,
  decodeCursor,
  MAX_PAGE,
  MAX_SUSPEND_DAYS,
  type QueueItem,
  type Reason,
  type Refusal,
  type Status,
} from './reports/review-store.js';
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

const CATEGORY_OUT = new Map([...CATEGORY].map(([n, c]) => [c, n]));
const SEVERITY_OUT: Record<Severity, number> = {
  low: ProtoSeverity.SEVERITY_LOW,
  medium: ProtoSeverity.SEVERITY_MEDIUM,
  high: ProtoSeverity.SEVERITY_HIGH,
  critical: ProtoSeverity.SEVERITY_CRITICAL,
};
const STATUS_OUT: Record<Status, number> = {
  received: ReportStatus.REPORT_STATUS_RECEIVED,
  in_review: ReportStatus.REPORT_STATUS_IN_REVIEW,
  actioned: ReportStatus.REPORT_STATUS_ACTIONED,
  dismissed: ReportStatus.REPORT_STATUS_DISMISSED,
};
const ACTION = new Map<number, Action>([
  [ProtoAction.ACTION_NO_ACTION, 'no_action'],
  [ProtoAction.ACTION_WARN, 'warn'],
  [ProtoAction.ACTION_SUSPEND, 'suspend'],
  [ProtoAction.ACTION_BAN, 'ban'],
  [ProtoAction.ACTION_REMOVE_PHOTO, 'remove_photo'],
]);
const REASON = new Map<number, Reason>([
  [ProtoReason.REASON_SCAM, 'scam'],
  [ProtoReason.REASON_HARASSMENT, 'harassment'],
  [ProtoReason.REASON_OUTING_THREAT, 'outing_threat'],
  [ProtoReason.REASON_FAKE_PROFILE, 'fake_profile'],
  [ProtoReason.REASON_UNDERAGE, 'underage'],
  [ProtoReason.REASON_PROHIBITED_PHOTO, 'prohibited_photo'],
  [ProtoReason.REASON_OTHER_POLICY, 'other_policy'],
  [ProtoReason.REASON_NOT_A_VIOLATION, 'not_a_violation'],
]);

/** Staff identity as the admin console verified it (TASKS M5.2): an OIDC subject, no spaces. */
const staffId = z.string().regex(/^[A-Za-z0-9._@:|-]{1,128}$/);

const listQueue = z.object({
  staffId,
  pageSize: z.number().int().min(0).max(MAX_PAGE).default(0),
  pageToken: z.string().max(512).default(''),
});
const claim = z.object({ reportId: z.uuid(), staffId });
const resolve = z.object({
  reportId: z.uuid(),
  staffId,
  action: z.number().int(),
  reason: z.number().int(),
  suspendDays: z.number().int().min(0).max(MAX_SUSPEND_DAYS).default(0),
  photoId: z.union([z.uuid(), z.literal('')]).default(''),
});

const REFUSED: Record<Refusal, DomainError> = {
  not_found: new DomainError('not_found', 'Report not found.'),
  not_claimable: new DomainError('failed_precondition', 'Report is not open for review.'),
  not_yours: new DomainError('failed_precondition', 'Claim the report before resolving it.'),
  invalid: new DomainError('invalid_argument', INVALID),
};

const wire = (item: QueueItem) => ({
  reportId: item.reportId,
  subjectAccountId: item.subjectId,
  category: CATEGORY_OUT.get(item.category) ?? ReportCategory.REPORT_CATEGORY_UNSPECIFIED,
  severity: SEVERITY_OUT[item.severity],
  status: STATUS_OUT[item.status],
  createdAt: item.createdAt,
  dueAt: item.dueAt,
  overdue: item.overdue,
  reviewerStaffId: item.reviewerStaffId ?? '',
  hasEvidence: item.hasEvidence,
});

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

  @GrpcMethod('ModerationService', 'ListQueue')
  async listQueue(request: unknown): Promise<object> {
    const parsed = listQueue.safeParse(request);
    if (!parsed.success) throw new DomainError('invalid_argument', INVALID);
    const { pageSize, pageToken } = parsed.data;
    const after = pageToken === '' ? undefined : decodeCursor(pageToken);
    if (pageToken !== '' && !after) throw new DomainError('invalid_argument', INVALID);
    const page = await this.#runtime.review.queue(pageSize === 0 ? DEFAULT_PAGE : pageSize, after);
    return { items: page.items.map(wire), nextPageToken: page.next ?? '' };
  }

  @GrpcMethod('ModerationService', 'ClaimReport')
  async claimReport(request: unknown): Promise<object> {
    const parsed = claim.safeParse(request);
    if (!parsed.success) throw new DomainError('invalid_argument', INVALID);
    const result = await this.#runtime.review.claim(parsed.data.reportId, parsed.data.staffId);
    if (typeof result === 'string') throw REFUSED[result];
    return { item: wire(result) };
  }

  @GrpcMethod('ModerationService', 'ResolveReport')
  async resolveReport(request: unknown): Promise<object> {
    const parsed = resolve.safeParse(request);
    if (!parsed.success) throw new DomainError('invalid_argument', INVALID);
    const r = parsed.data;
    const action = ACTION.get(r.action);
    const reason = REASON.get(r.reason);
    if (!action || !reason) throw new DomainError('invalid_argument', INVALID);
    const result = await this.#runtime.review.resolve({
      reportId: r.reportId,
      staffId: r.staffId,
      action,
      reason,
      suspendDays: r.suspendDays === 0 ? undefined : r.suspendDays,
      photoId: r.photoId === '' ? undefined : r.photoId,
    });
    if (typeof result === 'string') throw REFUSED[result];
    return { reportId: r.reportId, status: STATUS_OUT[result.status], actionId: result.actionId };
  }
}
