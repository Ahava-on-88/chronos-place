/**
 * In-chat safety checks (TASKS M5.4). Chat is end-to-end encrypted, so these run on this device
 * only (ADR-0031): they read a message, return what they found, and keep nothing. They never log,
 * send or store what matched. The rules are data in safety-rules.json.
 */
import { z } from 'zod';
import RULES_JSON from './safety-rules.json';

const patterns = z.array(z.string().min(1)).min(1);
const rulesSchema = z.object({
  version: z.literal(1),
  notes: z.string(),
  incoming: z.object({ money: patterns, offPlatform: patterns, crypto: patterns }),
  outgoing: z.object({ unkind: patterns, distress: patterns }),
  supportLines: z
    .array(z.object({ name: z.string(), phone: z.string(), hours: z.string() }))
    .min(1),
});

export type SafetyRules = z.infer<typeof rulesSchema>;
export type IncomingConcern = keyof SafetyRules['incoming'];
export type SupportLine = SafetyRules['supportLines'][number];

const compile = (sources: string[]) => sources.map((s) => new RegExp(s, 'iu'));

/** Checks built from rules (tests pass their own; the app uses the shipped file). */
export function safetyChecks(rules: unknown = RULES_JSON) {
  const parsed = rulesSchema.parse(rules);
  const incoming = Object.entries(parsed.incoming).map(
    ([kind, sources]) => [kind as IncomingConcern, compile(sources)] as const,
  );
  const unkind = compile(parsed.outgoing.unkind);
  const distress = compile(parsed.outgoing.distress);
  const any = (res: RegExp[], text: string) => res.some((re) => re.test(text));
  return {
    /** What a received message may be: a request for money, a move off the app, crypto talk. */
    incoming: (text: string): IncomingConcern[] =>
      incoming.filter(([, res]) => any(res, text)).map(([kind]) => kind),
    /** Before sending: may it come across as unkind; does it sound like the writer is in distress. */
    outgoing: (text: string) => ({ unkind: any(unkind, text), distress: any(distress, text) }),
    supportLines: parsed.supportLines,
  };
}

export const SAFETY = safetyChecks();
