import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  admitLocalApprovalDemoBackend, assertLocalApprovalDemoStack, prepareLocalApprovalDemoStack, stopLocalApprovalDemoStack,
} from './lib/local-demo-stack.mjs';

// This CI probe follows the existing demo's verified stop. The child owns
// all synthetic authority fixtures and must prove drain and cleanup before
// the parent verifies the empty state and stops the separate stack.
let stage = 'disposable CI runner';
const check = (condition) => {
  if (!condition) throw new Error('Approval demo stack assertion failed.');
};
const digest = (path) => existsSync(path)
  ? createHash('sha256').update(readFileSync(path)).digest('hex')
  : null;
const docker = (args) => {
  const result = spawnSync('docker', args, {
    encoding: 'utf8', windowsHide: true, timeout: 20_000, maxBuffer: 256 * 1024,
  });
  check(!result.error && result.status === 0);
  return result.stdout.trim();
};

// Compare complete seeded account and scheduling rows without bringing their
// values, passwords or private booking data into an artifact or diagnostic.
const baselineDigest = (sql) => sql(`select encode(extensions.digest(jsonb_build_array(
  (select coalesce(jsonb_agg(to_jsonb(u) order by u.id),'[]') from auth.users u),
  (select coalesce(jsonb_agg(to_jsonb(i) order by i.id),'[]') from auth.identities i),
  (select coalesce(jsonb_agg(to_jsonb(s) order by s.id),'[]') from auth.sessions s),
  (select coalesce(jsonb_agg(to_jsonb(p) order by p.id),'[]') from public.profiles p),
  (select coalesce(jsonb_agg(to_jsonb(m) order by m.id),'[]') from public.meeting_types m),
  (select coalesce(jsonb_agg(to_jsonb(a) order by a.id),'[]') from public.availabilities a),
  (select coalesce(jsonb_agg(to_jsonb(a) order by a.id),'[]') from public.specific_date_availabilities a),
  (select coalesce(jsonb_agg(to_jsonb(b) order by b.id),'[]') from public.bookings b),
  (select coalesce(jsonb_agg(to_jsonb(v) order by v.owner_id),'[]') from private.scheduling_authority_versions v)
)::text,'sha256'),'hex');`);

async function main() {
  check(process.env.CI === 'true' && process.argv.length === 2);
  const previousWorkdir = resolve('.cache/local-demo-stack');
  const previousMarker = resolve(previousWorkdir, 'marker.json');
  stage = 'previous repeatable demo evidence';
  const previousProject = JSON.parse(readFileSync(previousMarker, 'utf8')).projectId;
  check(/^project-s-demo-[a-f0-9]{12}$/.test(previousProject));
  const protectedFiles = [
    '.env.local', 'supabase/functions/.env', previousMarker,
    resolve(previousWorkdir, 'supabase/functions/.env'),
  ];
  const protectedDigests = protectedFiles.map(digest);
  check(protectedDigests[0] && protectedDigests[2] && protectedDigests[3]);
  const previousVolumes = () => docker(['volume', 'ls', '--format', '{{.Name}}'])
    .split(/\r?\n/).filter((name) => name.endsWith(`_${previousProject}`)).sort().join('\n');
  const volumesBefore = previousVolumes();
  check(volumesBefore.split('\n').includes(`supabase_db_${previousProject}`));

  stage = 'fresh approval demo provisioning';
  const context = await prepareLocalApprovalDemoStack();
  check(/^project-s-approval-demo-[a-f0-9]{12}$/.test(context.projectId));
  check(context.projectId !== previousProject &&
    context.workdir === resolve('.cache/local-approval-demo-stack') &&
    context.publicEnvPath === resolve(context.workdir, '.env.local') &&
    context.apiUrl === 'http://127.0.0.1:54321' && /^[a-f0-9]{64}$/.test(context.dbId));

  stage = 'runtime admission of migrated empty approval backend';
  const backend = await admitLocalApprovalDemoBackend();
  const verified = backend.context;
  check(verified.dbId === context.dbId && verified.networkId === context.networkId &&
    verified.sourceDigest === context.sourceDigest);
  stage = 'preserved unrelated seeded records';
  check(backend.sql(`select (exists(select 1 from auth.users where id='10000000-0000-4000-8000-000000000001')
    and exists(select 1 from public.bookings where id='30000000-0000-4000-8000-000000000001'))::text;`) === 'true');
  const baseline = baselineDigest(backend.sql);
  check(/^[a-f0-9]{64}$/.test(baseline));

  stage = 'fresh-only refusal';
  let refused = false;
  try { await prepareLocalApprovalDemoStack({ log: () => {} }); }
  catch (error) { refused = /existing approval/.test(error?.message); }
  check(refused);
  check((await assertLocalApprovalDemoStack()).dbId === context.dbId);

  stage = 'isolated connected authority fixture';
  const proof = spawnSync(process.execPath, ['--experimental-strip-types', 'scripts/check-reviewed-booker-profiles.mjs',
    '--approval-demo-stack', '--browser'], {
    env: { ...process.env, PROJECT_S_DISPOSABLE_AUTHORITY_TEST: '1' },
    windowsHide: true, timeout: 600_000, stdio: 'inherit',
  });
  check(!proof.error && proof.status === 0);
  stage = 'verified drain, empty authority state and unrelated records after fixture';
  const cleaned = await admitLocalApprovalDemoBackend();
  check(cleaned.context.dbId === context.dbId && cleaned.context.networkId === context.networkId &&
    cleaned.context.sourceDigest === context.sourceDigest && baselineDigest(cleaned.sql) === baseline);

  stage = 'verified scoped stop';
  await stopLocalApprovalDemoStack();
  check(!docker(['ps', '--format', '{{.Names}}']).split(/\r?\n/)
    .some((name) => name.endsWith(`_${context.projectId}`)));
  check(JSON.parse(readFileSync(resolve(context.workdir, 'marker.json'), 'utf8')).phase === 'stopped');
  check(docker(['volume', 'ls', '--format', '{{.Name}}']).split(/\r?\n/)
    .includes(`supabase_db_${context.projectId}`));
  stage = 'previous demo preservation';
  check(protectedFiles.every((path, index) => digest(path) === protectedDigests[index]));
  check(previousVolumes() === volumesBefore);
  console.log('Fresh isolated approval stack, connected authority and browser proof, fixture cleanup, empty authority schema, unrelated records, reuse refusal, exact stop and previous demo preservation verified.');
}

try {
  await main();
} catch (error) {
  const refusedAt = /^Local demo stack refused at: ([a-z -]+)\. Existing data was not removed; child diagnostics are withheld\.$/
    .exec(error?.message)?.[1];
  const reason = refusedAt ? ` (${refusedAt})` : '';
  console.error(`Approval demo stack proof failed at: ${stage}${reason}. Existing data was not deliberately removed; child diagnostics are withheld.`);
  process.exitCode = 1;
}
