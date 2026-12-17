# Delegated booking admission deadline

**Proposed for review.** [Issue #17](https://github.com/EP2-Git/project-s/issues/17) ·
[ADR 0004](../adr/0004-bounded-mandate-implementation.md)

## Decision requested

Approve a disposable proof for one operation. The existing authenticated
delegated booking commit handler should carry a server-owned request budget
through the local PostgREST adapter to the existing PostgreSQL RPC. The proof
would use the loopback fixture and synthetic accounts. It would inform a later
decision about wiring the regular app.

The approval is still for one exact booking. The existing authority and retry rules
continue to govern the result after a timeout. If the agent cannot tell whether the
booking completed, it should say it is checking the booking and reconcile the
same request with the same actor, preparation and key. A confirmed receipt is
the evidence of a booking. The person should only be asked to approve again
if the existing policy requires fresh approval for a new valid request.

## Current evidence

- The ordinary app config serves the existing v1 boundary. The [private commit
  handler](../../supabase/functions/_shared/delegatedBookingHttp.ts) is an
  unwired factory. It passes the request signal to the bounded body read. The
  [disposable listener and client](../../scripts/check-reviewed-booker-profiles.mjs)
  use separate network timers. Those timers establish how long a caller waits.
- [PR #97](https://github.com/EP2-Git/project-s/pull/97) established a database
  statement deadline before submitting the commit in an independent SQL
  session. The timed out attempt left no booking, receipt, consumed preparation
  or success audit event. An exact retry committed once and replay returned
  the same receipt. [Post-merge CI](https://github.com/EP2-Git/project-s/actions/runs/47206133034)
- [PR #93](https://github.com/EP2-Git/project-s/pull/93) committed a booking
  through one client, dropped the response, and recovered the existing receipt
  with the same request across SDK and MCP. Both cases belong in the transport
  proof because a missing reply can follow either database outcome.

## Proposed transport proof

1. Start one monotonic budget at the trusted loopback listener, before
   verification and body reading. Bound both with the remaining time and
   reserve time to return a small response. Verify the current actor and use
   the existing strict booking inputs. Check remaining time again before
   invoking the database. An exhausted request stops before dispatch.
2. Carry a conservative expiry over the private server-to-PostgREST hop.
   Derive it from the same budget using an explicit clock offset and margin
   for the disposable environment. Refuse admission if the clock margin
   cannot be established. The server supplies this value after
   verification and strips any caller-provided equivalent. Keep the metadata
   outside the v2 booking payload and out of error responses and logs.
3. In the disposable PostgREST configuration, test a transaction-scoped
   pre-request check for the exact commit RPC, method and existing trusted
   database caller after role impersonation, using an invoker-rights check.
   The deadline only limits work. Existing verification and RPC grants decide
   who may book. The check runs after pool acquisition and rejects an exhausted
   or invalid budget and applies the remaining statement allowance before the
   booking statement starts. Keep the existing one-second lock and five-second
   statement ceilings. Round down to a positive whole number of milliseconds
   and refuse a remainder below one millisecond. In PostgreSQL, zero disables
   the timeout. Apply the setting only to that call and reset it at transaction
   end. The existing booking RPC remains responsible for live authority, slot
   checks, consumption, receipts and audit.
4. Prove that the actual bundled runtime applies the setting in the intended
   order. Account for dispatch time from the pre-request check to the main
   statement when measuring the remaining budget. The repository pins Supabase
   CLI 2.115.0, whose image list specifies PostgREST 16.1. Record the observed
   image, database version and effective
   settings in the proof. Verify that queue and upstream waits spend the same
   request budget. Bound how long the caller waits and observe whether database
   cancellation was confirmed. PostgreSQL statement timing is distinct from
   pool acquisition and the final transaction acknowledgement. [Supabase CLI
   image list](https://github.com/supabase/cli/blob/v2.115.0/apps/cli-go/pkg/config/templates/Dockerfile) ·
   [PostgREST transaction sequence](https://docs.postgrest.org/en/v16/references/transactions.html#pre-request) ·
   [PostgREST pool acquisition](https://docs.postgrest.org/en/v16/references/configuration.html#db-pool-acquisition-timeout) ·
   [PostgreSQL 15 statement timing](https://www.postgresql.org/docs/15/runtime-config-client.html#GUC-STATEMENT-TIMEOUT)

Use the existing bounded busy result for an observed temporary refusal. If an
operation was dispatched and the status is unknown, keep the result uncertain
and use the existing exact retry or receipt path. A request cutoff ends the
current wait. An in-flight commit remains uncertain until reconciliation. The
listener should hold one request budget per attempt. The caller controls any
exact retry, with a new bounded request and the existing authority limits.

## Required evidence

| Case | Evidence |
| --- | --- |
| Budget expires during a slow or incomplete body read, verification, or database pool wait | Refuse admission before the booking statement. Verify dispatch and durable state from separate observers, even after the client stops waiting. |
| Short statement budget and longer running work | A disposable read-only probe with a normal control demonstrates that the selected limit takes effect before the statement. Distinguish it from the existing lock timeout. Then exercise the real commit while its issuer lock is held. |
| Known database cancellation | Verify no booking, receipt or success event and a still-usable preparation. Release the lock and retry the exact request. Verify one linked receipt, one confirmed booking and one success event. |
| Committed response lost | Retry the exact request through the normal client and recover the same receipt. Check that the original permission is still spent and that a new request cannot use it again. |
| Request isolation | Reject missing expiry on the trusted commit path. Check that caller-supplied expiry cannot alter the server's budget or grant access. Confirm each parallel request keeps its own allowance. Run the v1 booking and existing phone, keyboard, authorization and slot refusal tests. |

Use disposable fixtures and a small redacted verdict with phase outcomes and
durable row counts. Preserve the existing phone approval and keyboard paths.
The pre-request hook and any probe belong to the owned disposable environment.
Remove or tear down that environment after in-flight work is reconciled.

## Alternatives and follow-up

A static per-RPC timeout may cap the database statement, while each call can
still wait for the pool and start with a fresh allowance. A fetch timer governs
the listener or client's wait. The proposed proof tests both the admission and
database boundaries with the existing local transport.

If the pinned stack cannot apply the request-scoped limit in the required
order, record that result and keep the admission gate open. The next review
option is a narrowly privileged server-side transaction adapter that sets the
remaining timeout before a separate RPC statement. That option carries its
own connection, privilege and cleanup decisions. A global database or shared
role timeout would affect unrelated paths.

This draft covers the disposable experiment. Submit ordinary-route activation
for its own review under ADR 0004 after proving this boundary. [Requester and closed-request visibility](https://github.com/EP2-Git/project-s/pull/82)
and [independently authorized guest and host proof](https://github.com/EP2-Git/project-s/issues/18)
have separate review and evidence.
