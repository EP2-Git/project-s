import { describe, expect, it, vi } from 'vitest';
import type { V2ActorRevokeInput } from '@project-s/contracts/v2';
import {
  ACTOR_CREDENTIAL_REVOKE_RESPONSE_MAX_BYTES,
  ACTOR_CREDENTIAL_REVOKE_TIMEOUT_MS,
  ActorCredentialRevokeClientError,
  createActorCredentialRevokeClient,
} from '@/services/actorCredentialRevokeClient';

const origin = 'https://authority.example.invalid';
const actorId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const otherId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const accessToken = 'synthetic-account-bearer';
const requestId = 'synthetic-response-id';
const input = { expectedRevision: 1 };
const revoked = { actorId, revision: 2, state: 'revoked', revokedAt: '2030-04-01T13:00:00.000000Z' };
const endpoint = `${origin}/api/v2/authority/actors/${actorId}/revoke`;
const envelope = (data: unknown) => ({ contractVersion: 2, requestId, data });
const success = (data: unknown = revoked, options: ResponseInit = {}) => new Response(JSON.stringify(envelope(data)), {
  status: 200, headers: { 'content-type': 'application/vnd.project-s.v2+json' }, ...options,
});
const refusal = (code: string, status: number, overrides: Record<string, unknown> = {}) => new Response(JSON.stringify({
  contractVersion: 2, requestId,
  error: { code, status, requestId, title: 'Private upstream title',
    detail: 'Private upstream guest@example.invalid synthetic-account-bearer',
    type: 'https://project-s.local/problems/refusal',
    ...(code === 'AUTHORITY_BUSY' ? { retry: { action: 'retry_after', afterSeconds: 1 } } : {}), ...overrides },
}), { status, headers: { 'content-type': 'application/problem+json' } });
const fixture = (response: Response | (() => Response | Promise<Response>)) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => typeof response === 'function' ? response() : response);
  return { fetch, client: createActorCredentialRevokeClient({ baseUrl: origin, accessToken, fetch }) };
};
const rejectedKind = async (promise: Promise<unknown>, kind: string) => {
  const error: unknown = await promise.catch((value: unknown) => value);
  expect(error).toBeInstanceOf(ActorCredentialRevokeClientError);
  expect(error).toMatchObject({ kind });
  expect(String(error)).not.toMatch(/guest@example|synthetic-account-bearer|upstream/);
  return error as ActorCredentialRevokeClientError;
};
const streamed = (chunks: Uint8Array[]) => {
  const state = { pulls: 0, cancelled: false };
  const body = new ReadableStream({
    pull(controller) {
      if (state.pulls === chunks.length) { controller.close(); return; }
      controller.enqueue(chunks[state.pulls++]);
    },
    cancel() { state.cancelled = true; },
  }, { highWaterMark: 0 });
  return { body, state };
};

describe('explicit owner credential revoke client', () => {
  it('sends only the captured CAS to the same origin with private account fetch policies', async () => {
    const send = vi.fn<typeof fetch>().mockImplementation(async () => success());
    const client = createActorCredentialRevokeClient({ baseUrl: `${origin}/`, accessToken, fetch: send });
    const value = { expectedRevision: 1 };
    const result = client.revoke(actorId.toUpperCase(), value);
    value.expectedRevision = 99;
    expect(await result).toEqual(revoked);
    expect(send).toHaveBeenCalledOnce();
    const [url, init] = send.mock.calls[0];
    expect(url).toBe(endpoint);
    expect(init).toMatchObject({ method: 'POST', credentials: 'omit', cache: 'no-store',
      redirect: 'error', referrerPolicy: 'no-referrer',
      headers: { authorization: `Bearer ${accessToken}`, 'content-type': 'application/vnd.project-s.v2+json' } });
    expect(init?.body).toBe(JSON.stringify(input));
    expect(init?.signal?.aborted).toBe(false);
    expect(init?.headers).not.toHaveProperty('apikey');
    expect(JSON.stringify(init?.headers)).not.toMatch(/principal|confirmed|context/);
  });

  it('permits an explicit identical retry without preflight or automatic resubmission', async () => {
    const { client, fetch } = fixture(() => success());
    expect(await client.revoke(actorId, input)).toEqual(revoked);
    expect(await client.revoke(actorId, input)).toEqual(revoked);
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
      [endpoint, 'POST', JSON.stringify(input)], [endpoint, 'POST', JSON.stringify(input)],
    ]);
  });

  it('rejects unsafe origins, agent credentials and invalid account tokens before network use', () => {
    for (const baseUrl of ['http://remote.invalid', `${origin}/api/v2`, `${origin}?`, `${origin}#fragment`,
      'https://user:password@example.invalid', `${origin}/../`]) {
      expect(() => createActorCredentialRevokeClient({ baseUrl, accessToken })).toThrow(ActorCredentialRevokeClientError);
    }
    for (const value of ['', 'token with whitespace', 'psa2.synthetic-private-credential']) {
      expect(() => createActorCredentialRevokeClient({ baseUrl: origin, accessToken: value }))
        .toThrow(ActorCredentialRevokeClientError);
    }
  });

  it('allows explicitly configured loopback HTTP origins without environment fallbacks', async () => {
    for (const baseUrl of ['http://127.0.0.1:4173', 'http://localhost:4173', 'http://[::1]:4173']) {
      const send = vi.fn<typeof fetch>().mockResolvedValue(success());
      const client = createActorCredentialRevokeClient({ baseUrl, accessToken, fetch: send });
      await client.revoke(actorId, input);
      expect(send.mock.calls[0][0]).toBe(`${baseUrl}/api/v2/authority/actors/${actorId}/revoke`);
    }
  });

  it('rejects malformed targets, revisions and additional authority fields before fetch', async () => {
    const { client, fetch } = fixture(success());
    for (const id of ['invalid', `${actorId}?principalId=${otherId}`, `${actorId}/revoke`]) {
      await rejectedKind(client.revoke(id, input), 'unavailable');
    }
    for (const value of [{ expectedRevision: 0 }, { expectedRevision: 1.5 }, { expectedRevision: '1' },
      { expectedRevision: Number.MAX_SAFE_INTEGER + 1 }, { ...input, principalId: otherId },
      { ...input, actorId }, { ...input, confirmed: true }]) {
      await rejectedKind(client.revoke(actorId, value as V2ActorRevokeInput), 'unavailable');
    }
    expect(fetch).not.toHaveBeenCalled();
  });

  it('requires strict success media, envelope, target and next revision before acknowledging', async () => {
    for (const response of [success({ ...revoked, actorId: otherId }), success({ ...revoked, revision: 3 }),
      success({ ...revoked, state: 'active' }), success({ ...revoked, privateCredential: 'secret' }),
      success({ ...revoked, revokedAt: 'invalid' }), success(revoked, { status: 201 }),
      success(revoked, { headers: { 'content-type': 'application/json' } }),
      new Response(JSON.stringify({ ...envelope(revoked), contractVersion: 1 }),
        { headers: { 'content-type': 'application/vnd.project-s.v2+json' } })]) {
      const { client, fetch } = fixture(response);
      await rejectedKind(client.revoke(actorId, input), 'uncertain');
      expect(fetch).toHaveBeenCalledOnce();
    }
  });

  it.each([
    ['AUTHENTICATION_REQUIRED', 401, 'authentication'], ['FORBIDDEN', 403, 'unavailable'],
    ['NOT_FOUND', 404, 'unavailable'], ['VERSION_CONFLICT', 409, 'unavailable'],
    ['VALIDATION_ERROR', 400, 'unavailable'], ['VALIDATION_ERROR', 413, 'unavailable'],
    ['AUTHORITY_BUSY', 503, 'busy'],
  ])('maps canonical %s/%s only to fixed local recovery', async (code, status, kind) => {
    const { client, fetch } = fixture(refusal(String(code), Number(status)));
    const error = await rejectedKind(client.revoke(actorId, input), String(kind));
    expect(error.retryAfterSeconds).toBe(kind === 'busy' ? 1 : undefined);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('keeps malformed and unexpected refusals uncertain rather than claiming revocation failed', async () => {
    for (const response of [refusal('INTERNAL_ERROR', 500), refusal('VERSION_CONFLICT', 500),
      refusal('VALIDATION_ERROR', 500), refusal('AUTHENTICATION_REQUIRED', 500),
      refusal('FORBIDDEN', 403, { status: 409 }), refusal('VERSION_CONFLICT', 409, { requestId: 'different-request-id' }),
      refusal('AUTHORITY_BUSY', 503, { retry: { action: 'retry_after', afterSeconds: 2 } }),
      new Response('Private upstream guest@example.invalid', { status: 500 }),
      new Response(await refusal('FORBIDDEN', 403).text(), { status: 403, headers: { 'content-type': 'application/json' } })]) {
      const { client, fetch } = fixture(response);
      await rejectedKind(client.revoke(actorId, input), 'uncertain');
      expect(fetch).toHaveBeenCalledOnce();
    }
    const { client, fetch } = fixture(async () => { throw new Error('Private upstream guest@example.invalid'); });
    await rejectedKind(client.revoke(actorId, input), 'uncertain');
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('cancels redirected or unexpected response URLs before reading their bodies', async () => {
    for (const property of [{ redirected: true }, { type: 'opaqueredirect' },
      { url: 'https://foreign.example.invalid/path' }, { url: `${origin}/other` }]) {
      const { body, state } = streamed([new Uint8Array(1)]);
      const response = new Response(body);
      for (const [name, value] of Object.entries(property)) Object.defineProperty(response, name, { value });
      await rejectedKind(fixture(response).client.revoke(actorId, input), 'uncertain');
      expect(state.pulls).toBe(0);
      expect(state.cancelled).toBe(true);
      expect(body.locked).toBe(false);
    }
  });

  it('accepts valid success JSON at the response byte boundary and a chunked response', async () => {
    const text = JSON.stringify({ ...envelope(revoked), requestId: 'r'.repeat(128) });
    const boundary = text + ' '.repeat(ACTOR_CREDENTIAL_REVOKE_RESPONSE_MAX_BYTES - new TextEncoder().encode(text).length);
    expect(await fixture(new Response(boundary, { headers: { 'content-type': 'application/vnd.project-s.v2+json' } }))
      .client.revoke(actorId, input)).toEqual(revoked);
    const encoded = new TextEncoder().encode(text);
    const { body } = streamed([encoded.slice(0, 10), encoded.slice(10)]);
    expect(await fixture(new Response(body, { headers: {
      'content-type': 'application/vnd.project-s.v2+json', 'content-length': '1',
    } })).client.revoke(actorId, input)).toEqual(revoked);
    expect(body.locked).toBe(false);
  });

  it('cancels an excessive declared response length before reading', async () => {
    const { body, state } = streamed([new Uint8Array(1)]);
    const response = new Response(body, { headers: {
      'content-length': String(ACTOR_CREDENTIAL_REVOKE_RESPONSE_MAX_BYTES + 1),
    } });
    await rejectedKind(fixture(response).client.revoke(actorId, input), 'uncertain');
    expect(state.pulls).toBe(0);
    expect(state.cancelled).toBe(true);
    expect(body.locked).toBe(false);
  });

  it('bounds both success and refusal streams despite missing or misleading content length', async () => {
    const lengths: HeadersInit[] = [{}, { 'content-length': '1' }, { 'content-length': 'invalid' }];
    for (const status of [200, 403]) {
      for (const headers of lengths) {
        const { body, state } = streamed(Array.from({ length: 20 }, () => new Uint8Array(1_024).fill(32)));
        const response = new Response(body, { status, headers });
        await rejectedKind(fixture(response).client.revoke(actorId, input), 'uncertain');
        expect(state.pulls).toBe(Math.floor(ACTOR_CREDENTIAL_REVOKE_RESPONSE_MAX_BYTES / 1_024) + 1);
        expect(state.cancelled).toBe(true);
        expect(body.locked).toBe(false);
      }
    }
  });

  it('forwards caller cancellation, releases stalled bodies and removes its listener', async () => {
    const controller = new AbortController();
    const remove = vi.spyOn(controller.signal, 'removeEventListener');
    let cancelled = false;
    const body = new ReadableStream({ cancel() { cancelled = true; } }, { highWaterMark: 0 });
    const { client } = fixture(new Response(body));
    const result = client.revoke(actorId, input, controller.signal);
    controller.abort(new Error('Private upstream guest@example.invalid'));
    await rejectedKind(result, 'uncertain');
    expect(cancelled).toBe(true);
    expect(body.locked).toBe(false);
    expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
  });

  it('does not send a request that its caller already aborted', async () => {
    const controller = new AbortController();
    controller.abort();
    const { client, fetch } = fixture(success());
    await rejectedKind(client.revoke(actorId, input, controller.signal), 'uncertain');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('times out a native-like fetch without retrying and clears its deadline', async () => {
    vi.useFakeTimers();
    try {
      const send = vi.fn<typeof fetch>().mockImplementation((_url, init) => new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      }));
      const client = createActorCredentialRevokeClient({ baseUrl: origin, accessToken, fetch: send });
      const result = rejectedKind(client.revoke(actorId, input), 'uncertain');
      await vi.advanceTimersByTimeAsync(ACTOR_CREDENTIAL_REVOKE_TIMEOUT_MS);
      await result;
      expect(send).toHaveBeenCalledOnce();
      expect(send.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });

  it('keeps the deadline active through stalled response reading', async () => {
    vi.useFakeTimers();
    try {
      let cancelled = false;
      const body = new ReadableStream({ cancel() { cancelled = true; } }, { highWaterMark: 0 });
      const result = rejectedKind(fixture(new Response(body)).client.revoke(actorId, input), 'uncertain');
      await vi.advanceTimersByTimeAsync(ACTOR_CREDENTIAL_REVOKE_TIMEOUT_MS);
      await result;
      expect(cancelled).toBe(true);
      expect(body.locked).toBe(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
  });
});
