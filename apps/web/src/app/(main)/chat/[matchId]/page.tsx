/** One chat with a match (TASKS M4.3). The match id stays in the path; nothing else does. */
import type { Metadata } from 'next';
import { ChatThread } from '@/components/chat/ChatThread';

// A neutral title: never the match's name (it would show in history and tab lists).
export const metadata: Metadata = { title: 'Chat' };

export default async function ChatPage({ params }: { params: Promise<{ matchId: string }> }) {
  const { matchId } = await params;
  return (
    <section className="mx-auto flex h-full max-w-md flex-col p-4">
      <ChatThread matchId={matchId} />
    </section>
  );
}
