import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  PROJECT_S_V2_CONTRACT_MEDIA_TYPE, PROJECT_S_V2_PROBLEM_MEDIA_TYPE,
  v2CreateBookingInputNode, v2CreateBookingResponseNode, v2DelegatedStepUpResponseNode,
  v2PrepareBookingInputNode, v2PrepareBookingResponseNode, v2ProblemEnvelopeNode, v2ProblemEnvelopeSchema,
} from '@project-s/contracts/v2';
import { createProjectSActorMcpServer } from '../src/actor-runtime.mjs';
import { MCP_PROTOCOL_VERSION } from '../src/constants.mjs';

const origin = 'http://127.0.0.1:54321';
const credential = 'psa2.' + 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' + '.' + 'A'.repeat(43);
const environment = { PROJECT_S_ACTOR_ORIGIN: origin, PROJECT_S_ACTOR_CREDENTIAL: credential };
const diagnostic = 'private upstream diagnostic ' + credential;
const requestId = 'req_actor_mcp_test';
const mandateId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const meetingTypeId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const preparationId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const reviewId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const receiptId = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
const idempotencyKey = '11111111-1111-4111-8111-111111111111';
const startAt = '2030-02-04T13:00:00.123456Z';
const expiresAt = '2030-02-04T12:05:00.000001Z';
const envelope = { contractVersion: 2, requestId };
const prepareInput = { mandateId, username: 'demo-host', meetingTypeId, startAt };
const commitInput = { preparationId, idempotencyKey };
const meeting = {
  username: prepareInput.username, meetingTypeId, meetingTypeTitle: 'Introduction', startAt,
  endAt: '2030-02-04T13:30:00.123456Z', hostTimeZone: 'America/Halifax', guestTimeZone: 'Asia/Tokyo',
};
const prepared = { ...envelope, data: {
  preparationId, expiresAt, notHeld: true, summaryDigest: 'a'.repeat(64),
  summary: { ...meeting, hostDisplayName: 'Demo Host' },
} };
const approved = { ...envelope, data: { reviewId, expiresAt, state: 'approved', preparationId } };
const receipt = { ...envelope, data: {
  receiptId, receiptExpiresAt: '2030-02-05T12:00:00.000001Z',
  booking: { ...meeting, confirmationCode: 'SYNTHETIC_CONFIRMATION', status: 'confirmed' },
} };
const stepUp = { ...envelope, error: {
  requestId, status: 428, code: 'STEP_UP_REQUIRED',
  type: 'https://project-s.local/problems/step-up-required',
  title: 'Booking approval required', detail: 'This booking needs your approval.',
  stepUp: { reviewId, reviewUrl: origin + '/authority/review#review=' + reviewId, expiresAt },
} };
const unavailable = { ...envelope, error: {
  requestId, status: 409, code: 'SLOT_UNAVAILABLE',
  type: 'https://project-s.local/problems/slot-unavailable',
  title: 'Project S delegated booking request failed', detail: 'The selected slot is unavailable.',
} };
const names = [
  'project_s_prepare_delegated_booking_v2',
  'project_s_get_delegated_step_up_v2',
  'project_s_create_delegated_booking_v2',
  'project_s_get_delegated_receipt_v2',
];
const meta = {
  'io.modelcontextprotocol/protocolVersion': MCP_PROTOCOL_VERSION,
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'project-s-actor-mcp-test', version: '1.0.0' },
};

const request = (id, method, params = {}) => ({ jsonrpc: '2.0', id, method, params: { ...params, _meta: meta } });
const call = (server, id, name, args) => server.handle(request(id, 'tools/call', { name, arguments: args }));
const wire = (payload, status = 200) => new Response(JSON.stringify(payload), {
  status,
  headers: { 'content-type': status >= 400 ? PROJECT_S_V2_PROBLEM_MEDIA_TYPE : PROJECT_S_V2_CONTRACT_MEDIA_TYPE },
});
const mockServer = async (replies = []) => {
  const calls = [];
  const server = await createProjectSActorMcpServer({
    environment,
    fetch: async (url, init) => {
      calls.push({ url: String(url), init });
      const next = replies[calls.length - 1];
      if (next instanceof Error) throw next;
      assert.ok(next, 'Unexpected actor HTTP request.');
      return next;
    },
  });
  return { server, calls };
};

const assertRedacted = (value) => {
  const serialized = JSON.stringify(value);
  for (const privateValue of [diagnostic, credential, 'private upstream diagnostic']) {
    assert.equal(serialized.includes(privateValue), false);
  }
};

const assertProblem = (response, code) => {
  assert.equal(response.result.resultType, 'complete');
  assert.equal(response.result.isError, true);
  const parsed = v2ProblemEnvelopeSchema.parse(response.result.structuredContent);
  assert.equal(parsed.error.code, code);
  assert.equal(parsed.error.requestId, parsed.requestId);
  const text = JSON.parse(response.result.content[0].text);
  assert.deepEqual(text, { status: 'error', code, requestId: parsed.requestId });
  assertRedacted(response);
  return parsed;
};

test('actor MCP discovers only four local tools with strict inputs and private metadata', async () => {
  const { server, calls } = await mockServer();
  const discovered = await server.handle(request(1, 'server/discover'));
  assert.equal(discovered.id, 1);
  assert.equal(discovered.result.resultType, 'complete');
  assert.deepEqual(discovered.result.supportedVersions, [MCP_PROTOCOL_VERSION]);
  assert.deepEqual(discovered.result.capabilities, { tools: { listChanged: false } });
  assert.equal(discovered.result._meta['io.modelcontextprotocol/serverInfo'].name, 'project-s-actor-mcp');
  const listed = await server.handle(request(2, 'tools/list'));
  const { tools } = listed.result;
  assert.deepEqual(tools.map(({ name }) => name), names);
  assert.deepEqual(tools.map(({ annotations }) => annotations.readOnlyHint), [false, true, false, true]);
  assert.deepEqual(tools.map(({ annotations }) => annotations.idempotentHint), [false, true, true, true]);
  assert.ok(tools.every(({ annotations }) => annotations.openWorldHint === false));
  for (const response of [discovered, listed]) {
    assert.equal(response.result.cacheScope, 'private');
    assert.equal(response.result.ttlMs, 0);
    assertRedacted(response);
    assert.equal(JSON.stringify(response).includes(origin), false);
  }

  assert.deepEqual(tools[0].inputSchema, v2PrepareBookingInputNode.jsonSchema);
  assert.deepEqual(tools[2].inputSchema, v2CreateBookingInputNode.jsonSchema);
  for (const [tool, field] of [[tools[1], 'reviewId'], [tools[3], 'receiptId']]) {
    assert.deepEqual(tool.inputSchema.required, [field]);
    assert.deepEqual(Object.keys(tool.inputSchema.properties), [field]);
    assert.equal(tool.inputSchema.properties[field].format, 'uuid');
    assert.equal(tool.inputSchema.additionalProperties, false);
  }
  const successNodes = [
    v2PrepareBookingResponseNode, v2DelegatedStepUpResponseNode, v2CreateBookingResponseNode, v2CreateBookingResponseNode,
  ];
  for (const [index, tool] of tools.entries()) {
    assert.deepEqual(tool.outputSchema, { oneOf: [successNodes[index].jsonSchema, v2ProblemEnvelopeNode.jsonSchema] });
  }
  assert.deepEqual(calls, []);
});

test('all four actor tools route through the exact v2 SDK requests', async () => {
  const { server, calls } = await mockServer([wire(prepared), wire(approved), wire(receipt, 201), wire(receipt)]);
  const cases = [
    [names[0], { ...prepareInput, startAt: '2030-02-04T09:00:00.123456-04:00' },
      'POST', '/api/v2/delegated/bookings/prepare', prepareInput, prepared],
    [names[1], { reviewId: reviewId.toUpperCase() },
      'GET', '/api/v2/delegated/step-ups/' + reviewId, undefined, approved],
    [names[2], commitInput, 'POST', '/api/v2/delegated/bookings', commitInput, receipt],
    [names[3], { receiptId }, 'GET', '/api/v2/delegated/receipts/' + receiptId, undefined, receipt],
  ];
  for (const [index, [name, args, method, path, body, expected]] of cases.entries()) {
    const response = await call(server, index + 1, name, args);
    assert.equal(response.id, index + 1);
    assert.equal(response.result.isError, false);
    assert.deepEqual(response.result.structuredContent, expected);
    assert.deepEqual(JSON.parse(response.result.content[0].text), { status: 'complete', operation: name, requestId });
    assertRedacted(response);

    const { url, init } = calls[index];
    assert.equal(url, origin + path);
    assert.equal(init.method, method);
    assert.equal(init.credentials, 'omit');
    assert.equal(init.redirect, 'error');
    const headers = new Headers(init.headers);
    assert.equal(headers.get('authorization'), 'Bearer ' + credential);
    assert.equal(headers.has('cookie'), false);
    assert.equal(headers.get('content-type'), body ? PROJECT_S_V2_CONTRACT_MEDIA_TYPE : null);
    assert.deepEqual(init.body === undefined ? undefined : JSON.parse(init.body), body);
    assertRedacted({ url, body: init.body });
  }
  assert.equal(calls.length, cases.length);
});

test('actor tools retain structured approval and slot decisions without additional HTTP requests', async () => {
  const { server, calls } = await mockServer([wire(stepUp, 428), wire(unavailable, 409)]);
  const review = await call(server, 1, names[0], prepareInput);
  assert.deepEqual(assertProblem(review, 'STEP_UP_REQUIRED'), stepUp);
  assert.equal(review.result.content[0].text.includes(stepUp.error.stepUp.reviewUrl), false);
  assert.equal(calls.length, 1);
  const taken = await call(server, 2, names[2], commitInput);
  assert.deepEqual(assertProblem(taken, 'SLOT_UNAVAILABLE'), unavailable);
  assert.equal(calls.length, 2);
});

test('actor tools refuse unapproved operations and invalid arguments without reaching HTTP', async () => {
  const { server, calls } = await mockServer();
  for (const name of ['project_s_prepare_booking_v1', 'project_s_approve_step_up_v2', 'project_s_revoke_mandate_v2']) {
    const response = await call(server, 1, name, prepareInput);
    assert.equal(response.error.code, -32602);
    assertRedacted(response);
  }
  for (const [name, args] of [
    [names[0], { ...prepareInput, credential }],
    [names[1], { reviewId, receiptId }],
    [names[2], { ...commitInput, idempotencyKey: credential }],
    [names[3], { receiptId: 'invalid' }],
  ]) {
    assertProblem(await call(server, 2, name, args), 'VALIDATION_ERROR');
  }
  assert.deepEqual(calls, []);
});

test('unsupported approval and upstream responses fail closed and an explicit repeat uses the same key', async () => {
  const foreignApproval = { ...stepUp, error: { ...stepUp.error, stepUp: {
    ...stepUp.error.stepUp, reviewUrl: 'https://other.example.invalid/authority/review#review=' + reviewId,
  } } };
  const { server, calls } = await mockServer([
    wire(foreignApproval, 428),
    wire(stepUp, 428),
    wire({ ...prepared, contractVersion: 1, diagnostic }),
    new Error(diagnostic),
    wire(receipt, 201),
  ]);
  assertProblem(await call(server, 1, names[0], prepareInput), 'INTERNAL_ERROR');
  assertProblem(await call(server, 2, names[1], { reviewId }), 'INTERNAL_ERROR');
  assertProblem(await call(server, 3, names[0], prepareInput), 'INTERNAL_ERROR');
  assertProblem(await call(server, 4, names[2], commitInput), 'INTERNAL_ERROR');
  assert.equal(calls.length, 4);
  const retry = await call(server, 5, names[2], commitInput);
  assert.deepEqual(retry.result.structuredContent, receipt);
  assert.equal(calls.length, 5);
  assert.equal(calls[3].url, calls[4].url);
  assert.equal(calls[3].init.body, calls[4].init.body);
  assert.ok(calls.every(({ url }) => url.startsWith(origin + '/api/v2/delegated/')));
});

test('actor tool cancellation reaches the SDK and emits no result', { timeout: 5_000 }, async () => {
  const { promise: started, resolve: markStarted } = Promise.withResolvers();
  let signal;
  const server = await createProjectSActorMcpServer({
    environment,
    fetch: (_url, options) => new Promise((_resolve, reject) => {
      signal = options.signal;
      signal.addEventListener('abort', () => reject(new Error(diagnostic)), { once: true });
      markStarted();
    }),
  });
  const waiting = call(server, 'cancel-me', names[1], { reviewId });
  await started;
  const cancelled = await server.handle({
    jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'cancel-me' },
  });
  assert.equal(cancelled, null);
  assert.equal(await waiting, null);
  assert.equal(signal.aborted, true);
});

test('actor configuration requires its own loopback origin and credential', async () => {
  for (const invalid of [
    { PROJECT_S_API_BASE_URL: origin, PROJECT_S_ACTOR_CREDENTIAL: credential },
    { PROJECT_S_ACTOR_ORIGIN: origin },
    { ...environment, PROJECT_S_ACTOR_ORIGIN: 'https://remote.example.invalid' },
    { ...environment, PROJECT_S_ACTOR_ORIGIN: origin + '/api' },
    { ...environment, PROJECT_S_ACTOR_CREDENTIAL: 'Bearer ' + credential },
  ]) {
    let calls = 0;
    await assert.rejects(createProjectSActorMcpServer({
      environment: invalid, fetch: async () => { calls += 1; return wire(prepared); },
    }), (error) => {
      assert.equal(String(error).includes(credential), false);
      assertRedacted(error);
      return true;
    });
    assert.equal(calls, 0);
  }
});

test('actor executable speaks newline-delimited JSON-RPC and redacts startup failures', () => {
  const launcher = fileURLToPath(new URL('../src/actor-bin.mjs', import.meta.url));
  const stdioInput = [request(1, 'server/discover'), request(2, 'tools/list')].map((message) => JSON.stringify(message)).join('\n') + '\n';
  const run = (overrides) => spawnSync(process.execPath, [launcher], {
    input: stdioInput, encoding: 'utf8', env: { ...process.env, ...environment, ...overrides },
    timeout: 10_000,
  });

  const ready = run({});
  assert.equal(ready.error, undefined);
  assert.equal(ready.status, 0);
  assert.equal(ready.stderr, '');
  assert.ok(ready.stdout.endsWith('\n'));
  const messages = ready.stdout.trimEnd().split('\n').map((line) => JSON.parse(line));
  assert.equal(messages.length, 2);
  assert.deepEqual(messages.find(({ id }) => id === 2).result.tools.map(({ name }) => name), names);
  assertRedacted(ready.stdout);

  const failed = run({ PROJECT_S_ACTOR_ORIGIN: origin + '/invalid/' + credential });
  assert.equal(failed.error, undefined);
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, '');
  assert.match(failed.stderr, /Project S actor MCP failed/);
  assertRedacted(failed.stderr);
});
