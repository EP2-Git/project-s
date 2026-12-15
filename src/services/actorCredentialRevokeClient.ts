import {
  v2ActorRevokeInputSchema,
  v2ActorRevokedResponseSchema,
  type V2ActorRevokeInput,
  type V2ActorRevokedData,
} from '@project-s/contracts/v2';
import {
  createPrivatePrincipalAction, PrincipalActionClientError,
  PRINCIPAL_ACTION_RESPONSE_MAX_BYTES, PRINCIPAL_ACTION_TIMEOUT_MS,
  type PrincipalActionClientOptions, type PrincipalActionErrorKind,
} from './privatePrincipalActionClient.ts';

export interface ActorCredentialRevokeClient {
  revoke(actorId: string, input: V2ActorRevokeInput, signal?: AbortSignal): Promise<V2ActorRevokedData>;
}

type ErrorKind = PrincipalActionErrorKind;
const messages: Record<ErrorKind, string> = {
  authentication: 'Sign in to manage this agent.',
  unavailable: 'This agent credential is not available.',
  busy: 'The service is busy. Retry the same request shortly.',
  uncertain: 'We have not received a verified result yet.',
};

/** Fixed local copy only; upstream diagnostics never become display text. */
export class ActorCredentialRevokeClientError extends PrincipalActionClientError {
  constructor(kind: ErrorKind, retryAfterSeconds?: number) {
    super('ActorCredentialRevokeClientError', messages[kind], kind, retryAfterSeconds);
  }
}

export const ACTOR_CREDENTIAL_REVOKE_RESPONSE_MAX_BYTES = PRINCIPAL_ACTION_RESPONSE_MAX_BYTES;
export const ACTOR_CREDENTIAL_REVOKE_TIMEOUT_MS = PRINCIPAL_ACTION_TIMEOUT_MS;

/** Explicit private client; construction does not enable a route or instance. */
export const createActorCredentialRevokeClient = (options: PrincipalActionClientOptions): ActorCredentialRevokeClient => ({
  revoke: createPrivatePrincipalAction<V2ActorRevokeInput, V2ActorRevokedData>(options, {
    path: (id) => `/api/v2/authority/actors/${id}/revoke`,
    input: v2ActorRevokeInputSchema, response: v2ActorRevokedResponseSchema,
    matches: (data, id, input) => data.actorId === id && data.revision === input.expectedRevision + 1,
    Error: ActorCredentialRevokeClientError,
  }),
});
