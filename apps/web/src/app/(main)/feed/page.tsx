/** Discover (TASKS M3.5). */
import type { Metadata } from 'next';
import { Feed } from '@/components/discovery/Feed';

export const metadata: Metadata = { title: 'Discover' };

export default function FeedPage() {
  return <Feed />;
}
