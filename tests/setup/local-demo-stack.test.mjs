import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, relative, resolve, sep } from 'node:path';
import test from 'node:test';
import {
  assertLocalDemoStack, prepareLocalDemoStack,
  assertLocalApprovalDemoStack, prepareLocalApprovalDemoStack, stopLocalApprovalDemoStack,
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
  const database = `supabase_db_${projectId}`;
  const gateway = `supabase_kong_${projectId}`;
  const network = `${projectId}-loopback`;
  const calls = [];
  const ok = (stdout = '') => ({ status: 0, stdout });
  const run = (command, args, options) => {
    calls.push({ command, args, cwd: options.cwd });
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
        Id: 'e'.repeat(64), Name: `/${gateway}`, State: { Running: started },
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
    if (args.includes('status')) return ok('API_URL="http://127.0.0.1:54321"\nANON_KEY="public-fixture-key"\nSERVICE_ROLE_KEY="private-fixture-service-key"\n');
    return ok();
  };
  const options = { root, env: {}, run, probe: async () => true, lock: () => () => {}, log: () => {} };
  return { root, workdir, projectId, write, calls, options, setDbId: (value) => { dbId = value; } };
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
