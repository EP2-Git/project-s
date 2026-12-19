import assert from 'node:assert/strict';
import { PROJECT_S_PUBLIC_REQUEST_MAX_BYTES } from '@project-s/contracts';
import { createReviewedBookerProfileDeleteHandler } from '../../supabase/functions/_shared/reviewedBookerProfileDeleteHttp.ts';
import {
  v2BookerProfileDeletedResponseSchema, v2ProblemEnvelopeSchema,
} from '../../supabase/functions/_shared/.generated/contracts/dist/v2/index.js';

// Node/Edge transport vectors use synthetic Auth/RPC doubles, not live SQL or
// proof of PII removal, dependent-authority invalidation or route enablement.
const test = globalThis.Deno?.test ? globalThis.Deno.test.bind(globalThis.Deno) : (await import('node:test')).default;
const principalId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherPrincipalId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const profileId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const binding = { instanceId: '11111111-1111-4111-8111-111111111111', epoch: 7, audience: 'https://authority.example.invalid' };
const token = 'synthetic-account-token';
const diagnostic = 'private upstream guest@example.invalid';
const instant = '2030-02-04T12:00:00.000000Z';
const input = { expectedRevision: 1 };
const deleted = { profileId, state: 'deleted', deletedAt: instant };
const endpoint = (id = profileId) => `${binding.audience}/api/v2/authority/booker-profiles/${id}/delete`;
const request = (value = input, init = {}) => new Request(endpoint(), {
  method: 'POST', body: JSON.stringify(value), ...init,
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...init.headers }, duplex: 'half',
});
const registered = (id = principalId) => ({ data: { user: { id, is_anonymous: false } }, error: null });
const fixture = (overrides = {}) => {
  const calls = { auth: [], rpc: [] };
  return { calls, handle: createReviewedBookerProfileDeleteHandler({ binding, now: () => new Date(instant),
    auth: { getUser: async (jwt) => { calls.auth.push(jwt); return registered(); } },
    rpc: async (name, args) => {
      calls.rpc.push({ name, args });
      assert.equal(name, 'project_s_delete_booker_profile_v2', 'No create, read preflight, or v1 fallback');
      return { data: deleted, error: null };
    }, ...overrides }) };
};
const privateHeaders = (response) => {
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const vary = (response.headers.get('vary') ?? '').toLowerCase().split(',').map((part) => part.trim());
  assert.ok(vary.includes('authorization') && vary.includes('origin'));
  for (const [name] of response.headers) assert.equal(name.startsWith('access-control-'), false);
};
const problem = async (response, code, status) => {
  assert.equal(response.status, status);
  privateHeaders(response);
  assert.match(response.headers.get('content-type') ?? '', /^application\/problem\+json(?:;|$)/);
  const wire = await response.text();
  const result = v2ProblemEnvelopeSchema.parse(JSON.parse(wire));
  assert.equal(result.error.code, code);
  assert.equal(result.error.status, status);
  assert.equal(result.error.title, 'Project S reviewed profile request failed');
  assert.equal(result.error.type, `https://project-s.local/problems/${code.toLowerCase().replaceAll('_', '-')}`);
  assert.equal(result.requestId, result.error.requestId);
  assert.match(result.requestId, /^[0-9a-f-]{36}$/);
  const details = {
    AUTHENTICATION_REQUIRED: 'Authentication is required.', FORBIDDEN: 'This operation is not permitted.',
    VALIDATION_ERROR: status === 413 ? 'The request body is too large.' : 'The reviewed profile request is invalid.',
    NOT_FOUND: 'No reviewed profile endpoint matches this request.', VERSION_CONFLICT: 'The authority state has changed.',
    AUTHORITY_BUSY: 'The authority service is busy. Retry the same request.',
    INTERNAL_ERROR: 'The authority service could not complete the request.',
  };
  assert.equal(result.error.detail, details[code]);
  for (const value of [token, diagnostic, principalId, otherPrincipalId, profileId, 'client-private-request-id']) {
    assert.equal(wire.includes(value), false, `Reflected ${value}`);
  }
  return result;
};
const streamed = (chunks) => {
  const state = { pulls: 0, cancelled: false };
  const body = new ReadableStream({
    pull(controller) {
      if (state.pulls === chunks.length) { controller.close(); return; }
      controller.enqueue(chunks[state.pulls++]);
    }, cancel() { state.cancelled = true; },
  }, { highWaterMark: 0 });
  return { body, state };
};

test('profile delete HTTP: repeated exact owner requests freshly derive context and preserve the acknowledgement', async () => {
  const { handle, calls } = fixture();
  const ids = [];
  for (const media of ['application/json', 'application/vnd.project-s.v2+json; charset=utf-8']) {
    const req = request(input, { headers: { 'content-type': media, ...(ids.length ? { origin: binding.audience } : {}),
      'x-principal-id': otherPrincipalId, 'x-request-id': 'client-private-request-id' } });
    const response = await handle(new Request(endpoint(profileId.toUpperCase()), req));
    assert.equal(response.status, 200);
    privateHeaders(response);
    assert.match(response.headers.get('content-type') ?? '', /^application\/vnd\.project-s\.v2\+json(?:;|$)/);
    const result = v2BookerProfileDeletedResponseSchema.parse(await response.json());
    assert.deepEqual(result.data, deleted);
    ids.push(result.requestId);
    assert.deepEqual(calls.rpc.at(-1), { name: 'project_s_delete_booker_profile_v2', args: {
      p_profile_id: profileId, p_expected_revision: 1,
      p_context: { contractVersion: 2, principalId, subjectId: principalId, instanceId: binding.instanceId,
        epoch: binding.epoch, transport: 'http', verifiedAt: instant, requestId: result.requestId },
    } });
  }
  assert.deepEqual(calls.auth, [token, token]);
  assert.equal(calls.rpc.length, 2);
  assert.equal(new Set(ids).size, 2);
});

test('profile delete HTTP: only the exact POST endpoint is accepted, without sibling operations or overrides', async () => {
  for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE']) {
    const { handle, calls } = fixture();
    await problem(await handle(request(input, { method, body: undefined })), 'NOT_FOUND', 404);
    assert.deepEqual(calls, { auth: [], rpc: [] });
  }
  for (const path of ['/api/v2/authority/booker-profiles', `/api/v2/authority/booker-profiles/${profileId}`,
    `/api/v2/authority/booker-profiles/${profileId}/delete/`, `/api/v2/authority/booker-profiles/${profileId}/approve`,
    `/api/v2/delegated/booker-profiles/${profileId}/delete`, `/api/v1/authority/booker-profiles/${profileId}/delete`]) {
    const { handle, calls } = fixture();
    await problem(await handle(new Request(new URL(path, binding.audience), request())), 'NOT_FOUND', 404);
    assert.deepEqual(calls, { auth: [], rpc: [] });
  }
  for (const url of [endpoint('invalid'), endpoint(`${profileId}%2Fdelete`), endpoint() + '?',
    endpoint() + `?principalId=${otherPrincipalId}`, endpoint() + '#profile=other']) {
    const { handle, calls } = fixture();
    await problem(await handle(new Request(url, request())), 'VALIDATION_ERROR', 400);
    assert.deepEqual(calls, { auth: [], rpc: [] });
  }
});

test('profile delete HTTP: origin, media and configured identity failures refuse before authentication or SQL', async () => {
  for (const headers of [{ origin: 'null' }, { origin: 'https://foreign.example.invalid' },
    { origin: `${binding.audience}/` }, { 'content-type': '' }, { 'content-type': 'text/plain' },
    { 'content-type': 'application/x-www-form-urlencoded' }, { 'content-type': 'application/vnd.project-s.v1+json' }]) {
    const { handle, calls } = fixture();
    await problem(await handle(request(input, { headers })), headers.origin ? 'FORBIDDEN' : 'VALIDATION_ERROR', headers.origin ? 403 : 400);
    assert.deepEqual(calls, { auth: [], rpc: [] });
  }
  const { handle, calls } = fixture({ binding: { ...binding, epoch: 0 } });
  await problem(await handle(request()), 'AUTHENTICATION_REQUIRED', 401);
  assert.deepEqual(calls, { auth: [], rpc: [] });
});

test('profile delete HTTP: actor and cookie-only credentials do not read bodies or invoke account verification', async () => {
  for (const authorization of [null, 'Bearer psa2.synthetic-actor', 'Basic opaque', 'Bearer token with spaces']) {
    const { body, state } = streamed([new TextEncoder().encode(JSON.stringify(input))]);
    const req = request(input, { body, headers: { cookie: `session=${token}` } });
    if (authorization === null) req.headers.delete('authorization');
    else req.headers.set('authorization', authorization);
    const { handle, calls } = fixture();
    await problem(await handle(req), 'AUTHENTICATION_REQUIRED', 401);
    assert.equal(state.pulls, 0);
    assert.deepEqual(calls, { auth: [], rpc: [] });
    await body.cancel();
  }
});

test('profile delete HTTP: verified account precedes body reading and a later failed account is never cached', async () => {
  const { body, state } = streamed([new TextEncoder().encode(JSON.stringify(input))]);
  let verified = 0;
  const { handle, calls } = fixture({ auth: { getUser: async () => {
    if (++verified === 1) { assert.equal(state.pulls, 0); return registered(); }
    return { data: { user: null }, error: diagnostic };
  } } });
  assert.equal((await handle(request(input, { body }))).status, 200);
  assert.equal(body.locked, false);
  await problem(await handle(request()), 'AUTHENTICATION_REQUIRED', 401);
  assert.equal(verified, 2);
  assert.equal(calls.rpc.length, 1);
  const anonymous = fixture({ auth: { getUser: async () => ({ data: { user: { id: principalId, is_anonymous: true } }, error: null }) } });
  await problem(await anonymous.handle(request()), 'AUTHENTICATION_REQUIRED', 401);
  assert.equal(anonymous.calls.rpc.length, 0);
});

test('profile delete HTTP: only a strict safe revision is accepted and malformed JSON stays private', async () => {
  for (const value of [null, [], {}, { expectedRevision: 0 }, { expectedRevision: '1' }, { expectedRevision: 1.5 },
    { expectedRevision: Number.MAX_SAFE_INTEGER + 1 }, { ...input, profileId }, { ...input, principalId },
    { ...input, context: { principalId } }, { ...input, email: 'guest@example.invalid' }, { ...input, confirmed: true },
    { ...input, ...JSON.parse('{"__proto__":{"private":true}}') }]) {
    const { handle, calls } = fixture();
    await problem(await handle(request(value)), 'VALIDATION_ERROR', 400);
    assert.equal(calls.rpc.length, 0);
  }
  for (const body of ['', '{']) {
    const { handle, calls } = fixture();
    await problem(await handle(request(input, { body })), 'VALIDATION_ERROR', 400);
    assert.equal(calls.rpc.length, 0);
  }
});

test('profile delete HTTP: shared byte limit preserves its valid boundary and cancels oversized input with 413', async () => {
  const { handle, calls } = fixture();
  const valid = JSON.stringify(input).padEnd(PROJECT_S_PUBLIC_REQUEST_MAX_BYTES, ' ');
  assert.equal((await handle(request(input, { body: valid }))).status, 200);
  assert.equal(calls.rpc.length, 1);
  for (const declared of [String(PROJECT_S_PUBLIC_REQUEST_MAX_BYTES + 1), '1', null]) {
    const { body, state } = streamed(Array.from({ length: 40 }, () => new Uint8Array(1_024).fill(32)));
    const next = fixture();
    await problem(await next.handle(request(input, { body, headers: declared === null ? {} : { 'content-length': declared } })),
      'VALIDATION_ERROR', 413);
    assert.equal(state.pulls, Number(declared) > PROJECT_S_PUBLIC_REQUEST_MAX_BYTES ? 0 : Math.floor(PROJECT_S_PUBLIC_REQUEST_MAX_BYTES / 1_024) + 1);
    assert.equal(state.cancelled, true);
    assert.equal(body.locked, false);
    assert.equal(next.calls.rpc.length, 0);
  }
});

test('profile delete HTTP: foreign and missing profiles have the same fixed refusal under the actual caller', async () => {
  const errors = [];
  for (const message of ['missing', `owned by ${principalId}`]) {
    const { handle } = fixture({ auth: { getUser: async () => registered(otherPrincipalId) }, rpc: async (name, args) => {
      assert.equal(name, 'project_s_delete_booker_profile_v2');
      assert.equal(args.p_context.principalId, otherPrincipalId);
      return { data: null, error: { code: 'PT403', message } };
    } });
    const result = await problem(await handle(request()), 'FORBIDDEN', 403);
    errors.push({ ...result.error, requestId: '' });
  }
  assert.deepEqual(errors[0], errors[1]);
});

test('profile delete HTTP: database refusals and bounded contention neither disclose diagnostics nor retry', async () => {
  for (const [sql, code, status] of [['PT400', 'VALIDATION_ERROR', 400], ['PT401', 'AUTHENTICATION_REQUIRED', 401],
    ['PT409', 'VERSION_CONFLICT', 409], ['55P03', 'AUTHORITY_BUSY', 503], ['XX000', 'INTERNAL_ERROR', 500]]) {
    let count = 0;
    const { handle } = fixture({ rpc: async (name) => {
      count++;
      assert.equal(name, 'project_s_delete_booker_profile_v2');
      return { data: null, error: { code: sql, message: diagnostic } };
    } });
    const response = await handle(request());
    const result = await problem(response, code, status);
    assert.equal(count, 1);
    assert.equal(response.headers.get('retry-after'), code === 'AUTHORITY_BUSY' ? '1' : null);
    assert.deepEqual(result.error.retry, code === 'AUTHORITY_BUSY' ? { action: 'retry_after', afterSeconds: 1 } : undefined);
  }
});

test('profile delete HTTP: malformed, wrong-profile or private RPC output cannot acknowledge deletion', async () => {
  for (const data of [null, { ...deleted, profileId: otherPrincipalId }, { ...deleted, state: 'active' },
    { ...deleted, deletedAt: 'invalid' }, { ...deleted, revision: 2 }, { ...deleted, email: 'guest@example.invalid' }]) {
    let count = 0;
    const { handle } = fixture({ rpc: async () => { count++; return { data, error: null }; } });
    await problem(await handle(request()), 'INTERNAL_ERROR', 500);
    assert.equal(count, 1);
  }
  const { handle } = fixture({ rpc: async () => { throw new Error(diagnostic); } });
  await problem(await handle(request()), 'INTERNAL_ERROR', 500);
});
