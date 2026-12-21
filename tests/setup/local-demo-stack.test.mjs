import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  assertLocalDemoStack, prepareLocalDemoStack,
  admitLocalApprovalDemoBackend, assertLocalApprovalDemoStack, prepareLocalApprovalDemoStack, stopLocalApprovalDemoStack,
} from '../../scripts/lib/local-demo-stack.mjs';

function fixture(t, overrides = {}) {
  const parent = realpathSync(tmpdir());
  const root = mkdtempSync(resolve(parent, 'project-s-demo-stack-'));
  const stackPrefix = overrides.approval ? 'project-s-approval-demo' : 'project-s-demo';
  const stackDirectory = overrides.approval ? '.cache/local-approval-demo-stack' : '.cache/local-demo-stack';
  const projectId = `${stackPrefix}-${createHash('sha256').update(root).digest('hex').slice(0, 12)}`;
  const workdir = resolve(root, stackDirectory);
  const write = (name, text) => { mkdirSync(dirname(resolve(root, name)), { recursive: true }); writeFileSync(resolve(root, name), text); };
  write('package.json', '{"name":"project-s"}');
  write('node_modules/supabase/dist/supabase.js', '');
  write('supabase/config.toml', 'project_id = "project-s-local"\n[api]\nport = 54321\n[db]\nport = 54322\n');
  write('supabase/seed.sql', 'select 1;\n');
  write('supabase/migrations/20260101000000_fixture.sql', 'select 1;\n');
  write('supabase/functions/api-v1/index.ts', 'export {};\n');
  write('supabase/functions/_shared/.generated/contracts/dist/index.js', 'export {};\n');
  t.after(() => {
    const child = relative(parent, root);
    assert.ok(child && child !== '..' && !child.startsWith(`..${sep}`) && basename(root).startsWith('project-s-demo-stack-'));
    assert.equal(realpathSync(root), root);
    rmSync(root, { recursive: true, force: true });
  });
  let started = false;
  let reset = false;
  let networkCreated = false;
  let approvalVolumeCreated = false;
  let dbId = 'a'.repeat(64);
  let gatewayId = 'e'.repeat(64);
  const database = `supabase_db_${projectId}`;
  const gateway = `supabase_kong_${projectId}`;
  const network = `${projectId}-loopback`;
  const calls = [];
  const ok = (stdout = '') => ({ status: 0, stdout });
  const run = (command, args, options) => {
    calls.push({ command, args, cwd: options.cwd, input: options.input });
    if (overrides.failCommand?.(command, args)) return { status: 1, stderr: 'private-secret-output' };
    if (command === 'git') return ok(root);
    if (command === 'docker') {
      if (args[0] === 'context') return ok(JSON.stringify(overrides.endpoint ?? 'unix:///var/run/docker.sock'));
      if (args[0] === 'info') return ok('28.0.4');
      if (args[0] === 'ps') {
        const entries = overrides.containers ?? (started ? [
          { Names: gateway, Ports: '127.0.0.1:54321->8000/tcp', Status: 'Up 1 minute' },
          ...(overrides.approval ? [{ Names: database, Ports: '127.0.0.1:54322->5432/tcp', Status: 'Up 1 minute' }] : []),
        ] : []);
        if (args.includes(`label=com.supabase.cli.project=${projectId}`)) {
          return ok(entries.map((entry) => entry.Names).join('\n'));
        }
        return ok(entries.map((entry) => JSON.stringify(entry)).join('\n'));
      }
      if (args[0] === 'volume') return ok(overrides.volumes ?? [
        'supabase_db_project-s-local', 'supabase_edge_runtime_project-s-local',
        ...(approvalVolumeCreated ? [database] : []),
      ].join('\n'));
      if (args[0] === 'network') {
        if (args[1] === 'ls') {
          if (args.includes(`label=com.supabase.cli.project=${projectId}`)) {
            if (overrides.foreignNetworkAfterStart && started) return ok('unexpected-network');
            return ok(overrides.ownedLabelledNetwork && networkCreated ? network : '');
          }
          return ok(networkCreated ? network : 'bridge');
        }
        if (args[1] === 'create') { networkCreated = true; return ok('d'.repeat(64)); }
        if (args[1] === 'inspect') return ok(JSON.stringify({
          Id: 'd'.repeat(64), Name: `${projectId}-loopback`, Driver: 'bridge',
          Options: { 'com.docker.network.bridge.host_binding_ipv4': overrides.foreignNetwork ? '0.0.0.0' : '127.0.0.1' },
          Labels: { 'com.project-s.demo.root': createHash('sha256').update(root).digest('hex') },
        }));
      }
      if (args[0] === 'inspect' && args.includes('{{json .NetworkSettings}}')) return ok(JSON.stringify({
        Networks: { [network]: { NetworkID: 'd'.repeat(64) } },
        Ports: { '8000/tcp': [{ HostIp: overrides.wildcardPort ? '0.0.0.0' : '127.0.0.1', HostPort: '54321' }] },
      }));
      if (args[0] === 'inspect' && args.at(-1) === gateway) return ok(JSON.stringify({
        Id: gatewayId, Name: `/${gateway}`, State: { Running: started },
        Config: { Labels: { 'com.supabase.cli.project': projectId,
          'com.supabase.cli.workdir': !reset && overrides.foreignGatewayBeforeReset ? 'unrelated' : workdir } },
        NetworkSettings: { Networks: { [network]: { NetworkID: 'd'.repeat(64) } },
          Ports: { '8000/tcp': [{ HostIp: '127.0.0.1', HostPort: '54321' }] } },
      }));
      if (args[0] === 'inspect') return ok(JSON.stringify({
        Id: dbId, Name: `/supabase_db_${projectId}`, State: { Running: true },
        Config: { Labels: { 'com.supabase.cli.project': projectId,
          'com.supabase.cli.workdir': reset && overrides.foreignResetWorkdir ? 'foreign' : workdir } },
        Mounts: [{ Destination: '/var/lib/postgresql/data', Type: 'volume',
          Name: reset && overrides.foreignResetVolume ? 'foreign' : `supabase_db_${projectId}` }],
        NetworkSettings: { Networks: { [network]: { NetworkID: 'd'.repeat(64) } },
          Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '54322' }] } },
      }));
    }
    if (args[0]?.endsWith('write-local-edge-env.mjs')) {
      write(`${stackDirectory}/supabase/functions/.env`, 'PROJECT_S_ENVIRONMENT=development\nPROJECT_S_RATE_LIMIT_HMAC_SECRET=fixture-private\n');
      return ok();
    }
    if (args.includes('start')) {
      started = true;
      if (overrides.approval) approvalVolumeCreated = true;
    }
    if (args.includes('reset')) { reset = true; dbId = 'b'.repeat(64); }
    if (args.includes('stop') && !overrides.stopLeavesContainers) {
      started = false;
      if (overrides.stopDropsVolume) approvalVolumeCreated = false;
    }
    if (args.includes('status')) return ok(overrides.status ?? 'API_URL="http://127.0.0.1:54321"\nANON_KEY="public-fixture-key"\nSERVICE_ROLE_KEY="private-fixture-service-key"\n');
    return ok();
  };
  const options = { root, env: {}, run, probe: async () => true, lock: () => () => {}, log: () => {} };
  return { root, workdir, projectId, write, calls, options,
    setDbId: (value) => { dbId = value; }, setGatewayId: (value) => { gatewayId = value; } };
}

const admissionApiUrl = 'http://127.0.0.1:54321';
const admissionAnonKey = 'sb_publishable_synthetic-approval-fixture';
const admissionServiceKey = 'sb_secret_synthetic-approval-fixture';
const admissionStatus = ({ apiUrl = admissionApiUrl, anonKey = admissionAnonKey, serviceKey = admissionServiceKey } = {}) =>
  `API_URL="${apiUrl}"\nANON_KEY="${anonKey}"\nSERVICE_ROLE_KEY="${serviceKey}"\n`;

async function admissionFixture(t, overrides = {}) {
  const f = fixture(t, { approval: true, status: admissionStatus() });
  const stack = await prepareLocalApprovalDemoStack(f.options);
  f.calls.length = 0;
  const sqlCalls = [];
  const fetchCalls = [];
  const clientCalls = [];
  const rpcCalls = [];
  const authCalls = [];
  let healthBodyCancelled = 0;
  let healthFetched = false;
  const original = f.options.run;
  f.options.run = (command, args, options) => {
    const result = original(command, args, options);
    if (args.includes('status')) {
      if (healthFetched && overrides.statusAfterHealth !== undefined) return { ...result, stdout: overrides.statusAfterHealth };
      if (overrides.status !== undefined) return { ...result, stdout: overrides.status };
    }
    if (command === 'docker' && args[0] === 'exec' && args.includes('psql')) {
      const query = options.input;
      sqlCalls.push({ args, query });
      if (query.includes('to_regclass') || query.includes('to_regprocedure')) {
        if (overrides.replaceAfterSchema) f.setDbId('c'.repeat(64));
        if (overrides.schemaCommandFails) return { status: 1, stderr: admissionServiceKey };
        return { status: 0, stdout: overrides.schema ?? 'true' };
      }
      if (query.toLowerCase().includes('not exists')) return { status: 0, stdout: overrides.empty ?? 'true' };
      if (query.includes('server_version_num')) return { status: 0, stdout: overrides.databaseVersion ?? '150008' };
      return { status: 0, stdout: '1' };
    }
    if (command === 'docker' && args[0] === 'inspect' && args.includes('{{.Config.Image}} {{.Image}}')) {
      return { status: 0, stdout: overrides.restImage ?? `public.ecr.aws/supabase/postgrest:v16.1 sha256:${'a'.repeat(64)}` };
    }
    return result;
  };
  const fetch = async (url, init) => {
    fetchCalls.push({ url: String(url), init });
    healthFetched = true;
    if (overrides.healthThrows) throw new Error(admissionServiceKey);
    const status = overrides.healthStatus ?? 200;
    return new Response(status === 204 ? null : new ReadableStream({
      cancel() {
        healthBodyCancelled += 1;
        if (overrides.healthBodyCancelThrows) throw new Error(admissionServiceKey);
      },
    }), { status });
  };
  const clientFactory = (apiUrl, key, options) => {
    clientCalls.push({ apiUrl, key, options, sqlReads: sqlCalls.length, healthReads: fetchCalls.length });
    return {
      key,
      rpc: (name, args) => {
        rpcCalls.push({ name, args });
        return overrides.rpcResult ? overrides.rpcResult(name, args) : { data: 'synthetic result', error: null };
      },
      auth: { getUser: (token) => {
        authCalls.push(token);
        return overrides.authResult ? overrides.authResult(token) : { data: { user: null }, error: null };
      } },
    };
  };
  return { ...f, stack, sqlCalls, fetchCalls, clientCalls, rpcCalls, authCalls, healthCancellationCount: () => healthBodyCancelled,
    admissionOptions: { ...f.options, fetch, clientFactory } };
}

test('fresh demo uses a separate project, preserves standard-project volumes and returns only the public key', async (t) => {
  const f = fixture(t);
  const context = await prepareLocalDemoStack(f.options);
  assert.equal(context.projectId, f.projectId);
  assert.equal(context.containerName, `supabase_db_${f.projectId}`);
  assert.equal(context.apiUrl, 'http://127.0.0.1:54321');
  assert.equal(context.anonKey, 'public-fixture-key');
  assert.equal(context.dbId, 'b'.repeat(64), 'The controlled reset may recreate only its bound database container.');
  assert.equal(JSON.stringify(context).includes('private-fixture'), false);
  assert.equal(readFileSync(resolve(f.root, 'supabase/config.toml'), 'utf8').includes('"project-s-local"'), true);
  assert.equal(readFileSync(resolve(f.workdir, 'supabase/config.toml'), 'utf8').includes(`"${f.projectId}"`), true);
  assert.equal(existsSync(resolve(f.root, 'supabase/functions/.env')), false);
  const reset = f.calls.find((call) => call.args.includes('reset'));
  assert.ok(reset.args.includes(f.workdir));
  assert.ok(!f.calls.some((call) => call.args.some((arg) => ['rm', 'prune', 'stop'].includes(arg))));
});

test('verified reuse makes no start, reset, source or secret writes', async (t) => {
  const f = fixture(t); await prepareLocalDemoStack(f.options);
  const publicBefore = readFileSync(resolve(f.root, '.env.local'));
  const edgeBefore = readFileSync(resolve(f.workdir, 'supabase/functions/.env'));
  f.calls.length = 0;
  await prepareLocalDemoStack(f.options);
  await assertLocalDemoStack(f.options);
  assert.ok(!f.calls.some((call) => call.args.some((arg) => ['start', 'reset'].includes(arg))));
  assert.ok(publicBefore.equals(readFileSync(resolve(f.root, '.env.local'))));
  assert.ok(edgeBefore.equals(readFileSync(resolve(f.workdir, 'supabase/functions/.env'))));
});

test('preexisting demo volumes without ownership marker are refused before staging writes', async (t) => {
  const f = fixture(t);
  f.options.run = fixtureRunnerWithVolume(f);
  await assert.rejects(prepareLocalDemoStack(f.options), /existing demo data/);
  assert.equal(existsSync(f.workdir), false);
});

function fixtureRunnerWithVolume(f) {
  const original = f.options.run;
  return (command, args, options) => command === 'docker' && args[0] === 'volume'
    ? { status: 0, stdout: `supabase_db_${f.projectId}` } : original(command, args, options);
}

test('partial or foreign staging is preserved and never adopted', async (t) => {
  const f = fixture(t); f.write('.cache/local-demo-stack/sentinel', 'preserve');
  await assert.rejects(prepareLocalDemoStack(f.options), /missing ownership marker/);
  assert.equal(readFileSync(resolve(f.workdir, 'sentinel'), 'utf8'), 'preserve');
  assert.ok(!f.calls.some((call) => call.args.includes('reset')));
});

test('remote Docker endpoints are refused before daemon inspection or staging', async (t) => {
  const f = fixture(t, { endpoint: 'ssh://private-host' });
  await assert.rejects(prepareLocalDemoStack(f.options), /local Docker endpoint/);
  assert.ok(!f.calls.some((call) => call.command === 'docker' && call.args[0] === 'info'));
  assert.equal(existsSync(f.workdir), false);
});

test('occupied ports are refused without starting or writing a project', async (t) => {
  const f = fixture(t); f.options.probe = async (port) => port !== 54321;
  await assert.rejects(prepareLocalDemoStack(f.options), /occupied local port/);
  assert.equal(existsSync(f.workdir), false);
  assert.ok(!f.calls.some((call) => call.args.includes('start')));
});

test('hosted links and existing generated environment are preserved', async (t) => {
  for (const path of ['supabase/.temp/project-ref', '.env.local']) {
    const f = fixture(t); f.write(path, path.includes('project-ref') ? 'sensitive-ref' : 'VITE_SUPABASE_URL=http://127.0.0.1:54321\n');
    const before = readFileSync(resolve(f.root, path));
    await assert.rejects(prepareLocalDemoStack(f.options), /hosted link|existing generated environment/);
    assert.ok(before.equals(readFileSync(resolve(f.root, path))));
    assert.equal(existsSync(f.workdir), false);
  }
});

test('linked cache and environment paths are refused without touching targets', async (t) => {
  for (const path of ['.cache', '.env.local']) {
    const f = fixture(t); const unrelated = resolve(f.root, 'unrelated'); mkdirSync(unrelated);
    writeFileSync(resolve(unrelated, 'sentinel'), 'preserve');
    symlinkSync(unrelated, resolve(f.root, path), process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(prepareLocalDemoStack(f.options), /redirected path/);
    assert.equal(readFileSync(resolve(unrelated, 'sentinel'), 'utf8'), 'preserve');
  }
});

test('container recreation, source changes and changed public environment fail closed on reuse', async (t) => {
  for (const change of ['container', 'source', 'staged', 'environment', 'secret']) {
    const f = fixture(t); await prepareLocalDemoStack(f.options);
    if (change === 'container') f.setDbId('c'.repeat(64));
    if (change === 'source') f.write('supabase/migrations/new.sql', 'select 2;');
    if (change === 'staged') f.write('.cache/local-demo-stack/supabase/migrations/injected.sql', 'select 2;');
    if (change === 'environment') f.write('.env.local', 'VITE_SUPABASE_URL=http://127.0.0.1:54321\nVITE_SUPABASE_PUBLISHABLE_KEY=changed\n');
    if (change === 'secret') f.write('.cache/local-demo-stack/supabase/functions/.env', 'changed');
    f.calls.length = 0;
    await assert.rejects(assertLocalDemoStack(f.options), /ownership marker|source changed|environment changed/);
    assert.ok(!f.calls.some((call) => call.args.includes('reset')));
  }
});

test('failed child commands hide diagnostics and preserve partial owned data', async (t) => {
  const f = fixture(t, { failCommand: (_command, args) => args.includes('reset') });
  await assert.rejects(prepareLocalDemoStack(f.options), (error) => /local command/.test(error.message) && !error.message.includes('private-secret'));
  assert.equal(JSON.parse(readFileSync(resolve(f.workdir, 'marker.json'), 'utf8')).phase, 'initializing');
  assert.equal(existsSync(resolve(f.root, '.env.local')), false);
});

test('unsafe process environment is refused before commands and missing ownership never enables cleanup', async (t) => {
  const f = fixture(t); f.options.env = { VITE_SUPABASE_URL: 'https://hosted.invalid' };
  await assert.rejects(prepareLocalDemoStack(f.options), /process environment/);
  assert.equal(f.calls.length, 0);
  assert.equal(existsSync(f.workdir), false);
});

test('Vite process overrides cannot redirect the demo to another local service or key', async (t) => {
  for (const env of [
    { VITE_SUPABASE_URL: 'http://127.0.0.1:9999' },
    { VITE_SUPABASE_URL: '' },
    { VITE_PROJECT_S_API_URL: 'http://127.0.0.1:54321/functions/v1/api-v1' },
    { VITE_SUPABASE_PUBLISHABLE_KEY: 'unrelated-public-key' },
    { VITE_SUPABASE_PUBLISHABLE_KEY: '' },
    { VITE_SUPABASE_URL: 'http://127.0.0.1:54321' },
    { VITE_PROJECT_S_API_URL: '' },
    { VITE_UNREVIEWED_SETTING: 'value' },
  ]) {
    const f = fixture(t); f.options.env = env;
    await assert.rejects(prepareLocalDemoStack(f.options), /process environment/);
    assert.equal(f.calls.length, 0);
    assert.equal(existsSync(f.workdir), false);
  }
});

test('alternate Vite environment files cannot override owned configuration before setup or on reuse', async (t) => {
  for (const reused of [false, true]) {
    for (const path of ['.env', '.env.development', '.env.development.local']) {
      const f = fixture(t); if (reused) await prepareLocalDemoStack(f.options);
      f.write(path, 'VITE_SUPABASE_URL=http://127.0.0.1:9999\n'); f.calls.length = 0;
      await assert.rejects(reused ? assertLocalDemoStack(f.options) : prepareLocalDemoStack(f.options), /alternate Vite environment/);
      assert.equal(f.calls.length, 0);
      if (!reused) assert.equal(existsSync(f.workdir), false);
    }
  }
});

test('a fresh reset never accepts foreign workdir labels or database volume bindings', async (t) => {
  for (const options of [{ foreignResetWorkdir: true }, { foreignResetVolume: true }]) {
    const f = fixture(t, options);
    await assert.rejects(prepareLocalDemoStack(f.options), /database identity/);
    assert.equal(JSON.parse(readFileSync(resolve(f.workdir, 'marker.json'), 'utf8')).phase, 'initializing');
    assert.equal(existsSync(resolve(f.root, '.env.local')), false);
  }
});

test('foreign bridge options and wildcard published ports never produce a usable context', async (t) => {
  for (const options of [{ foreignNetwork: true }, { wildcardPort: true }]) {
    const f = fixture(t, options);
    await assert.rejects(prepareLocalDemoStack(f.options), /owned loopback network|non-loopback published port/);
    assert.equal(existsSync(resolve(f.root, '.env.local')), false);
  }
});

test('foreign marker roots and unexpected marker fields never authorize reuse', async (t) => {
  for (const change of ['root', 'extra']) {
    const f = fixture(t); await prepareLocalDemoStack(f.options);
    const path = resolve(f.workdir, 'marker.json');
    const marker = JSON.parse(readFileSync(path, 'utf8'));
    if (change === 'root') marker.root = resolve(f.root, 'foreign');
    else marker.extra = true;
    writeFileSync(path, JSON.stringify(marker));
    f.calls.length = 0;
    await assert.rejects(assertLocalDemoStack(f.options), /ownership marker/);
    assert.ok(!f.calls.some((call) => call.args.includes('reset')));
  }
});

test('a foreign service holding the API port is not accepted as the demo gateway', async (t) => {
  const f = fixture(t); await prepareLocalDemoStack(f.options);
  const original = f.options.run;
  f.options.run = (command, args, options) => command === 'docker' && args[0] === 'ps'
    ? { status: 0, stdout: JSON.stringify({ Names: 'foreign', Ports: '127.0.0.1:54321->8000/tcp', Status: 'Up 1 minute' }) }
    : original(command, args, options);
  await assert.rejects(assertLocalDemoStack(f.options), /owned local API port/);
});

test('a fresh approval stack has distinct owned paths and leaves the booking demo and root environment intact', async (t) => {
  const f = fixture(t, { approval: true, ownedLabelledNetwork: true });
  f.write('.cache/local-demo-stack/sentinel', 'preserve existing booking demo');
  const originalConfig = readFileSync(resolve(f.root, 'supabase/config.toml'));

  const context = await prepareLocalApprovalDemoStack(f.options);
  assert.equal(context.projectId, f.projectId);
  assert.equal(context.workdir, f.workdir);
  assert.equal(context.containerName, `supabase_db_${f.projectId}`);
  assert.equal(context.apiUrl, 'http://127.0.0.1:54321');
  assert.equal(context.anonKey, 'public-fixture-key');
  assert.equal(context.dbId, 'b'.repeat(64));
  assert.equal(context.publicEnvPath, resolve(f.workdir, '.env.local'));
  assert.ok(readFileSync(context.publicEnvPath, 'utf8').includes('VITE_SUPABASE_PUBLISHABLE_KEY=public-fixture-key'));
  assert.equal(JSON.stringify(context).includes('private-fixture'), false);
  assert.equal(existsSync(resolve(f.root, '.env.local')), false);
  assert.equal(existsSync(resolve(f.root, 'supabase/functions/.env')), false);
  assert.equal(readFileSync(resolve(f.root, '.cache/local-demo-stack/sentinel'), 'utf8'), 'preserve existing booking demo');
  assert.ok(originalConfig.equals(readFileSync(resolve(f.root, 'supabase/config.toml'))));
  assert.ok(readFileSync(resolve(f.workdir, 'supabase/config.toml'), 'utf8').includes(`"${f.projectId}"`));
  assert.equal(JSON.parse(readFileSync(resolve(f.workdir, 'marker.json'), 'utf8')).phase, 'ready');

  const network = f.calls.find((call) => call.command === 'docker' && call.args[1] === 'create');
  assert.ok(network?.args.includes(`${f.projectId}-loopback`));
  assert.ok(network.args.includes('com.docker.network.bridge.host_binding_ipv4=127.0.0.1'));
  const reset = f.calls.filter((call) => call.args.includes('reset'));
  assert.equal(reset.length, 1);
  assert.ok(reset[0].args.includes(f.workdir));
  assert.ok(!f.calls.some((call) => call.args.some((arg) => ['rm', 'prune', 'stop', '--no-backup'].includes(arg))));

  f.calls.length = 0;
  assert.deepEqual(await assertLocalApprovalDemoStack(f.options), context);
  await assert.rejects(assertLocalDemoStack(f.options), /ownership marker/);
  assert.ok(!f.calls.some((call) => call.args.some((arg) => ['start', 'reset', 'stop'].includes(arg))));
});

test('approval stack preserves preexisting local public and Edge environment bytes in the checkout', async (t) => {
  const f = fixture(t, { approval: true });
  f.write('.env.local', 'VITE_SUPABASE_URL=http://127.0.0.1:54321\nVITE_SUPABASE_PUBLISHABLE_KEY=unrelated-public-key\n');
  f.write('supabase/functions/.env', 'PROJECT_S_ENVIRONMENT=development\nPROJECT_S_RATE_LIMIT_HMAC_SECRET=unrelated-private-value\n');
  const paths = [resolve(f.root, '.env.local'), resolve(f.root, 'supabase/functions/.env')];
  const before = paths.map((path) => readFileSync(path));
  const context = await prepareLocalApprovalDemoStack(f.options);
  assert.ok(readFileSync(context.publicEnvPath, 'utf8').includes('public-fixture-key'));
  assert.equal(readFileSync(context.publicEnvPath, 'utf8').includes('unrelated-'), false);
  assert.ok(readFileSync(resolve(f.workdir, 'supabase/functions/.env'), 'utf8').includes('fixture-private'));
  await assertLocalApprovalDemoStack(f.options);
  for (const [index, path] of paths.entries()) assert.ok(before[index].equals(readFileSync(path)));
});

test('fresh-only approval preparation refuses all ready, partial and existing-project state', async (t) => {
  for (const existing of ['ready', 'partial', 'volume', 'network', 'container', 'labeled-resource', 'labeled-network']) {
    const f = fixture(t, { approval: true });
    const markerPath = resolve(f.workdir, 'marker.json');
    if (existing === 'ready') await prepareLocalApprovalDemoStack(f.options);
    if (existing === 'partial') f.write('.cache/local-approval-demo-stack/sentinel', 'preserve');
    if (existing === 'volume') f.options.run = fixtureRunnerWithVolume(f);
    if (['network', 'container', 'labeled-resource', 'labeled-network'].includes(existing)) {
      const original = f.options.run;
      f.options.run = (command, args, options) => {
        if (command === 'docker' && existing === 'network' && args[0] === 'network' && args[1] === 'ls') {
          return { status: 0, stdout: `${f.projectId}-loopback` };
        }
        if (command === 'docker' && existing === 'container' && args[0] === 'ps') {
          return { status: 0, stdout: JSON.stringify({ Names: `supabase_db_${f.projectId}`, Ports: '', Status: 'Exited' }) };
        }
        if (command === 'docker' && existing === 'labeled-resource' && args[0] === 'ps'
            && args.includes(`label=com.supabase.cli.project=${f.projectId}`)) {
          return { status: 0, stdout: 'unexpected-container-name' };
        }
        if (command === 'docker' && existing === 'labeled-network' && args[0] === 'network' && args[1] === 'ls'
            && args.includes(`label=com.supabase.cli.project=${f.projectId}`)) {
          return { status: 0, stdout: 'unexpected-network' };
        }
        return original(command, args, options);
      };
    }
    const before = existsSync(markerPath) ? readFileSync(markerPath) : null;
    f.calls.length = 0;
    await assert.rejects(prepareLocalApprovalDemoStack(f.options), /existing|ownership marker|fresh/);
    if (before) assert.ok(before.equals(readFileSync(markerPath)));
    if (existing === 'partial') {
      assert.equal(readFileSync(resolve(f.workdir, 'sentinel'), 'utf8'), 'preserve');
    } else if (existing !== 'ready') {
      assert.equal(existsSync(f.workdir), false);
    }
    assert.ok(!f.calls.some((call) => call.args.some((arg) => ['create', 'start', 'reset', 'stop', 'rm', 'prune'].includes(arg))));
  }
});

test('approval setup refuses an occupied backend port and a foreign process environment before staging', async (t) => {
  const occupied = fixture(t, { approval: true });
  occupied.options.probe = async (port) => port !== 54321;
  await assert.rejects(prepareLocalApprovalDemoStack(occupied.options), /occupied local port/);
  assert.equal(existsSync(occupied.workdir), false);
  assert.ok(!occupied.calls.some((call) => call.args.includes('start')));

  const redirected = fixture(t, { approval: true });
  redirected.options.env = { VITE_SUPABASE_URL: 'http://127.0.0.1:9999' };
  await assert.rejects(prepareLocalApprovalDemoStack(redirected.options), /process environment/);
  assert.equal(existsSync(redirected.workdir), false);
  assert.equal(redirected.calls.length, 0);

  const foreignFile = fixture(t, { approval: true });
  const path = resolve(foreignFile.root, '.env.local');
  foreignFile.write('.env.local', 'VITE_SUPABASE_URL=https://unrelated.example.invalid\n');
  const before = readFileSync(path);
  await assert.rejects(prepareLocalApprovalDemoStack(foreignFile.options), /checkout environment/);
  assert.equal(existsSync(foreignFile.workdir), false);
  assert.ok(before.equals(readFileSync(path)));
  assert.equal(foreignFile.calls.length, 0);
});

test('approval assertion refuses container replacement, staged source or environment tampering', async (t) => {
  for (const change of ['container', 'source', 'staged', 'public-env', 'secret', 'marker']) {
    const f = fixture(t, { approval: true });
    await prepareLocalApprovalDemoStack(f.options);
    if (change === 'container') f.setDbId('c'.repeat(64));
    if (change === 'source') f.write('supabase/migrations/new.sql', 'select 2;');
    if (change === 'staged') f.write('.cache/local-approval-demo-stack/supabase/migrations/injected.sql', 'select 2;');
    if (change === 'public-env') f.write('.cache/local-approval-demo-stack/.env.local', 'VITE_SUPABASE_URL=http://127.0.0.1:54321\nVITE_SUPABASE_PUBLISHABLE_KEY=changed\n');
    if (change === 'secret') f.write('.cache/local-approval-demo-stack/supabase/functions/.env', 'changed');
    if (change === 'marker') {
      const path = resolve(f.workdir, 'marker.json');
      const marker = JSON.parse(readFileSync(path, 'utf8'));
      marker.projectId = f.projectId.replace('approval-demo-', 'demo-');
      writeFileSync(path, JSON.stringify(marker));
    }
    f.calls.length = 0;
    await assert.rejects(assertLocalApprovalDemoStack(f.options), /ownership marker|source changed|environment changed/);
    assert.ok(!f.calls.some((call) => call.args.some((arg) => ['start', 'reset', 'stop', 'rm', 'prune'].includes(arg))));
  }
});

test('approval setup refuses a foreign volume, wrong project workdir or non-loopback binding', async (t) => {
  for (const invalid of [
    { foreignResetWorkdir: true }, { foreignResetVolume: true }, { foreignNetwork: true }, { wildcardPort: true },
  ]) {
    const f = fixture(t, { ...invalid, approval: true });
    await assert.rejects(prepareLocalApprovalDemoStack(f.options), /database identity|owned loopback network|non-loopback published port/);
    const marker = JSON.parse(readFileSync(resolve(f.workdir, 'marker.json'), 'utf8'));
    assert.notEqual(marker.phase, 'ready');
    assert.equal(existsSync(resolve(f.root, '.env.local')), false);
  }
});

test('approval setup verifies project container and network ownership before any database reset', async (t) => {
  for (const invalid of ['gateway', 'network']) {
    const f = fixture(t, { approval: true,
      foreignGatewayBeforeReset: invalid === 'gateway', foreignNetworkAfterStart: invalid === 'network' });
    await assert.rejects(prepareLocalApprovalDemoStack(f.options),
      invalid === 'gateway' ? /approval project ownership/ : /approval network inventory/);
    assert.equal(JSON.parse(readFileSync(resolve(f.workdir, 'marker.json'), 'utf8')).phase, 'initializing');
    assert.equal(existsSync(resolve(f.workdir, '.env.local')), false);
    assert.ok(f.calls.some((call) => call.args.includes('start')));
    assert.ok(!f.calls.some((call) => call.args.some((arg) => ['reset', 'stop', 'rm', 'prune'].includes(arg))));
  }
});

test('approval preparation never adopts a path redirected into the existing booking demo', async (t) => {
  const f = fixture(t, { approval: true });
  f.write('.cache/local-demo-stack/sentinel', 'preserve');
  const existing = resolve(f.root, '.cache/local-demo-stack');
  symlinkSync(existing, f.workdir, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(prepareLocalApprovalDemoStack(f.options), /redirected path/);
  assert.equal(readFileSync(resolve(existing, 'sentinel'), 'utf8'), 'preserve');
  assert.ok(!f.calls.some((call) => call.args.some((arg) => ['start', 'reset', 'stop', 'rm', 'prune'].includes(arg))));
});

test('approval stop targets only the verified project and preserves staging and data for later diagnosis', async (t) => {
  const f = fixture(t, { approval: true });
  f.write('.cache/local-demo-stack/sentinel', 'preserve');
  const context = await prepareLocalApprovalDemoStack(f.options);
  const publicBefore = readFileSync(context.publicEnvPath);
  const edgeBefore = readFileSync(resolve(f.workdir, 'supabase/functions/.env'));
  f.calls.length = 0;
  assert.deepEqual(await stopLocalApprovalDemoStack(f.options), {
    projectId: context.projectId, state: 'stopped', dataRetained: true,
  });

  const stops = f.calls.filter((call) => call.args.includes('stop'));
  assert.equal(stops.length, 1);
  const stopArgs = stops[0].args;
  assert.equal(stopArgs[stopArgs.indexOf('--project-id') + 1], context.projectId);
  assert.ok(!stopArgs.includes('--no-backup'));
  assert.ok(!f.calls.some((call) => call.args.some((arg) => ['rm', 'prune', 'reset'].includes(arg))));
  assert.equal(JSON.parse(readFileSync(resolve(f.workdir, 'marker.json'), 'utf8')).phase, 'stopped');
  assert.ok(publicBefore.equals(readFileSync(context.publicEnvPath)));
  assert.ok(edgeBefore.equals(readFileSync(resolve(f.workdir, 'supabase/functions/.env'))));
  assert.equal(readFileSync(resolve(f.root, '.cache/local-demo-stack/sentinel'), 'utf8'), 'preserve');

  f.calls.length = 0;
  await assert.rejects(prepareLocalApprovalDemoStack(f.options), /existing|ownership marker|fresh/);
  await assert.rejects(assertLocalApprovalDemoStack(f.options), /ownership marker/);
  assert.ok(!f.calls.some((call) => call.args.some((arg) => ['start', 'reset', 'stop', 'rm', 'prune'].includes(arg))));
});

test('approval stop preserves unverified or replaced state and refuses unverified cleanup', async (t) => {
  for (const state of ['missing', 'partial', 'changed-container', 'failed-stop', 'incomplete-stop', 'missing-volume']) {
    const f = fixture(t, {
      approval: true,
      failCommand: (_command, args) => state === 'failed-stop' && args.includes('stop'),
      stopLeavesContainers: state === 'incomplete-stop',
      stopDropsVolume: state === 'missing-volume',
    });
    const markerPath = resolve(f.workdir, 'marker.json');
    if (state === 'partial') f.write('.cache/local-approval-demo-stack/sentinel', 'preserve');
    if (['changed-container', 'failed-stop', 'incomplete-stop', 'missing-volume'].includes(state)) {
      await prepareLocalApprovalDemoStack(f.options);
      if (state === 'changed-container') f.setDbId('c'.repeat(64));
    }
    const before = existsSync(markerPath) ? readFileSync(markerPath) : null;
    f.calls.length = 0;
    const expectedRefusal = state === 'missing-volume' ? /approval stop retained volume/
      : state === 'incomplete-stop' ? /approval stop verification/ : /ownership marker|local command/;
    await assert.rejects(stopLocalApprovalDemoStack(f.options), (error) =>
      expectedRefusal.test(error.message) && !error.message.includes('private-secret-output'));
    if (before) {
      assert.notEqual(JSON.parse(readFileSync(markerPath, 'utf8')).phase, 'stopped');
      if (state === 'changed-container') assert.ok(before.equals(readFileSync(markerPath)));
    }
    if (!['failed-stop', 'incomplete-stop', 'missing-volume'].includes(state)) assert.ok(!f.calls.some((call) => call.args.includes('stop')));
    assert.ok(!f.calls.some((call) => call.args.some((arg) => ['rm', 'prune', 'reset', '--no-backup'].includes(arg))));
  }
});

test('approval admission and stop refuse unexpected labeled resources and foreign container metadata', async (t) => {
  for (const change of ['unexpected-label', 'duplicate-labeled-network', 'foreign-labeled-network', 'gateway-workdir', 'gateway-network', 'gateway-extra-network']) {
    const f = fixture(t, { approval: true });
    await prepareLocalApprovalDemoStack(f.options);
    const original = f.options.run;
    f.options.run = (command, args, options) => {
      const result = original(command, args, options);
      if (command !== 'docker') return result;
      if (change === 'unexpected-label' && args[0] === 'ps'
          && args.includes(`label=com.supabase.cli.project=${f.projectId}`)) {
        return { ...result, stdout: `${result.stdout}\nforeign-container` };
      }
      if (change.endsWith('labeled-network') && args[0] === 'network' && args[1] === 'ls'
          && args.includes(`label=com.supabase.cli.project=${f.projectId}`)) {
        const owned = `${f.projectId}-loopback`;
        return { ...result, stdout: change === 'duplicate-labeled-network' ? `${owned}\n${owned}` : 'foreign-network' };
      }
      if (args[0] === 'inspect' && args.includes('{{json .}}') && args.at(-1) === `supabase_kong_${f.projectId}`) {
        const metadata = JSON.parse(result.stdout);
        if (change === 'gateway-workdir') metadata.Config.Labels['com.supabase.cli.workdir'] = resolve(f.root, 'unrelated');
        if (change === 'gateway-network') metadata.NetworkSettings.Networks[`${f.projectId}-loopback`].NetworkID = 'f'.repeat(64);
        if (change === 'gateway-extra-network') metadata.NetworkSettings.Networks['unrelated-bridge'] = { NetworkID: 'f'.repeat(64) };
        return { ...result, stdout: JSON.stringify(metadata) };
      }
      return result;
    };
    const markerPath = resolve(f.workdir, 'marker.json');
    const before = readFileSync(markerPath);
    f.calls.length = 0;
    const expectedRefusal = change === 'unexpected-label' ? /approval project inventory/
      : change.endsWith('labeled-network') ? /approval network inventory/ : /approval project ownership/;
    await assert.rejects(assertLocalApprovalDemoStack(f.options), expectedRefusal);
    assert.ok(!f.calls.some((call) => call.args.some((arg) => ['start', 'stop', 'rm', 'prune', 'reset'].includes(arg))));
    f.calls.length = 0;
    await assert.rejects(stopLocalApprovalDemoStack(f.options), expectedRefusal);
    assert.ok(before.equals(readFileSync(markerPath)));
    assert.ok(!f.calls.some((call) => call.args.some((arg) => ['stop', 'rm', 'prune', 'reset'].includes(arg))));
  }
});

test('approval backend admits the exact migrated, empty and healthy stack using read-only owned SQL', async (t) => {
  const f = await admissionFixture(t);
  const markerPath = resolve(f.workdir, 'marker.json');
  const markerBefore = readFileSync(markerPath);
  const admitted = await admitLocalApprovalDemoBackend(f.admissionOptions);
  assert.deepEqual(admitted.context, f.stack);
  assert.equal(admitted.restImage, `public.ecr.aws/supabase/postgrest:v16.1 sha256:${'a'.repeat(64)}`);
  assert.equal(admitted.databaseVersion, '150008');
  assert.ok(markerBefore.equals(readFileSync(markerPath)));

  assert.equal(f.sqlCalls.length, 3);
  for (const { args, query } of f.sqlCalls) {
    assert.deepEqual(args, ['exec', '-i', f.stack.dbId, 'psql', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres']);
    assert.match(query.trim(), /^(select|show)\b/i);
    assert.ok(!args.includes(query), 'SQL is sent only through stdin');
  }
  assert.match(f.sqlCalls[0].query, /to_regprocedure\('public\.project_s_commit_delegated_booking_v2/);
  assert.match(f.sqlCalls[0].query, /to_regprocedure\('public\.project_s_read_delegated_booking_receipt_v2/);
  for (const table of [
    'authority_instance', 'authority_principals', 'actor_credentials', 'authority_events', 'booker_profiles',
    'mandate_reviews', 'mandates', 'delegated_preparations', 'step_up_requests', 'step_up_grants',
    'step_up_preparations', 'booking_epoch_keys', 'booking_receipts',
  ]) assert.match(f.sqlCalls[1].query, new RegExp(`not exists\\s*\\(select 1 from private\\.v2_${table}\\)`, 'i'));
  assert.match(f.sqlCalls[2].query.trim(), /^show server_version_num;?$/i);
  assert.equal(f.fetchCalls.length, 1);
  const { url, init } = f.fetchCalls[0];
  assert.equal(url, `${admissionApiUrl}/auth/v1/health`);
  assert.equal(new Headers(init.headers).get('apikey'), admissionAnonKey);
  assert.equal(new Headers(init.headers).get('authorization'), null);
  assert.equal(init.redirect, 'error');
  assert.ok(init.signal instanceof AbortSignal);
  assert.equal(f.healthCancellationCount(), 1);
  assert.ok(!f.calls.some((call) => call.args.some((arg) => ['start', 'reset', 'stop', 'rm', 'prune'].includes(arg))));

  assert.equal(f.clientCalls.length, 1);
  const service = f.clientCalls[0];
  assert.equal(service.apiUrl, admissionApiUrl);
  assert.equal(service.key, admissionServiceKey);
  assert.equal(service.sqlReads, 3);
  assert.equal(service.healthReads, 1);
  assert.deepEqual(service.options.auth, { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false });
  assert.equal(typeof service.options.global.fetch, 'function');
  assert.equal(JSON.stringify(admitted).includes(admissionServiceKey), false);
  assert.equal(JSON.stringify(f.calls).includes(admissionServiceKey), false);
  assert.equal(JSON.stringify(f.fetchCalls).includes(admissionServiceKey), false);
  assert.equal(f.rpcCalls.length, 0);
  assert.equal(f.authCalls.length, 0);

  const publicClient = admitted.createPublicClient();
  assert.equal(publicClient.key, admissionAnonKey);
  assert.equal(f.clientCalls.length, 2);
  assert.equal(f.clientCalls[1].key, admissionAnonKey);
  assert.equal(f.clientCalls[1].apiUrl, admissionApiUrl);
  const readArgs = { p_context: {}, p_mandate_id: 'synthetic-fixture-reference' };
  assert.deepEqual(await admitted.rpc('project_s_get_mandate_v2', readArgs), { data: 'synthetic result', error: null });
  assert.deepEqual(f.rpcCalls, [{ name: 'project_s_get_mandate_v2', args: readArgs }]);
  await admitted.auth.getUser('synthetic-account-token');
  assert.deepEqual(f.authCalls, ['synthetic-account-token']);
  assert.equal(admitted.sql('select 1;'), '1');
  assert.equal(f.sqlCalls.at(-1).args[2], f.stack.dbId);
  assert.equal(f.sqlCalls.at(-1).query, 'select 1;');
});

test('approval backend refuses schema, nonempty authority, runtime and Auth failures before creating a client', async (t) => {
  for (const { options, reason } of [
    { options: { schema: 'false' }, reason: /schema/ },
    { options: { schema: 'invalid' }, reason: /schema/ },
    { options: { schemaCommandFails: true }, reason: /schema|local command/ },
    { options: { empty: 'false' }, reason: /empty authority|state/ },
    { options: { empty: 'invalid' }, reason: /empty authority|state/ },
    { options: { databaseVersion: 'not a version' }, reason: /runtime/ },
    { options: { restImage: 'bad image' }, reason: /runtime/ },
    { options: { healthStatus: 503 }, reason: /health/ },
    { options: { healthStatus: 204 }, reason: /health/ },
    { options: { healthThrows: true }, reason: /approval backend health/ },
    { options: { healthBodyCancelThrows: true }, reason: /approval backend health/ },
  ]) {
    const f = await admissionFixture(t, options);
    const marker = resolve(f.workdir, 'marker.json');
    const before = readFileSync(marker);
    await assert.rejects(admitLocalApprovalDemoBackend(f.admissionOptions), (error) =>
      reason.test(error.message) && !error.message.includes(admissionServiceKey));
    assert.equal(f.clientCalls.length, 0);
    assert.ok(before.equals(readFileSync(marker)));
    assert.ok(f.sqlCalls.every(({ query }) => /^(select|show)\b/i.test(query.trim())));
    if ('schema' in options || options.schemaCommandFails || 'empty' in options) assert.equal(f.fetchCalls.length, 0);
    assert.ok(!f.calls.some((call) => call.args.some((arg) => ['start', 'reset', 'stop', 'rm', 'prune'].includes(arg))));
  }
});

test('approval backend refuses wrong loopback endpoint, mismatched public key and unsafe status credentials', async (t) => {
  for (const { status, reason, readCount } of [
    { status: admissionStatus({ apiUrl: 'http://127.0.0.1:9999' }), reason: /local API status/, readCount: 0 },
    { status: admissionStatus({ apiUrl: 'https://foreign.example.invalid' }), reason: /local API status/, readCount: 0 },
    { status: admissionStatus({ anonKey: 'sb_publishable_different-approval-fixture' }), reason: /browser configuration/, readCount: 0 },
    { status: admissionStatus({ serviceKey: '' }), reason: /approval backend keys/, readCount: 0 },
    { status: admissionStatus({ serviceKey: admissionAnonKey }), reason: /approval backend keys/, readCount: 0 },
    { status: admissionStatus({ serviceKey: 'not-a-service-key' }), reason: /approval backend keys/, readCount: 0 },
  ]) {
    const f = await admissionFixture(t, { status });
    await assert.rejects(admitLocalApprovalDemoBackend(f.admissionOptions), (error) =>
      reason.test(error.message) && !error.message.includes(admissionServiceKey));
    assert.equal(f.clientCalls.length, 0);
    assert.equal(f.fetchCalls.length, 0);
    assert.equal(f.sqlCalls.length, readCount);
    assert.ok(f.sqlCalls.every(({ query }) => /^select\b/i.test(query.trim())));
  }
});

test('approval backend refuses a changed service-role credential before building clients', async (t) => {
  const changedServiceKey = 'sb_secret_changed-synthetic-approval-fixture';
  const f = await admissionFixture(t, {
    statusAfterHealth: admissionStatus({ serviceKey: changedServiceKey }),
  });
  await assert.rejects(admitLocalApprovalDemoBackend(f.admissionOptions), (error) =>
    /approval backend keys|identity/.test(error.message) &&
    !error.message.includes(admissionServiceKey) && !error.message.includes(changedServiceKey));
  assert.equal(f.fetchCalls.length, 1);
  assert.equal(f.clientCalls.length, 0);
});

test('approval backend keeps native clients on the owned origin and exposes only bounded Auth and RPC results', async (t) => {
  const principalId = 'f0000000-0000-4000-8000-000000000001';
  const f = await admissionFixture(t, {
    rpcResult: (name) => {
      if (name === 'project_s_get_mandate_v2') return { data: null, error: {
        code: 'PT409', message: 'SLOT_UNAVAILABLE', details: admissionServiceKey, hint: 'private hint',
      } };
      if (name === 'project_s_read_delegated_booking_receipt_v2') return { data: null, error: {
        code: 'untrusted-code', message: admissionServiceKey, details: 'private body',
      } };
      throw new Error(admissionServiceKey);
    },
    authResult: (token) => token === 'synthetic-account-token'
      ? { data: { user: { id: principalId, is_anonymous: false, email: 'private@example.invalid' } }, error: null }
      : { data: { user: null }, error: { message: admissionServiceKey } },
  });
  const admitted = await admitLocalApprovalDemoBackend(f.admissionOptions);
  const send = f.clientCalls[0].options.global.fetch;
  for (const origin of ['https://foreign.example.invalid', 'http://127.0.0.1:9999', 'http://localhost:54321']) {
    await assert.rejects(send(`${origin}/rest/v1/fixture`, { headers: { authorization: 'Bearer synthetic-fixture' } }), /approval backend request/);
  }
  assert.equal(f.fetchCalls.length, 1);
  await send(`${admissionApiUrl}/rest/v1/fixture`, { credentials: 'include', redirect: 'follow' });
  assert.equal(f.fetchCalls.length, 2);
  assert.equal(f.fetchCalls[1].init.credentials, 'omit');
  assert.equal(f.fetchCalls[1].init.cache, 'no-store');
  assert.equal(f.fetchCalls[1].init.referrerPolicy, 'no-referrer');
  assert.equal(f.fetchCalls[1].init.redirect, 'error');

  assert.deepEqual(await admitted.rpc('project_s_get_mandate_v2', {}), { data: null, error: { code: 'PT409', message: 'SLOT_UNAVAILABLE' } });
  assert.deepEqual(await admitted.rpc('project_s_read_delegated_booking_receipt_v2', {}), {
    data: null, error: { code: 'XX000', message: 'The authority operation could not complete.' },
  });
  await assert.rejects(admitted.rpc('project_s_get_step_up_review_v2', {}), (error) =>
    /approval backend rpc/.test(error.message) && !error.message.includes(admissionServiceKey));

  const authFailure = { data: { user: null }, error: { message: 'Authentication is required.' } };
  for (const token of ['', admissionAnonKey, admissionServiceKey, 'psa2.synthetic']) {
    assert.deepEqual(await admitted.auth.getUser(token), authFailure);
  }
  assert.equal(f.authCalls.length, 0);
  assert.deepEqual(await admitted.auth.getUser('synthetic-failed-auth-token'), authFailure);
  assert.deepEqual(await admitted.auth.getUser('synthetic-account-token'), {
    data: { user: { id: principalId, is_anonymous: false } }, error: null,
  });
  assert.deepEqual(f.authCalls, ['synthetic-failed-auth-token', 'synthetic-account-token']);
});

test('approval backend refuses a replaced database before or during the read-only admission', async (t) => {
  for (const replaceAfterSchema of [false, true]) {
    const f = await admissionFixture(t, { replaceAfterSchema });
    if (!replaceAfterSchema) f.setDbId('c'.repeat(64));
    await assert.rejects(admitLocalApprovalDemoBackend(f.admissionOptions), /ownership marker|database identity|schema|backend/);
    assert.equal(f.clientCalls.length, 0);
    assert.equal(f.fetchCalls.length, 0);
    assert.ok(f.sqlCalls.every(({ args }) => args[2] === f.stack.dbId));
    if (!replaceAfterSchema) assert.equal(f.sqlCalls.length, 0);
  }
});

test('approval backend refuses native requests after the owned gateway or database is replaced', async (t) => {
  for (const component of ['gateway', 'database']) {
    const f = await admissionFixture(t);
    await admitLocalApprovalDemoBackend(f.admissionOptions);
    if (component === 'gateway') f.setGatewayId('c'.repeat(64));
    else f.setDbId('c'.repeat(64));
    const send = f.clientCalls[0].options.global.fetch;
    await assert.rejects(send(`${admissionApiUrl}/rest/v1/fixture`, {
      headers: { apikey: admissionServiceKey },
    }), (error) => /approval backend request/.test(error.message) && !error.message.includes(admissionServiceKey));
    assert.equal(f.fetchCalls.length, 1, 'Only the initial health check reached the injected transport');
  }
});

test('additional approval-stack proof requires exact CI, disposable authorization and arguments before backend setup', (t) => {
  const f = fixture(t);
  const script = fileURLToPath(new URL('../../scripts/check-reviewed-booker-profiles.mjs', import.meta.url));
  // A temporary working directory and isolated PATH ensure a guard regression
  // cannot reach the real repository stack or launch Docker through PATH.
  const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !['path', 'ci', 'project_s_disposable_authority_test'].includes(key.toLowerCase())));
  const commonArgs = ['--approval-demo-stack', '--browser'];
  for (const { env, args } of [
    { env: { PROJECT_S_DISPOSABLE_AUTHORITY_TEST: '1' }, args: commonArgs },
    { env: { CI: 'true' }, args: commonArgs },
    { env: { CI: 'true', PROJECT_S_DISPOSABLE_AUTHORITY_TEST: '1' }, args: [...commonArgs, '--extra'] },
  ]) {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd: f.root, env: { ...baseEnv, ...env, PATH: f.root }, encoding: 'utf8', timeout: 15_000, windowsHide: true,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.equal(result.stdout.trim(), '');
    assert.equal(result.stderr.trim(), 'Private authority proof failed at: explicit disposable-test authorization. Diagnostics withheld to protect local credentials and private data.');
  }
});
