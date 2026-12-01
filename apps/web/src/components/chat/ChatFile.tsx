'use client';

/**
 * A photo or voice note in a chat (ADR-0032). The file is decrypted on this device and shown from
 * a blob: URL that is revoked when it leaves the screen. Nothing about it reaches the server but
 * the request for a download link.
 */
import { useEffect, useState } from 'react';
import type { ChatEngine, FileChatItem } from '@/lib/chat/engine';
import { clock } from '@/lib/chat/media';
import { CHAT_COPY } from './chat-copy';

type View = { url: string } | 'loading' | 'gone' | 'failed';

export function ChatFile({
  engine,
  matchId,
  item,
  name,
}: {
  engine: ChatEngine;
  matchId: string;
  item: FileChatItem;
  name: string;
}) {
  const [view, setView] = useState<View>('loading');
  const type = item.kind === 'photo' ? 'image/jpeg' : item.mime;
  const itemRef = item;

  useEffect(() => {
    let url: string | undefined;
    let live = true;
    void engine.fileOf(matchId, itemRef).then((result) => {
      if (!live) return;
      if (typeof result === 'string') {
        setView(result);
        return;
      }
      url = URL.createObjectURL(new Blob([result.bytes], { type }));
      setView({ url });
    });
    return () => {
      live = false;
      if (url) URL.revokeObjectURL(url);
    };
    // The item's identity decides the file; its status changing (sending → sent) doesn't.
  }, [engine, matchId, item.id, type]);

  const photo = item.kind === 'photo';
  if (view === 'gone' || view === 'failed') {
    const text = photo
      ? view === 'gone'
        ? CHAT_COPY.photoGone
        : CHAT_COPY.photoFailed
      : view === 'gone'
        ? CHAT_COPY.voiceGone
        : CHAT_COPY.voiceFailed;
    return <p className="text-sm">{text}</p>;
  }
  if (view === 'loading')
    return (
      <p className="text-sm" role="status">
        Loading…
      </p>
    );
  if (photo)
    return (
      <img
        src={view.url}
        alt={item.from === 'me' ? CHAT_COPY.yourPhoto : CHAT_COPY.photoFrom(name)}
        width={item.width}
        height={item.height}
        className="h-auto max-h-80 w-auto max-w-full rounded-xl"
      />
    );
  const length = clock(item.seconds);
  return (
    // A member's own recording has no captions to offer; an empty <track> would only pretend.
    // On-device, opt-in transcription is the approved follow-up (its own ADR).
    // eslint-disable-next-line jsx-a11y/media-has-caption -- no captions exist for a member recording
    <audio
      controls
      preload="metadata"
      src={view.url}
      aria-label={
        item.from === 'me' ? CHAT_COPY.yourVoice(length) : CHAT_COPY.voiceFrom(name, length)
      }
      className="max-w-full"
    />
  );
}
