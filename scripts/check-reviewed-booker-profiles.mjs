import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import { createLocalApprovalDemoRoutes, createLocalApprovalDemoRpc } from './lib/local-approval-demo-routes.mjs';
import { collectDoctor, parseEnv } from './lib/local-setup.mjs';
import { admitLocalApprovalDemoBackend, assertSyntheticAuthoritySchema } from './lib/local-demo-stack.mjs';
import { provePostgrestStatementTimeout } from './lib/postgrest-statement-timeout-proof.mjs';
import { PROJECT_S_MCP_PROTOCOL_VERSION, startProjectSActorMcpClient } from './lib/project-s-mcp-client.mjs';
import { startLocalApprovalHttpListener, startStepUpHttpProof } from './lib/step-up-http-proof.mjs';
import { ownerAgentTargetPath } from '../tests/fixtures/live-step-up-review/revoke-target.mjs';
import { ownerProfileTargetPath } from '../tests/fixtures/live-step-up-review/profile-target.mjs';

// This proof owns only disposable, synthetic fixtures. It never enables an app route,
// resets a stack, accepts a remote endpoint or prints credentials/PII/SQL errors.
let stage = 'explicit disposable-test authorization';
const check = (condition) => {
  if (!condition) throw new Error('Synthetic authority assertion failed.');
};
const uuid = (value) => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const literal = (value) => `'${String(value).replaceAll("'", "''")}'`;
const safeError = (error) => ({ code: error?.code, status: error?.status, message: error?.message });
const refusal = async (operation, code, status) => {
  let result;
  try { await operation(); } catch (error) { result = safeError(error); }
  check(result?.code === code && result?.status === status);
  return result;
};
const waitForPermission = async (notBefore) => {
  // Exercise the real admission clock, never rewrite a reviewed policy or
  // inject a fake database time. This fixture wait has a ten-second ceiling.
  const started = performance.now();
  const target = Date.parse(notBefore);
  check(Number.isFinite(target) && target <= Date.now() + 10_000);
  while (Date.now() < target) {
    check(performance.now() - started < 10_000);
    await new Promise((resolve) => setTimeout(resolve, Math.min(25, target - Date.now())));
  }
  check(performance.now() - started < 10_000);
};

async function standardProofBackend() {
  stage = 'owned local stack doctor';
  const doctor = await collectDoctor();
  if (!doctor.ok) {
    // Only fixed doctor identifiers, never messages, paths or configuration.
    const failed = doctor.checks.filter((item) => item.status === 'FAIL')
      .map((item) => item.id).filter((id) => /^[a-z0-9-]+$/.test(id));
    stage = `owned local stack doctor (${failed.join(',')})`;
    check(false);
  }
  stage = 'bootstrap container identity';
  check(doctor.state.markerMatches);
  stage = 'disposable project identifier';
  const config = readFileSync('supabase/config.toml', 'utf8');
  check(/^project_id\s*=\s*"project-s-local"\s*$/m.test(config));
  stage = 'local CLI status';
  const status = spawnSync(process.execPath,
    ['node_modules/supabase/dist/supabase.js', 'status', '-o', 'env'],
    { encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 256 * 1024 });
  check(!status.error && status.status === 0);
  const values = parseEnv(status.stdout);
  stage = 'local API origin';
  const origin = new URL(values.API_URL);
  check(origin.protocol === 'http:' && origin.hostname === '127.0.0.1' &&
    origin.port === '54321' && origin.pathname === '/' && !origin.search &&
    !origin.hash && !origin.username && !origin.password);
  stage = 'local API key availability';
  check(typeof values.ANON_KEY === 'string' && values.ANON_KEY.length > 0 &&
    typeof values.SERVICE_ROLE_KEY === 'string' && values.SERVICE_ROLE_KEY.length > 0);

  const sql = (query) => {
    const result = spawnSync('docker', ['exec', '-i', 'supabase_db_project-s-local',
      'psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres'],
    { encoding: 'utf8', input: query, windowsHide: true, timeout: 20_000, maxBuffer: 256 * 1024 });
    check(!result.error && result.status === 0);
    return result.stdout.trim();
  };
  const client = (key) => createClient(origin.origin, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (input, init) => fetch(input, { ...init, redirect: 'error', signal: AbortSignal.timeout(10_000) }) },
  });
  const server = client(values.SERVICE_ROLE_KEY);
  const rpc = (name, args) => server.rpc(name, args);
  const readVersions = () => {
    const rest = spawnSync('docker', [
      'inspect', '--format', '{{.Config.Image}} {{.Image}}', 'supabase_rest_project-s-local',
    ], { encoding: 'utf8', windowsHide: true, timeout: 10_000, maxBuffer: 4_096 });
    check(!rest.error && rest.status === 0);
    return { restImage: rest.stdout.trim(), databaseVersion: sql('show server_version_num;') };
  };
  return { context: { apiUrl: origin.origin, anonKey: values.ANON_KEY }, sql, rpc, auth: server.auth,
    createPublicClient: () => client(values.ANON_KEY), readVersions };
}

async function main() {
  check(process.env.PROJECT_S_DISPOSABLE_AUTHORITY_TEST === '1');
  const args = process.argv.slice(2);
  const approvalStack = args[0] === '--approval-demo-stack';
  // The additional invocation is an automated CI proof on the separate stack.
  // The evaluator launcher remains a distinct reviewed implementation.
  if (approvalStack) check(process.env.CI === 'true' && args.length === 2 && args[1] === '--browser');
  else check(args.length === 0 || (args.length === 1 && args[0] === '--browser'));
  const browserRequested = args.includes('--browser');
  stage = 'verified fresh approval backend admission';
  const backend = approvalStack ? await admitLocalApprovalDemoBackend() : await standardProofBackend();
  const { context, sql, rpc, auth, createPublicClient } = backend;
  const origin = new URL(context.apiUrl);
  const anonKey = context.anonKey;
  const {
    authenticatePrincipal, authenticateActor, createActorCredential, registerActorCredential,
  } = await import('../supabase/functions/_shared/actorCredentials.ts');
  const {
    createReviewedBookerProfile, deleteReviewedBookerProfile,
  } = await import('../supabase/functions/_shared/reviewedBookerProfiles.ts');
  const {
    createMandateReview, approveMandate, getMandate, revokeMandate, getStepUpReview,
    approveStepUpReview, revokeStepUpReview,
  } = await import('../supabase/functions/_shared/mandateControls.ts');
  const { prepareDelegatedBooking, readDelegatedBookingReceipt } =
    await import('../supabase/functions/_shared/delegatedPreparations.ts');
  const { createStepUpReviewHandler } = await import('../supabase/functions/_shared/stepUpReviewHttp.ts');
  const { createStepUpActionHandler } = await import('../supabase/functions/_shared/stepUpActionHttp.ts');
  const { createActorCredentialRevokeHandler } = await import('../supabase/functions/_shared/actorCredentialRevokeHttp.ts');
  const { createReviewedBookerProfileDeleteHandler } =
    await import('../supabase/functions/_shared/reviewedBookerProfileDeleteHttp.ts');
  const { createDelegatedStepUpHandler } = await import('../supabase/functions/_shared/delegatedStepUpHttp.ts');
  const { createDelegatedBookingPrepareHandler, createDelegatedBookingCommitHandler,
    createDelegatedBookingReceiptHandler } =
    await import('../supabase/functions/_shared/delegatedBookingHttp.ts');
  const { createStepUpReviewClient, StepUpReviewClientError, STEP_UP_REVIEW_RESPONSE_MAX_BYTES } =
    await import('../src/services/stepUpReviewClient.ts');
  const { readBoundedText } = await import('@project-s/contracts');
  const { PROJECT_S_V2_CONTRACT_MEDIA_TYPE, v2ActorRevokedResponseSchema, v2CreateBookingResponseSchema, v2DelegatedStepUpResponseSchema,
    v2BookerProfileDeletedResponseSchema, v2PrepareBookingResponseSchema, v2ProblemEnvelopeSchema } =
    await import('@project-s/contracts/v2');
  const { ProjectSTransportError } = await import('@project-s/sdk');
  const { createProjectSActorClient, ProjectSActorApiError } = await import('@project-s/sdk/actor');
  const binding = { instanceId: randomUUID(), epoch: 1, audience: origin.origin };
  const removeFixtureBookings = (ids, ownerClause) => `
    delete from public.bookings where user_id in (${ids}) and id in (
      select booking_id from private.v2_booking_receipts
      where instance_id=${literal(binding.instanceId)} and epoch=1 and ${ownerClause});`;
  const users = [];
  const clients = [];
  let finalActor;
  let finalOwnerAuthorization;
  let configured = false;
  let failed = false;
  let actorMcp;
  let httpProof;
  let browserAssets;
  let approvalBrowserAssets;
  let browserProof;
  let browserPassed = 0;
  let browserSignedOut = false;
  let dropApprovalFor;
  let droppedResponses = 0;
  let dropBookingResponse = false;
  let droppedBookingResponses = 0;
  let ownerAgentTarget;
  let dropActorRevokeFor;
  let droppedActorRevokeResponses = 0;
  let ownerProfileTarget;
  let dropProfileDeleteFor;
  let httpAuthCalls = 0;
  let httpRpcCalls = 0;
  let httpDispatchCalls = 0;
  let approvalRouteScope;
  let approvalOperationCalls = 0;
  let httpPassed = 0;
  const httpRecord = () => { httpPassed += 1; };
  const httpRefusal = async (operation, kind) => {
    let error;
    try { await operation(); } catch (caught) { error = caught; }
    check(error instanceof StepUpReviewClientError && error.kind === kind);
    return { kind: error.kind, message: error.message };
  };
  const httpClient = (user) => createStepUpReviewClient({
    baseUrl: httpProof.origin, accessToken: user.authorization.slice('Bearer '.length),
  });
  const readActorResponse = async (response, credential, signal) => {
    check(response.headers.get('cache-control') === 'no-store');
    check(response.headers.get('content-type') === (response.ok ? PROJECT_S_V2_CONTRACT_MEDIA_TYPE : 'application/problem+json'));
    const text = await readBoundedText(response.body, STEP_UP_REVIEW_RESPONSE_MAX_BYTES, {
      declaredLength: response.headers.get('content-length'), signal,
    });
    check(!text.includes(credential) && !text.includes('booker@example.invalid') && !text.includes('Synthetic Booker') &&
      !text.includes(binding.instanceId));
    return text;
  };
  const actorClientFor = (credential) => createProjectSActorClient({
    origin: httpProof.origin, credential,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      check(url.origin === httpProof.origin && request.headers.get('authorization') === `Bearer ${credential}`);
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(10_000)]);
      const response = await fetch(request, { signal });
      if (response.ok) check(response.status === (url.pathname === '/api/v2/delegated/bookings' ? 201 : 200));
      // Check the actual HTTP response independently of the SDK parser.
      await readActorResponse(response.clone(), credential, signal);
      return response;
    },
  });
  const withoutRequestId = (problem) => {
    const detail = { ...problem };
    delete detail.requestId;
    return detail;
  };
  const actorSdkProblem = async (operation, status, expectedCode) => {
    let error;
    try { await operation(); } catch (caught) { error = caught; }
    check(error instanceof ProjectSActorApiError && error.responseStatus === status &&
      error.problem.status === status && error.problem.code === expectedCode);
    return withoutRequestId(error.problem);
  };
  const actorHttpProblem = async (path, authorization, input, status, expectedCode) => {
    const signal = AbortSignal.timeout(10_000);
    const response = await fetch(`${httpProof.origin}/api/v2/delegated/${path}`, {
      redirect: 'error', credentials: 'omit', cache: 'no-store', signal,
      ...(input === undefined ? {} : { method: 'POST', body: JSON.stringify(input) }),
      headers: { authorization, ...(input === undefined ? {} : { 'content-type': PROJECT_S_V2_CONTRACT_MEDIA_TYPE }) },
    });
    check(response.status === status);
    const text = await readActorResponse(response, authorization.slice('Bearer '.length), signal);
    const { error } = v2ProblemEnvelopeSchema.parse(JSON.parse(text));
    check(error.status === status && error.code === expectedCode);
    return withoutRequestId(error);
  };
  const actorStepUpProblem = async (reviewId, authorization, status = 403) => {
    const code = status === 401 ? 'AUTHENTICATION_REQUIRED' : 'FORBIDDEN';
    const data = await actorHttpProblem(`step-ups/${reviewId}`, authorization, undefined, status, code);
    check(!JSON.stringify(data).includes(reviewId));
    return data;
  };
  const actorReceiptProblem = async (receiptId, authorization, status = 403) => {
    const code = status === 401 ? 'AUTHENTICATION_REQUIRED' : 'FORBIDDEN';
    const data = await actorHttpProblem(`receipts/${receiptId}`, authorization, undefined, status, code);
    check(!JSON.stringify(data).includes(receiptId));
    return data;
  };
  const httpProblem = async (reviewId, authorization, { method = 'GET', action = '', input, origin: requestOrigin } = {}) => {
    const response = await fetch(`${httpProof.origin}/api/v2/authority/step-ups/${reviewId}${action}`, {
      method, redirect: 'error', credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(10_000),
      headers: { authorization, ...(requestOrigin ? { origin: requestOrigin } : {}),
        ...(input === undefined ? {} : { 'content-type': 'application/vnd.project-s.v2+json' }) },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    });
    check(response.headers.get('content-type') === 'application/problem+json');
    check(response.headers.get('cache-control') === 'no-store');
    const text = await readBoundedText(response.body, STEP_UP_REVIEW_RESPONSE_MAX_BYTES, {
      declaredLength: response.headers.get('content-length'), signal: AbortSignal.timeout(10_000),
    });
    const envelope = v2ProblemEnvelopeSchema.parse(JSON.parse(text));
    check(envelope.error.status === response.status &&
      !text.includes('booker@example.invalid') && !text.includes('Synthetic Booker') && !text.includes(authorization));
    const problem = { ...envelope.error };
    delete problem.requestId;
    return problem;
  };
  const profile = { name: '  Synthetic Booker  ', email: '  BOOKER@EXAMPLE.INVALID  ', guestTimeZone: 'America/Halifax' };
  let passed = 0;
  const record = () => { passed += 1; };
  const reauthenticate = (user) => authenticatePrincipal({ authorization: user.authorization,
    requestId: `profile-proof-${randomUUID()}`, transport: 'http', binding, auth: user.browser.auth });
  const reauthenticateActor = (registered) => authenticateActor({ authorization: `Bearer ${registered.credential}`,
    requestId: `preparation-proof-${randomUUID()}`, transport: 'http', binding, rpc });
  const signup = async () => {
    const browser = createPublicClient();
    clients.push(browser);
    const suffix = randomUUID().replaceAll('-', '');
    const account = { email: `profile-proof-${suffix}@example.invalid`, password: `Synthetic-${randomUUID()}-aA1!` };
    const signed = await browser.auth.signUp({
      ...account,
      options: { data: { username: `pp-${suffix.slice(0, 20)}`, full_name: 'Synthetic authority principal', timezone: 'UTC' } },
    });
    // Register a successfully created user for cleanup even if no session was returned.
    if (uuid(signed.data.user?.id)) users.push(signed.data.user.id);
    check(!signed.error && uuid(signed.data.user?.id) && signed.data.session?.access_token);
    const authorization = `Bearer ${signed.data.session.access_token}`;
    const context = await authenticatePrincipal({ authorization, requestId: `profile-proof-${randomUUID()}`,
      transport: 'http', binding, auth: browser.auth });
    check(context.principalId === signed.data.user.id && context.subjectId === signed.data.user.id);
    return { browser, authorization, context, account };
  };
  try {
    if (!approvalStack) {
      stage = 'required private preparation, step-up and receipt schema';
      // The separate approval backend already checks schema and empty state
      // before issuing any trusted client capability.
      assertSyntheticAuthoritySchema(sql);
      stage = 'empty instance before opening the test-only loopback listener';
      check(sql('select count(*) from private.v2_authority_instance;') === '0');
    }
    stage = 'owned PostgREST image and PostgreSQL version';
    const { restImage: image, databaseVersion } = approvalStack ? backend : backend.readVersions();
    check(/^[-a-z\d./:_@]+ sha256:[a-f0-9]{64}$/i.test(image) && /^\d{6}$/.test(databaseVersion));
    stage = 'PostgREST function statement-timeout compatibility';
    await provePostgrestStatementTimeout({ sql, rpc });
    console.log(`PostgREST statement timeout: fixed-delay SQL and RPC controls completed; configured RPC returned 57014; probe functions removed. Image ${image}; PostgreSQL ${databaseVersion}.`);
    if (browserRequested) {
      stage = 'guarded in-memory browser fixture build';
      const { buildStepUpBrowserAssets, buildLocalApprovalDemoBrowserAssets } = await import('./lib/step-up-browser-assets.mjs');
      const browserOptions = {
        supabaseUrl: origin.origin, supabasePublishableKey: anonKey,
      };
      browserAssets = await buildStepUpBrowserAssets(browserOptions);
      if (approvalStack) approvalBrowserAssets = await buildLocalApprovalDemoBrowserAssets(browserOptions);
    }
    const httpOptions = {
      binding,
      auth: { getUser: (token) => { httpAuthCalls += 1; return auth.getUser(token); } },
      rpc: (name, args) => { httpRpcCalls += 1; return rpc(name, args); },
    };
    const readHandler = createStepUpReviewHandler(httpOptions);
    const actionHandler = createStepUpActionHandler(httpOptions);
    const actorRevokeHandler = createActorCredentialRevokeHandler(httpOptions);
    const profileDeleteHandler = createReviewedBookerProfileDeleteHandler(httpOptions);
    const actorStepUpHandler = createDelegatedStepUpHandler({ binding, rpc });
    const actorPrepareHandler = createDelegatedBookingPrepareHandler({ binding, rpc });
    const actorCommitHandler = createDelegatedBookingCommitHandler({ binding, rpc });
    const actorReceiptHandler = createDelegatedBookingReceiptHandler({ binding, rpc });
    const approvalRpc = createLocalApprovalDemoRpc({
      getScope: () => approvalRouteScope,
      rpc: (name, args) => {
        if (name !== 'project_s_get_actor_credential_v2') approvalOperationCalls += 1;
        return httpOptions.rpc(name, args);
      },
    });
    const approvalHttpOptions = { ...httpOptions, rpc: approvalRpc };
    const approvalRoutes = createLocalApprovalDemoRoutes({
      browserAssets: approvalBrowserAssets,
      readReview: createStepUpReviewHandler(approvalHttpOptions),
      decideReview: createStepUpActionHandler(approvalHttpOptions),
      readStepUp: createDelegatedStepUpHandler(approvalHttpOptions),
      prepareBooking: createDelegatedBookingPrepareHandler(approvalHttpOptions),
      commitBooking: createDelegatedBookingCommitHandler(approvalHttpOptions),
      readReceipt: createDelegatedBookingReceiptHandler(approvalHttpOptions),
    });
    const readOwnerTarget = async (request, selected) => {
      const headers = { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' };
      const denied = () => new Response(null, { status: 403, headers });
      const target = selected();
      const origin = request.headers.get('origin');
      if (!target || request.method !== 'GET' || request.url.includes('?') ||
          (origin !== null && origin !== binding.audience)) return denied();
      try {
        const owner = await authenticatePrincipal({ authorization: request.headers.get('authorization'),
          requestId: randomUUID(), transport: 'http', binding, auth });
        if (owner.principalId !== target.principalId || selected() !== target) return denied();
        return Response.json(target.controlTarget, { headers });
      } catch { return denied(); }
    };
    const startListener = approvalStack ? startLocalApprovalHttpListener : startStepUpHttpProof;
    httpProof = await startListener({
      handler: (request) => {
        httpDispatchCalls += 1;
        if (!configured) return new Response('Synthetic proof is not configured.', { status: 503 });
        // The scoped phases exercise the prospective demo routes with no
        // fallback into the broader, automated-only regression proof.
        if (approvalRouteScope !== undefined) return approvalRoutes(request, approvalRouteScope);
        const path = new URL(request.url).pathname;
        if (path === ownerAgentTargetPath) return readOwnerTarget(request, () => ownerAgentTarget);
        if (path === ownerProfileTargetPath) return readOwnerTarget(request, () => ownerProfileTarget);
        if (path.startsWith('/api/v2/authority/actors/')) return actorRevokeHandler(request);
        if (path.startsWith('/api/v2/authority/booker-profiles/')) return profileDeleteHandler(request);
        if (path.startsWith('/api/v2/delegated/step-ups/')) return actorStepUpHandler(request);
        if (path === '/api/v2/delegated/bookings/prepare') return actorPrepareHandler(request);
        if (path === '/api/v2/delegated/bookings') return actorCommitHandler(request);
        if (path.startsWith('/api/v2/delegated/receipts/')) return actorReceiptHandler(request);
        return browserAssets?.handle(request) ??
          (request.method === 'GET' ? readHandler(request) : actionHandler(request));
      },
      dropResponse: (request, response) => {
        const path = new URL(request.url).pathname;
        if (dropProfileDeleteFor && request.method === 'POST' && response.status === 200 &&
            path === `/api/v2/authority/booker-profiles/${dropProfileDeleteFor}/delete`) {
          dropProfileDeleteFor = undefined;
          return true;
        }
        if (dropActorRevokeFor && request.method === 'POST' && response.status === 200 &&
            path === `/api/v2/authority/actors/${dropActorRevokeFor}/revoke`) {
          dropActorRevokeFor = undefined;
          droppedActorRevokeResponses += 1;
          return true;
        }
        if (dropBookingResponse && request.method === 'POST' && response.status === 201 && path === '/api/v2/delegated/bookings') {
          dropBookingResponse = false;
          droppedBookingResponses += 1;
          return true;
        }
        if (dropApprovalFor && request.method === 'POST' && response.status === 200 &&
            path === `/api/v2/authority/step-ups/${dropApprovalFor}/approve`) {
          dropApprovalFor = undefined;
          droppedResponses += 1;
          return true;
        }
        return false;
      },
    });
    // Select the synthetic audience once, before the locked empty-instance
    // insert or any fixture context. Never change an established instance.
    binding.audience = httpProof.origin;
    stage = 'empty synthetic instance configuration';
    sql(`begin; lock table private.v2_authority_instance in exclusive mode;
      do $$begin if exists(select 1 from private.v2_authority_instance) then
        raise exception 'Disposable authority instance is not empty'; end if; end$$;
      insert into private.v2_authority_instance(instance_id,epoch,audience)
      values(${literal(binding.instanceId)},1,${literal(binding.audience)});
      insert into private.v2_booking_epoch_keys(instance_id,epoch) values(${literal(binding.instanceId)},1);
      commit;`);
    configured = true;
    if (approvalStack) {
      stage = 'occupied approval backend refuses an additional admission';
      let refused = false;
      try { await admitLocalApprovalDemoBackend(); }
      catch (error) { refused = /empty authority/.test(error?.message); }
      check(refused && sql(`select count(*) from private.v2_authority_instance
        where instance_id=${literal(binding.instanceId)} and epoch=1;`) === '1');
    }
    stage = 'two independent real Auth signups and principal verification';
    const a = await signup();
    const b = await signup();
    if (approvalStack) finalOwnerAuthorization = a.authorization;
    check(a.context.principalId !== b.context.principalId);
    record();

    stage = 'own profile creation and strict metadata';
    const created = await createReviewedBookerProfile({ context: a.context, input: profile, binding, rpc });
    const other = await createReviewedBookerProfile({ context: b.context, input: profile, binding, rpc });
    check(uuid(created.profileId) && created.profileId !== other.profileId && created.revision === 1);
    check(Object.keys(created).sort().join(',') === 'expiresAt,profileId,reviewedAt,revision');
    record();
    stage = 'normalized private data and exact seven-day lifetime';
    check(sql(`select count(*) from private.v2_booker_profiles where profile_id=${literal(created.profileId)}
      and principal_id=${literal(a.context.principalId)} and instance_id=${literal(binding.instanceId)}
      and epoch=1 and state='active' and name='Synthetic Booker' and email='booker@example.invalid'
      and guest_time_zone='America/Halifax' and expires_at-reviewed_at=interval '168 hours';`) === '1');
    record();

    stage = 'strict input refuses notes and caller-supplied identity before RPC';
    let calls = 0;
    const observedRpc = (name, args) => { calls += 1; return rpc(name, args); };
    await refusal(() => createReviewedBookerProfile({ context: a.context,
      input: { ...profile, notes: 'not accepted' }, binding, rpc: observedRpc }), 'VALIDATION_ERROR', 400);
    await refusal(() => createReviewedBookerProfile({ context: a.context,
      input: { ...profile, principalId: b.context.principalId }, binding, rpc: observedRpc }), 'VALIDATION_ERROR', 400);
    check(calls === 0);
    record();

    stage = 'other principal and unknown profile share one minimal refusal';
    const foreign = await refusal(() => deleteReviewedBookerProfile({ context: b.context,
      profileId: created.profileId, input: { expectedRevision: 1 }, binding, rpc }), 'FORBIDDEN', 403);
    const unknown = await refusal(() => deleteReviewedBookerProfile({ context: b.context,
      profileId: randomUUID(), input: { expectedRevision: 1 }, binding, rpc }), 'FORBIDDEN', 403);
    check(JSON.stringify(foreign) === JSON.stringify(unknown));
    record();

    stage = 'genuine authenticated and anonymous clients cannot invoke controls directly';
    const untrusted = [a.browser, createPublicClient()];
    clients.push(untrusted[1]);
    for (const caller of untrusted) {
      const deniedCreate = await caller.rpc('project_s_create_booker_profile_v2', {
        p_context: a.context, p_profile_id: randomUUID(), p_profile: profile,
      });
      const deniedDelete = await caller.rpc('project_s_delete_booker_profile_v2', {
        p_context: a.context, p_profile_id: created.profileId, p_expected_revision: 1,
      });
      check(deniedCreate.error?.code === '42501' && deniedDelete.error?.code === '42501');
    }
    record();

    stage = 'actor opaque credentials are not principal authentication';
    const actor = await createActorCredential();
    let authCalls = 0;
    await refusal(() => authenticatePrincipal({ authorization: `Bearer ${actor.credential}`,
      requestId: 'profile-proof-actor-denial', transport: 'http', binding,
      auth: { getUser: (...args) => { authCalls += 1; return a.browser.auth.getUser(...args); } } }), 'AUTHENTICATION_REQUIRED', 401);
    check(authCalls === 0);
    record();
    stage = 'invalid account token fails real Auth verification';
    await refusal(() => authenticatePrincipal({ authorization: 'Bearer invalid-synthetic-account-token',
      requestId: 'profile-proof-invalid-auth', transport: 'http', binding, auth: a.browser.auth }), 'AUTHENTICATION_REQUIRED', 401);
    record();

    stage = 'stale instance epoch is denied by the real RPC';
    await refusal(() => createReviewedBookerProfile({ context: { ...a.context, epoch: 2 }, input: profile,
      binding: { ...binding, epoch: 2 }, rpc }), 'AUTHENTICATION_REQUIRED', 401);
    record();
    stage = 'stale delete revision does not remove private data';
    await refusal(() => deleteReviewedBookerProfile({ context: a.context,
      profileId: created.profileId, input: { expectedRevision: 2 }, binding, rpc }), 'VERSION_CONFLICT', 409);
    record();

    stage = 'real authenticated host creates its own synthetic meeting type';
    const host = await b.browser.from('profiles').select('username,full_name')
      .eq('id', b.context.principalId).single();
    check(!host.error && typeof host.data?.username === 'string');
    const meeting = await b.browser.from('meeting_types').insert({
      user_id: b.context.principalId, title: 'Synthetic authority meeting', duration_minutes: 30,
      active: true, minimum_notice_minutes: 0,
    }).select('id').single();
    check(!meeting.error && uuid(meeting.data?.id));
    record();

    stage = 'principal registers an owned live actor credential';
    const clock = Date.now();
    const instantAfter = (minutes) => new Date(clock + minutes * 60_000).toISOString().replace('Z', '000Z');
    const registered = await registerActorCredential({ context: await reauthenticate(a),
      label: 'Synthetic mandate actor', expiresAt: instantAfter(120), binding, rpc });
    if (approvalStack) finalActor = registered;
    const actorClient = actorClientFor(registered.credential);
    const actorContext = await authenticateActor({ authorization: `Bearer ${registered.credential}`,
      requestId: `profile-proof-${randomUUID()}`, transport: 'http', binding, rpc });
    check(actorContext.principalId === a.context.principalId && actorContext.actorId === registered.actorId);
    const policy = {
      actorId: registered.actorId, profileId: created.profileId, profileRevision: 1,
      username: host.data.username, meetingTypeId: meeting.data.id,
      meetingWindowStart: instantAfter(15), meetingWindowEnd: instantAfter(45), maxDurationMinutes: 30,
      notBefore: instantAfter(10), expiresAt: instantAfter(60),
    };
    record();

    stage = 'real local actor MCP process discovers only its four delegated operations';
    actorMcp = startProjectSActorMcpClient({ actorOrigin: httpProof.origin, credential: registered.credential });
    const checkMcpPrivacy = (result) => {
      const text = JSON.stringify(result);
      check(!text.includes(registered.credential) && !text.includes('booker@example.invalid') &&
        !text.includes('Synthetic Booker') && !text.includes(binding.instanceId));
    };
    const discovery = await actorMcp.discover();
    const listing = await actorMcp.listTools();
    checkMcpPrivacy(discovery);
    checkMcpPrivacy(listing);
    check(discovery.supportedVersions.length === 1 &&
      discovery.supportedVersions[0] === PROJECT_S_MCP_PROTOCOL_VERSION &&
      discovery.capabilities.tools.listChanged === false);
    check(listing.tools.map(({ name }) => name).sort().join(',') === [
      'project_s_create_delegated_booking_v2', 'project_s_get_delegated_receipt_v2',
      'project_s_get_delegated_step_up_v2', 'project_s_prepare_delegated_booking_v2',
    ].join(','));
    const callActorMcp = async (tool, input, schema, isError = false) => {
      const result = await actorMcp.callTool(tool, input);
      checkMcpPrivacy(result);
      check(result.isError === isError);
      return schema.parse(result.structuredContent);
    };

    stage = 'owner receives an exact normalized policy review and bounded deadline';
    const reviewStarted = Date.now();
    const reviewed = await createMandateReview({ context: await reauthenticate(a), input: policy, binding, rpc });
    check(uuid(reviewed.reviewId) && reviewed.revision === 1 && /^[a-f0-9]{64}$/.test(reviewed.summaryDigest));
    check(Object.keys(reviewed).sort().join(',') === 'expiresAt,policySummary,reviewId,revision,summaryDigest');
    check(Object.keys(reviewed.policySummary).sort().join(',') ===
      [...Object.keys(policy), 'name', 'email', 'guestTimeZone', 'hostDisplayName', 'meetingTypeTitle'].sort().join(','));
    for (const key of Object.keys(policy)) check(reviewed.policySummary[key] === policy[key]);
    check(reviewed.policySummary.name === 'Synthetic Booker' && reviewed.policySummary.email === 'booker@example.invalid' &&
      reviewed.policySummary.guestTimeZone === 'America/Halifax' &&
      reviewed.policySummary.hostDisplayName === host.data.full_name &&
      reviewed.policySummary.meetingTypeTitle === 'Synthetic authority meeting');
    check(Date.parse(reviewed.expiresAt) > reviewStarted && Date.parse(reviewed.expiresAt) <= Date.now() + 5 * 60_000);
    const approval = { expectedRevision: reviewed.revision, summaryDigest: reviewed.summaryDigest };
    record();

    stage = 'digest mismatch cannot approve a different policy';
    const alteredDigest = `${reviewed.summaryDigest[0] === '0' ? '1' : '0'}${reviewed.summaryDigest.slice(1)}`;
    await refusal(() => approveMandate({ context: a.context, reviewId: reviewed.reviewId,
      input: { ...approval, summaryDigest: alteredDigest }, binding, rpc }), 'VERSION_CONFLICT', 409);
    record();

    stage = 'other principal cannot review or approve owned supporting state';
    await refusal(() => createMandateReview({ context: b.context, input: policy, binding, rpc }), 'FORBIDDEN', 403);
    const foreignReview = await refusal(() => approveMandate({ context: b.context, reviewId: reviewed.reviewId,
      input: approval, binding, rpc }), 'FORBIDDEN', 403);
    const missingReview = await refusal(() => approveMandate({ context: b.context, reviewId: randomUUID(),
      input: approval, binding, rpc }), 'FORBIDDEN', 403);
    check(JSON.stringify(foreignReview) === JSON.stringify(missingReview));
    record();

    stage = 'exact owner approval and retry issue one minimal mandate';
    const approved = await approveMandate({ context: await reauthenticate(a), reviewId: reviewed.reviewId,
      input: approval, binding, rpc });
    const approvedRetry = await approveMandate({ context: await reauthenticate(a), reviewId: reviewed.reviewId,
      input: approval, binding, rpc });
    check(uuid(approved.mandateId) && approved.state === 'active' && approved.revision === 1 &&
      approved.expiresAt === policy.expiresAt && JSON.stringify(approved) === JSON.stringify(approvedRetry));
    check(Object.keys(approved).sort().join(',') === 'expiresAt,issuedAt,mandateId,revision,state');
    const active = await getMandate({ context: await reauthenticate(a), mandateId: approved.mandateId, binding, rpc });
    check(active.mandateId === approved.mandateId && active.state === 'active' && active.revision === 1 && active.remainingUses === 1);
    check(Object.keys(active).sort().join(',') === 'expiresAt,issuedAt,mandateId,remainingUses,revision,state');
    check(sql(`select count(*) from private.v2_mandate_reviews where review_id=${literal(reviewed.reviewId)}
      and instance_id=${literal(binding.instanceId)} and epoch=1 and principal_id=${literal(a.context.principalId)}
      and state='approved' and approved_mandate_id=${literal(approved.mandateId)} and policy_summary is null;`) === '1');
    record();

    stage = 'foreign and unknown mandate controls share one minimal refusal';
    for (const mandateId of [approved.mandateId, randomUUID()]) {
      const invisible = await refusal(() => getMandate({ context: b.context, mandateId, binding, rpc }), 'FORBIDDEN', 403);
      const immutable = await refusal(() => revokeMandate({ context: b.context, mandateId,
        input: { expectedRevision: 1 }, binding, rpc }), 'FORBIDDEN', 403);
      check(JSON.stringify(invisible) === JSON.stringify(foreignReview) && JSON.stringify(immutable) === JSON.stringify(foreignReview));
    }
    record();

    stage = 'authenticated actor cannot act as its principal for any mandate control';
    calls = 0;
    await refusal(() => createMandateReview({ context: actorContext, input: policy, binding, rpc: observedRpc }), 'AUTHENTICATION_REQUIRED', 401);
    await refusal(() => approveMandate({ context: actorContext, reviewId: reviewed.reviewId,
      input: approval, binding, rpc: observedRpc }), 'AUTHENTICATION_REQUIRED', 401);
    await refusal(() => getMandate({ context: actorContext, mandateId: approved.mandateId,
      binding, rpc: observedRpc }), 'AUTHENTICATION_REQUIRED', 401);
    await refusal(() => revokeMandate({ context: actorContext, mandateId: approved.mandateId,
      input: { expectedRevision: 1 }, binding, rpc: observedRpc }), 'AUTHENTICATION_REQUIRED', 401);
    check(calls === 0);
    record();

    stage = 'real anonymous and authenticated clients cannot invoke four mandate RPCs directly';
    for (const caller of untrusted) {
      const direct = [
        ['project_s_create_mandate_review_v2', { p_context: a.context, p_review_id: randomUUID(), p_policy: policy }],
        ['project_s_approve_mandate_v2', { p_context: a.context, p_review_id: reviewed.reviewId,
          p_mandate_id: randomUUID(), p_expected_revision: 1, p_summary_digest: reviewed.summaryDigest }],
        ['project_s_get_mandate_v2', { p_context: a.context, p_mandate_id: approved.mandateId }],
        ['project_s_revoke_mandate_v2', { p_context: a.context, p_mandate_id: approved.mandateId, p_expected_revision: 1 }],
      ];
      for (const [name, args] of direct) {
        const denied = await caller.rpc(name, args);
        check(denied.error?.code === '42501');
      }
    }
    record();

    stage = 'owner revocation and exact retry consume no additional authority or audit';
    await refusal(() => revokeMandate({ context: a.context, mandateId: approved.mandateId,
      input: { expectedRevision: 2 }, binding, rpc }), 'VERSION_CONFLICT', 409);
    const revoked = await revokeMandate({ context: await reauthenticate(a), mandateId: approved.mandateId,
      input: { expectedRevision: 1 }, binding, rpc });
    const revokedRetry = await revokeMandate({ context: await reauthenticate(a), mandateId: approved.mandateId,
      input: { expectedRevision: 1 }, binding, rpc });
    const revokedRead = await getMandate({ context: await reauthenticate(a), mandateId: approved.mandateId, binding, rpc });
    check(revoked.mandateId === approved.mandateId && revoked.state === 'revoked' && revoked.revision === 2 &&
      JSON.stringify(revoked) === JSON.stringify(revokedRetry) && revokedRead.state === 'revoked' && revokedRead.remainingUses === 0);
    record();

    stage = 'owned profile has a second active mandate and a pending private review';
    const secondReview = await createMandateReview({ context: await reauthenticate(a), input: policy, binding, rpc });
    const secondMandate = await approveMandate({ context: await reauthenticate(a), reviewId: secondReview.reviewId,
      input: { expectedRevision: secondReview.revision, summaryDigest: secondReview.summaryDigest }, binding, rpc });
    const pendingReview = await createMandateReview({ context: await reauthenticate(a), input: policy, binding, rpc });
    check(secondMandate.mandateId !== approved.mandateId && pendingReview.reviewId !== secondReview.reviewId);
    check(sql(`select count(*) from private.v2_mandate_reviews where review_id=${literal(pendingReview.reviewId)}
      and instance_id=${literal(binding.instanceId)} and epoch=1 and principal_id=${literal(a.context.principalId)}
      and policy_summary ->> 'email'='booker@example.invalid';`) === '1');
    record();

    stage = 'real saved host schedule exposes three future free slots';
    const monday = new Date();
    monday.setUTCHours(12, 0, 0, 0);
    monday.setUTCDate(monday.getUTCDate() + ((1 - monday.getUTCDay() + 7) % 7 || 7));
    const dateKey = monday.toISOString().slice(0, 10);
    const slots = JSON.parse(sql(`select coalesce(jsonb_agg(jsonb_build_object(
      'startAt',private.v2_mandate_instant(slot_start),'endAt',private.v2_mandate_instant(slot_end))
      order by slot_start),'[]'::jsonb) from (select slot_start,slot_end from private.compute_free_slots_v1(
        ${literal(host.data.username)},${literal(meeting.data.id)},${literal(dateKey)}::date,'UTC',clock_timestamp())
        order by slot_start limit 3) as free_slots;`));
    check(slots.length === 3 && Date.parse(slots[0].startAt) > Date.now() &&
      Date.parse(slots[0].endAt) - Date.parse(slots[0].startAt) === 30 * 60_000 &&
      Date.parse(slots[1].endAt) > Date.parse(slots[0].endAt));
    record();

    stage = 'exact reviewed permission becomes active on the real clock';
    const preparationClock = Date.now();
    const preparationPolicy = {
      ...policy, meetingWindowStart: slots[0].startAt, meetingWindowEnd: slots[0].endAt,
      notBefore: new Date(preparationClock + 6_000).toISOString().replace('Z', '000Z'),
      expiresAt: new Date(preparationClock + 60 * 60_000).toISOString().replace('Z', '000Z'),
    };
    const preparationReview = await createMandateReview({ context: await reauthenticate(a),
      input: preparationPolicy, binding, rpc });
    const preparationMandate = await approveMandate({ context: await reauthenticate(a),
      reviewId: preparationReview.reviewId,
      input: { expectedRevision: preparationReview.revision, summaryDigest: preparationReview.summaryDigest }, binding, rpc });
    check(Date.parse(preparationMandate.issuedAt) <= Date.parse(preparationPolicy.notBefore));
    await waitForPermission(preparationPolicy.notBefore);
    record();

    const preparationInput = {
      mandateId: preparationMandate.mandateId, username: host.data.username,
      meetingTypeId: meeting.data.id, startAt: slots[0].startAt,
    };
    stage = 'real actor HTTP preparation derives exact private-safe no-hold metadata';
    const preparationStarted = Date.now();
    const { data: prepared } = await actorClient.prepareBooking(preparationInput);
    check(uuid(prepared.preparationId) && prepared.notHeld === true);
    check(Object.keys(prepared).sort().join(',') === 'expiresAt,notHeld,preparationId,summary,summaryDigest');
    check(Object.keys(prepared.summary).sort().join(',') ===
      'endAt,guestTimeZone,hostDisplayName,hostTimeZone,meetingTypeId,meetingTypeTitle,startAt,username');
    check(prepared.summary.username === host.data.username && prepared.summary.meetingTypeId === meeting.data.id &&
      prepared.summary.hostDisplayName === host.data.full_name && prepared.summary.meetingTypeTitle === 'Synthetic authority meeting' &&
      prepared.summary.startAt === slots[0].startAt && prepared.summary.endAt === slots[0].endAt &&
      prepared.summary.hostTimeZone === 'UTC' && prepared.summary.guestTimeZone === profile.guestTimeZone);
    check(/^[a-f0-9]{64}$/.test(prepared.summaryDigest) && Date.parse(prepared.expiresAt) > preparationStarted &&
      Date.parse(prepared.expiresAt) <= Date.now() + 10 * 60_000 &&
      Date.parse(prepared.expiresAt) <= Date.parse(preparationMandate.expiresAt));
    record();

    stage = 'same authenticated HTTP intent reconciles original preparation without extending time';
    const { data: preparedRetry } = await actorClient.prepareBooking(preparationInput);
    check(JSON.stringify(preparedRetry) === JSON.stringify(prepared));
    const { data: mcpPrepared } = await callActorMcp(
      'project_s_prepare_delegated_booking_v2', preparationInput, v2PrepareBookingResponseSchema);
    check(JSON.stringify(mcpPrepared) === JSON.stringify(prepared));
    check(sql(`select count(*) from private.v2_delegated_preparations where instance_id=${literal(binding.instanceId)}
      and epoch=1 and principal_id=${literal(a.context.principalId)} and actor_id=${literal(registered.actorId)};`) === '1');
    record();

    stage = 'HTTP preparation outside the mandate creates only a bounded step-up reference';
    const outsideInput = { ...preparationInput, startAt: slots[1].startAt };
    const stepStarted = Date.now();
    const stepped = await actorSdkProblem(() => actorClient.prepareBooking(outsideInput), 428, 'STEP_UP_REQUIRED');
    check(Object.keys(stepped).sort().join(',') === 'code,detail,status,stepUp,title,type');
    const { reviewId, reviewUrl: initialReviewUrl, expiresAt: initialReviewExpiresAt } = stepped.stepUp;
    check(uuid(reviewId) && initialReviewUrl === `${binding.audience}/authority/review#review=${reviewId}`);
    check(Date.parse(initialReviewExpiresAt) > stepStarted && Date.parse(initialReviewExpiresAt) <= Date.now() + 5 * 60_000 &&
      Date.parse(initialReviewExpiresAt) <= Date.parse(preparationMandate.expiresAt));
    const steppedRetry = await actorSdkProblem(() => actorClient.prepareBooking(outsideInput), 428, 'STEP_UP_REQUIRED');
    check(JSON.stringify(steppedRetry) === JSON.stringify(stepped));
    record();

    stage = 'own exact pending step-up review uses the reviewed profile and slot';
    const exactReview = await getStepUpReview({ context: await reauthenticate(a), reviewId, binding, rpc });
    check(Object.keys(exactReview).sort().join(',') === 'differences,exactSummary,expiresAt,reviewId,revision,state,summaryDigest' &&
      exactReview.reviewId === reviewId && exactReview.revision === 1 && exactReview.state === 'pending' &&
      exactReview.expiresAt === initialReviewExpiresAt && /^[a-f0-9]{64}$/.test(exactReview.summaryDigest));
    const { exactSummary, differences } = exactReview;
    check(Object.keys(exactSummary).sort().join(',') ===
      'email,endAt,guestTimeZone,hostDisplayName,hostTimeZone,meetingTypeId,meetingTypeTitle,name,startAt,username');
    check(exactSummary.username === host.data.username && exactSummary.meetingTypeId === meeting.data.id &&
      exactSummary.hostDisplayName === host.data.full_name && exactSummary.meetingTypeTitle === 'Synthetic authority meeting' &&
      exactSummary.startAt === slots[1].startAt && exactSummary.endAt === slots[1].endAt &&
      exactSummary.hostTimeZone === 'UTC' && exactSummary.guestTimeZone === profile.guestTimeZone &&
      exactSummary.name === 'Synthetic Booker' && exactSummary.email === 'booker@example.invalid');
    check(differences.length === 1 && Object.keys(differences[0]).sort().join(',') === 'field,proposed,reviewed' &&
      differences[0].field === 'meeting_window' &&
      differences[0].proposed === `${slots[1].startAt} / ${slots[1].endAt}` &&
      differences[0].reviewed === `${slots[0].startAt} / ${slots[0].endAt}`);
    const exactReviewRetry = await getStepUpReview({ context: await reauthenticate(a), reviewId, binding, rpc });
    check(JSON.stringify(exactReviewRetry) === JSON.stringify(exactReview));
    record();

    stage = 'real owner client crosses HTTP and fresh Auth to the same SQL review';
    const ownerClient = httpClient(a);
    const otherClient = httpClient(b);
    const beforeReadAuth = httpAuthCalls;
    const beforeReadRpc = httpRpcCalls;
    check(JSON.stringify(await ownerClient.getReview(reviewId)) === JSON.stringify(exactReview));
    check(httpAuthCalls === beforeReadAuth + 1 && httpRpcCalls === beforeReadRpc + 1);
    httpRecord();

    stage = 'HTTP other-owner and missing review remain indistinguishable';
    const foreignHttp = await httpProblem(reviewId, b.authorization);
    const missingHttp = await httpProblem(randomUUID(), b.authorization);
    check(foreignHttp.code === 'FORBIDDEN' && foreignHttp.status === 403 &&
      JSON.stringify(foreignHttp) === JSON.stringify(missingHttp));
    check(JSON.stringify(await httpRefusal(() => otherClient.getReview(reviewId), 'unavailable')) ===
      JSON.stringify(await httpRefusal(() => otherClient.getReview(randomUUID()), 'unavailable')));
    httpRecord();

    stage = 'HTTP invalid and actor bearers cannot reach a principal RPC';
    const beforeBadRpc = httpRpcCalls;
    for (const token of ['synthetic-invalid-account-token', registered.credential]) {
      const refusedClient = createStepUpReviewClient({ baseUrl: httpProof.origin, accessToken: token });
      await httpRefusal(() => refusedClient.getReview(reviewId), 'authentication');
      await httpRefusal(() => refusedClient.approve(reviewId,
        { expectedRevision: 1, summaryDigest: exactReview.summaryDigest }), 'authentication');
    }
    check(httpRpcCalls === beforeBadRpc);
    httpRecord();

    stage = 'HTTP browser Origin and client context overrides fail before RPC';
    const beforeOriginAuth = httpAuthCalls;
    const beforeOriginRpc = httpRpcCalls;
    if (approvalStack) {
      // The approval listener rejects hostile transport metadata before the
      // handler, even when the request would otherwise be a valid approval.
      stage = 'isolated approval listener refuses foreign origin and proxy overrides before dispatch';
      const beforeDispatch = httpDispatchCalls;
      const sequence = () => sql(`select event_sequence from private.v2_authority_principals
        where instance_id=${literal(binding.instanceId)} and epoch=1 and principal_id=${literal(a.context.principalId)};`);
      const beforeSequence = sequence();
      for (const [headers, status] of [
        [{ origin: 'https://foreign.example.invalid' }, 403],
        [{ origin: 'null' }, 403],
        [{ origin: binding.audience, forwarded: 'host=foreign.example.invalid' }, 400],
        [{ origin: binding.audience, 'x-forwarded-host': 'foreign.example.invalid' }, 400],
        [{ origin: binding.audience, 'x-forwarded-proto': 'https' }, 400],
        [{ origin: binding.audience, 'x-real-ip': '127.0.0.1' }, 400],
      ]) {
        const signal = AbortSignal.timeout(10_000);
        const response = await fetch(`${httpProof.origin}/api/v2/authority/step-ups/${reviewId}/approve`, {
          method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store', signal,
          headers: { authorization: a.authorization, 'content-type': PROJECT_S_V2_CONTRACT_MEDIA_TYPE, ...headers },
          body: JSON.stringify({ expectedRevision: 1, summaryDigest: exactReview.summaryDigest }),
        });
        check(response.status === status && response.headers.get('content-type') === 'application/json' &&
          response.headers.get('cache-control') === 'no-store' && response.headers.get('x-content-type-options') === 'nosniff' &&
          response.headers.get('referrer-policy') === 'no-referrer' &&
          ![...response.headers.keys()].some((name) => name.startsWith('access-control-')));
        const body = await readBoundedText(response.body, STEP_UP_REVIEW_RESPONSE_MAX_BYTES, { signal });
        check(body === JSON.stringify({ error: 'Synthetic HTTP proof request failed.' }));
      }
      check(httpDispatchCalls === beforeDispatch && httpAuthCalls === beforeOriginAuth && httpRpcCalls === beforeOriginRpc);
      check(sequence() === beforeSequence && sql(`select count(*) from private.v2_step_up_requests
        where review_id=${literal(reviewId)} and state='pending';`) === '1' &&
        sql(`select count(*) from private.v2_step_up_grants where review_id=${literal(reviewId)};`) === '0');
      console.log('Isolated approval listener refused foreign Origin and proxy overrides before dispatch, Auth, RPC or authority changes.');
    } else {
      // Keep the ordinary connected proof's canonical handler-level refusal.
      const foreignOrigin = await httpProblem(reviewId, a.authorization, { origin: 'https://foreign.example.invalid' });
      check(foreignOrigin.code === 'FORBIDDEN' && foreignOrigin.status === 403 &&
        httpAuthCalls === beforeOriginAuth && httpRpcCalls === beforeOriginRpc);
    }
    stage = 'HTTP client context overrides fail before RPC';
    const identityOverride = await httpProblem(reviewId, a.authorization, {
      method: 'POST', action: '/approve', origin: binding.audience,
      input: { expectedRevision: 1, summaryDigest: exactReview.summaryDigest, principalId: b.context.principalId },
    });
    check(identityOverride.code === 'VALIDATION_ERROR' && identityOverride.status === 400 && httpRpcCalls === beforeOriginRpc);
    httpRecord();

    stage = 'HTTP stale revision and digest are real SQL refusals without an approval';
    const unchangedSequence = sql(`select event_sequence from private.v2_authority_principals
      where instance_id=${literal(binding.instanceId)} and epoch=1 and principal_id=${literal(a.context.principalId)};`);
    for (const input of [{ expectedRevision: 2, summaryDigest: exactReview.summaryDigest },
      { expectedRevision: 1, summaryDigest: `${exactReview.summaryDigest[0] === '0' ? '1' : '0'}${exactReview.summaryDigest.slice(1)}` }]) {
      const refused = await httpProblem(reviewId, a.authorization, {
        method: 'POST', action: '/approve', origin: binding.audience, input,
      });
      check(refused.code === 'VERSION_CONFLICT' && refused.status === 409);
    }
    check(sql(`select event_sequence from private.v2_authority_principals
      where instance_id=${literal(binding.instanceId)} and epoch=1 and principal_id=${literal(a.context.principalId)};`) === unchangedSequence);
    check(sql(`select count(*) from private.v2_step_up_grants where review_id=${literal(reviewId)};`) === '0');
    httpRecord();

    if (browserRequested) {
      stage = 'real phone sign-in returns to the same pending review and isolates another account';
      const { startStepUpBrowserProof } = await import('./lib/step-up-browser-proof.mjs');
      browserProof = await startStepUpBrowserProof({
        origin: httpProof.origin, owner: a.account, other: b.account,
        approvalDemo: approvalStack,
        onStage: (label) => { stage = `real browser ${label}`; },
      });
      const beforeRecoveryAuth = httpAuthCalls;
      const beforeRecoveryRpc = httpRpcCalls;
      const ownerSessionCount = () => sql(`select count(*) from auth.sessions
        where user_id=${literal(a.context.principalId)};`);
      await browserProof.recoverRejectedSession({ reviewId, exactReview }, async () => {
        check(ownerSessionCount() === '2');
        const result = await a.browser.auth.signOut({ scope: 'others' });
        check(!result.error && ownerSessionCount() === '1');
        check((await reauthenticate(a)).principalId === a.context.principalId);
      });
      // One rejected browser read never reaches private SQL. The original
      // native principal is still authenticated, and the fresh browser login
      // restores the same request without another grant or authority event.
      check(ownerSessionCount() === '2');
      check(httpAuthCalls === beforeRecoveryAuth + 3 && httpRpcCalls === beforeRecoveryRpc + 2);
      check(sql(`select count(*) from private.v2_step_up_grants where review_id=${literal(reviewId)};`) === '0');
      check(sql(`select count(*) from private.v2_booking_receipts where step_up_review_id=${literal(reviewId)};`) === '0');
      check(sql(`select count(*) from public.bookings where meeting_type_id=${literal(exactSummary.meetingTypeId)}
        and start_time=${literal(exactSummary.startAt)}::timestamptz;`) === '0');
      check(sql(`select event_sequence from private.v2_authority_principals
        where instance_id=${literal(binding.instanceId)} and epoch=1 and principal_id=${literal(a.context.principalId)};`) === unchangedSequence);
      browserPassed += 1;
      await browserProof.inspectPending({ reviewId, exactReview });
      // Navigation, authentication and review never approve a request.
      check(sql(`select count(*) from private.v2_step_up_grants where review_id=${literal(reviewId)};`) === '0');
      check(sql(`select event_sequence from private.v2_authority_principals
        where instance_id=${literal(binding.instanceId)} and epoch=1 and principal_id=${literal(a.context.principalId)};`) === unchangedSequence);
      browserPassed += 1;
    }

    stage = 'authenticated actor cannot read its principal exact review';
    calls = 0;
    await refusal(async () => getStepUpReview({ context: await reauthenticateActor(registered),
      reviewId, binding, rpc: observedRpc }), 'AUTHENTICATION_REQUIRED', 401);
    check(calls === 0);
    record();

    stage = 'real other principal and missing step-up review share one refusal';
    const otherPrincipal = await reauthenticate(b);
    const foreignStepUp = await refusal(() => getStepUpReview({ context: otherPrincipal, reviewId, binding, rpc }),
      'FORBIDDEN', 403);
    const missingStepUp = await refusal(() => getStepUpReview({ context: otherPrincipal, reviewId: randomUUID(), binding, rpc }),
      'FORBIDDEN', 403);
    check(JSON.stringify(foreignStepUp) === JSON.stringify(missingStepUp));
    record();

    stage = 'real anonymous and authenticated clients cannot invoke the exact review RPC';
    for (const caller of untrusted) {
      const denied = await caller.rpc('project_s_get_step_up_review_v2', {
        p_context: await reauthenticate(a), p_review_id: reviewId,
      });
      check(denied.error?.code === '42501' && denied.data === null);
    }
    record();

    stage = 'principal context and extra actor-selected profile fields cannot prepare';
    calls = 0;
    await refusal(() => prepareDelegatedBooking({ context: a.context, input: preparationInput, binding, rpc: observedRpc }),
      'AUTHENTICATION_REQUIRED', 401);
    await refusal(async () => prepareDelegatedBooking({ context: await reauthenticateActor(registered),
      input: { ...preparationInput, booker: { name: 'Synthetic Override', email: 'override@example.invalid' } },
      binding, rpc: observedRpc }), 'VALIDATION_ERROR', 400);
    check(calls === 0);
    await actorHttpProblem('bookings/prepare', a.authorization, preparationInput, 401, 'AUTHENTICATION_REQUIRED');
    record();

    stage = 'real other-principal actor and mismatched credential binding cannot prepare';
    const otherActor = await registerActorCredential({ context: await reauthenticate(b), label: 'Synthetic other-principal actor',
      expiresAt: new Date(Date.now() + 60 * 60_000).toISOString().replace('Z', '000Z'), binding, rpc });
    const foreignActorAuthorization = `Bearer ${otherActor.credential}`;
    const otherActorContext = await reauthenticateActor(otherActor);
    const foreignPreparation = await refusal(() => prepareDelegatedBooking({ context: otherActorContext,
      input: preparationInput, binding, rpc }), 'FORBIDDEN', 403);
    const missingPreparation = await refusal(() => prepareDelegatedBooking({ context: otherActorContext,
      input: { ...preparationInput, mandateId: randomUUID() }, binding, rpc }), 'FORBIDDEN', 403);
    check(JSON.stringify(foreignPreparation) === JSON.stringify(missingPreparation));
    await refusal(async () => prepareDelegatedBooking({ context: { ...await reauthenticateActor(registered), actorId: randomUUID() },
      input: preparationInput, binding, rpc }), 'AUTHENTICATION_REQUIRED', 401);
    const hiddenHttp = await actorHttpProblem('bookings/prepare', foreignActorAuthorization, preparationInput, 403, 'FORBIDDEN');
    const absentHttp = await actorHttpProblem('bookings/prepare', foreignActorAuthorization,
      { ...preparationInput, mandateId: randomUUID() }, 403, 'FORBIDDEN');
    check(JSON.stringify(hiddenHttp) === JSON.stringify(absentHttp) &&
      !JSON.stringify(hiddenHttp).includes(preparationInput.mandateId));
    record();

    stage = 'real anonymous and authenticated clients cannot invoke delegated preparation RPC';
    for (const caller of untrusted) {
      const denied = await caller.rpc('project_s_prepare_delegated_booking_v2', {
        p_context: await reauthenticateActor(registered), p_preparation_id: randomUUID(), p_step_up_id: randomUUID(),
        p_request: preparationInput,
      });
      check(denied.error?.code === '42501');
    }
    record();

    stage = 'preparation and escalation reserve no slot and spend no booking budget';
    const unused = await getMandate({ context: await reauthenticate(a), mandateId: preparationMandate.mandateId, binding, rpc });
    check(unused.state === 'active' && unused.remainingUses === 1);
    check(sql(`select count(*) from public.bookings where user_id=${literal(b.context.principalId)};`) === '0');
    check(sql(`select count(*) from private.compute_free_slots_v1(${literal(host.data.username)},
      ${literal(meeting.data.id)},${literal(dateKey)}::date,'UTC',clock_timestamp())
      where slot_start in (${literal(slots[0].startAt)}::timestamptz, ${literal(slots[1].startAt)}::timestamptz);`) === '2');
    check(sql(`select count(*) from private.v2_step_up_requests where instance_id=${literal(binding.instanceId)}
      and epoch=1 and principal_id=${literal(a.context.principalId)} and actor_id=${literal(registered.actorId)};`) === '1');
    check(sql(`select count(*) from private.v2_step_up_grants where instance_id=${literal(binding.instanceId)}
      and epoch=1 and review_id=${literal(reviewId)};`) === '0');
    check(sql(`select count(*) from (
      select to_jsonb(p) as payload from private.v2_delegated_preparations p where instance_id=${literal(binding.instanceId)} and epoch=1
      union all select to_jsonb(s) from private.v2_step_up_requests s where instance_id=${literal(binding.instanceId)} and epoch=1
      ) as owned where payload::text like '%booker@example.invalid%' or payload::text like '%Synthetic Booker%';`) === '0');
    record();

    const stepUpApproval = { expectedRevision: exactReview.revision, summaryDigest: exactReview.summaryDigest };
    stage = 'step-up approval requires the exact reviewed digest';
    await refusal(async () => approveStepUpReview({ context: await reauthenticate(a), reviewId,
      input: { ...stepUpApproval, summaryDigest: `${stepUpApproval.summaryDigest[0] === '0' ? '1' : '0'}${stepUpApproval.summaryDigest.slice(1)}` },
      binding, rpc }), 'VERSION_CONFLICT', 409);
    record();

    stage = 'actor context cannot approve or revoke a principal step-up request';
    calls = 0;
    const approvingActor = await reauthenticateActor(registered);
    await refusal(() => approveStepUpReview({ context: approvingActor, reviewId, input: stepUpApproval,
      binding, rpc: observedRpc }), 'AUTHENTICATION_REQUIRED', 401);
    await refusal(() => revokeStepUpReview({ context: approvingActor, reviewId, input: { expectedRevision: 1 },
      binding, rpc: observedRpc }), 'AUTHENTICATION_REQUIRED', 401);
    check(calls === 0);
    record();

    stage = 'foreign and missing step-up controls share one minimal refusal';
    for (const hiddenReview of [reviewId, randomUUID()]) {
      const hiddenApproval = await refusal(async () => approveStepUpReview({ context: await reauthenticate(b),
        reviewId: hiddenReview, input: stepUpApproval, binding, rpc }), 'FORBIDDEN', 403);
      const hiddenRevocation = await refusal(async () => revokeStepUpReview({ context: await reauthenticate(b),
        reviewId: hiddenReview, input: { expectedRevision: 1 }, binding, rpc }), 'FORBIDDEN', 403);
      check(JSON.stringify(hiddenApproval) === JSON.stringify(hiddenRevocation));
    }
    record();

    stage = 'anonymous and authenticated clients cannot invoke step-up approval or revocation RPCs directly';
    for (const caller of untrusted) {
      const directApproval = await caller.rpc('project_s_approve_step_up_v2', {
        p_context: await reauthenticate(a), p_review_id: reviewId,
        p_preparation_id: randomUUID(), p_grant_id: randomUUID(),
        p_expected_revision: 1, p_summary_digest: stepUpApproval.summaryDigest,
      });
      const directRevoke = await caller.rpc('project_s_revoke_step_up_v2', {
        p_context: await reauthenticate(a), p_review_id: reviewId, p_expected_revision: 1,
      });
      check(directApproval.error?.code === '42501' && directRevoke.error?.code === '42501');
    }
    record();

    stage = 'exact approval replaces the original mandate with one fresh bounded preparation';
    const stepUpApprovalStarted = Date.now();
    dropApprovalFor = reviewId;
    const beforeLostAuth = httpAuthCalls;
    const beforeLostRpc = httpRpcCalls;
    await httpRefusal(() => ownerClient.approve(reviewId, stepUpApproval), 'uncertain');
    check(droppedResponses === 1 && dropApprovalFor === undefined &&
      httpAuthCalls === beforeLostAuth + 1 && httpRpcCalls === beforeLostRpc + 1);
    const committedApproval = JSON.parse(sql(`select jsonb_build_object('preparationId',p.preparation_id,
      'expiresAt',private.v2_mandate_instant(p.expires_at))
      from private.v2_step_up_grants g join private.v2_step_up_preparations p on p.grant_id=g.grant_id
      where g.review_id=${literal(reviewId)} and g.instance_id=${literal(binding.instanceId)} and g.epoch=1
      and g.principal_id=${literal(a.context.principalId)};`));
    const lostSequence = sql(`select event_sequence from private.v2_authority_principals
      where instance_id=${literal(binding.instanceId)} and epoch=1 and principal_id=${literal(a.context.principalId)};`);
    const stepUpApproved = await ownerClient.approve(reviewId, stepUpApproval);
    check(stepUpApproved.preparationId === committedApproval.preparationId && stepUpApproved.expiresAt === committedApproval.expiresAt);
    check(httpAuthCalls === beforeLostAuth + 2 && httpRpcCalls === beforeLostRpc + 2);
    check(sql(`select event_sequence from private.v2_authority_principals
      where instance_id=${literal(binding.instanceId)} and epoch=1 and principal_id=${literal(a.context.principalId)};`) === lostSequence);
    httpRecord();
    check(Object.keys(stepUpApproved).sort().join(',') === 'expiresAt,preparationId,reviewId,state' &&
      stepUpApproved.reviewId === reviewId && stepUpApproved.state === 'approved' && uuid(stepUpApproved.preparationId) &&
      stepUpApproved.preparationId !== prepared.preparationId);
    check(Date.parse(stepUpApproved.expiresAt) > stepUpApprovalStarted &&
      Date.parse(stepUpApproved.expiresAt) <= Date.now() + 5 * 60_000 &&
      Date.parse(stepUpApproved.expiresAt) <= Date.parse(preparationMandate.expiresAt));
    const replacedMandate = await getMandate({ context: await reauthenticate(a), mandateId: preparationMandate.mandateId, binding, rpc });
    check(replacedMandate.state === 'revoked' && replacedMandate.revision === 2 && replacedMandate.remainingUses === 0);
    check(sql(`select count(*) from private.v2_step_up_grants g join private.v2_step_up_preparations p
      on (p.instance_id,p.epoch,p.principal_id,p.grant_id)=(g.instance_id,g.epoch,g.principal_id,g.grant_id)
      where g.review_id=${literal(reviewId)} and g.instance_id=${literal(binding.instanceId)} and g.epoch=1
      and g.principal_id=${literal(a.context.principalId)} and g.actor_id=${literal(registered.actorId)}
      and g.state='active' and g.revision=1 and p.state='pending'
      and p.preparation_id=${literal(stepUpApproved.preparationId)} and p.provider='principal_step_up' and p.provider_version=1
      and p.expires_at=g.expires_at and p.expires_at=${literal(stepUpApproved.expiresAt)}::timestamptz;`) === '1');
    check(sql(`select count(*) from private.v2_delegated_preparations where preparation_id=${literal(prepared.preparationId)}
      and state='invalidated' and summary is null;`) === '1');
    record();

    stage = 'exact step-up approval retry preserves the original preparation expiry and event sequence';
    const approvedSequence = sql(`select event_sequence from private.v2_authority_principals
      where instance_id=${literal(binding.instanceId)} and epoch=1 and principal_id=${literal(a.context.principalId)};`);
    const stepUpApprovalRetry = await approveStepUpReview({ context: await reauthenticate(a), reviewId,
      input: stepUpApproval, binding, rpc });
    check(JSON.stringify(stepUpApproved) === JSON.stringify(stepUpApprovalRetry));
    check(sql(`select event_sequence from private.v2_authority_principals
      where instance_id=${literal(binding.instanceId)} and epoch=1 and principal_id=${literal(a.context.principalId)};`) === approvedSequence);
    check(sql(`select count(*) from private.v2_step_up_grants where review_id=${literal(reviewId)};`) === '1');
    record();

    stage = 'approved step-up revocation invalidates the replacement and exact retry creates no event';
    const revokedStepUp = await revokeStepUpReview({ context: await reauthenticate(a), reviewId,
      input: { expectedRevision: 2 }, binding, rpc });
    const revokedStepUpRetry = await revokeStepUpReview({ context: await reauthenticate(a), reviewId,
      input: { expectedRevision: 2 }, binding, rpc });
    check(revokedStepUp.reviewId === reviewId && revokedStepUp.state === 'revoked' && revokedStepUp.revision === 3 &&
      JSON.stringify(revokedStepUp) === JSON.stringify(revokedStepUpRetry));
    check(sql(`select count(*) from private.v2_step_up_grants g join private.v2_step_up_preparations p
      on p.grant_id=g.grant_id where g.review_id=${literal(reviewId)} and g.state='revoked'
      and p.state='invalidated' and p.summary is null;`) === '1');
    await refusal(async () => approveStepUpReview({ context: await reauthenticate(a), reviewId,
      input: stepUpApproval, binding, rpc }), 'VERSION_CONFLICT', 409);
    record();

    const createPendingStepUp = async (
      startAt = outsideInput.startAt,
      requestApproval = async (input) =>
        (await actorSdkProblem(() => actorClient.prepareBooking(input), 428, 'STEP_UP_REQUIRED')).stepUp,
    ) => {
      const nextPolicy = { ...preparationPolicy,
        notBefore: new Date(Date.now() + 6_000).toISOString().replace('Z', '000Z') };
      const nextReview = await createMandateReview({ context: await reauthenticate(a), input: nextPolicy, binding, rpc });
      const nextMandate = await approveMandate({ context: await reauthenticate(a), reviewId: nextReview.reviewId,
        input: { expectedRevision: nextReview.revision, summaryDigest: nextReview.summaryDigest }, binding, rpc });
      await waitForPermission(nextPolicy.notBefore);
      const nextInput = { ...outsideInput, startAt, mandateId: nextMandate.mandateId };
      const stepUp = await requestApproval(nextInput);
      const nextExact = await getStepUpReview({ context: await reauthenticate(a), reviewId: stepUp.reviewId, binding, rpc });
      check(nextExact.expiresAt === stepUp.expiresAt && nextExact.exactSummary.startAt === startAt);
      return { mandate: nextMandate, input: nextInput, exact: nextExact, stepUp };
    };

    const readyApprovalRoutes = () => ({
      origin: httpProof.origin, ownerPrincipalId: a.context.principalId, actorId: registered.actorId,
    });
    stage = 'pending step-up revocation is idempotent and leaves original authority active';
    if (approvalStack) approvalRouteScope = readyApprovalRoutes();
    const linkedStepUp = await createPendingStepUp();
    if (approvalRouteScope) Object.assign(approvalRouteScope, {
      reviewId: linkedStepUp.exact.reviewId, reviewRevision: linkedStepUp.exact.revision,
    });
    if (browserProof) {
      stage = 'real desktop keyboard declines the exact pending request';
      await browserProof.decline({ reviewId: linkedStepUp.exact.reviewId, exactReview: linkedStepUp.exact });
      check(sql(`select count(*) from private.v2_step_up_requests
        where review_id=${literal(linkedStepUp.exact.reviewId)} and state='revoked' and revision=2;`) === '1');
      check(sql(`select count(*) from private.v2_step_up_grants where review_id=${literal(linkedStepUp.exact.reviewId)};`) === '0');
      browserPassed += 1;
    }
    const beforeDeclineAuth = httpAuthCalls;
    const pendingStepRevoke = await ownerClient.decline(linkedStepUp.exact.reviewId, { expectedRevision: 1 });
    const pendingStepRevokeRetry = await ownerClient.decline(linkedStepUp.exact.reviewId, { expectedRevision: 1 });
    check(httpAuthCalls === beforeDeclineAuth + 2);
    check(pendingStepRevoke.state === 'revoked' && pendingStepRevoke.revision === 2 &&
      JSON.stringify(pendingStepRevoke) === JSON.stringify(pendingStepRevokeRetry));
    const pendingOriginal = await getMandate({ context: await reauthenticate(a), mandateId: linkedStepUp.mandate.mandateId, binding, rpc });
    check(pendingOriginal.state === 'active' && pendingOriginal.remainingUses === 1);
    approvalRouteScope = undefined;
    httpRecord();
    record();

    stage = 'revoking the original superseded mandate closes its unused replacement';
    const linkedRequest = await prepareDelegatedBooking({ context: await reauthenticateActor(registered),
      input: linkedStepUp.input, binding, rpc });
    check(linkedRequest.kind === 'step_up_required' && linkedRequest.stepUp.reviewId !== linkedStepUp.exact.reviewId);
    const linkedExact = await getStepUpReview({ context: await reauthenticate(a), reviewId: linkedRequest.stepUp.reviewId, binding, rpc });
    const linkedApproved = await approveStepUpReview({ context: await reauthenticate(a), reviewId: linkedExact.reviewId,
      input: { expectedRevision: linkedExact.revision, summaryDigest: linkedExact.summaryDigest }, binding, rpc });
    const linkedRevoked = await revokeMandate({ context: await reauthenticate(a), mandateId: linkedStepUp.mandate.mandateId,
      input: { expectedRevision: 1 }, binding, rpc });
    const linkedRevokedRetry = await revokeMandate({ context: await reauthenticate(a), mandateId: linkedStepUp.mandate.mandateId,
      input: { expectedRevision: 1 }, binding, rpc });
    check(linkedRevoked.state === 'revoked' && linkedRevoked.revision === 2 &&
      JSON.stringify(linkedRevoked) === JSON.stringify(linkedRevokedRetry));
    check(sql(`select count(*) from private.v2_step_up_grants g join private.v2_step_up_preparations p
      on p.grant_id=g.grant_id where g.review_id=${literal(linkedExact.reviewId)} and g.state='revoked'
      and p.preparation_id=${literal(linkedApproved.preparationId)} and p.state='invalidated' and p.summary is null;`) === '1');
    record();

    stage = 'the original actor receives the same expired approval refusal across clients';
    const expiringStepUp = await createPendingStepUp(slots[1].startAt);
    const expiringReviewId = expiringStepUp.exact.reviewId;
    const expiringApproval = await ownerClient.approve(expiringReviewId, {
      expectedRevision: expiringStepUp.exact.revision, summaryDigest: expiringStepUp.exact.summaryDigest,
    });
    const { data: expiringStatus } = await actorClient.getStepUp(expiringReviewId);
    check(expiringStatus.state === 'approved' && expiringStatus.preparationId === expiringApproval.preparationId);
    const expiredInput = { preparationId: expiringStatus.preparationId, idempotencyKey: randomUUID() };
    const issuerScope = `instance_id=${literal(binding.instanceId)} and epoch=1 and principal_id=${literal(a.context.principalId)}`;
    // Backdate only the matching approval's expiry in this disposable fixture.
    check(sql(`with expired_grant as (
      update private.v2_step_up_grants set expires_at=issued_at+interval '1 microsecond'
        where ${issuerScope} and review_id=${literal(expiringReviewId)} and state='active'
        returning grant_id,expires_at
    ), expired_preparation as (
      update private.v2_step_up_preparations p set expires_at=g.expires_at from expired_grant g
        where p.grant_id=g.grant_id and p.preparation_id=${literal(expiredInput.preparationId)} and p.state='pending'
        returning p.expires_at
    ) select count(*) from expired_preparation where expires_at<clock_timestamp();`) === '1');
    check(sql(`select count(*) from private.v2_mandates where ${issuerScope}
      and mandate_id=${literal(expiringStepUp.mandate.mandateId)} and expires_at>clock_timestamp();`) === '1');
    const beforeExpiredRefusal = sql(`select event_sequence from private.v2_authority_principals where ${issuerScope};`);
    check(Number(beforeExpiredRefusal) > 0);

    const expiredHttp = await actorHttpProblem('bookings', `Bearer ${registered.credential}`, expiredInput,
      409, 'PREPARATION_STALE');
    const expiredSdk = await actorSdkProblem(() => actorClient.createBooking(expiredInput), 409, 'PREPARATION_STALE');
    const { error: expiredMcp } = await callActorMcp(
      'project_s_create_delegated_booking_v2', expiredInput, v2ProblemEnvelopeSchema, true);
    check(Object.keys(expiredHttp).sort().join(',') === 'code,detail,status,title,type' &&
      expiredHttp.detail === 'The prepared booking is no longer current.');
    check(JSON.stringify(expiredSdk) === JSON.stringify(expiredHttp) &&
      JSON.stringify(withoutRequestId(expiredMcp)) === JSON.stringify(expiredHttp));
    check(sql(`select count(*) from public.bookings where user_id=${literal(b.context.principalId)};`) === '0');
    check(sql(`select count(*) from private.v2_booking_receipts where ${issuerScope}
      and mandate_id=${literal(expiringStepUp.mandate.mandateId)};`) === '0');
    check(sql(`select count(*) from private.v2_step_up_grants g join private.v2_step_up_preparations p using (grant_id)
      where p.preparation_id=${literal(expiredInput.preparationId)} and g.state='active' and p.state='pending'
      and g.expires_at=p.expires_at and p.expires_at<clock_timestamp();`) === '1');
    check(sql(`select event_sequence from private.v2_authority_principals where ${issuerScope};`) === beforeExpiredRefusal);
    httpRecord();
    record();

    stage = 'approve a competing exact preparation for the slot before any commit';
    // Keep this distinct replacement for both the lost-slot and existing
    // profile-dependent deletion proof, without adding any authority events.
    const deletionStepUp = await createPendingStepUp(slots[2].startAt);
    const deletionApproved = await approveStepUpReview({ context: await reauthenticate(a), reviewId: deletionStepUp.exact.reviewId,
      input: { expectedRevision: deletionStepUp.exact.revision, summaryDigest: deletionStepUp.exact.summaryDigest }, binding, rpc });
    check(sql(`select count(*) from private.v2_step_up_grants where review_id=${literal(deletionStepUp.exact.reviewId)}
      and instance_id=${literal(binding.instanceId)} and epoch=1 and principal_id=${literal(a.context.principalId)} and state='active';`) === '1');
    check(sql(`select count(*) from public.bookings where user_id=${literal(b.context.principalId)};`) === '0');
    record();

    stage = 'local actor MCP requests the same approval link used by the browser';
    if (approvalStack) approvalRouteScope = readyApprovalRoutes();
    const bookingStepUp = await createPendingStepUp(slots[2].startAt, async (input) => {
      const { error } = await callActorMcp(
        'project_s_prepare_delegated_booking_v2', input, v2ProblemEnvelopeSchema, true);
      check(error.code === 'STEP_UP_REQUIRED' && error.status === 428 && error.stepUp);
      return error.stepUp;
    });
    const { reviewId: bookingReviewId, reviewUrl, expiresAt: reviewExpiresAt } = bookingStepUp.stepUp;
    if (approvalRouteScope) Object.assign(approvalRouteScope, {
      reviewId: bookingReviewId, reviewRevision: bookingStepUp.exact.revision,
    });
    check(reviewUrl === `${httpProof.origin}/authority/review#review=${bookingReviewId}`);
    const sdkStepUp = await actorSdkProblem(() => actorClient.prepareBooking(bookingStepUp.input), 428, 'STEP_UP_REQUIRED');
    check(JSON.stringify(sdkStepUp.stepUp) === JSON.stringify(bookingStepUp.stepUp));

    if (approvalStack) {
      stage = 'isolated demo routes refuse unselected references and excluded proof routes';
      const beforeOperations = approvalOperationCalls;
      const beforeAuthCalls = httpAuthCalls;
      const beforeRpcCalls = httpRpcCalls;
      const loginShell = async (reference) => {
        const returnTo = `/authority/review#review=${reference}`;
        const signal = AbortSignal.timeout(10_000);
        const login = await fetch(`${httpProof.origin}/login?${new URLSearchParams({ returnTo })}`, {
          redirect: 'error', credentials: 'omit', signal,
        });
        check(login.status === 200 && login.headers.get('content-type') === 'text/html; charset=utf-8');
        return readBoundedText(login.body, STEP_UP_REVIEW_RESPONSE_MAX_BYTES, { signal });
      };
      check(await loginShell(bookingReviewId) === await loginShell(randomUUID()));
      for (const path of [ownerAgentTargetPath, ownerProfileTargetPath, '/dashboard', '/login']) {
        const response = await fetch(`${httpProof.origin}${path}`, {
          redirect: 'error', credentials: 'omit', signal: AbortSignal.timeout(10_000),
          headers: { authorization: a.authorization },
        });
        check(response.status === 404 && response.headers.get('cache-control') === 'no-store' && await response.text() === '');
      }
      check(httpAuthCalls === beforeAuthCalls && httpRpcCalls === beforeRpcCalls);
      const otherReview = deletionStepUp.exact.reviewId;
      const unselected = await httpProblem(otherReview, a.authorization);
      const foreign = await httpProblem(bookingReviewId, b.authorization);
      check(unselected.code === 'FORBIDDEN' && JSON.stringify(unselected) === JSON.stringify(foreign));
      await actorStepUpProblem(otherReview, `Bearer ${registered.credential}`);
      await actorReceiptProblem(randomUUID(), `Bearer ${registered.credential}`);
      check(approvalOperationCalls === beforeOperations);
    }

    stage = 'requesting actor receives only its pending continuation status';
    const { data: pendingStatus } = await actorClient.getStepUp(bookingReviewId);
    const { data: mcpPending } = await callActorMcp(
      'project_s_get_delegated_step_up_v2', { reviewId: bookingReviewId }, v2DelegatedStepUpResponseSchema);
    check(JSON.stringify(mcpPending) === JSON.stringify(pendingStatus));
    check(pendingStatus.state === 'pending' && pendingStatus.reviewId === bookingReviewId && pendingStatus.expiresAt === reviewExpiresAt &&
      Object.keys(pendingStatus).sort().join(',') === 'expiresAt,reviewId,state');
    const foreignStatus = await actorStepUpProblem(bookingReviewId, foreignActorAuthorization);
    const absentStatus = await actorStepUpProblem(randomUUID(), foreignActorAuthorization);
    check(JSON.stringify(foreignStatus) === JSON.stringify(absentStatus));
    await actorStepUpProblem(bookingReviewId, a.authorization, 401);
    let browserOriginalApproval;
    if (browserProof) {
      stage = 'real browser approval commits before its response is lost';
      dropApprovalFor = bookingReviewId;
      const beforeBrowserDrop = droppedResponses;
      const attempt = await browserProof.approveLost({
        reviewId: bookingReviewId, reviewUrl, exactReview: bookingStepUp.exact,
      });
      check(droppedResponses === beforeBrowserDrop + 1 && dropApprovalFor === undefined);
      const beforeRetry = sql(`select jsonb_build_object('preparationId',p.preparation_id,
        'expiresAt',private.v2_mandate_instant(p.expires_at),'sequence',a.event_sequence)::text
        from private.v2_step_up_grants g join private.v2_step_up_preparations p on p.grant_id=g.grant_id
        join private.v2_authority_principals a
          on (a.instance_id,a.epoch,a.principal_id)=(g.instance_id,g.epoch,g.principal_id)
        where g.review_id=${literal(bookingReviewId)} and g.state='active';`);
      check(beforeRetry.length > 0);
      browserOriginalApproval = JSON.parse(beforeRetry);
      stage = 'same mounted browser retries without another grant or event';
      await attempt.retryApproval();
      const afterRetry = sql(`select jsonb_build_object('preparationId',p.preparation_id,
        'expiresAt',private.v2_mandate_instant(p.expires_at),'sequence',a.event_sequence)::text
        from private.v2_step_up_grants g join private.v2_step_up_preparations p on p.grant_id=g.grant_id
        join private.v2_authority_principals a
          on (a.instance_id,a.epoch,a.principal_id)=(g.instance_id,g.epoch,g.principal_id)
        where g.review_id=${literal(bookingReviewId)} and g.state='active';`);
      check(afterRetry === beforeRetry && sql(`select count(*) from private.v2_step_up_grants
        where review_id=${literal(bookingReviewId)};`) === '1');
      check(sql(`select count(*) from public.bookings where user_id=${literal(b.context.principalId)};`) === '0');
      await attempt.finish();
      const issuerReplay = await approveStepUpReview({ context: await reauthenticate(a), reviewId: bookingReviewId,
        input: { expectedRevision: bookingStepUp.exact.revision, summaryDigest: bookingStepUp.exact.summaryDigest },
        binding, rpc });
      check(issuerReplay.preparationId === browserOriginalApproval.preparationId &&
        issuerReplay.expiresAt === browserOriginalApproval.expiresAt);
      browserPassed += 1;
    }
    if (!browserProof) {
      // Exercise the same actor path during the native-only proof. The result
      // of human approval never supplies an ID to the actor's commit input.
      await approveStepUpReview({ context: await reauthenticate(a), reviewId: bookingReviewId,
        input: { expectedRevision: bookingStepUp.exact.revision, summaryDigest: bookingStepUp.exact.summaryDigest },
        binding, rpc });
    }
    if (approvalStack) {
      stage = 'demo decline route refuses a post-approval revocation';
      const beforeOperations = approvalOperationCalls;
      const deniedRevoke = await httpProblem(bookingReviewId, a.authorization, {
        method: 'POST', action: '/revoke', input: { expectedRevision: bookingStepUp.exact.revision + 1 },
      });
      check(deniedRevoke.code === 'FORBIDDEN' && approvalOperationCalls === beforeOperations);
    }
    stage = 'original actor retrieves the approved preparation through its own HTTP request';
    const { data: approvedStatus } = await actorClient.getStepUp(bookingReviewId);
    check(approvedStatus.state === 'approved' && approvedStatus.reviewId === bookingReviewId &&
      Object.keys(approvedStatus).sort().join(',') === 'expiresAt,preparationId,reviewId,state');
    if (browserOriginalApproval) {
      check(approvedStatus.preparationId === browserOriginalApproval.preparationId &&
        approvedStatus.expiresAt === browserOriginalApproval.expiresAt);
    }
    const { data: secondRead } = await actorClient.getStepUp(bookingReviewId);
    const { data: mcpApproved } = await callActorMcp(
      'project_s_get_delegated_step_up_v2', { reviewId: bookingReviewId }, v2DelegatedStepUpResponseSchema);
    check(JSON.stringify(secondRead) === JSON.stringify(approvedStatus) &&
      JSON.stringify(mcpApproved) === JSON.stringify(approvedStatus));

    stage = 'original actor commits over HTTP and loses the response after the write';
    const bookingInput = { preparationId: approvedStatus.preparationId, idempotencyKey: randomUUID() };
    dropBookingResponse = true;
    let lostResponse;
    try { await actorClient.createBooking(bookingInput); }
    catch (error) { lostResponse = error; }
    check(lostResponse instanceof ProjectSTransportError && droppedBookingResponses === 1 && !dropBookingResponse);
    const committedReceiptId = sql(`select receipt_id from private.v2_booking_receipts
      where instance_id=${literal(binding.instanceId)} and epoch=1
      and preparation_id=${literal(bookingInput.preparationId)};`);
    check(uuid(committedReceiptId));
    if (approvalRouteScope) approvalRouteScope.receiptId = committedReceiptId;

    stage = 'exact retry through local actor MCP recovers the original SDK booking';
    const { data: mcpRetry } = await callActorMcp(
      'project_s_create_delegated_booking_v2', bookingInput, v2CreateBookingResponseSchema);
    const { data: receipt } = await actorClient.createBooking(bookingInput);
    check(JSON.stringify(mcpRetry) === JSON.stringify(receipt));
    check(receipt.receiptId === committedReceiptId && receipt.booking.startAt === slots[2].startAt &&
      receipt.booking.endAt === slots[2].endAt && receipt.booking.guestTimeZone === 'America/Halifax');
    const { data: readReceipt } = await actorClient.getReceipt(receipt.receiptId);
    const { data: mcpReceipt } = await callActorMcp(
      'project_s_get_delegated_receipt_v2', { receiptId: receipt.receiptId }, v2CreateBookingResponseSchema);
    check(JSON.stringify(receipt) === JSON.stringify(readReceipt) &&
      JSON.stringify(receipt) === JSON.stringify(mcpReceipt));
    const foreignReceipt = await actorReceiptProblem(receipt.receiptId, foreignActorAuthorization);
    const missingReceipt = await actorReceiptProblem(randomUUID(), foreignActorAuthorization);
    check(JSON.stringify(foreignReceipt) === JSON.stringify(missingReceipt));
    await actorReceiptProblem(receipt.receiptId, a.authorization, 401);
    await actorHttpProblem('bookings', foreignActorAuthorization, bookingInput, 403, 'FORBIDDEN');
    await actorHttpProblem('bookings', a.authorization, bookingInput, 401, 'AUTHENTICATION_REQUIRED');
    approvalRouteScope = undefined;
    if (approvalStack) {
      console.log('Isolated demo routes verified browser decisions and actor booking/receipt. Foreign and unselected references returned redacted refusals without reaching resource operations.');
    }

    stage = 'approved competing request receives a structured slot-unavailable refusal';
    const { data: competingStatus } = await actorClient.getStepUp(deletionStepUp.exact.reviewId);
    check(competingStatus.state === 'approved' && competingStatus.reviewId === deletionStepUp.exact.reviewId &&
      competingStatus.preparationId === deletionApproved.preparationId);
    await actorSdkProblem(() => actorClient.createBooking({ ...bookingInput, preparationId: competingStatus.preparationId }),
      409, 'IDEMPOTENCY_KEY_REUSED');
    const competingInput = { preparationId: competingStatus.preparationId, idempotencyKey: randomUUID() };
    const unavailable = await actorSdkProblem(() => actorClient.createBooking(competingInput), 409, 'SLOT_UNAVAILABLE');
    const unavailableRetry = await actorSdkProblem(() => actorClient.createBooking(competingInput), 409, 'SLOT_UNAVAILABLE');
    const { error: mcpUnavailable } = await callActorMcp(
      'project_s_create_delegated_booking_v2', competingInput, v2ProblemEnvelopeSchema, true);
    check(JSON.stringify(unavailable) === JSON.stringify(unavailableRetry) &&
      JSON.stringify(unavailable) === JSON.stringify(withoutRequestId(mcpUnavailable)));
    check(sql(`select count(*) from private.v2_booking_receipts where instance_id=${literal(binding.instanceId)}
      and epoch=1 and preparation_id=${literal(competingInput.preparationId)};`) === '0');
    check(sql(`select count(*) from public.bookings where user_id=${literal(b.context.principalId)}
      and meeting_type_id=${literal(meeting.data.id)} and start_time=${literal(slots[2].startAt)}::timestamptz
      and status='confirmed';`) === '1');
    stage = 'consumed continuation is opaque while its separate exact receipt still reconciles';
    const missingReviewId = randomUUID();
    const consumedStatus = await actorSdkProblem(() => actorClient.getStepUp(bookingReviewId), 403, 'FORBIDDEN');
    const missingStatus = await actorSdkProblem(() => actorClient.getStepUp(missingReviewId), 403, 'FORBIDDEN');
    check(JSON.stringify(consumedStatus) === JSON.stringify(missingStatus) &&
      !JSON.stringify(consumedStatus).includes(bookingReviewId) && !JSON.stringify(missingStatus).includes(missingReviewId));
    record();

    stage = 'profile deletion HTTP refuses other owners, agents and stale revisions';
    const deleteProfileOverHttp = async (profileId, authorization, status, expectedRevision = 1) => {
      const signal = AbortSignal.timeout(10_000);
      const response = await fetch(`${httpProof.origin}/api/v2/authority/booker-profiles/${profileId}/delete`, {
        method: 'POST', credentials: 'omit', redirect: 'error', signal,
        headers: { authorization, origin: httpProof.origin, 'content-type': PROJECT_S_V2_CONTRACT_MEDIA_TYPE },
        body: JSON.stringify({ expectedRevision }),
      });
      check(response.status === status);
      const wire = await readActorResponse(response, authorization.slice('Bearer '.length), signal);
      if (response.ok) return v2BookerProfileDeletedResponseSchema.parse(JSON.parse(wire)).data;
      check(!wire.includes(profileId));
      const { error } = v2ProblemEnvelopeSchema.parse(JSON.parse(wire));
      check(error.status === status);
      return withoutRequestId(error);
    };
    const foreignProfile = await deleteProfileOverHttp(created.profileId, b.authorization, 403);
    const absentProfile = await deleteProfileOverHttp(randomUUID(), b.authorization, 403);
    check(foreignProfile.code === 'FORBIDDEN' && JSON.stringify(foreignProfile) === JSON.stringify(absentProfile));
    const beforeAgentDeleteRpc = httpRpcCalls;
    const deniedAgentDelete = await deleteProfileOverHttp(created.profileId, `Bearer ${registered.credential}`, 401);
    check(deniedAgentDelete.code === 'AUTHENTICATION_REQUIRED' && httpRpcCalls === beforeAgentDeleteRpc);
    const staleProfile = await deleteProfileOverHttp(created.profileId, a.authorization, 409, 2);
    check(staleProfile.code === 'VERSION_CONFLICT');
    check(sql(`select count(*) from private.v2_booker_profiles where profile_id=${literal(created.profileId)}
      and state='active' and name is not null and email is not null and guest_time_zone is not null;`) === '1');
    httpRecord();

    if (browserProof) {
      stage = 'signed-in owner removes the selected booking details using the browser';
      const controlTarget = { profileId: created.profileId, expectedRevision: created.revision };
      ownerProfileTarget = { principalId: a.context.principalId, controlTarget };
      dropProfileDeleteFor = created.profileId;
      const beforeBrowserDeleteAuth = httpAuthCalls;
      const beforeBrowserDeleteRpc = httpRpcCalls;
      try {
        // Check the redacted empty response using native HTTP. Chromium may
        // discard its body before Playwright can read it.
        const denied = await fetch(`${httpProof.origin}${ownerProfileTargetPath}`, {
          credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10_000),
          headers: { authorization: b.authorization },
        });
        check(denied.status === 403 && denied.headers.get('cache-control') === 'no-store' &&
          await denied.text() === '');
        await browserProof.removeProfile(controlTarget);
        check(dropProfileDeleteFor === undefined &&
          httpAuthCalls === beforeBrowserDeleteAuth + 2 && httpRpcCalls === beforeBrowserDeleteRpc + 2);
        browserPassed += 1;
      } finally {
        ownerProfileTarget = undefined;
        dropProfileDeleteFor = undefined;
      }
    }

    stage = 'own profile deletion over real HTTP and exact retry remove PII with one event';
    const beforeDeleteAuth = httpAuthCalls;
    const beforeDeleteRpc = httpRpcCalls;
    const httpDeleted = await deleteProfileOverHttp(created.profileId, a.authorization, 200);
    const httpDeleteRetry = await deleteProfileOverHttp(created.profileId, a.authorization, 200);
    check(httpAuthCalls === beforeDeleteAuth + 2 && httpRpcCalls === beforeDeleteRpc + 2);
    check(httpDeleted.profileId === created.profileId && httpDeleted.state === 'deleted' &&
      JSON.stringify(httpDeleted) === JSON.stringify(httpDeleteRetry));
    httpRecord();
    const deleted = await deleteReviewedBookerProfile({ context: await reauthenticate(a),
      profileId: created.profileId, input: { expectedRevision: 1 }, binding, rpc });
    const retry = await deleteReviewedBookerProfile({ context: await reauthenticate(a),
      profileId: created.profileId, input: { expectedRevision: 1 }, binding, rpc });
    check(deleted.profileId === created.profileId && deleted.state === 'deleted' &&
      JSON.stringify(deleted) === JSON.stringify(retry) && JSON.stringify(deleted) === JSON.stringify(httpDeleted));
    check(sql(`select count(*) from private.v2_booker_profiles where profile_id=${literal(created.profileId)}
      and state='deleted' and name is null and email is null and guest_time_zone is null and deleted_at is not null;`) === '1');
    check(sql(`select count(*) from private.v2_authority_events where instance_id=${literal(binding.instanceId)}
      and epoch=1 and principal_id=${literal(a.context.principalId)} and action='profile_deleted';`) === '1');
    record();

    stage = 'profile deletion atomically invalidates its mandate and clears pending review PII';
    const invalidated = await getMandate({ context: await reauthenticate(a), mandateId: secondMandate.mandateId, binding, rpc });
    check(invalidated.state === 'revoked' && invalidated.revision === 2 && invalidated.remainingUses === 0);
    check(sql(`select count(*) from private.v2_mandates m join private.v2_booker_profiles p
      on (p.instance_id,p.epoch,p.principal_id,p.profile_id)=(m.instance_id,m.epoch,m.principal_id,m.profile_id)
      where m.mandate_id=${literal(secondMandate.mandateId)} and m.instance_id=${literal(binding.instanceId)}
      and m.epoch=1 and m.principal_id=${literal(a.context.principalId)} and m.state='revoked'
      and m.revoked_at=p.deleted_at and m.revoked_sequence=p.deleted_sequence;`) === '1');
    check(sql(`select count(*) from private.v2_mandate_reviews r join private.v2_booker_profiles p
      on (p.instance_id,p.epoch,p.principal_id,p.profile_id)=(r.instance_id,r.epoch,r.principal_id,r.profile_id)
      where r.review_id=${literal(pendingReview.reviewId)} and r.instance_id=${literal(binding.instanceId)}
      and r.epoch=1 and r.principal_id=${literal(a.context.principalId)} and r.state='invalidated'
      and r.policy_summary is null and r.invalidated_at=p.deleted_at and r.invalidated_sequence=p.deleted_sequence;`) === '1');
    await refusal(async () => approveMandate({ context: await reauthenticate(a), reviewId: pendingReview.reviewId,
      input: { expectedRevision: pendingReview.revision, summaryDigest: pendingReview.summaryDigest }, binding, rpc }), 'VERSION_CONFLICT', 409);
    await refusal(() => createMandateReview({ context: a.context, input: policy, binding, rpc }), 'VERSION_CONFLICT', 409);
    record();

    stage = 'profile deletion preserves closed preparation and step-up privacy';
    for (const [table, idColumn, id, state, timeColumn, sequenceColumn] of [
      ['v2_delegated_preparations', 'preparation_id', prepared.preparationId, 'invalidated', 'invalidated_at', 'invalidated_sequence'],
      ['v2_step_up_requests', 'review_id', reviewId, 'revoked', 'revoked_at', 'revoked_sequence'],
    ]) {
      // Table/column identifiers come only from this fixed allowlist, never a response.
      check(sql(`select count(*) from private.${table} r join private.v2_booker_profiles p
        on (p.instance_id,p.epoch,p.principal_id,p.profile_id)=(r.instance_id,r.epoch,r.principal_id,r.profile_id)
        where r.${idColumn}=${literal(id)} and r.instance_id=${literal(binding.instanceId)} and r.epoch=1
        and r.principal_id=${literal(a.context.principalId)} and r.state=${literal(state)}
        and r.summary is null
        and r.${timeColumn}<=p.deleted_at and r.${sequenceColumn}<=p.deleted_sequence;`) === '1');
    }
    await refusal(async () => prepareDelegatedBooking({ context: await reauthenticateActor(registered),
      input: preparationInput, binding, rpc }), 'FORBIDDEN', 403);
    record();

    stage = 'profile deletion atomically invalidates the live approved replacement and clears every summary';
    check(sql(`select count(*) from private.v2_step_up_grants g
      join private.v2_step_up_preparations s on s.grant_id=g.grant_id
      join private.v2_booker_profiles p on (p.instance_id,p.epoch,p.principal_id,p.profile_id)
        =(g.instance_id,g.epoch,g.principal_id,g.profile_id)
      where g.review_id=${literal(deletionStepUp.exact.reviewId)} and g.instance_id=${literal(binding.instanceId)}
      and g.epoch=1 and g.principal_id=${literal(a.context.principalId)} and g.state='invalidated'
      and g.revision=2 and g.revoked_at=p.deleted_at and g.revoked_sequence=p.deleted_sequence
      and s.preparation_id=${literal(deletionApproved.preparationId)} and s.state='invalidated' and s.summary is null
      and s.invalidated_at=p.deleted_at and s.invalidated_sequence=p.deleted_sequence;`) === '1');
    check(sql(`select count(*) from private.v2_step_up_requests where review_id=${literal(deletionStepUp.exact.reviewId)}
      and state='invalidated' and summary is null;`) === '1');
    check(sql(`select count(*) from private.v2_step_up_preparations where instance_id=${literal(binding.instanceId)}
      and epoch=1 and principal_id=${literal(a.context.principalId)} and summary is not null;`) === '0');
    check(sql(`select count(*) from public.bookings where user_id=${literal(b.context.principalId)}
      and meeting_type_id=${literal(meeting.data.id)} and start_time=${literal(slots[2].startAt)}::timestamptz
      and status='confirmed';`) === '1');
    check(sql(`select count(*) from (
      select to_jsonb(g) as payload from private.v2_step_up_grants g where instance_id=${literal(binding.instanceId)} and epoch=1
      union all select to_jsonb(s) from private.v2_step_up_preparations s where instance_id=${literal(binding.instanceId)} and epoch=1
      ) as owned where payload::text like '%booker@example.invalid%' or payload::text like '%Synthetic Booker%';`) === '0');
    record();

    stage = 'owner cannot read the exact step-up review after profile deletion';
    await refusal(async () => getStepUpReview({ context: await reauthenticate(a), reviewId, binding, rpc }),
      'VERSION_CONFLICT', 409);
    record();

    stage = 'owner revokes an exact actor credential over HTTP and safely retries';
    const revokeOverHttp = async (actorId, authorization, status, expectedRevision = 1) => {
      const signal = AbortSignal.timeout(10_000);
      const response = await fetch(`${httpProof.origin}/api/v2/authority/actors/${actorId}/revoke`, {
        method: 'POST', credentials: 'omit', redirect: 'error', signal,
        headers: { authorization, origin: httpProof.origin, 'content-type': PROJECT_S_V2_CONTRACT_MEDIA_TYPE },
        body: JSON.stringify({ expectedRevision }),
      });
      check(response.status === status);
      const wire = await readActorResponse(response, authorization.slice('Bearer '.length), signal);
      check(!wire.includes(registered.credential) && !wire.includes(registered.credentialId));
      if (response.ok) return v2ActorRevokedResponseSchema.parse(JSON.parse(wire)).data;
      check(!wire.includes(actorId));
      return withoutRequestId(v2ProblemEnvelopeSchema.parse(JSON.parse(wire)).error);
    };
    const wrongOwner = await revokeOverHttp(registered.actorId, b.authorization, 403);
    const absentActor = await revokeOverHttp(randomUUID(), b.authorization, 403);
    check(wrongOwner.code === 'FORBIDDEN' && JSON.stringify(wrongOwner) === JSON.stringify(absentActor));
    const agentDenied = await revokeOverHttp(registered.actorId, `Bearer ${registered.credential}`, 401);
    check(agentDenied.code === 'AUTHENTICATION_REQUIRED');
    const staleRevoke = await revokeOverHttp(registered.actorId, a.authorization, 409, 2);
    check(staleRevoke.code === 'VERSION_CONFLICT');
    const cachedActorContext = await reauthenticateActor(registered);
    const beforeRevokeAuth = httpAuthCalls;
    const beforeRevokeRpc = httpRpcCalls;
    if (browserProof) {
      ownerAgentTarget = { principalId: a.context.principalId,
        controlTarget: { actorId: registered.actorId, expectedRevision: registered.revision } };
      dropActorRevokeFor = registered.actorId;
      try {
        // Chromium's DevTools does not always retain an empty denial body.
        // Verify the redacted wire response directly on this same listener.
        const targetDenied = await fetch(`${httpProof.origin}${ownerAgentTargetPath}`, {
          credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10_000),
          headers: { authorization: b.authorization },
        });
        check(targetDenied.status === 403 && targetDenied.headers.get('cache-control') === 'no-store' &&
          await targetDenied.text() === '');
        await browserProof.revokeActor({ actorId: registered.actorId, expectedRevision: registered.revision });
        check(dropActorRevokeFor === undefined && droppedActorRevokeResponses === 1);
      } finally { ownerAgentTarget = undefined; }
      check(sql(`select count(*) from private.v2_actor_credentials where instance_id=${literal(binding.instanceId)}
        and epoch=1 and principal_id=${literal(a.context.principalId)} and actor_id=${literal(registered.actorId)}
        and revision=2 and state='revoked' and revoked_sequence is not null;`) === '1');
      browserPassed += 1;
    } else {
      const actorRevoked = await revokeOverHttp(registered.actorId, a.authorization, 200);
      const actorRevokedAgain = await revokeOverHttp(registered.actorId, a.authorization, 200);
      check(actorRevoked.actorId === registered.actorId && actorRevoked.state === 'revoked' && actorRevoked.revision === 2 &&
        JSON.stringify(actorRevoked) === JSON.stringify(actorRevokedAgain));
    }
    check(httpAuthCalls === beforeRevokeAuth + 2 && httpRpcCalls === beforeRevokeRpc + 2);

    stage = 'HTTP credential revocation denies both fresh verification and a previously verified actor context';
    await refusal(() => reauthenticateActor(registered), 'AUTHENTICATION_REQUIRED', 401);
    await actorSdkProblem(() => actorClient.getReceipt(receipt.receiptId), 401, 'AUTHENTICATION_REQUIRED');
    await refusal(() => prepareDelegatedBooking({ context: cachedActorContext, input: preparationInput, binding, rpc }),
      'AUTHENTICATION_REQUIRED', 401);
    await refusal(() => readDelegatedBookingReceipt({ context: cachedActorContext, receiptId: receipt.receiptId,
      binding, rpc }), 'AUTHENTICATION_REQUIRED', 401);
    httpRecord();
    record();

    stage = 'live account deletion invalidates an already verified context';
    sql(`begin;
      ${removeFixtureBookings(literal(b.context.principalId), `principal_id=${literal(a.context.principalId)}`)}
      delete from auth.users where id=${literal(b.context.principalId)};
      commit;`);
    await refusal(() => createReviewedBookerProfile({ context: b.context, input: profile, binding, rpc }),
      'AUTHENTICATION_REQUIRED', 401);
    await refusal(() => authenticatePrincipal({ authorization: b.authorization,
      requestId: 'profile-proof-deleted-auth', transport: 'http', binding, auth: b.browser.auth }),
    'AUTHENTICATION_REQUIRED', 401);
    stage = 'HTTP re-verifies the deleted account instead of accepting its old bearer';
    const beforeDeletedAuth = httpAuthCalls;
    const beforeDeletedRpc = httpRpcCalls;
    await httpRefusal(() => otherClient.getReview(reviewId), 'authentication');
    await httpRefusal(() => otherClient.approve(reviewId, stepUpApproval), 'authentication');
    check(httpAuthCalls === beforeDeletedAuth + 2 && httpRpcCalls === beforeDeletedRpc);
    httpRecord();
    record();

    if (browserProof) {
      // Actual global sign-out ends the principal's account session. Run it
      // only after every original fresh-Auth/direct-RPC check, rather than
      // silently issuing a replacement token or weakening those assertions.
      stage = 'real browser sign-out clears its retained private review';
      await browserProof.verifySignOut();
      browserSignedOut = true;
    }

    stage = 'minimal sequenced audit contains no profile fields';
    check(sql(`select count(*) from private.v2_authority_events e where instance_id=${literal(binding.instanceId)}
      and epoch=1 and to_jsonb(e) ?| array['name','email','guestTimeZone','guest_time_zone','profile_id','credential','token'];`) === '0');
    const auditCounts = JSON.parse(sql(`select jsonb_object_agg(action,n) from
      (select action,count(*) as n from private.v2_authority_events
        where instance_id=${literal(binding.instanceId)} and epoch=1 group by action) as counts;`));
    const expectedAuditCounts = { actor_registered: 2, actor_revoked: 1, profile_reviewed: 2, profile_deleted: 1,
      mandate_reviewed: 8, mandate_approved: 7, mandate_revoked: 2, preparation_created: 1,
      step_up_requested: 6, step_up_approved: 5, step_up_revoked: 2, booking_committed: 1 };
    check(Object.keys(auditCounts).sort().join(',') === Object.keys(expectedAuditCounts).sort().join(','));
    for (const action of Object.keys(expectedAuditCounts)) check(auditCounts[action] === expectedAuditCounts[action]);
    check(sql(`select count(*) from (select sequence,
      row_number() over(partition by principal_id order by sequence) as expected_sequence
      from private.v2_authority_events where instance_id=${literal(binding.instanceId)} and epoch=1) as sequenced
      where sequence<>expected_sequence;`) === '0');
    record();
  } catch {
    failed = true;
  } finally {
    if (approvalStack) approvalRouteScope = null;
    let previousStage = stage;
    let httpQuiescent = true;
    stage = 'local actor MCP shutdown before listener or fixture cleanup';
    try { await actorMcp?.close(); } catch {
      httpQuiescent = false;
      if (!failed) previousStage = stage;
      failed = true;
    }
    stage = 'real browser shutdown before listener or fixture cleanup';
    try { await browserProof?.close(); } catch {
      httpQuiescent = false;
      if (!failed) previousStage = stage;
      failed = true;
    }
    stage = 'test-only loopback listener shutdown';
    try { await httpProof?.close(); } catch {
      httpQuiescent = false;
      if (!failed) previousStage = stage;
      failed = true;
    }
    stage = 'owned synthetic fixture cleanup';
    try {
      // A failed drain cannot prove that SQL-backed handlers stopped. Do not
      // race fixture deletion against one; fail and leave the guarded owned
      // instance for disposable-stack teardown rather than resetting any data.
      check(httpQuiescent);
      if (configured) {
        const ids = users.map(literal).join(',');
        const ownerClause = ids ? `principal_id in (${ids})` : 'false';
        sql(`begin;
          ${ids ? removeFixtureBookings(ids, ownerClause) : ''}
          delete from private.v2_booking_receipts where instance_id=${literal(binding.instanceId)} and epoch=1 and ${ownerClause};
          delete from private.v2_step_up_preparations where instance_id=${literal(binding.instanceId)} and epoch=1 and ${ownerClause};
          delete from private.v2_step_up_grants where instance_id=${literal(binding.instanceId)} and epoch=1 and ${ownerClause};
          delete from private.v2_delegated_preparations where instance_id=${literal(binding.instanceId)} and epoch=1 and ${ownerClause};
          delete from private.v2_step_up_requests where instance_id=${literal(binding.instanceId)} and epoch=1 and ${ownerClause};
          delete from private.v2_mandates where instance_id=${literal(binding.instanceId)} and epoch=1 and ${ownerClause};
          delete from private.v2_mandate_reviews where instance_id=${literal(binding.instanceId)} and epoch=1 and ${ownerClause};
          delete from private.v2_booker_profiles where instance_id=${literal(binding.instanceId)} and epoch=1 and ${ownerClause};
          delete from private.v2_actor_credentials where instance_id=${literal(binding.instanceId)} and epoch=1 and ${ownerClause};
          delete from private.v2_authority_events where instance_id=${literal(binding.instanceId)} and epoch=1 and ${ownerClause};
          delete from private.v2_authority_principals where instance_id=${literal(binding.instanceId)} and epoch=1 and ${ownerClause};
          delete from private.v2_booking_epoch_keys where instance_id=${literal(binding.instanceId)} and epoch=1;
          ${ids ? `delete from auth.users where id in (${ids});` : ''}
          delete from private.v2_authority_instance where instance_id=${literal(binding.instanceId)} and epoch=1
            and not exists(select 1 from private.v2_authority_principals where instance_id=${literal(binding.instanceId)} and epoch=1);
          commit;`);
        check(sql(`select count(*) from private.v2_authority_instance where instance_id=${literal(binding.instanceId)};`) === '0');
        if (approvalStack && !failed) {
          stage = 'removed approval fixtures and retired credentials';
          check(users.length === 2 && sql(`select count(*) from auth.users where id in (${ids});`) === '0');
          await refusal(() => reauthenticateActor(finalActor), 'AUTHENTICATION_REQUIRED', 401);
          await refusal(() => authenticatePrincipal({ authorization: finalOwnerAuthorization,
            requestId: randomUUID(), transport: 'http', binding, auth }), 'AUTHENTICATION_REQUIRED', 401);
          console.log('Isolated approval fixture cleanup: both accounts absent and old actor and owner bearers refused.');
        }
      }
      if (failed) stage = previousStage;
    } catch {
      failed = true;
      if (!httpQuiescent) stage = previousStage;
    } finally {
      for (const browser of clients) browser.auth.stopAutoRefresh();
      await Promise.all([browserAssets?.close(), approvalBrowserAssets?.close()]);
    }
  }
  check(!failed);
  if (browserRequested) check(browserPassed === 6 && browserSignedOut);
  console.log(`Reviewed profiles, mandate controls, delegated preparations and exact step-up commit: ${passed} live Auth/RPC checks passed; synthetic fixtures removed; application routes remain disabled.`);
  console.log(`Step-up client to loopback HTTP, real Auth and SQL: ${httpPassed} integration checks passed; listener closed; no application route enabled.`);
  if (browserRequested) {
    console.log(`Step-up browser, normal sign-in, HTTP, Auth and SQL: ${browserPassed} journey groups passed; owned fixtures removed; no application route enabled.`);
  }
  console.log('Actor preparation HTTP: exact retry returned the original no-hold preparation and the original step-up reference. No slot reserved, budget spent or grant created. Account and foreign requests refused.');
  console.log('Actor step-up continuation: the original actor requested the approval link, read pending and approved over HTTP, committed once and recovered the same receipt; account, foreign and consumed reads refused.');
  console.log('Actor booking and receipt HTTP: exact retry after a dropped commit response recovered one booking and its receipt; competing approval returned SLOT_UNAVAILABLE.');
  console.log('Actor SDK: prepared within scope, received an approval link for an exception, and used the original actor credential to resume, commit and recover the same receipt.');
  console.log('Local actor MCP: discovered four delegated tools, returned the exact approval link, and recovered the same booking receipt after the SDK response was lost.');
}

try { await main(); }
catch {
  console.error(`Private authority proof failed at: ${stage}. Diagnostics withheld to protect local credentials and private data.`);
  process.exitCode = 1;
}
