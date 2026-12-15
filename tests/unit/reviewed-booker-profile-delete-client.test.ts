import { describe, expect, it, vi } from 'vitest';
import type { V2BookerProfileDeleteInput } from '@project-s/contracts/v2';
import {
  createReviewedBookerProfileDeleteClient, ReviewedBookerProfileDeleteClientError,
} from '@/services/reviewedBookerProfileDeleteClient';
import { PRINCIPAL_ACTION_RESPONSE_MAX_BYTES } from '@/services/privatePrincipalActionClient';

const origin = 'https://authority.example.invalid';
const profileId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const otherId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const accessToken = 'synthetic-account-bearer';
const requestId = 'synthetic-response-id';
const input = { expectedRevision: 9 };
const deleted = { profileId, state: 'deleted', deletedAt: '2030-04-01T13:00:00.000000Z' };
const endpoint = `${origin}/api/v2/authority/booker-profiles/${profileId}/delete`;
const success = (data: unknown = deleted, options: ResponseInit = {}) => new Response(JSON.stringify({
  contractVersion: 2, requestId, data,
}), { status: 200, headers: { 'content-type': 'application/vnd.project-s.v2+json' }, ...options });
const fixture = (reply: Response | (() => Response)) => {
  const fetch = vi.fn<typeof globalThis.fetch>().mockImplementation(async () => typeof reply === 'function' ? reply() : reply);
  return { fetch, client: createReviewedBookerProfileDeleteClient({ baseUrl: origin, accessToken, fetch }) };
};
const rejected = async (promise: Promise<unknown>, kind: string) => {
  const error: unknown = await promise.catch((value: unknown) => value);
  expect(error).toBeInstanceOf(ReviewedBookerProfileDeleteClientError);
  expect(error).toMatchObject({ name: 'ReviewedBookerProfileDeleteClientError', kind });
  expect(String(error)).not.toMatch(/guest@example|synthetic-account-bearer|upstream/);
  return error as ReviewedBookerProfileDeleteClientError;
};

describe('private reviewed profile delete client', () => {
  it('captures the strict input and matches the profile acknowledgement without inventing an output revision', async () => {
    const { client, fetch } = fixture(() => success());
    const mutable = { ...input };
    const first = client.remove(profileId.toUpperCase(), mutable);
    mutable.expectedRevision = 99;
    expect(await first).toEqual(deleted);
    expect(await client.remove(profileId, input)).toEqual(deleted);
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
      [endpoint, 'POST', JSON.stringify(input)], [endpoint, 'POST', JSON.stringify(input)],
    ]);
    expect(fetch.mock.calls[0][1]).toMatchObject({ credentials: 'omit', cache: 'no-store', redirect: 'error',
      referrerPolicy: 'no-referrer', headers: { authorization: `Bearer ${accessToken}`,
        'content-type': 'application/vnd.project-s.v2+json' } });
  });

  it('refuses a different profile, unexpected state, private fields and invalid response media/status', async () => {
    for (const response of [success({ ...deleted, profileId: otherId }), success({ ...deleted, state: 'active' }),
      success({ ...deleted, revision: 10 }), success({ ...deleted, name: 'Private guest' }),
      success({ ...deleted, deletedAt: 'invalid' }), success(deleted, { status: 201 }),
      success(deleted, { headers: { 'content-type': 'application/json' } })]) {
      const { client, fetch } = fixture(response);
      await rejected(client.remove(profileId, input), 'uncertain');
      expect(fetch).toHaveBeenCalledOnce();
    }
  });

  it('uses profile-specific errors for unsafe construction, invalid references and extra input fields', async () => {
    expect(() => createReviewedBookerProfileDeleteClient({ baseUrl: `${origin}/foreign`, accessToken }))
      .toThrow(ReviewedBookerProfileDeleteClientError);
    expect(() => createReviewedBookerProfileDeleteClient({ baseUrl: origin, accessToken: 'psa2.synthetic-actor' }))
      .toThrow(ReviewedBookerProfileDeleteClientError);
    const { client, fetch } = fixture(success());
    await rejected(client.remove(`${profileId}?owner=other`, input), 'unavailable');
    await rejected(client.remove(profileId, { ...input, profileId: otherId } as V2BookerProfileDeleteInput), 'unavailable');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('inherits fixed recovery kinds and same-request busy advice without retrying or reflecting diagnostics', async () => {
    for (const [code, status, kind] of [['AUTHENTICATION_REQUIRED', 401, 'authentication'],
      ['VERSION_CONFLICT', 409, 'unavailable'], ['AUTHORITY_BUSY', 503, 'busy'], ['VERSION_CONFLICT', 500, 'uncertain']] as const) {
      const response = new Response(JSON.stringify({ contractVersion: 2, requestId,
        error: { code, status, requestId, title: 'Private upstream title', detail: 'Private upstream guest@example.invalid',
          type: 'https://project-s.local/problems/refusal',
          ...(code === 'AUTHORITY_BUSY' ? { retry: { action: 'retry_after', afterSeconds: 1 } } : {}) },
      }), { status, headers: { 'content-type': 'application/problem+json' } });
      const { client, fetch } = fixture(response);
      const error = await rejected(client.remove(profileId, input), kind);
      expect(error.retryAfterSeconds).toBe(kind === 'busy' ? 1 : undefined);
      expect(fetch).toHaveBeenCalledOnce();
    }
  });

  it('inherits response-stream limits and cancellation for success and refusal bodies', async () => {
    for (const status of [200, 403]) {
      let cancelled = false;
      const body = new ReadableStream<Uint8Array>({
        pull(controller) { controller.enqueue(new Uint8Array(PRINCIPAL_ACTION_RESPONSE_MAX_BYTES + 1)); },
        cancel() { cancelled = true; },
      }, { highWaterMark: 0 });
      const { client, fetch } = fixture(new Response(body, { status, headers: { 'content-length': '1' } }));
      await rejected(client.remove(profileId, input), 'uncertain');
      expect(cancelled).toBe(true);
      expect(body.locked).toBe(false);
      expect(fetch).toHaveBeenCalledOnce();
    }
  });
});
