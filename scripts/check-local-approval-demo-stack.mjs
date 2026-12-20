import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  assertLocalApprovalDemoStack, prepareLocalApprovalDemoStack, stopLocalApprovalDemoStack,
} from './lib/local-demo-stack.mjs';

// This CI probe follows the existing demo's verified stop. It starts no
// listener and creates no authority fixture, so there is no admitted work to drain.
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

  stage = 'verified approval database identity';
  const verified = await assertLocalApprovalDemoStack();
  check(verified.dbId === context.dbId && verified.networkId === context.networkId &&
    verified.sourceDigest === context.sourceDigest);
  stage = 'migrated empty authority state';
  const sql = (query) => docker(['exec', context.dbId, 'psql', '-X', '-q', '-A', '-t',
    '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres', '-c', query]);
  // The synthetic recovery fence is intentionally initialized by migrations.
  // These tables must have no authority or booking receipt data.
  check(sql(`select (not exists(select 1 from private.v2_authority_instance)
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
    and not exists(select 1 from private.v2_booking_receipts)
    and to_regprocedure('public.project_s_commit_delegated_booking_v2(jsonb,uuid,uuid)') is not null
    and to_regprocedure('public.project_s_read_delegated_booking_receipt_v2(jsonb,uuid)') is not null)::text;`) === 'true');

  stage = 'local Auth readiness';
  const response = await fetch(`${context.apiUrl}/auth/v1/health`, {
    headers: { apikey: context.anonKey },
    redirect: 'error', signal: AbortSignal.timeout(10_000),
  });
  check(response.ok);
  await response.body?.cancel();

  stage = 'fresh-only refusal';
  let refused = false;
  try { await prepareLocalApprovalDemoStack({ log: () => {} }); }
  catch (error) { refused = /existing approval/.test(error?.message); }
  check(refused);
  check((await assertLocalApprovalDemoStack()).dbId === context.dbId);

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
  console.log('Fresh isolated approval stack, empty authority schema, local Auth, reuse refusal, exact stop and previous demo preservation verified.');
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
