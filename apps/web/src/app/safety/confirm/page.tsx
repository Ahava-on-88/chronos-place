import type { Metadata } from 'next';
import { ConfirmContact } from '@/components/safety/ConfirmContact';

/**
 * Where a trusted contact agrees, from the link in their email (ADR-0034). They needn't be a
 * member, so no sign-in, and nothing on the page names the app: the tab says "Safety check-in",
 * like the email.
 */
export const metadata: Metadata = {
  title: { absolute: 'Safety check-in' },
  description: 'Safety check-in',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function ConfirmContactPage() {
  return (
    <main id="main-content" className="mx-auto max-w-md space-y-6 p-6">
      <h1 className="text-2xl font-semibold">Safety check-in</h1>
      <ConfirmContact />
    </main>
  );
}
