import type { Metadata } from 'next';
import { DateSafety } from '@/components/safety/DateSafety';

export const metadata: Metadata = { title: 'Date safety' };

/** Date safety (TASKS M5.7, ADR-0034): tips, a trusted contact and a check-in timer. */
export default function SafetyPage() {
  return (
    <div className="mx-auto max-w-md space-y-6 p-6">
      <h1 className="text-2xl font-semibold">Date safety</h1>
      <DateSafety />
    </div>
  );
}
