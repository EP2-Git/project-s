import { readBoundedText } from '@project-s/contracts';
import {
  PROJECT_S_V2_CONTRACT_MEDIA_TYPE,
  v2ActorRevokeInputSchema,
  v2ActorRevokedResponseSchema,
  v2ProblemEnvelopeSchema,
  v2UuidSchema,
  type V2ActorRevokeInput,
  type V2ActorRevokedData,
} from '@project-s/contracts/v2';

export interface ActorCredentialRevokeClient {
  revoke(actorId: string, input: V2ActorRevokeInput, signal?: AbortSignal): Promise<V2ActorRevokedData>;
}

type ErrorKind = 'authentication' | 'unavailable' | 'busy' | 'uncertain';
const messages: Record<ErrorKind, string> = {
  authentication: 'Sign in to manage this agent.',
  unavailable: 'This agent credential is not available.',
  busy: 'The service is busy. Retry the same request shortly.',
  uncertain: 'We have not received a verified result yet.',
};

/** Fixed local copy only; upstream diagnostics never become display text. */
export class ActorCredentialRevokeClientError extends Error {
  readonly kind: ErrorKind;
  readonly retryAfterSeconds?: number;

  constructor(kind: ErrorKind, retryAfterSeconds?: number) {
    super(messages[kind]);
    this.name = 'ActorCredentialRevokeClientError';
    this.kind = kind;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

// Budget the current fixed revoke serializers: two request IDs (128 each),
// actor UUID (36), canonical instant (32), safe integer (16), and state (7).
// Six bytes per code unit cover escaping; 2 KiB covers JSON structure and the
// endpoint's fixed ASCII problem metadata/retry. This is not a general v2
// problem budget; reassess it if this endpoint's producers change.
export const ACTOR_CREDENTIAL_REVOKE_RESPONSE_MAX_BYTES = 2_048 + 6 * (2 * 128 + 36 + 32 + 16 + 7);
export const ACTOR_CREDENTIAL_REVOKE_TIMEOUT_MS = 30_000;

interface ClientOptions {
  /** Trusted configured origin, never an origin supplied by an actor/link. */
  baseUrl: string;
  /** Current account bearer only; not an agent credential or public key. */
  accessToken: string;
  fetch?: typeof fetch;
}

/** Explicit private client; construction does not enable a route or instance. */
export const createActorCredentialRevokeClient = (options: ClientOptions): ActorCredentialRevokeClient => {
  let origin: string;
  try {
    const url = new URL(options.baseUrl);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
        ![url.origin, `${url.origin}/`].includes(options.baseUrl)) throw new Error();
    origin = url.origin;
  } catch {
    throw new ActorCredentialRevokeClientError('unavailable');
  }
  const token = options.accessToken;
  if (!token || /\s/.test(token) || token.startsWith('psa2.')) {
    throw new ActorCredentialRevokeClientError('authentication');
  }
  const send = options.fetch ?? globalThis.fetch;

  return { revoke: async (actorId, input, signal) => {
    const actor = v2UuidSchema.safeParse(actorId);
    const parsedInput = v2ActorRevokeInputSchema.safeParse(input);
    if (!actor.success || !parsedInput.success) throw new ActorCredentialRevokeClientError('unavailable');
    const url = `${origin}/api/v2/authority/actors/${actor.data}/revoke`;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    const timeout = setTimeout(cancel, ACTOR_CREDENTIAL_REVOKE_TIMEOUT_MS);
    try {
      if (controller.signal.aborted) throw new ActorCredentialRevokeClientError('uncertain');
      const response = await send(url, {
        method: 'POST', signal: controller.signal,
        credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { authorization: `Bearer ${token}`,
          accept: `${PROJECT_S_V2_CONTRACT_MEDIA_TYPE}, application/problem+json`,
          'content-type': PROJECT_S_V2_CONTRACT_MEDIA_TYPE },
        body: JSON.stringify(parsedInput.data),
      });
      if (response.redirected || response.type === 'opaqueredirect' || (response.url && response.url !== url)) {
        // Best effort cancellation must not let a broken cancel hook stall recovery.
        try { void response.body?.cancel().catch(() => undefined); } catch { /* Preserve uncertainty. */ }
        throw new ActorCredentialRevokeClientError('uncertain');
      }
      const text = await readBoundedText(response.body, ACTOR_CREDENTIAL_REVOKE_RESPONSE_MAX_BYTES, {
        declaredLength: response.headers.get('content-length'), signal: controller.signal,
      });
      const payload: unknown = JSON.parse(text);
      const mediaType = (response.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
      if (!response.ok) {
        const problem = v2ProblemEnvelopeSchema.safeParse(payload);
        if (mediaType !== 'application/problem+json' || !problem.success ||
            problem.data.error.status !== response.status) throw new ActorCredentialRevokeClientError('uncertain');
        const { code } = problem.data.error;
        if (code === 'AUTHENTICATION_REQUIRED' && response.status === 401) {
          throw new ActorCredentialRevokeClientError('authentication');
        }
        if (code === 'AUTHORITY_BUSY' && response.status === 503) throw new ActorCredentialRevokeClientError('busy', 1);
        if ((code === 'FORBIDDEN' && response.status === 403) || (code === 'NOT_FOUND' && response.status === 404) ||
            (code === 'VERSION_CONFLICT' && response.status === 409) ||
            (code === 'VALIDATION_ERROR' && [400, 413].includes(response.status))) {
          throw new ActorCredentialRevokeClientError('unavailable');
        }
        throw new ActorCredentialRevokeClientError('uncertain');
      }
      const result = v2ActorRevokedResponseSchema.safeParse(payload);
      if (response.status !== 200 || mediaType !== PROJECT_S_V2_CONTRACT_MEDIA_TYPE || !result.success ||
          result.data.data.actorId !== actor.data || result.data.data.revision !== parsedInput.data.expectedRevision + 1) {
        throw new ActorCredentialRevokeClientError('uncertain');
      }
      return result.data.data;
    } catch (error) {
      if (error instanceof ActorCredentialRevokeClientError) throw error;
      throw new ActorCredentialRevokeClientError('uncertain');
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
    }
  } };
};
