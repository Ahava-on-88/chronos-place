/** Your matches (TASKS M3.5). */
import type { Metadata } from 'next';
import { Matches } from '@/components/discovery/Matches';

export const metadata: Metadata = { title: 'Matches' };

export default function MatchesPage() {
  return (
    <section className="mx-auto max-w-md space-y-4 p-4">
      <h1 className="text-xl font-semibold">Matches</h1>
      <Matches />
    </section>
  );
}
