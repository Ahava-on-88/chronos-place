import { type ApolloClient, gql, type TypedDocumentNode } from '@apollo/client';
import { OPERATIONS } from '@/graphql/operations.generated';
import { codeOf } from '@/lib/graphql-errors';
import {
  type ChatApi,
  ChatUnavailable,
  DeviceChanged,
  type KeyBundle,
  type ReceivedEnvelope,
} from './api';

const PUBLISH = gql(OPERATIONS.PublishChatKeys.text);
const CLAIM = gql(OPERATIONS.ClaimChatKeys.text);
const SEND = gql(OPERATIONS.SendChatEnvelope.text);
const LIST: TypedDocumentNode<{
  chatEnvelopes: {
    edges: { node: ReceivedEnvelope }[];
    pageInfo: { endCursor: string | null; hasNextPage: boolean };
  };
}> = gql(OPERATIONS.ChatEnvelopes.text);
const ACK = gql(OPERATIONS.AckChatEnvelopes.text);
const UPLOAD = gql(OPERATIONS.CreateChatAttachmentUpload.text);
const LINK: TypedDocumentNode<{ chatAttachmentLink: { url: string } }> = gql(
  OPERATIONS.ChatAttachmentLink.text,
);

/**
 * Storage links are fetched without cookies or a referrer: the bucket learns nothing but the
 * ciphertext's length and the time.
 */
const STORAGE_INIT = {
  credentials: 'omit',
  referrerPolicy: 'no-referrer',
  cache: 'no-store',
} as const;

/** The gateway's codes as the engine's errors; anything else is passed on as it is. */
export function chatError(error: unknown): unknown {
  const code = codeOf(error);
  if (code === 'CHAT_DEVICE_CHANGED') return new DeviceChanged();
  if (code === 'NOT_FOUND') return new ChatUnavailable();
  return error;
}

/** The chat fields over the app's Apollo client. Nothing is cached: every call goes to the server. */
export function graphqlChatApi(client: ApolloClient): ChatApi {
  const mutate = async <T>(mutation: typeof PUBLISH, variables: object): Promise<T> => {
    // The caller names the result type; the gateway's schema decides it (as with every operation).
    const typed: TypedDocumentNode<T> = mutation;
    try {
      const { data } = await client.mutate({
        mutation: typed,
        variables,
        fetchPolicy: 'no-cache',
      });
      if (!data) throw new Error('no data');
      return data;
    } catch (error) {
      throw chatError(error);
    }
  };
  return {
    publishKeys: async (input) =>
      (
        await mutate<{
          publishChatKeys: { deviceId: string; oneTimeKeyCount: number; replaced: boolean };
        }>(PUBLISH, { input })
      ).publishChatKeys,
    claimKeys: async (matchId) =>
      (await mutate<{ claimChatKeys: KeyBundle }>(CLAIM, { matchId })).claimChatKeys,
    send: async (input) =>
      (await mutate<{ sendChatEnvelope: { id: string; sentAt: string } }>(SEND, { input }))
        .sendChatEnvelope,
    list: async (deviceId, after) => {
      try {
        const { data } = await client.query({
          query: LIST,
          variables: { deviceId, after: after ?? null },
          fetchPolicy: 'no-cache',
        });
        if (!data) throw new Error('no data');
        const { edges, pageInfo } = data.chatEnvelopes;
        return {
          envelopes: edges.map((e) => e.node),
          ...(pageInfo.hasNextPage && pageInfo.endCursor ? { next: pageInfo.endCursor } : {}),
        };
      } catch (error) {
        throw chatError(error);
      }
    },
    ack: async (deviceId, envelopeIds) =>
      (await mutate<{ ackChatEnvelopes: number }>(ACK, { deviceId, envelopeIds })).ackChatEnvelopes,
    createAttachmentUpload: async (matchId, kind, byteLength) =>
      (
        await mutate<{ createChatAttachmentUpload: { attachmentId: string; uploadUrl: string } }>(
          UPLOAD,
          { matchId, kind, byteLength },
        )
      ).createChatAttachmentUpload,
    attachmentLink: async (attachmentId) => {
      try {
        const { data } = await client.query({
          query: LINK,
          variables: { attachmentId },
          fetchPolicy: 'no-cache',
        });
        if (!data) throw new Error('no data');
        return data.chatAttachmentLink.url;
      } catch (error) {
        throw chatError(error);
      }
    },
    upload: async (url, ciphertext) => {
      const response = await fetch(url, {
        ...STORAGE_INIT,
        method: 'PUT',
        headers: { 'content-type': 'application/octet-stream' },
        body: ciphertext,
      });
      if (!response.ok) throw new Error('upload failed');
    },
    download: async (url) => {
      const response = await fetch(url, STORAGE_INIT);
      // Deleted after the link was made: as good as gone.
      if (response.status === 404) throw new ChatUnavailable();
      if (!response.ok) throw new Error('download failed');
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}
