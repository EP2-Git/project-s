# ADR 0007: Self-serve local approval demo

- **Status:** Accepted for implementation; enablement gated by verification
- **Date:** 2026-12-18
- **Owner:** Ethan Patten, lead maintainer
- **Issue / RFC:** [#17](https://github.com/EP2-Git/project-s/issues/17),
  [PR #106](https://github.com/EP2-Git/project-s/pull/106),
  [local synthetic approval demo](../rfcs/local-synthetic-approval-demo.md)
- **Reviewed revision:** `d0207d5a900ef918c9e2bcd31863c1d3aefc6684`
- **Related:** [ADR 0003](0003-authority-provider-bounded-mandates.md),
  [ADR 0004](0004-bounded-mandate-implementation.md)
- **Supersedes:** None

## Context

The connected disposable proof uses the same approval screen, Auth, HTTP
factories and database authority checks that a manual local walkthrough needs.
It currently runs scripted interactions. A person needs a documented start and
finish so they can review a request and see the agent's outcome themselves.

On 2026-12-18 Ethan explicitly approved the reviewed proposal in PR #106 and
made a complete demo the primary delivery goal. This records the maintainer
decision from that conversation. Implementation and verification are still
required before the manual demo is enabled.

## Decision

Build the separately started, loopback-only walkthrough on a fresh, separately
owned disposable stack as specified in the accepted RFC, with one documented
start command and an explicit finish action. Provision a fictional
host, owner, reviewed profile, agent and bounded one-booking permission. The
evaluator sets a disposable password through a hidden local prompt and signs
in to the exact generated review link. Use the current pending review screen
and its neutral unavailable outcome for expired or reopened links in the first
version. The original actor continues through the reviewed private operations,
and reports a booking only when it has the verified receipt.

The normal application and deployed handlers remain outside this demo. The
registered requester name and verified reopening status in
[#82](https://github.com/EP2-Git/project-s/pull/82) and the shared deadline
proposal in [#98](https://github.com/EP2-Git/project-s/pull/98) require separate
decisions. Independent host-agent authority remains
[#18](https://github.com/EP2-Git/project-s/issues/18).

## Authority and security impact

Verify stack ownership, schema and empty authority state before admitting a
run. Select an ephemeral loopback origin as the audience before issuing
credentials. Enforce the listener's expected Host and browser Origin and
refuse forwarded-header overrides, foreign requests and ambiguous state.
No LAN exposure, forwarding or tunnels are part of the reviewed demo.

The browser link carries navigation only. Each owner or actor request must
pass the existing verified identity, ownership and current authority checks.
The reviewed listener scope is the fixture's login and generated review link,
owner read/approve/decline, and the original actor's prepare/continue/commit/
receipt operations.
Core continues enforcing expiry, revocation, the exact approved action,
availability, the one-booking budget and eligible exact retries. Decline uses
the reviewed control and preserves any still-valid original permission.

## Privacy, database and compatibility

Use disposable fictional data and run-owned accounts only. The password, actor
credential, review links, retry keys and raw transport data stay out of
retained evidence and logs. Keep the actor credential with the local actor
process. Account disposal is the local operator's run-scoped cleanup.
Real-user retention and user-facing account deletion require separate review.

No migration, grant, RLS, scheduling transaction or public contract change is
approved by this decision. Use the existing authority proof cleanup boundary.
The separate signup-to-deletion demo's linked-authority guard must be preserved.

## Alternatives considered

The existing automated-only proof is valuable for regression tests but gives
an evaluator no manual choice. Adding the flow to ordinary application routes
would expand its data and configuration boundary. The separate fixture is the
reviewed scope for the initial local evaluation.

## Rollout and rollback

Land incremental changes to the fixture and launcher through normal review.
On finish or timeout, stop admission, close the browsers and actor clients,
wait for admitted work and the listener to terminate, then verify ownership
and dispose of the run-owned data. If ownership or quiescence is uncertain,
preserve the stack, keep it closed to writes, and provide a redacted recovery
step under the reviewed invalidation procedure. Reversion of the launcher
does not undo a booking or revive authority.

## Verification and consequences

Complete all four evidence requirements in the
[accepted RFC](../rfcs/local-synthetic-approval-demo.md#evidence-required-before-enablement),
including two clean runs from the documented setup, private-state isolation,
phone and keyboard accessibility, in-bounds and exact-approved bookings,
decline, expiry, slot conflict, safe retry, verified teardown and preservation
of unrelated records. Review the actual implementation boundaries and pass
the full exact-candidate pipeline before enabling the manual walkthrough.
Record automated and independent evaluator evidence separately.

This narrows the initial evaluation to a working local demo. The ordinary
application, bilateral agent proof, real calendar and notification adapters,
guest lifecycle, production policy and hosted deployment remain separate work.
