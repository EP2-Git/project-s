import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createLocalApprovalDemoRoutes, createLocalApprovalDemoRpc } from '../../scripts/lib/local-approval-demo-routes.mjs';

const origin = 'http://127.0.0.1:43210';
const reviewId = '123e4567-e89b-42d3-a456-426614174001';
const receiptId = '123e4567-e89b-42d3-a456-426614174002';
const otherId = '123e4567-e89b-42d3-a456-426614174003';
const ownerPrincipalId = '123e4567-e89b-42d3-a456-426614174004';
const actorId = '123e4567-e89b-42d3-a456-426614174005';
const reviewPath = `/api/v2/authority/step-ups/${reviewId}`;
const statusPath = `/api/v2/delegated/step-ups/${reviewId}`;
const bookingPath = '/api/v2/delegated/bookings';
const receiptPath = `/api/v2/delegated/receipts/${receiptId}`;
const reviewPage = '/authority/review';
const loginFor = (id) => `/login?${new URLSearchParams({ returnTo: `${reviewPage}#review=${id}` })}`;
const loginPath = loginFor(reviewId);
const assetPath = '/assets/live-approval-entry.js';
const scope = Object.freeze({ origin, reviewId, reviewRevision: 1, receiptId, ownerPrincipalId, actorId });

const makeRequest = (path, method = 'GET', options) => new Request(`${origin}${path}`, { method, ...options });

const fixture = () => {
  const authorityCalls = [];
  const assetCalls = [];
  const assetPaths = new Set([assetPath, '/favicon.svg', loginPath, loginFor(otherId), reviewPage]);
  const authorityHandler = (name) => (request) => {
    authorityCalls.push({ name, request });
    return new Response(name);
  };
  const route = createLocalApprovalDemoRoutes({
    browserAssets: {
      handle(request) {
        assetCalls.push(request);
        const url = new URL(request.url);
        if (!assetPaths.has(url.pathname + url.search)) return null;
        return new Response(request.method === 'HEAD' ? null : 'synthetic browser asset');
      },
    },
    readReview: authorityHandler('readReview'),
    decideReview: authorityHandler('decideReview'),
    readStepUp: authorityHandler('readStepUp'),
    prepareBooking: authorityHandler('prepareBooking'),
    commitBooking: authorityHandler('commitBooking'),
    readReceipt: authorityHandler('readReceipt'),
  });
  return { route, authorityCalls, assetCalls, assetPaths };
};

const assertRefusal = async (response, status) => {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(await response.text(), '');
};

test('local approval routes refuse before run scope exists', async () => {
  const { route, authorityCalls, assetCalls } = fixture();
  await assertRefusal(await route(makeRequest(bookingPath, 'POST')), 503);
  await assertRefusal(await route(makeRequest(loginPath), null), 503);
  assert.deepEqual(authorityCalls, []);
  assert.deepEqual(assetCalls, []);
});

test('local approval routes pass original actor requests through, including a repeated commit', async () => {
  const { route, authorityCalls, assetCalls } = fixture();
  const options = { body: '{"example":"same input"}', headers: { 'content-type': 'application/json' } };
  const prepared = makeRequest(`${bookingPath}/prepare`, 'POST', options);
  const commit = makeRequest(bookingPath, 'POST', options);
  const retry = makeRequest(bookingPath, 'POST', options);
  const startingScope = Object.freeze({ origin });

  assert.equal(await (await route(prepared, startingScope)).text(), 'prepareBooking');
  assert.equal(await (await route(commit, startingScope)).text(), 'commitBooking');
  assert.equal(await (await route(retry, startingScope)).text(), 'commitBooking');
  assert.deepEqual(authorityCalls.map(({ name }) => name), ['prepareBooking', 'commitBooking', 'commitBooking']);
  assert.equal(authorityCalls[0].request, prepared);
  assert.equal(authorityCalls[1].request, commit);
  assert.equal(authorityCalls[2].request, retry);
  assert.ok([prepared, commit, retry].every((request) => !request.bodyUsed));
  assert.deepEqual(assetCalls, []);
});

test('local approval routes dispatch valid references to the same handler before checking run scope', async () => {
  const { route, authorityCalls, assetCalls } = fixture();
  const cases = [
    [makeRequest(reviewPath), 'readReview'],
    [makeRequest(`${reviewPath}/approve`, 'POST'), 'decideReview'],
    [makeRequest(`${reviewPath}/revoke`, 'POST'), 'decideReview'],
    [makeRequest(statusPath), 'readStepUp'],
    [makeRequest(receiptPath), 'readReceipt'],
    [makeRequest(`/api/v2/authority/step-ups/${otherId}`), 'readReview'],
    [makeRequest(`/api/v2/authority/step-ups/${otherId}/approve`, 'POST'), 'decideReview'],
    [makeRequest(`/api/v2/authority/step-ups/${otherId}/revoke`, 'POST'), 'decideReview'],
    [makeRequest(`/api/v2/delegated/step-ups/${otherId}`), 'readStepUp'],
    [makeRequest(`/api/v2/delegated/receipts/${otherId}`), 'readReceipt'],
  ];
  for (const [request, name] of cases) {
    assert.equal(await (await route(request, scope)).text(), name);
    const lastCall = authorityCalls.at(-1);
    assert.equal(lastCall.name, name);
    assert.equal(lastCall.request, request);
  }
  assert.equal(authorityCalls.length, cases.length);
  assert.deepEqual(assetCalls, []);
});

test('local approval routes reject unknown paths, malformed IDs and unsupported requests without fallback', async () => {
  const { route, authorityCalls, assetCalls } = fixture();
  const refused = [
    makeRequest(reviewPath, 'HEAD'),
    makeRequest(`${reviewPath}/approve`),
    makeRequest(`${reviewPath}/decline`, 'POST'),
    makeRequest(`${reviewPath}/approve?extra=1`, 'POST'),
    makeRequest(`${statusPath}#fragment`),
    makeRequest(`${receiptPath}?`),
    makeRequest('/api/v2/authority/step-ups/not-a-uuid'),
    makeRequest('/api/v2/delegated/step-ups/not-a-uuid'),
    makeRequest('/api/v2/delegated/receipts/not-a-uuid'),
    makeRequest(`/api/v2/authority/actors/${otherId}/revoke`, 'POST'),
    makeRequest(`/api/v2/authority/booker-profiles/${otherId}/delete`, 'POST'),
    makeRequest('/api/v1/bookings', 'POST'),
    makeRequest('/dashboard'),
    new Request(`http://127.0.0.1:43211${reviewPath}`),
  ];
  for (const request of refused) await assertRefusal(await route(request, scope), 404);
  assert.deepEqual(authorityCalls, []);
  assert.deepEqual(assetCalls, []);
});

test('local approval routes serve the same login shell for canonical references and admit only built browser assets', async () => {
  const { route, authorityCalls, assetCalls, assetPaths } = fixture();
  const admitted = [makeRequest(loginPath), makeRequest(loginFor(otherId)), makeRequest(reviewPage, 'HEAD'),
    makeRequest(assetPath), makeRequest('/favicon.svg')];
  for (const request of admitted) assert.equal((await route(request, scope)).status, 200);
  assert.equal(assetCalls.length, admitted.length);
  admitted.forEach((request, index) => assert.equal(assetCalls[index], request));

  const refused = [
    makeRequest('/login'),
    makeRequest(loginFor('not-a-uuid')),
    makeRequest(`${loginPath}&extra=1`),
    makeRequest(`${reviewPage}?`),
    makeRequest(reviewPage, 'POST'),
    makeRequest('/assets/unrelated.js'),
    makeRequest(`${assetPath}?extra=1`),
  ];
  for (const request of refused) await assertRefusal(await route(request, scope), 404);
  await assertRefusal(await route(makeRequest(loginPath), { origin }), 404);
  await assertRefusal(await route(makeRequest(reviewPage), { origin }), 404);
  assert.equal(assetCalls.length, admitted.length);

  // An asset can disappear when the in-memory resolver closes. Never route a
  // resolver miss elsewhere, even when the original pathname was allowed.
  assetPaths.clear();
  const missing = makeRequest(assetPath);
  await assertRefusal(await route(missing, scope), 404);
  assert.equal(assetCalls.at(-1), missing);
  assert.deepEqual(authorityCalls, []);
});

const ownerContext = Object.freeze({ principalId: ownerPrincipalId });
const actorContext = Object.freeze({ actorId });
const wrongOwnerContext = Object.freeze({ principalId: otherId });
const wrongActorContext = Object.freeze({ actorId: otherId });
const deniedRpc = { data: null, error: { code: 'PT403' } };

const rpcFixture = () => {
  const calls = [];
  const allowed = { data: { result: 'synthetic RPC result' } };
  let activeScope = scope;
  const rpc = createLocalApprovalDemoRpc({
    getScope: () => activeScope,
    rpc: async (name, args) => {
      calls.push({ name, args });
      return allowed;
    },
  });
  return { calls, allowed, rpc, setScope: (nextScope) => { activeScope = nextScope; } };
};

test('local approval RPC checks both the owner and the selected review for read and decisions', async () => {
  const { calls, allowed, rpc } = rpcFixture();
  const ownerRead = { p_context: ownerContext, p_review_id: reviewId };
  const approve = { ...ownerRead, p_expected_revision: 1, p_summary_digest: 'a'.repeat(64) };
  const decline = { ...ownerRead, p_expected_revision: 1 };
  const cases = [
    ['project_s_get_step_up_review_v2', ownerRead],
    ['project_s_approve_step_up_v2', approve],
    ['project_s_revoke_step_up_v2', decline],
  ];
  for (const [name, args] of cases) {
    assert.deepEqual(await rpc(name, { ...args, p_review_id: otherId }), deniedRpc);
    assert.deepEqual(await rpc(name, { ...args, p_context: wrongOwnerContext }), deniedRpc);
    assert.equal(await rpc(name, args), allowed);
    assert.equal(calls.at(-1).args, args);
  }
  assert.deepEqual(await rpc('project_s_revoke_step_up_v2', { ...decline, p_expected_revision: 2 }), deniedRpc);
  assert.deepEqual(calls.map(({ name }) => name), cases.map(([name]) => name));
});

test('local approval RPC checks actor identity and exact continuation and receipt references', async () => {
  const { calls, allowed, rpc, setScope } = rpcFixture();
  const cases = [
    ['project_s_get_delegated_step_up_v2', 'p_review_id', reviewId],
    ['project_s_read_delegated_booking_receipt_v2', 'p_receipt_id', receiptId],
  ];
  for (const [name, field, id] of cases) {
    const args = { p_context: actorContext, [field]: id };
    assert.deepEqual(await rpc(name, { ...args, [field]: otherId }), deniedRpc);
    assert.deepEqual(await rpc(name, { ...args, p_context: wrongActorContext }), deniedRpc);
    assert.equal(await rpc(name, args), allowed);
    assert.equal(calls.at(-1).args, args);
  }
  setScope({ origin, ownerPrincipalId, actorId });
  for (const [name, field, id] of cases) {
    assert.deepEqual(await rpc(name, { p_context: actorContext, [field]: id }), deniedRpc);
  }
  assert.deepEqual(calls.map(({ name }) => name), cases.map(([name]) => name));
});

test('local approval RPC forwards prepare and exact commit retries without a preflight or receipt selection', async () => {
  const { calls, allowed, rpc, setScope } = rpcFixture();
  const prepareName = 'project_s_prepare_delegated_booking_v2';
  const commitName = 'project_s_commit_delegated_booking_v2';
  const prepare = Object.freeze({ p_context: actorContext, p_request: Object.freeze({ booking: 'synthetic' }) });
  const commit = Object.freeze({ p_context: actorContext, p_preparation_id: otherId, p_idempotency_key: reviewId });
  setScope({ origin, ownerPrincipalId, actorId });

  assert.deepEqual(await rpc(prepareName, { ...prepare, p_context: wrongActorContext }), deniedRpc);
  assert.deepEqual(await rpc(commitName, { ...commit, p_context: wrongActorContext }), deniedRpc);
  assert.equal(await rpc(prepareName, prepare), allowed);
  assert.equal(await rpc(commitName, commit), allowed);
  assert.equal(await rpc(commitName, commit), allowed);
  assert.deepEqual(calls.map(({ name }) => name), [prepareName, commitName, commitName]);
  assert.equal(calls[0].args, prepare);
  assert.equal(calls[1].args, commit);
  assert.equal(calls[2].args, commit);
});

test('local approval RPC only permits credential lookup while the run is active and refuses unrelated RPCs', async () => {
  const { calls, allowed, rpc, setScope } = rpcFixture();
  const credentialLookup = 'project_s_get_actor_credential_v2';
  const lookup = { p_credential_id: otherId, p_instance_id: ownerPrincipalId, p_epoch: 1 };
  assert.equal(await rpc(credentialLookup, lookup), allowed);
  assert.equal(calls[0].args, lookup);
  assert.deepEqual(await rpc('project_s_revoke_actor_v2', { p_context: ownerContext, p_actor_id: actorId }), deniedRpc);
  for (const inactiveScope of [undefined, null]) {
    setScope(inactiveScope);
    assert.deepEqual(await rpc(credentialLookup, lookup), deniedRpc);
    assert.deepEqual(await rpc('project_s_get_step_up_review_v2', { p_context: ownerContext, p_review_id: reviewId }), deniedRpc);
    assert.deepEqual(await rpc('project_s_commit_delegated_booking_v2', { p_context: actorContext }), deniedRpc);
  }
  assert.deepEqual(calls.map(({ name }) => name), [credentialLookup]);
});
