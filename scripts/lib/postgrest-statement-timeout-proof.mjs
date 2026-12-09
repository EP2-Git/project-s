import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const callAfterSchemaReload = async (rpc, name) => {
  const deadline = performance.now() + 5_000;
  let result = await rpc(name, {});
  while (result.error?.code === 'PGRST202' && performance.now() < deadline) {
    await delay(100);
    result = await rpc(name, {});
  }
  return result;
};

// Called by the authority proof after validating its owned disposable stack.
// These functions accept no inputs and read no application or authority data.
export const provePostgrestStatementTimeout = async ({ sql, rpc }) => {
  const suffix = randomUUID().replaceAll('-', '');
  const control = 'project_s_timeout_control_' + suffix;
  const limited = 'project_s_timeout_limited_' + suffix;
  const wait = 'as $$ select true from pg_catalog.pg_sleep(1) $$';

  try {
    sql(`
      begin;
      create function public.${control}() returns boolean
        language sql stable security invoker set search_path = pg_catalog ${wait};
      create function public.${limited}() returns boolean
        language sql stable security invoker set search_path = pg_catalog
        set statement_timeout = '100ms' ${wait};
      revoke all on function public.${control}(), public.${limited}()
        from public, anon, authenticated;
      grant execute on function public.${control}(), public.${limited}() to service_role;
      notify pgrst, 'reload schema';
      commit;
    `);
    const scoped = sql(`
      select bool_and(
        has_function_privilege('service_role', signature, 'EXECUTE')
        and not has_function_privilege('anon', signature, 'EXECUTE')
        and not has_function_privilege('authenticated', signature, 'EXECUTE')
      )::text
      from (values ('public.${control}()'), ('public.${limited}()')) as functions(signature);
    `);
    assert.equal(scoped, 'true', 'probe functions use the existing service role only');

    // The outer SQL statement starts with a longer deadline. The shorter
    // function setting alone does not start a new statement timer inside it.
    const direct = sql(`set statement_timeout = '5s'; select public.${limited}()::text;`);
    assert.equal(direct, 'true', 'the direct SQL control completes');
    const ordinary = await callAfterSchemaReload(rpc, control);
    assert.equal(ordinary.error == null && ordinary.data === true, true,
      'the unconfigured PostgREST control completes');
    const timed = await callAfterSchemaReload(rpc, limited);
    assert.equal(timed.error?.code, '57014', 'PostgREST reports PostgreSQL statement cancellation');
    assert.equal(timed.error?.message, 'canceling statement due to statement timeout',
      'PostgreSQL attributes the cancellation to the statement timeout');
  } finally {
    sql(`
      begin;
      drop function if exists public.${control}(), public.${limited}();
      notify pgrst, 'reload schema';
      commit;
    `);
    const removed = sql(`select (to_regprocedure('public.${control}()') is null
      and to_regprocedure('public.${limited}()') is null)::text;`);
    assert.equal(removed, 'true', 'both probe functions were removed');
  }
};
