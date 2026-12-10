import assert from 'node:assert/strict';
import { PROJECT_S_PUBLIC_REQUEST_MAX_BYTES } from '@project-s/contracts';
import { createActorCredentialRevokeHandler } from '../../supabase/functions/_shared/actorCredentialRevokeHttp.ts';
import {
  v2ActorRevokedResponseSchema, v2ProblemEnvelopeSchema,
} from '../../supabase/functions/_shared/.generated/contracts/dist/v2/index.js';

// Shared Node/Edge transport vectors use bounded Auth/RPC doubles only. They do
// not establish a served route, live Auth/SQL revocation or synthetic enablement.
const test = globalThis.Deno?.test ? globalThis.Deno.test.bind(globalThis.Deno) : (await import('node:test')).default;
const principalId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherPrincipalId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const actorId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const binding = { instanceId: '11111111-1111-4111-8111-111111111111', epoch: 7, audience: 'https://authority.example.invalid' };
const token = 'synthetic-account-token';
const diagnostic = 'private upstream diagnostic guest@example.invalid';
const instant = '2030-02-04T12:00:00.000000Z';
const input = { expectedRevision: 1 };
const revoked = { actorId, revision: 2, state: 'revoked', revokedAt: instant };
const endpoint = (id = actorId) => `${binding.audience}/api/v2/authority/actors/${id}/revoke`;
const request = (value = input, init = {}) => new Request(endpoint(), {
  method: 'POST', body: JSON.stringify(value), ...init,
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...init.headers },
  duplex: 'half',
});
const registeredUser = (id = principalId) => ({ data: { user: { id, is_anonymous: false } }, error: null });
const fixture = (overrides = {}) => {
  const calls = { auth: [], rpc: [] };
  const auth = { getUser: async (jwt) => { calls.auth.push(jwt); return registeredUser(); } };
  const rpc = async (name, args) => {
    calls.rpc.push({ name, args });
    assert.equal(name, 'project_s_revoke_actor_v2', 'Revocation must not issue, preflight, or fall back to v1');
    return { data: { ...revoked, actorId: args.p_actor_id, revision: args.p_expected_revision + 1 }, error: null };
  };
  return { calls, handle: createActorCredentialRevokeHandler({ binding, auth, rpc,
    now: () => new Date(instant), ...overrides }) };
};
const privacyHeaders = (response) => {
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  const vary = (response.headers.get('vary') ?? '').toLowerCase().split(',').map((name) => name.trim());
  assert.ok(vary.includes('authorization') && vary.includes('origin'));
  for (const [name] of response.headers) assert.equal(name.startsWith('access-control-'), false);
};
const problem = async (response, code, status) => {
  assert.equal(response.status, status);
  privacyHeaders(response);
  assert.match(response.headers.get('content-type') ?? '', /^application\/problem\+json(?:;|$)/);
  const wire = await response.text();
  const result = v2ProblemEnvelopeSchema.parse(JSON.parse(wire));
  assert.equal(result.error.code, code);
  assert.equal(result.error.status, status);
  assert.equal(result.error.title, 'Project S credential request failed');
  assert.equal(result.error.type, `https://project-s.local/problems/${code.toLowerCase().replaceAll('_', '-')}`);
  assert.equal(result.requestId, result.error.requestId);
  assert.match(result.requestId, /^[0-9a-f-]{36}$/);
  const details = {
    AUTHENTICATION_REQUIRED: 'Authentication is required.',
    FORBIDDEN: 'This operation is not permitted.',
    VALIDATION_ERROR: status === 413 ? 'The request body is too large.' : 'The credential request is invalid.',
    NOT_FOUND: 'No credential endpoint matches this request.',
    VERSION_CONFLICT: 'The authority state has changed.',
    AUTHORITY_BUSY: 'The authority service is busy. Retry the same request.',
    INTERNAL_ERROR: 'The authority service could not complete the request.',
  };
  assert.equal(result.error.detail, details[code]);
  for (const privateValue of [token, diagnostic, principalId, otherPrincipalId, actorId,
    'client-private-request-id', 'psa2.synthetic-private-credential']) {
    assert.equal(wire.includes(privateValue), false, `Reflected ${privateValue}`);
  }
  return result;
};
const streamFixture = (chunks) => {
  const state = { pulls: 0, cancelled: false };
  const stream = new ReadableStream({
    pull(controller) {
      if (state.pulls === chunks.length) { controller.close(); return; }
      controller.enqueue(chunks[state.pulls++]);
    },
    cancel() { state.cancelled = true; },
  }, { highWaterMark: 0 });
  return { state, stream };
};

test('credential revoke HTTP: freshly derives the principal and returns only the strict acknowledgement', async () => {
  const { handle, calls } = fixture();
  const ids = [];
  for (const mediaType of ['application/json', 'application/vnd.project-s.v2+json; charset=utf-8']) {
    const response = await handle(request(input, { headers: {
      'content-type': mediaType, ...(ids.length ? { origin: binding.audience } : {}),
      'x-principal-id': otherPrincipalId, 'x-request-id': 'client-private-request-id',
    } }));
    assert.equal(response.status, 200);
    privacyHeaders(response);
    assert.match(response.headers.get('content-type') ?? '', /^application\/vnd\.project-s\.v2\+json(?:;|$)/);
    const result = v2ActorRevokedResponseSchema.parse(await response.json());
    assert.deepEqual(result.data, revoked);
    assert.match(result.requestId, /^[0-9a-f-]{36}$/);
    ids.push(result.requestId);
    assert.deepEqual(calls.rpc.at(-1), { name: 'project_s_revoke_actor_v2', args: {
      p_actor_id: actorId, p_expected_revision: 1,
      p_context: { contractVersion: 2, principalId, subjectId: principalId,
        instanceId: binding.instanceId, epoch: binding.epoch, transport: 'http',
        verifiedAt: instant, requestId: result.requestId },
    } });
  }
  assert.deepEqual(calls.auth, [token, token]);
  assert.equal(calls.rpc.length, 2);
  assert.equal(new Set(ids).size, 2);
});

test('credential revoke HTTP: identical retries freshly authenticate and directly preserve the original CAS result', async () => {
  const { handle, calls } = fixture();
  const results = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await handle(request());
    assert.equal(response.status, 200);
    results.push(v2ActorRevokedResponseSchema.parse(await response.json()).data);
  }
  assert.deepEqual(results, [revoked, revoked]);
  assert.equal(calls.auth.length, 2);
  assert.equal(calls.rpc.length, 2);
  for (const call of calls.rpc) {
    assert.equal(call.name, 'project_s_revoke_actor_v2');
    assert.equal(call.args.p_actor_id, actorId);
    assert.equal(call.args.p_expected_revision, input.expectedRevision);
  }
});

test('credential revoke HTTP: path identity is normalized without replacing server ownership checks', async () => {
  const { handle, calls } = fixture();
  const response = await handle(new Request(endpoint(actorId.toUpperCase()), request()));
  assert.equal(response.status, 200);
  assert.equal(calls.rpc[0].args.p_actor_id, actorId);
});

test('credential revoke HTTP: account verification completes before any request stream read', async () => {
  const { state, stream } = streamFixture([new TextEncoder().encode(JSON.stringify(input))]);
  const { handle, calls } = fixture({ auth: { getUser: async () => {
    assert.equal(state.pulls, 0);
    return registeredUser();
  } } });
  assert.equal((await handle(request(input, { body: stream }))).status, 200);
  assert.equal(calls.rpc.length, 1);
  assert.equal(stream.locked, false);
});

test('credential revoke HTTP: actor tokens and cookie-only sessions cannot reach Auth, body parsing or SQL', async () => {
  for (const authorization of [null, '', 'Basic opaque', 'Bearer psa2.synthetic-private-credential', 'Bearer token with whitespace']) {
    const { state, stream } = streamFixture([new TextEncoder().encode(JSON.stringify(input))]);
    const { handle, calls } = fixture();
    const req = request(input, { body: stream, headers: { cookie: `session=${token}` } });
    if (authorization === null) req.headers.delete('authorization');
    else req.headers.set('authorization', authorization);
    await problem(await handle(req), 'AUTHENTICATION_REQUIRED', 401);
    assert.equal(calls.auth.length, 0);
    assert.equal(calls.rpc.length, 0);
    assert.equal(state.pulls, 0);
    await stream.cancel();
  }
});

test('credential revoke HTTP: a prior success cannot cache a missing, anonymous or failed account', async () => {
  for (const failed of [{ data: { user: null }, error: null },
    { data: { user: { id: principalId, is_anonymous: true } }, error: null },
    { ...registeredUser(), error: diagnostic }]) {
    let authCalls = 0;
    const { handle, calls } = fixture({ auth: { getUser: async () => ++authCalls === 1 ? registeredUser() : failed } });
    assert.equal((await handle(request())).status, 200);
    await problem(await handle(request()), 'AUTHENTICATION_REQUIRED', 401);
    assert.equal(authCalls, 2);
    assert.equal(calls.rpc.length, 1);
  }
});

test('credential revoke HTTP: other methods and unaccepted endpoints cannot issue or mutate credentials', async () => {
  for (const method of ['GET', 'HEAD', 'OPTIONS', 'PUT', 'PATCH', 'DELETE']) {
    const { handle, calls } = fixture();
    await problem(await handle(request(input, { method, body: undefined })), 'NOT_FOUND', 404);
    assert.equal(calls.auth.length, 0);
    assert.equal(calls.rpc.length, 0);
  }
  for (const path of ['/api/v2/authority/actors', `/api/v2/authority/actors/${actorId}`,
    `/api/v2/authority/actors/${actorId}/revoke/`, `/api/v2/authority/actors/${actorId}/approve`,
    `/api/v2/delegated/actors/${actorId}/revoke`, `/api/v1/authority/actors/${actorId}/revoke`]) {
    const { handle, calls } = fixture();
    await problem(await handle(new Request(new URL(path, binding.audience), request())), 'NOT_FOUND', 404);
    assert.equal(calls.auth.length, 0);
    assert.equal(calls.rpc.length, 0);
  }
});

test('credential revoke HTTP: query overrides, fragments and malformed identities fail before verification', async () => {
  for (const extra of ['?', `?principalId=${otherPrincipalId}`, '?expectedRevision=2', '#actor=other']) {
    const { handle, calls } = fixture();
    await problem(await handle(new Request(endpoint() + extra, request())), 'VALIDATION_ERROR', 400);
    assert.equal(calls.auth.length, 0);
    assert.equal(calls.rpc.length, 0);
  }
  for (const id of ['invalid', 'bbbbbbbb-bbbb-xbbb-8bbb-bbbbbbbbbbbb', `${actorId}%2Frevoke`]) {
    const { handle, calls } = fixture();
    await problem(await handle(new Request(endpoint(id), request())), 'VALIDATION_ERROR', 400);
    assert.equal(calls.auth.length, 0);
    assert.equal(calls.rpc.length, 0);
  }
});

test('credential revoke HTTP: foreign and null origins fail closed without a CORS grant', async () => {
  for (const origin of ['null', 'https://other.example.invalid', `${binding.audience}/`, `${binding.audience}.other.invalid`]) {
    const { handle, calls } = fixture();
    await problem(await handle(request(input, { headers: { origin } })), 'FORBIDDEN', 403);
    assert.equal(calls.auth.length, 0);
    assert.equal(calls.rpc.length, 0);
  }
});

test('credential revoke HTTP: unsupported content types fail before account verification or SQL', async () => {
  for (const type of ['', 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data',
    'application/vnd.project-s.v1+json']) {
    const { handle, calls } = fixture();
    const req = request(input, { headers: { 'content-type': type } });
    if (!type) req.headers.delete('content-type');
    await problem(await handle(req), 'VALIDATION_ERROR', 400);
    assert.equal(calls.auth.length, 0);
    assert.equal(calls.rpc.length, 0);
  }
});

test('credential revoke HTTP: strict CAS input rejects authority overrides before SQL', async () => {
  for (const value of [null, [], {}, { expectedRevision: 0 }, { expectedRevision: '1' },
    { expectedRevision: 1.5 }, { expectedRevision: Number.MAX_SAFE_INTEGER + 1 },
    { ...input, actorId }, { ...input, principalId }, { ...input, context: { principalId } },
    { ...input, confirmed: true }, { ...input, credential: 'psa2.synthetic-private-credential' },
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

test('credential revoke HTTP: a valid JSON request at the byte boundary remains accepted', async () => {
  const encoded = JSON.stringify(input);
  const body = encoded + ' '.repeat(PROJECT_S_PUBLIC_REQUEST_MAX_BYTES - new TextEncoder().encode(encoded).length);
  const { handle, calls } = fixture();
  assert.equal((await handle(request(input, { body,
    headers: { 'content-length': String(PROJECT_S_PUBLIC_REQUEST_MAX_BYTES) } }))).status, 200);
  assert.equal(calls.rpc.length, 1);
});

test('credential revoke HTTP: excessive declared length cancels without reading the body or calling SQL', async () => {
  const { state, stream } = streamFixture([new TextEncoder().encode(JSON.stringify(input))]);
  const { handle, calls } = fixture();
  await problem(await handle(request(input, { body: stream,
    headers: { 'content-length': String(PROJECT_S_PUBLIC_REQUEST_MAX_BYTES + 1) } })), 'VALIDATION_ERROR', 413);
  assert.equal(state.pulls, 0);
  assert.equal(state.cancelled, true);
  assert.equal(stream.locked, false);
  assert.equal(calls.rpc.length, 0);
});

test('credential revoke HTTP: absent or misleading content length cannot bypass bounded streamed reading', async () => {
  for (const headers of [{}, { 'content-length': '1' }, { 'content-length': 'invalid' }]) {
    const { state, stream } = streamFixture(Array.from({ length: 40 }, () => new Uint8Array(1_024).fill(32)));
    const { handle, calls } = fixture();
    await problem(await handle(request(input, { body: stream, headers })), 'VALIDATION_ERROR', 413);
    assert.equal(state.pulls, Math.floor(PROJECT_S_PUBLIC_REQUEST_MAX_BYTES / 1_024) + 1);
    assert.equal(state.cancelled, true);
    assert.equal(stream.locked, false);
    assert.equal(calls.rpc.length, 0);
  }
});

test('credential revoke HTTP: aborted and failed streams cannot mutate or reflect private causes', async () => {
  const abort = new AbortController();
  let cancelled = false;
  const pending = new ReadableStream({ cancel() { cancelled = true; } }, { highWaterMark: 0 });
  const { handle, calls } = fixture();
  const response = handle(request(input, { body: pending, signal: abort.signal }));
  abort.abort(new Error(diagnostic));
  await problem(await response, 'INTERNAL_ERROR', 500);
  assert.equal(cancelled, true);
  assert.equal(pending.locked, false);
  assert.equal(calls.rpc.length, 0);
  const failed = new ReadableStream({ pull(controller) { controller.error(new Error(diagnostic)); } });
  await problem(await handle(request(input, { body: failed })), 'INTERNAL_ERROR', 500);
  assert.equal(calls.rpc.length, 0);
});

test('credential revoke HTTP: missing and foreign actor refusals do not expose object ownership', async () => {
  const errors = [];
  for (const message of ['missing', `owned by ${principalId}`]) {
    const { handle } = fixture({ auth: { getUser: async () => registeredUser(otherPrincipalId) },
      rpc: async (name, args) => {
        assert.equal(name, 'project_s_revoke_actor_v2');
        assert.equal(args.p_context.principalId, otherPrincipalId);
        return { data: null, error: { code: 'PT403', message } };
      } });
    const result = await problem(await handle(request()), 'FORBIDDEN', 403);
    errors.push({ ...result.error, requestId: '' });
  }
  assert.deepEqual(errors[0], errors[1]);
});

test('credential revoke HTTP: canonical denials and contention stay redacted without automatic retry', async () => {
  for (const [sql, code, status] of [['PT400', 'VALIDATION_ERROR', 400], ['PT401', 'AUTHENTICATION_REQUIRED', 401],
    ['PT409', 'VERSION_CONFLICT', 409], ['55P03', 'AUTHORITY_BUSY', 503], ['XX000', 'INTERNAL_ERROR', 500]]) {
    let count = 0;
    const { handle } = fixture({ rpc: async (name) => {
      count++;
      assert.equal(name, 'project_s_revoke_actor_v2');
      return { data: null, error: { code: sql, message: diagnostic } };
    } });
    const response = await handle(request());
    const result = await problem(response, code, status);
    assert.equal(count, 1);
    assert.equal(response.headers.get('retry-after'), code === 'AUTHORITY_BUSY' ? '1' : null);
    assert.deepEqual(result.error.retry, code === 'AUTHORITY_BUSY' ? { action: 'retry_after', afterSeconds: 1 } : undefined);
  }
});

test('credential revoke HTTP: malformed, unbound and private acknowledgements become fixed failures after one call', async () => {
  for (const data of [null, { ...revoked, actorId: otherPrincipalId }, { ...revoked, revision: 3 },
    { ...revoked, state: 'active' }, { ...revoked, revokedAt: 'invalid' }, { ...revoked, principalId },
    { ...revoked, credential: 'psa2.synthetic-private-credential' }]) {
    let count = 0;
    const { handle } = fixture({ rpc: async () => { count++; return { data, error: null }; } });
    await problem(await handle(request()), 'INTERNAL_ERROR', 500);
    assert.equal(count, 1);
  }
  let count = 0;
  const { handle } = fixture({ rpc: async () => { count++; throw new Error(diagnostic); } });
  await problem(await handle(request()), 'INTERNAL_ERROR', 500);
  assert.equal(count, 1);
});
