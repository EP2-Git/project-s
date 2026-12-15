import { readBoundedText } from '@project-s/contracts';
import { PROJECT_S_V2_CONTRACT_MEDIA_TYPE, v2ProblemEnvelopeSchema, v2UuidSchema } from '@project-s/contracts/v2';

export type PrincipalActionErrorKind = 'authentication' | 'unavailable' | 'busy' | 'uncertain';

/** Operation subclasses supply fixed local copy, never upstream diagnostics. */
export class PrincipalActionClientError extends Error {
  readonly kind: PrincipalActionErrorKind;
  readonly retryAfterSeconds?: number;

  constructor(name: string, message: string, kind: PrincipalActionErrorKind, retryAfterSeconds?: number) {
    super(message);
    this.name = name;
    this.kind = kind;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface PrincipalActionClientOptions {
  /** Trusted configured origin, never an origin supplied by an actor/link. */
  baseUrl: string;
  /** Current account bearer only; not an agent credential or public key. */
  accessToken: string;
  fetch?: typeof fetch;
}

// Current fixed credential-revoke/profile-delete serializers: two request IDs
// (128 each), object UUID (36), canonical instant (32), revision (16) and state
// (7). Six bytes per code unit cover escaping; 2 KiB covers JSON structure and
// their fixed ASCII problem metadata/retry. Reassess if either producer changes;
// this is not a general v2 problem budget or the unrelated v1 response limit.
export const PRINCIPAL_ACTION_RESPONSE_MAX_BYTES = 2_048 + 6 * (2 * 128 + 36 + 32 + 16 + 7);
export const PRINCIPAL_ACTION_TIMEOUT_MS = 30_000;

interface Parser<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

interface Action<TInput, TData> {
  path(targetId: string): string;
  input: Parser<TInput>;
  response: Parser<{ data: TData }>;
  matches(data: TData, targetId: string, input: TInput): boolean;
  Error: new (kind: PrincipalActionErrorKind, retryAfterSeconds?: number) => PrincipalActionClientError;
}

/** Internal POST transport; trusted operation modules supply schemas and paths. */
export const createPrivatePrincipalAction = <TInput, TData>(
  options: PrincipalActionClientOptions,
  action: Action<TInput, TData>,
): ((targetId: string, input: TInput, signal?: AbortSignal) => Promise<TData>) => {
  const Failure = action.Error;
  let origin: string;
  try {
    const url = new URL(options.baseUrl);
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
        ![url.origin, `${url.origin}/`].includes(options.baseUrl)) throw new Error();
    origin = url.origin;
  } catch {
    throw new Failure('unavailable');
  }
  const token = options.accessToken;
  if (!token || /\s/.test(token) || token.startsWith('psa2.')) throw new Failure('authentication');
  const send = options.fetch ?? globalThis.fetch;

  return async (targetId, input, signal) => {
    const target = v2UuidSchema.safeParse(targetId);
    const parsedInput = action.input.safeParse(input);
    if (!target.success || !parsedInput.success) throw new Failure('unavailable');
    const url = `${origin}${action.path(target.data)}`;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) cancel();
    const timeout = setTimeout(cancel, PRINCIPAL_ACTION_TIMEOUT_MS);
    try {
      if (controller.signal.aborted) throw new Failure('uncertain');
      const response = await send(url, {
        method: 'POST', signal: controller.signal,
        credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { authorization: `Bearer ${token}`,
          accept: `${PROJECT_S_V2_CONTRACT_MEDIA_TYPE}, application/problem+json`,
          'content-type': PROJECT_S_V2_CONTRACT_MEDIA_TYPE },
        body: JSON.stringify(parsedInput.data),
      });
      if (response.redirected || response.type === 'opaqueredirect' || (response.url && response.url !== url)) {
        // A broken cancel hook must not stall recovery.
        try { void response.body?.cancel().catch(() => undefined); } catch { /* Preserve uncertainty. */ }
        throw new Failure('uncertain');
      }
      const text = await readBoundedText(response.body, PRINCIPAL_ACTION_RESPONSE_MAX_BYTES, {
        declaredLength: response.headers.get('content-length'), signal: controller.signal,
      });
      const payload: unknown = JSON.parse(text);
      const mediaType = (response.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
      if (!response.ok) {
        const problem = v2ProblemEnvelopeSchema.safeParse(payload);
        if (mediaType !== 'application/problem+json' || !problem.success ||
            problem.data.error.status !== response.status) throw new Failure('uncertain');
        const { code } = problem.data.error;
        if (code === 'AUTHENTICATION_REQUIRED' && response.status === 401) throw new Failure('authentication');
        if (code === 'AUTHORITY_BUSY' && response.status === 503) throw new Failure('busy', 1);
        if ((code === 'FORBIDDEN' && response.status === 403) || (code === 'NOT_FOUND' && response.status === 404) ||
            (code === 'VERSION_CONFLICT' && response.status === 409) ||
            (code === 'VALIDATION_ERROR' && [400, 413].includes(response.status))) throw new Failure('unavailable');
        throw new Failure('uncertain');
      }
      const result = action.response.safeParse(payload);
      if (response.status !== 200 || mediaType !== PROJECT_S_V2_CONTRACT_MEDIA_TYPE || !result.success ||
          !action.matches(result.data.data, target.data, parsedInput.data)) throw new Failure('uncertain');
      return result.data.data;
    } catch (error) {
      if (error instanceof Failure) throw error;
      throw new Failure('uncertain');
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
    }
  };
};
