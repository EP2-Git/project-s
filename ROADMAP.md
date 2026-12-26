# Project S public roadmap

The roadmap groups work by verifiable outcomes, not arbitrary dates. It does not
promise release timing or turn future direction into current capability.

## Now — 0.1.1-prealpha: Public development foundation

**Goal:** Project S development is understandable and actionable in public. A
technically competent stranger can inspect the current proof, clone and run the
real synthetic authority flow, follow accepted work and durable decisions,
contribute through explicit paths, and report reproducible feedback without
private explanation from the maintainer.

Current outcome areas:

- a clear first 60 seconds in the README;
- truthful static Authority Boundary proof;
- documentation, governance, ADR, support, and maintainer navigation;
- one-command setup diagnostics and cross-platform clean-install evidence;
- runnable HTTP, TypeScript SDK, and MCP examples;
- a design-partner evaluation guide;
- public labels, milestones, issues, Discussions, and execution views; and
- scoped security, dependency-review, coverage, and public proof follow-up.

The live source of execution truth is the
[0.1.1 milestone](https://github.com/EP2-Git/project-s/milestone/2) and its linked
Issues. Items merged before the milestone closes will be recorded in the
[changelog](CHANGELOG.md).

## Next — 0.2.0-prealpha: Delegated authority foundation

**Goal:** define and prove bounded, revocable authority beyond one per-booking
browser approval.

This phase begins with an RFC for an authority-provider interface and mandate
model. It must cover scope, expiry, revocation, step-up, audit, privacy,
database/RLS impact, compatibility, and explicit non-goals before product-core
implementation. Property-based adversarial tests follow an approved design.

Standing mandates and automatic delegated commit are future work, not features
in `0.1.x`. Track the decision boundary in the
[0.2.0 milestone](https://github.com/EP2-Git/project-s/milestone/3).

The foundational direction and D1-D5 were accepted on 2026-10-19 in
[ADR 0003](docs/adr/0003-authority-provider-bounded-mandates.md). C1-C4 implementation
recommendations were accepted on 2026-10-20 in
[ADR 0004](docs/adr/0004-bounded-mandate-implementation.md). Next, implement the
bounded synthetic slice with delegated writes disabled and prove the concrete
contracts, credential lifecycle, retention and real SQL lock/race behavior.
Acceptance does not make delegation available or waive full-pipeline gates.

The separate [v2 contract foundation](packages/contracts/README.md#v2-mandate-and-booking-schema-foundation)
now provides mandate/booking and principal-control schemas, server-only contexts,
strict problem envelopes and lossless time normalization. Remaining public
control serializers, provider evidence, complete verifier integration and the
remaining private SQL implementation/proof are still required; no delegated
routes are enabled.

The [private credential foundation](docs/actor-credential-foundation.md) adds
synthetic-only fenced storage and a server verifier without configuring an
instance or exposing a route. Mandates, full transport integration, recovery,
retention and genuine authorized monitoring remain gated.

The [reviewed profile foundation](docs/reviewed-booker-profile-foundation.md)
adds private normalized profile creation/deletion and real Auth-to-RPC proof.
The [private mandate controls](docs/private-mandate-controls.md) add exact
principal-only review, approval and revocation with profile-dependent
invalidation. Delegated booking, expiry cleanup and public controls remain
required before the separate synthetic enablement review.

The [private delegated preparation](docs/private-delegated-preparations.md)
slice validates current actor permission and scheduling for an exact intent,
with bounded pending step-up requests outside scope, private issuer review,
exact approval and linked revocation. The
[private commit and receipt slice](docs/private-delegated-booking-commit.md)
uses a shared one-booking budget for standing permission and exact approved
exceptions. Broader race and cleanup/recovery proof and real controls remain
required before delegated routes can be enabled.

The [private step-up review HTTP foundation](docs/private-step-up-review-http.md)
adds a strict owner-only review response and an unwired authenticated read
handler. The issuer approval screen and served v2 transport remain required.

The [private step-up action HTTP foundation](docs/private-step-up-actions-http.md)
adds separately constructed exact approve/revoke handlers using the existing
reviewed controls. No action endpoint or issuer interface is enabled.

The [pending approval review component](docs/pending-step-up-review-ui.md) adds
phone/keyboard review and exact action retry using those accepted contracts.
Its synthetic browser fixture proves the component/client, not a served
approval link; application routing and enablement remain unavailable.

The [live step-up HTTP proof](docs/live-step-up-http-proof.md) joins that client
to the existing factories, fresh local Auth and SQL through a disposable
loopback listener. Browser account wiring, normal routing and explicit
synthetic enablement remain required for the ordinary application. Its optional
disposable browser proof joins actual sign-in, auth return and review screens,
phone/keyboard use and exact retry to that same private boundary without enabling
normal routes. Independent usability evaluation remains open.

The [private agent continuation proof](docs/live-step-up-http-proof.md#the-original-agent-resumes-the-approved-request)
starts with the original agent's authenticated preparation or request for
approval. It connects browser approval to the agent's lookup, booking and receipt
recovery through the same disposable HTTP listener. The proof recovers a lost
commit response and refuses a slot taken after approval.
The normal application and agent routes remain gated.

The primary delivery milestone for this phase is now the
[self-serve local approval demo](docs/rfcs/local-synthetic-approval-demo.md),
accepted on 2026-12-18 in [ADR 0007](docs/adr/0007-local-synthetic-approval-demo.md).
The goal is a repeatable, separately started walkthrough a developer can use
without private coaching, from disposable setup and bounded authority through
approval, confirmed booking, receipt and verified teardown. Implementation
and the full verification requirements remain open.

The internal approval stack provisioner uses a fresh, separate local project,
loopback-only ports and staged configuration. Runtime admission verifies the
owned backend, migrated empty authority state and local Auth before returning
trusted fixture operations. Its CI probe exercises the connected synthetic
approval fixture on that backend, including real browser review, receipt retry,
rejected re-admission, account removal and old-credential refusal. It checks
empty authority state and the previously seeded records before scoped shutdown,
plus preservation of the existing signup-to-deletion demo. The isolated proof
uses strict loopback Host, Origin and forwarded-header admission and checks
that denied transport requests cannot reach authority operations. The scoped
approval, actor and receipt routes are exercised within the isolated proof
with an approval-only browser entry for phone approval and keyboard decline.
The interactive launcher, confirmed booking within existing authority,
deliberate start/finish and clean manual reruns remain required before
enabling the full walkthrough.

## Later — 0.3.0-prealpha: Bilateral agent proof

**Goal:** independently authorized guest-side and host-side agents coordinate one
valid booking through deterministic commit, with human step-up outside mandate.

This remains one epic until the delegated-authority foundation is approved. The
roadmap deliberately does not invent detailed federation or negotiation work in
advance. Track the single epic in the
[0.3.0 milestone](https://github.com/EP2-Git/project-s/milestone/4).

## Managed Cloud boundary

A generally available Project S Cloud, public signup, billing, production
traffic, provider integrations, notifications, and remote MCP are not part of
these Core milestones. Cloud milestones stay in the private Cloud repository.
Core correctness and self-hostability cannot become Cloud-only features.

## How to participate

- Ask questions or test an uncommitted idea in
  [Discussions](https://github.com/EP2-Git/project-s/discussions).
- Work from an accepted [Issue](https://github.com/EP2-Git/project-s/issues) or
  propose a focused change.
- Read [governance](GOVERNANCE.md), [contributing](CONTRIBUTING.md), and the
  [ADR process](docs/adr/README.md) before changing authority or contracts.

Project status answers *where work is*. Milestones answer *which outcome it
serves*. Neither is a production-readiness claim.
