import { describe, expect, it, vi } from 'vitest';

import {
  PROJECT_S_PROBLEM_MEDIA_TYPE, PROJECT_S_PUBLIC_RESPONSE_MAX_BYTES,
} from '@project-s/contracts';
import {
  PROJECT_S_V2_CONTRACT_MEDIA_TYPE,
  type V2CreateBookingResponse, type V2DelegatedStepUpResponse, type V2PrepareBookingResponse,
  type V2ProblemEnvelope,
} from '@project-s/contracts/v2';
import { createProjectSActorClient, ProjectSActorApiError } from '../src/actor.js';
import { ProjectSProtocolError, ProjectSTransportError } from '../src/client.js';

const origin = 'https://authority.example.invalid';
const credentialId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const credential = 'psa2.' + credentialId + '.' + 'A'.repeat(43);
const requestId = 'req_actor_sdk_test';
const diagnostic = 'private upstream diagnostic ' + credential;
const mandateId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const meetingTypeId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const preparationId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const reviewId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const receiptId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const idempotencyKey = '11111111-1111-4111-8111-111111111111';
const otherId = '22222222-2222-4222-8222-222222222222';
const startAt = '2030-02-04T13:00:00.123456Z';
const expiresAt = '2030-02-04T12:05:00.000001Z';
const envelope = { contractVersion: 2, requestId } as const;
const input = { mandateId, username: 'demo-host', meetingTypeId, startAt };
const commit = { preparationId, idempotencyKey };
const meeting = {
  username: input.username, meetingTypeId, meetingTypeTitle: 'Introduction', startAt,
  endAt: '2030-02-04T13:30:00.123456Z', hostTimeZone: 'America/Halifax', guestTimeZone: 'Asia/Tokyo',
};
const prepared: V2PrepareBookingResponse = {
  ...envelope,
  data: {
    preparationId, expiresAt, notHeld: true, summaryDigest: 'a'.repeat(64),
    summary: { ...meeting, hostDisplayName: 'Demo Host' },
  },
};
const pending: V2DelegatedStepUpResponse = { ...envelope, data: { reviewId, expiresAt, state: 'pending' } };
const approved: V2DelegatedStepUpResponse = {
  ...envelope, data: { reviewId, expiresAt, state: 'approved', preparationId },
};
const receipt: V2CreateBookingResponse = {
  ...envelope,
  data: {
    receiptId, receiptExpiresAt: '2030-02-05T12:00:00.000001Z',
    booking: { ...meeting, confirmationCode: 'SYNTHETIC_CONFIRMATION', status: 'confirmed' },
  },
};
const stepUp: V2ProblemEnvelope = {
  ...envelope,
  error: {
    requestId, status: 428, code: 'STEP_UP_REQUIRED',
    type: 'https://project-s.local/problems/step-up-required',
    title: 'Booking approval required', detail: 'This booking needs your approval.',
    stepUp: { reviewId, reviewUrl: origin + '/authority/review#review=' + reviewId, expiresAt },
  },
};
const busy: V2ProblemEnvelope = {
  ...envelope,
  error: {
    requestId, status: 503, code: 'AUTHORITY_BUSY',
    type: 'https://project-s.local/problems/authority-busy',
    title: 'Project S delegated booking request failed', detail: 'The authority service is busy. Retry the same request.',
    retry: { action: 'retry_after', afterSeconds: 1 },
  },
};

const response = (payload: unknown, status = 200,
  mediaType: string = status >= 400 ? PROJECT_S_PROBLEM_MEDIA_TYPE : PROJECT_S_V2_CONTRACT_MEDIA_TYPE): Response =>
  new Response(JSON.stringify(payload), { status, headers: { 'content-type': mediaType } });

const clientFor = (fetch: typeof globalThis.fetch) => createProjectSActorClient({ origin, credential, fetch });
const fetchResult = (result: Response) => vi.fn<typeof fetch>().mockResolvedValueOnce(result);
const redacted = (error: unknown) => {
  expect(error).toBeInstanceOf(Error);
  const asError = error as Error;
  const description = [asError.message, asError.stack, JSON.stringify(asError)].join(' ');
  expect(description).not.toContain(credential);
  expect(description).not.toContain(diagnostic);
};

describe('typed actor booking client', () => {
  it('uses exact v2 paths, fresh request headers and normalized input for each operation', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(prepared))
      .mockResolvedValueOnce(response(pending))
      .mockResolvedValueOnce(response(approved))
      .mockResolvedValueOnce(response(receipt, 201))
      .mockResolvedValueOnce(response(receipt));
    const client = clientFor(fetchMock);
    const { signal } = new AbortController();

    await expect(client.prepareBooking({ ...input, startAt: '2030-02-04T09:00:00.123456-04:00' }, { signal }))
      .resolves.toEqual(prepared);
    await expect(client.getStepUp(reviewId.toUpperCase(), { signal })).resolves.toEqual(pending);
    await expect(client.getStepUp(reviewId, { signal })).resolves.toEqual(approved);
    await expect(client.createBooking(commit, { signal })).resolves.toEqual(receipt);
    await expect(client.getReceipt(receiptId.toUpperCase(), { signal })).resolves.toEqual(receipt);

    const paths = [
      ['POST', '/api/v2/delegated/bookings/prepare', input],
      ['GET', '/api/v2/delegated/step-ups/' + reviewId, undefined],
      ['GET', '/api/v2/delegated/step-ups/' + reviewId, undefined],
      ['POST', '/api/v2/delegated/bookings', commit],
      ['GET', '/api/v2/delegated/receipts/' + receiptId, undefined],
    ] as const;
    expect(fetchMock).toHaveBeenCalledTimes(paths.length);
    for (const [index, [method, path, body]] of paths.entries()) {
      const [url, init] = fetchMock.mock.calls[index];
      expect(String(url)).toBe(origin + path);
      expect(init).toMatchObject({ method, signal, credentials: 'omit', redirect: 'error',
        cache: 'no-store', referrerPolicy: 'no-referrer' });
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toBe('Bearer ' + credential);
      expect(headers.get('accept')?.split(',').map((media) => media.trim())).toEqual(
        expect.arrayContaining([PROJECT_S_V2_CONTRACT_MEDIA_TYPE, PROJECT_S_PROBLEM_MEDIA_TYPE]),
      );
      expect(headers.has('cookie')).toBe(false);
      expect(headers.get('content-type')).toBe(body ? PROJECT_S_V2_CONTRACT_MEDIA_TYPE : null);
      if (body) expect(JSON.parse(String(init?.body))).toEqual(body);
      else expect(init?.body).toBeUndefined();
    }
  });

  it('requires a secure and unambiguous origin and a canonical actor credential before fetch', () => {
    const fetchMock = vi.fn<typeof fetch>();
    const configure = (selectedOrigin: string, selectedCredential = credential) =>
      createProjectSActorClient({ origin: selectedOrigin, credential: selectedCredential, fetch: fetchMock });
    expect(() => configure('http://127.0.0.1:54321')).not.toThrow();
    for (const value of ['not a URL', 'http://authority.example.invalid', origin + '/api',
      origin + '?context=demo', origin + '#demo', 'https://user:example@authority.example.invalid']) {
      expect(() => configure(value)).toThrow(TypeError);
    }
    for (const value of ['account-jwt', 'Bearer ' + credential, credential + '=', credential + '\n',
      credential.slice(0, -1) + 'B']) {
      expect(() => configure(origin, value)).toThrow(TypeError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses invalid or expanded inputs without a request', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const client = clientFor(fetchMock);
    const expanded = { ...input, actorId: otherId };
    await expect(client.prepareBooking(expanded)).rejects.toBeInstanceOf(Error);
    await expect(client.createBooking({ ...commit, idempotencyKey: 'unusable' })).rejects.toBeInstanceOf(Error);
    await expect(client.getStepUp('unusable')).rejects.toBeInstanceOf(Error);
    await expect(client.getReceipt('unusable')).rejects.toBeInstanceOf(Error);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('returns a same-origin 428 as a typed approval request without opening or following it', async () => {
    const fetchMock = fetchResult(response(stepUp, 428));
    const error = await clientFor(fetchMock).prepareBooking(input).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(ProjectSActorApiError);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(error).toMatchObject({ problem: stepUp.error, responseStatus: 428 });
  });

  it('refuses foreign, mismatched or inapplicable approval responses', async () => {
    const invalid = [
      { ...stepUp, error: { ...stepUp.error, stepUp: { ...stepUp.error.stepUp,
        reviewUrl: 'https://elsewhere.example.invalid/authority/review#review=' + reviewId } } },
      { ...stepUp, error: { ...stepUp.error, stepUp: { ...stepUp.error.stepUp,
        reviewUrl: origin + '/authority/review#review=' + otherId } } },
      { ...stepUp, error: { ...stepUp.error, requestId: 'req_other' } },
    ];
    for (const payload of invalid) {
      const fetchMock = fetchResult(response(payload, 428));
      await expect(clientFor(fetchMock).prepareBooking(input)).rejects.toBeInstanceOf(ProjectSProtocolError);
      expect(fetchMock).toHaveBeenCalledOnce();
    }

    const wrongStage = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(stepUp, 428))
      .mockResolvedValueOnce(response(stepUp, 428))
      .mockResolvedValueOnce(response(stepUp, 428));
    const client = clientFor(wrongStage);
    await expect(client.getStepUp(reviewId)).rejects.toBeInstanceOf(ProjectSProtocolError);
    await expect(client.createBooking(commit)).rejects.toBeInstanceOf(ProjectSProtocolError);
    await expect(client.getReceipt(receiptId)).rejects.toBeInstanceOf(ProjectSProtocolError);
    expect(wrongStage).toHaveBeenCalledTimes(3);
  });

  it('keeps a canonical busy error typed and retries only when the caller repeats the request', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response(busy, 503))
      .mockResolvedValueOnce(response(receipt, 201));
    const client = clientFor(fetchMock);
    const error = await client.createBooking(commit).catch((value: unknown) => value);
    expect(error).toBeInstanceOf(ProjectSActorApiError);
    expect(error).toMatchObject({ problem: busy.error, responseStatus: 503 });
    expect(fetchMock).toHaveBeenCalledOnce();
    await expect(client.createBooking(commit)).resolves.toEqual(receipt);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1]?.body).toBe(fetchMock.mock.calls[1][1]?.body);
  });

  it('rejects responses for other booking intents, reviews, or receipts', async () => {
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(response({
        ...prepared, data: { ...prepared.data, summary: { ...prepared.data.summary, startAt: '2030-02-04T13:00:00.123455Z' } },
      }))
      .mockResolvedValueOnce(response({ ...pending, data: { ...pending.data, reviewId: otherId } }))
      .mockResolvedValueOnce(response({ ...receipt, data: { ...receipt.data, receiptId: otherId } }));
    const client = clientFor(fetchMock);
    await expect(client.prepareBooking(input)).rejects.toBeInstanceOf(ProjectSProtocolError);
    await expect(client.getStepUp(reviewId)).rejects.toBeInstanceOf(ProjectSProtocolError);
    await expect(client.getReceipt(receiptId)).rejects.toBeInstanceOf(ProjectSProtocolError);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('rejects malformed, wrong-status and wrong-media responses without returning raw payloads', async () => {
    for (const invalid of [
      response({ ...prepared, contractVersion: 1 }),
      response({ ...prepared, privateDiagnostic: diagnostic }),
      response(prepared, 201),
      response(prepared, 200, 'text/plain'),
      response(stepUp.error, 428),
      response(stepUp, 409),
      new Response(diagnostic, { status: 502, headers: { 'content-type': PROJECT_S_PROBLEM_MEDIA_TYPE } }),
      new Response(null, { status: 302, headers: { location: 'https://other.example.invalid' } }),
    ]) {
      const fetchMock = fetchResult(invalid);
      const error = await clientFor(fetchMock).prepareBooking(input).catch((value: unknown) => value);
      expect(error).toBeInstanceOf(ProjectSProtocolError);
      expect(error).toMatchObject({ responseStatus: invalid.status });
      expect((error as ProjectSProtocolError).payload).toBeUndefined();
      redacted(error);
      expect(fetchMock).toHaveBeenCalledOnce();
    }
  });

  it('bounds response streaming and releases the reader for success and problem responses', async () => {
    for (const status of [200, 428]) {
      for (const declaredLength of ['1', String(PROJECT_S_PUBLIC_RESPONSE_MAX_BYTES + 1)]) {
        const chunks = [
          new TextEncoder().encode(JSON.stringify(status === 200 ? prepared : stepUp)
            .padEnd(PROJECT_S_PUBLIC_RESPONSE_MAX_BYTES, ' ')),
          new Uint8Array([32]),
        ];
        let pulls = 0;
        const cancel = vi.fn();
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (pulls === chunks.length) controller.close();
            else controller.enqueue(chunks[pulls++]);
          },
          cancel,
        }, { highWaterMark: 0 });
        const wire = new Response(stream, { status, headers: {
          'content-type': status === 200 ? PROJECT_S_V2_CONTRACT_MEDIA_TYPE : PROJECT_S_PROBLEM_MEDIA_TYPE,
          'content-length': declaredLength,
        } });
        const error = await clientFor(fetchResult(wire)).prepareBooking(input).catch((value: unknown) => value);
        expect(error).toBeInstanceOf(ProjectSProtocolError);
        expect((error as ProjectSProtocolError).payload).toBeUndefined();
        expect(pulls).toBe(declaredLength === '1' ? 2 : 0);
        expect(cancel).toHaveBeenCalledOnce();
        expect(stream.locked).toBe(false);
        redacted(error);
      }
    }
  });

  it('redacts transport failures from fetch and response reading without retries', async () => {
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) { controller.error(new Error(diagnostic)); },
    });
    const fetchMock = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error(diagnostic))
      .mockResolvedValueOnce(new Response(stream, { status: 201, headers: { 'content-type': PROJECT_S_V2_CONTRACT_MEDIA_TYPE } }));
    const client = clientFor(fetchMock);
    for (const expectedCalls of [1, 2]) {
      const error = await client.createBooking(commit).catch((value: unknown) => value);
      expect(error).toBeInstanceOf(ProjectSTransportError);
      expect((error as ProjectSTransportError).cause).toBeUndefined();
      redacted(error);
      expect(fetchMock).toHaveBeenCalledTimes(expectedCalls);
    }
    expect(stream.locked).toBe(false);
  });
});
