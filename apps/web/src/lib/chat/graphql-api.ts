import { type ApolloClient, gql } from '@apollo/client';
import { OPERATIONS } from '@/graphql/operations.generated';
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
const LIST = gql(OPERATIONS.ChatEnvelopes.text);
const ACK = gql(OPERATIONS.AckChatEnvelopes.text);

/** The gateway's codes as the engine's errors; anything else is passed on as it is. */
export function chatError(error: unknown): unknown {
  const code = (error as { graphQLErrors?: { extensions?: { code?: unknown } }[] })
    .graphQLErrors?.[0]?.extensions?.code;
  if (code === 'CHAT_DEVICE_CHANGED') return new DeviceChanged();
  if (code === 'NOT_FOUND') return new ChatUnavailable();
  return error;
}

/** The chat fields over the app's Apollo client. Nothing is cached: every call goes to the server. */
export function graphqlChatApi(client: ApolloClient<object>): ChatApi {
  const mutate = async <T>(mutation: typeof PUBLISH, variables: object): Promise<T> => {
    try {
      const { data } = await client.mutate<T>({ mutation, variables, fetchPolicy: 'no-cache' });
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
        const { data } = await client.query<{
          chatEnvelopes: {
            edges: { node: ReceivedEnvelope }[];
            pageInfo: { endCursor: string | null; hasNextPage: boolean };
          };
        }>({ query: LIST, variables: { deviceId, after: after ?? null }, fetchPolicy: 'no-cache' });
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
  };
}
