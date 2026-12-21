import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, relative, resolve, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createClient } from '@supabase/supabase-js';
import { acquireBootstrapLock, configuredPorts, environmentProblems, parseEnv, portAvailable } from './local-setup.mjs';

const hash = (value) => createHash('sha256').update(value).digest('hex');
const fail = (stage) => { throw new Error(`Local demo stack refused at: ${stage}. Existing data was not removed; child diagnostics are withheld.`); };
const runDefault = (command, args, options) => spawnSync(command, args, {
  ...options, shell: false, windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024,
});
const successful = (result) => !result.error && result.status === 0;
const samePath = (a, b) => process.platform === 'win32'
  ? a.replaceAll('\\', '/').toLowerCase() === b.replaceAll('\\', '/').toLowerCase()
  : a === b;

function ownedPath(root, path) {
  const child = relative(root, path);
  if (child === '..' || child.startsWith(`..${sep}`)) fail('owned path');
  let current = root;
  for (const part of ['', ...child.split(sep).filter(Boolean)]) {
    if (part) current = resolve(current, part);
    if (!existsSync(current)) continue;
    if (lstatSync(current).isSymbolicLink() || !samePath(realpathSync(current), current)) fail('redirected path');
  }
}

function files(root, projectId) {
  const base = resolve(root, 'supabase');
  const entries = [];
  const visit = (name) => {
    const path = resolve(base, name);
    ownedPath(root, path);
    const stat = lstatSync(path);
    if (stat.isDirectory()) {
      for (const child of readdirSync(path).sort()) {
        if (['.env', '.temp', '.branches'].includes(child)) continue;
        visit(`${name}/${child}`);
      }
    } else if (stat.isFile()) {
      let bytes = readFileSync(path);
      if (name === 'config.toml' && projectId) {
        const text = bytes.toString('utf8');
        if (!/^project_id\s*=\s*"project-s-local"\s*$/m.test(text)) fail('canonical source project');
        bytes = Buffer.from(text.replace(/^project_id\s*=\s*"project-s-local"\s*$/m, `project_id = "${projectId}"`));
      }
      entries.push([name, bytes]);
    } else fail('source file type');
  };
  for (const name of ['config.toml', 'seed.sql', 'migrations', 'functions']) visit(name);
  return entries.sort(([a], [b]) => a.localeCompare(b));
}

const fingerprint = (entries) => {
  const digest = createHash('sha256');
  for (const [name, bytes] of entries) digest.update(name).update('\0').update(bytes).update('\0');
  return digest.digest('hex');
};

function setup({ root = process.cwd(), env = process.env, run = runDefault, probe = portAvailable } = {}, approval = false) {
  root = resolve(root);
  ownedPath(root, root);
  const workdir = resolve(root, approval ? '.cache/local-approval-demo-stack' : '.cache/local-demo-stack');
  const markerPath = resolve(workdir, 'marker.json');
  const publicPath = resolve(approval ? workdir : root, '.env.local');
  const projectId = `${approval ? 'project-s-approval-demo' : 'project-s-demo'}-${hash(root).slice(0, 12)}`;
  const containerName = `supabase_db_${projectId}`;
  const networkName = `${projectId}-loopback`;
  for (const path of [workdir, markerPath, publicPath, resolve(root, 'supabase/functions/.env'), resolve(workdir, 'supabase/functions/.env')]) ownedPath(root, path);
  const invoke = (command, args, { cwd = root, timeout = 20_000, input } = {}) => {
    const result = run(command, args, { cwd, timeout, env, ...(input === undefined ? {} : { input }) });
    if (!successful(result)) fail('local command');
    return String(result.stdout ?? '').trim();
  };
  if (environmentProblems(env).length || Object.entries(env).some(([key, value]) => key.startsWith('VITE_')
    && !(key === 'VITE_PROJECT_S_DEPLOYMENT_AUDIENCE' && value === 'self-hosted'))) fail('process environment');
  for (const path of ['supabase/.temp/project-ref', '.supabase/project-ref']) {
    if (existsSync(resolve(root, path))) fail('hosted link');
  }
  for (const path of ['.env', '.env.local', '.env.development', '.env.development.local', 'supabase/functions/.env']) {
    const full = resolve(root, path);
    ownedPath(root, full);
    if (existsSync(full) && environmentProblems(parseEnv(readFileSync(full, 'utf8'))).length) fail('checkout environment');
    if (['.env', '.env.development', '.env.development.local'].includes(path) && existsSync(full)) fail('alternate Vite environment');
  }
  const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
  if (pkg.name !== 'project-s' || !samePath(invoke('git', ['rev-parse', '--show-toplevel']), root)) fail('checkout');
  if (!existsSync(resolve(root, 'node_modules/supabase/dist/supabase.js'))) fail('installed CLI');
  if (!existsSync(resolve(root, 'supabase/functions/_shared/.generated/contracts/dist/index.js'))) fail('built Edge packages');
  const endpoint = env.DOCKER_HOST && !env.DOCKER_CONTEXT ? env.DOCKER_HOST
    : JSON.parse(invoke('docker', ['context', 'inspect', ...(env.DOCKER_CONTEXT ? [env.DOCKER_CONTEXT] : []), '--format', '{{json .Endpoints.docker.Host}}']));
  if (typeof endpoint !== 'string' || (!/^unix:\/\/\//.test(endpoint) && !/^npipe:\/\/\/\/\.\/pipe\/[^/]+$/.test(endpoint))) fail('local Docker endpoint');
  if (!/^\d+\.\d+\.\d+/.test(invoke('docker', ['info', '--format', '{{.ServerVersion}}']))) fail('Docker readiness');
  const source = files(root, projectId);
  const sourceDigest = fingerprint(source);
  const cli = (args, options) => invoke(process.execPath,
    [resolve(root, 'node_modules/supabase/dist/supabase.js'), '--workdir', workdir, '--network-id', networkName, ...args], options);
  const containers = () => invoke('docker', ['ps', '-a', '--format', '{{json .}}']).split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
  const projectContainers = () => invoke('docker', ['ps', '-a', '--filter', `label=com.supabase.cli.project=${projectId}`,
    '--format', '{{.Names}}']).split(/\r?\n/).filter(Boolean);
  const volumes = () => invoke('docker', ['volume', 'ls', '--format', '{{.Name}}']).split(/\r?\n/).filter(Boolean);
  const networkNames = () => invoke('docker', ['network', 'ls', '--format', '{{.Name}}']).split(/\r?\n/).filter(Boolean);
  const projectNetworks = () => invoke('docker', ['network', 'ls', '--filter', `label=com.supabase.cli.project=${projectId}`,
    '--format', '{{.Name}}']).split(/\r?\n/).filter(Boolean);
  const inspectNetwork = (expectedId) => {
    const item = JSON.parse(invoke('docker', ['network', 'inspect', '--format', '{{json .}}', networkName]));
    if (!/^[a-f0-9]{64}$/.test(item.Id) || (expectedId && item.Id !== expectedId)
      || item.Name !== networkName || item.Driver !== 'bridge'
      || item.Options?.['com.docker.network.bridge.host_binding_ipv4'] !== '127.0.0.1'
      || item.Labels?.['com.project-s.demo.root'] !== hash(root)) fail('owned loopback network');
    return item.Id;
  };
  const inspectDbDetails = () => {
    const item = JSON.parse(invoke('docker', ['inspect', '--format', '{{json .}}', containerName]));
    const data = item.Mounts?.filter((mount) => mount.Destination === '/var/lib/postgresql/data');
    if (!/^[a-f0-9]{64}$/.test(item.Id) || item.Name !== `/${containerName}` || item.State?.Running !== true
      || item.Config?.Labels?.['com.supabase.cli.project'] !== projectId
      || !samePath(item.Config?.Labels?.['com.supabase.cli.workdir'] ?? '', workdir)
      || item.Mounts?.length !== 1 || data?.length !== 1 || data[0].Type !== 'volume' || data[0].Name !== `supabase_db_${projectId}`) fail('database identity');
    return { id: item.Id, volume: data[0].Name };
  };
  const inspectDb = () => inspectDbDetails().id;
  const assertNetworkBindings = (marker) => {
    inspectNetwork(marker.networkId);
    const owned = containers().filter((entry) => typeof entry.Names === 'string' && entry.Names.endsWith(`_${projectId}`));
    if (!owned.some((entry) => typeof entry.Ports === 'string' && /:54321->/.test(entry.Ports) && /^Up\b/.test(entry.Status))) fail('owned local API port');
    for (const container of owned) {
      const item = JSON.parse(invoke('docker', ['inspect', '--format', '{{json .NetworkSettings}}', container.Names]));
      if (item.Networks?.[networkName]?.NetworkID !== marker.networkId) fail('container network binding');
      for (const bindings of Object.values(item.Ports ?? {})) {
        if (bindings !== null && (!Array.isArray(bindings) || bindings.some((binding) => binding.HostIp !== '127.0.0.1'))) fail('non-loopback published port');
      }
    }
  };
  const assertApprovalOwnership = (marker) => {
    // The locked CLI may prune project-labelled networks on stop. A custom
    // network can be unlabelled; any labelled network must be this verified one.
    const labelledNetworks = projectNetworks();
    if (labelledNetworks.length > 1 || labelledNetworks.some((name) => name !== networkName)) fail('approval network inventory');
    const owned = containers().filter((entry) => {
      if (typeof entry.Names !== 'string') fail('approval project inventory');
      return entry.Names.endsWith(`_${projectId}`);
    }).map((entry) => entry.Names).sort();
    const labelled = projectContainers().sort();
    if (!owned.length || new Set(labelled).size !== labelled.length || JSON.stringify(owned) !== JSON.stringify(labelled)) {
      fail('approval project inventory');
    }
    for (const name of owned) {
      const item = JSON.parse(invoke('docker', ['inspect', '--format', '{{json .}}', name]));
      if (!/^[a-f0-9]{64}$/.test(item.Id) || item.Name !== `/${name}`
        || item.Config?.Labels?.['com.supabase.cli.project'] !== projectId
        || !samePath(item.Config?.Labels?.['com.supabase.cli.workdir'] ?? '', workdir)
        || Object.keys(item.NetworkSettings?.Networks ?? {}).join(',') !== networkName
        || item.NetworkSettings?.Networks?.[networkName]?.NetworkID !== marker.networkId
        || (name === containerName && item.Id !== marker.databaseContainerId)) fail('approval project ownership');
    }
  };
  const context = (marker, captureStatus) => {
    assertNetworkBindings(marker);
    if (approval) assertApprovalOwnership(marker);
    const values = parseEnv(cli(['status', '-o', 'env']));
    if (values.API_URL !== 'http://127.0.0.1:54321' || !values.ANON_KEY || /[\r\n]/.test(values.ANON_KEY)) fail('local API status');
    const publicValues = parseEnv(readFileSync(publicPath, 'utf8'));
    if (Object.keys(publicValues).sort().join(',') !== 'VITE_SUPABASE_PUBLISHABLE_KEY,VITE_SUPABASE_URL'
      || publicValues.VITE_SUPABASE_URL !== values.API_URL || publicValues.VITE_SUPABASE_PUBLISHABLE_KEY !== values.ANON_KEY
      || environmentProblems(publicValues).length) fail('browser configuration');
    if (captureStatus) captureStatus(values);
    return { root, workdir, projectId, containerName, dbId: marker.databaseContainerId, networkId: marker.networkId, sourceDigest,
      apiUrl: values.API_URL, anonKey: values.ANON_KEY, ...(approval ? { publicEnvPath: publicPath } : {}) };
  };
  const readMarker = () => {
    if (!existsSync(markerPath)) fail('missing ownership marker');
    const marker = JSON.parse(readFileSync(markerPath, 'utf8'));
    const names = ['version', 'phase', 'root', 'projectId', 'databaseContainerId', 'networkId', 'sourceDigest', 'publicEnvDigest', 'edgeEnvDigest'];
    if (Object.keys(marker).sort().join(',') !== names.sort().join(',') || marker.version !== 1 || marker.phase !== 'ready'
      || marker.root !== root || marker.projectId !== projectId || marker.sourceDigest !== sourceDigest
      || !/^[a-f0-9]{64}$/.test(marker.databaseContainerId) || !/^[a-f0-9]{64}$/.test(marker.networkId)
      || inspectDb() !== marker.databaseContainerId) fail('ownership marker');
    inspectNetwork(marker.networkId);
    if (fingerprint(files(workdir)) !== sourceDigest) fail('staged source changed');
    if (!existsSync(publicPath) || hash(readFileSync(publicPath)) !== marker.publicEnvDigest
      || hash(readFileSync(resolve(workdir, 'supabase/functions/.env'))) !== marker.edgeEnvDigest) fail('generated environment changed');
    return marker;
  };
  return { root, workdir, markerPath, publicPath, projectId, containerName, networkName, source, sourceDigest, invoke, cli,
    containers, projectContainers, volumes, networkNames, projectNetworks, inspectNetwork, inspectDb, inspectDbDetails,
    assertNetworkBindings, assertApprovalOwnership, context, readMarker, probe };
}

export async function assertLocalDemoStack(options = {}) {
  try {
    const state = setup(options);
    const marker = state.readMarker();
    return state.context(marker);
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Local demo stack refused at:')) throw error;
    fail('configuration or command');
  }
}

async function prepareDemoStack({ log = console.log, lock = acquireBootstrapLock, ...options } = {}, approval = false) {
  const release = lock();
  try {
    const state = setup(options, approval);
    const { root, workdir, markerPath, publicPath, projectId, source, sourceDigest } = state;
    if (existsSync(workdir)) {
      if (approval) fail('existing approval state');
      const marker = state.readMarker();
      log('Reusing the verified demo database without resetting data or regenerating secrets.');
      return state.context(marker);
    }
    if (!approval && (existsSync(publicPath) || existsSync(resolve(root, 'supabase/functions/.env')))) fail('existing generated environment');
    if (state.containers().some((entry) => typeof entry.Names !== 'string' || entry.Names.endsWith(`_${projectId}`))
      || state.volumes().some((name) => name.endsWith(`_${projectId}`)) || state.networkNames().includes(state.networkName)
      || (approval && (state.projectContainers().length || state.projectNetworks().length))) fail(approval ? 'existing approval resources' : 'existing demo data');
    for (const port of [...configuredPorts(readFileSync(resolve(root, 'supabase/config.toml'), 'utf8')), 4173]) {
      if (!await state.probe(port)) fail('occupied local port');
    }
    mkdirSync(workdir, { recursive: true, mode: 0o700 });
    for (const [name, bytes] of source) {
      const destination = resolve(workdir, 'supabase', name);
      ownedPath(root, destination);
      mkdirSync(dirname(destination), { recursive: true });
      writeFileSync(destination, bytes, { flag: 'wx' });
    }
    const marker = { version: 1, phase: 'starting', root, projectId, databaseContainerId: null,
      networkId: null, sourceDigest, publicEnvDigest: null, edgeEnvDigest: null };
    const save = () => writeFileSync(markerPath, `${JSON.stringify(marker)}\n`, { mode: 0o600 });
    save();
    const createdNetwork = state.invoke('docker', ['network', 'create', '--driver', 'bridge',
      '--label', `com.project-s.demo.root=${hash(root)}`, '--opt', 'com.docker.network.bridge.host_binding_ipv4=127.0.0.1', state.networkName]);
    marker.networkId = state.inspectNetwork(createdNetwork); save();
    state.invoke(process.execPath, [resolve(root, 'scripts/write-local-edge-env.mjs')], { cwd: workdir });
    log('Starting a separate disposable demo project; existing Project S volumes remain untouched.');
    state.cli(['start'], { timeout: 600_000 });
    const freshDatabase = state.inspectDbDetails();
    marker.databaseContainerId = freshDatabase.id;
    marker.phase = 'initializing'; save();
    if (fingerprint(files(workdir)) !== sourceDigest || state.inspectDb() !== marker.databaseContainerId) fail('new database ownership');
    if (approval) {
      state.assertNetworkBindings(marker);
      state.assertApprovalOwnership(marker);
    }
    log('Applying migrations only to the newly created, verified demo database.');
    state.cli(['db', 'reset', '--local'], { timeout: 600_000 });
    const initializedDatabase = state.inspectDbDetails();
    if (initializedDatabase.volume !== freshDatabase.volume) fail('database identity after initialization');
    // Supabase may recreate its DB container during the controlled fresh reset.
    // Only this first reset may update the ID; ready reuse never adopts a new ID.
    marker.databaseContainerId = initializedDatabase.id;
    state.assertNetworkBindings(marker);
    state.invoke(process.execPath, [resolve(root, 'scripts/wait-for-local-db.mjs')], { cwd: workdir, timeout: 90_000 });
    const values = parseEnv(state.cli(['status', '-o', 'env']));
    if (values.API_URL !== 'http://127.0.0.1:54321' || !values.ANON_KEY || /[\r\n]/.test(values.ANON_KEY)) fail('local API status');
    const publicText = `# Generated for this owned local ${approval ? 'approval ' : ''}demo stack.\nVITE_SUPABASE_URL=${values.API_URL}\nVITE_SUPABASE_PUBLISHABLE_KEY=${values.ANON_KEY}\n`;
    if (environmentProblems(parseEnv(publicText)).length) fail('public API credential');
    writeFileSync(publicPath, publicText, { flag: 'wx', mode: 0o600 });
    marker.publicEnvDigest = hash(readFileSync(publicPath));
    marker.edgeEnvDigest = hash(readFileSync(resolve(workdir, 'supabase/functions/.env')));
    if (approval) {
      state.assertNetworkBindings(marker);
      state.assertApprovalOwnership(marker);
    }
    marker.phase = 'ready'; save();
    return state.context(state.readMarker());
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Local demo stack refused at:')) throw error;
    fail('configuration or command');
  } finally { release(); }
}

export async function prepareLocalDemoStack(options = {}) {
  return prepareDemoStack(options);
}

/** Fresh-only foundation; this neither configures authority nor serves a route. */
export async function prepareLocalApprovalDemoStack(options = {}) {
  return prepareDemoStack(options, true);
}

export async function assertLocalApprovalDemoStack(options = {}) {
  try {
    const state = setup(options, true);
    return state.context(state.readMarker());
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Local demo stack refused at:')) throw error;
    fail('configuration or command');
  }
}

/** Shared prerequisite for synthetic fixtures; checks only, with no issuance. */
export function assertSyntheticAuthoritySchema(sql) {
  try {
    if (sql(`select (to_regclass('private.v2_delegated_preparations') is not null
      and to_regclass('private.v2_step_up_requests') is not null
      and to_regclass('private.v2_step_up_grants') is not null
      and to_regclass('private.v2_step_up_preparations') is not null
      and to_regclass('private.v2_booking_epoch_keys') is not null
      and exists (select 1 from information_schema.columns where table_schema='private'
        and table_name='v2_booking_receipts' and column_name='step_up_preparation_id')
      and to_regprocedure('public.project_s_prepare_delegated_booking_v2(jsonb,uuid,uuid,jsonb)') is not null
      and to_regprocedure('public.project_s_get_step_up_review_v2(jsonb,uuid)') is not null
      and to_regprocedure('public.project_s_get_delegated_step_up_v2(jsonb,uuid)') is not null
      and to_regprocedure('public.project_s_approve_step_up_v2(jsonb,uuid,uuid,uuid,bigint,text)') is not null
      and to_regprocedure('public.project_s_revoke_step_up_v2(jsonb,uuid,bigint)') is not null
      and to_regprocedure('public.project_s_commit_delegated_booking_v2(jsonb,uuid,uuid)') is not null
      and to_regprocedure('public.project_s_read_delegated_booking_receipt_v2(jsonb,uuid)') is not null
      and to_regclass('private.v2_authority_instance') is not null
      and to_regclass('private.v2_authority_principals') is not null
      and to_regclass('private.v2_actor_credentials') is not null
      and to_regclass('private.v2_authority_events') is not null
      and to_regclass('private.v2_booker_profiles') is not null
      and to_regclass('private.v2_mandate_reviews') is not null
      and to_regclass('private.v2_mandates') is not null
      and to_regclass('private.v2_authority_recovery_fence') is not null
      and to_regprocedure('public.project_s_register_actor_v2(jsonb,uuid,uuid,bytea,text,timestamptz)') is not null
      and to_regprocedure('public.project_s_get_actor_credential_v2(uuid,uuid,bigint)') is not null
      and to_regprocedure('public.project_s_revoke_actor_v2(jsonb,uuid,bigint)') is not null
      and to_regprocedure('public.project_s_create_booker_profile_v2(jsonb,uuid,jsonb)') is not null
      and to_regprocedure('public.project_s_delete_booker_profile_v2(jsonb,uuid,bigint)') is not null
      and to_regprocedure('public.project_s_create_mandate_review_v2(jsonb,uuid,jsonb)') is not null
      and to_regprocedure('public.project_s_approve_mandate_v2(jsonb,uuid,uuid,bigint,text)') is not null
      and to_regprocedure('public.project_s_get_mandate_v2(jsonb,uuid)') is not null
      and to_regprocedure('public.project_s_revoke_mandate_v2(jsonb,uuid,bigint)') is not null)::text;`) !== 'true') {
      fail('synthetic authority schema');
    }
  } catch { fail('synthetic authority schema'); }
}

// Role inspection prevents accidentally selecting the wrong CLI key. It does
// not verify JWT signatures; the owned local services still verify each call.
const apiKeyRole = (value) => {
  if (typeof value !== 'string' || !value || value.length > 4_096 || /\s/.test(value)) return null;
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(value)) return 'anon';
  if (/^sb_secret_[A-Za-z0-9_-]+$/.test(value)) return 'service_role';
  const parts = value.split('.');
  if (parts.length !== 3 || !parts.every((part) => /^[A-Za-z0-9_-]+$/.test(part))) return null;
  try {
    const role = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')).role;
    return ['anon', 'service_role'].includes(role) ? role : null;
  } catch { return null; }
};

/** Trusted local backend only: no authority configuration, fixtures or listener. */
export async function admitLocalApprovalDemoBackend({ clientFactory = createClient, fetch: send = globalThis.fetch, ...options } = {}) {
  try {
    const state = setup(options, true);
    let values;
    const context = Object.freeze(state.context(state.readMarker(), (status) => { values = status; }));
    const { apiUrl, anonKey, dbId } = context;
    const serviceKey = values.SERVICE_ROLE_KEY;
    if (apiKeyRole(anonKey) !== 'anon' || apiKeyRole(serviceKey) !== 'service_role' || serviceKey === anonKey) fail('approval backend keys');
    const gatewayName = `supabase_kong_${context.projectId}`;
    const readGateway = () => {
      try {
        const gateway = JSON.parse(state.invoke('docker', ['inspect', '--format', '{{json .}}', gatewayName]));
        const ports = Object.values(gateway.NetworkSettings?.Ports ?? {});
        if (!/^[a-f0-9]{64}$/.test(gateway.Id) || gateway.Name !== `/${gatewayName}` || gateway.State?.Running !== true
          || gateway.Config?.Labels?.['com.supabase.cli.project'] !== context.projectId
          || !samePath(gateway.Config?.Labels?.['com.supabase.cli.workdir'] ?? '', context.workdir)
          || Object.keys(gateway.NetworkSettings?.Networks ?? {}).join(',') !== state.networkName
          || gateway.NetworkSettings?.Networks?.[state.networkName]?.NetworkID !== context.networkId
          || ports.some((bindings) => bindings !== null && (!Array.isArray(bindings)
            || bindings.some((binding) => binding.HostIp !== '127.0.0.1')))
          || ports.filter(Array.isArray).flat().filter((binding) => binding.HostPort === '54321').length !== 1) {
          fail('approval backend identity');
        }
        return gateway.Id;
      } catch { fail('approval backend identity'); }
    };
    const gatewayId = readGateway();
    const assertPinnedBackend = () => {
      if (state.inspectDb() !== dbId || readGateway() !== gatewayId) fail('approval backend identity');
    };
    const sql = (query) => {
      try {
        if (typeof query !== 'string' || !query || state.inspectDb() !== dbId) fail('approval backend sql');
        return state.invoke('docker', ['exec', '-i', dbId, 'psql', '-X', '-q', '-A', '-t',
          '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres'], { input: query });
      } catch { fail('approval backend sql'); }
    };
    assertSyntheticAuthoritySchema(sql);
    // The migration-owned recovery fence is deliberately initialized; every
    // authority/receipt table below must be empty before a new runtime is admitted.
    if (sql(`select (not exists(select 1 from private.v2_authority_instance)
      and not exists(select 1 from private.v2_authority_principals)
      and not exists(select 1 from private.v2_actor_credentials)
      and not exists(select 1 from private.v2_authority_events)
      and not exists(select 1 from private.v2_booker_profiles)
      and not exists(select 1 from private.v2_mandate_reviews)
      and not exists(select 1 from private.v2_mandates)
      and not exists(select 1 from private.v2_delegated_preparations)
      and not exists(select 1 from private.v2_step_up_requests)
      and not exists(select 1 from private.v2_step_up_grants)
      and not exists(select 1 from private.v2_step_up_preparations)
      and not exists(select 1 from private.v2_booking_epoch_keys)
      and not exists(select 1 from private.v2_booking_receipts))::text;`) !== 'true') fail('empty authority state');

    const restImage = state.invoke('docker', ['inspect', '--format', '{{.Config.Image}} {{.Image}}', `supabase_rest_${context.projectId}`]);
    const databaseVersion = sql('show server_version_num;');
    if (!/^[-a-z\d./:_@]+ sha256:[a-f0-9]{64}$/i.test(restImage) || !/^\d{6}$/.test(databaseVersion)
      || restImage.includes(serviceKey) || restImage.includes(anonKey)) fail('approval backend runtime');

    const guardedFetch = async (input, init) => {
      try {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.origin !== apiUrl || url.username || url.password) fail('approval backend request');
        assertPinnedBackend();
        const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        const deadline = AbortSignal.timeout(10_000);
        const response = await send(input, { ...init, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
          redirect: 'error', signal: callerSignal ? AbortSignal.any([callerSignal, deadline]) : deadline });
        if (response.redirected || response.type === 'opaqueredirect' || (response.url && response.url !== url.href)) {
          try { void response.body?.cancel().catch(() => undefined); } catch { /* Preserve the fixed refusal. */ }
          fail('approval backend request');
        }
        return response;
      } catch { fail('approval backend request'); }
    };
    try {
      const health = await guardedFetch(`${apiUrl}/auth/v1/health`, { headers: { apikey: anonKey } });
      let deadline;
      try {
        await Promise.race([health.body?.cancel(), new Promise((_, reject) => {
          deadline = setTimeout(() => reject(new Error('Health cancellation did not finish.')), 10_000);
        })]);
      } finally { clearTimeout(deadline); }
      if (health.status !== 200 || !health.ok) fail('approval backend health');
    } catch { fail('approval backend health'); }
    let currentServiceKey;
    const current = state.context(state.readMarker(), (status) => { currentServiceKey = status.SERVICE_ROLE_KEY; });
    if (current.dbId !== dbId || current.networkId !== context.networkId || current.sourceDigest !== context.sourceDigest
      || current.apiUrl !== apiUrl || current.anonKey !== anonKey || currentServiceKey !== serviceKey) fail('approval backend identity');
    assertPinnedBackend();

    const client = (key) => {
      try {
        return clientFactory(apiUrl, key, {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
          global: { fetch: guardedFetch },
        });
      } catch { fail('approval backend client'); }
    };
    const server = client(serviceKey);
    const canonicalMessages = new Set(['VERSION_CONFLICT', 'SLOT_UNAVAILABLE', 'PREPARATION_STALE', 'OUTSIDE_BOOKING_WINDOW',
      'IDEMPOTENCY_KEY_REUSED', 'MANDATE_EXPIRED', 'RECEIPT_UNAVAILABLE', 'canceling statement due to statement timeout']);
    const rpc = async (name, args) => {
      try {
        const result = await server.rpc(name, args);
        const code = result?.error?.code;
        if (!result || result.error) return { data: null, error: {
          code: typeof code === 'string' && /^[A-Z0-9]{5,8}$/.test(code) ? code : 'XX000',
          message: canonicalMessages.has(result?.error?.message) ? result.error.message : 'The authority operation could not complete.',
        } };
        return { data: result.data, error: null };
      } catch { fail('approval backend rpc'); }
    };
    const authFailure = () => ({ data: { user: null }, error: { message: 'Authentication is required.' } });
    const auth = { getUser: async (token) => {
      if (typeof token !== 'string' || !token || /\s/.test(token) || token.startsWith('psa2.') || token === serviceKey || token === anonKey) return authFailure();
      try {
        const result = await server.auth.getUser(token);
        const user = result?.data?.user;
        return result?.error || typeof user?.id !== 'string' ? authFailure()
          : { data: { user: { id: user.id, is_anonymous: user.is_anonymous } }, error: null };
      } catch { return authFailure(); }
    } };
    return { context, sql, rpc, auth, createPublicClient: () => client(anonKey), restImage, databaseVersion };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Local demo stack refused at:')) throw error;
    fail('approval backend admission');
  }
}

/**
 * Internal stack stop after the caller has closed admission and drained its
 * work. Retains staging, volumes and marker; it is not account/data disposal.
 */
export async function stopLocalApprovalDemoStack({ lock = acquireBootstrapLock, ...options } = {}) {
  const release = lock();
  try {
    const state = setup(options, true);
    const marker = state.readMarker();
    state.context(marker);
    state.cli(['stop', '--project-id', state.projectId], { timeout: 600_000 });
    if (state.projectContainers().length || state.containers().some((entry) => typeof entry.Names !== 'string'
      || entry.Names.endsWith(`_${state.projectId}`))) fail('approval stop verification');
    if (!state.volumes().includes(`supabase_db_${state.projectId}`)) fail('approval stop retained volume');
    ownedPath(state.root, state.markerPath);
    writeFileSync(state.markerPath, `${JSON.stringify({ ...marker, phase: 'stopped' })}\n`, { mode: 0o600 });
    return { projectId: state.projectId, state: 'stopped', dataRetained: true };
  } catch (error) {
    if (error instanceof Error && error.message.startsWith('Local demo stack refused at:')) throw error;
    fail('configuration or command');
  } finally { release(); }
}
