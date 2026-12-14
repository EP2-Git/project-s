# Project S documentation

This is the front door to Project S Core documentation. Start with the path that
matches what you are trying to do. Documents distinguish current pre-alpha
behavior from future direction; a roadmap item is not a shipped capability.

## I want to understand Project S

- [Product north star and current claims](product/project-s-north-star.md) — the
  long-term direction and the language the current implementation can support.
- [Authority Boundary Demo](authority-boundary-demo.md) — the joined MCP,
  browser, PostgreSQL, replay, and authenticated-host proof.
- [Authority Lab](authority-lab.md) — an interactive, browser-only simulation of
  limits, exact approval and agent activity; it creates no real booking.
- [Architecture](architecture.md) — components, trust boundaries, and data flow.
- [Feature status](feature-status.md) — what is included, excluded, or planned.
- [Scheduling engine](scheduling-engine.md) — deterministic time and conflict
  rules.

## I want to run Project S

- [Repeatable local demo](local-repeatable-demo.md) — actual signup, setup,
  guest booking, host cancellation and guarded operator account cleanup, twice
  on a separately owned local stack.
- [Local development](local-development.md) — prerequisites, setup, and normal
  development commands.
- [Self-hosting](self-hosting.md) — deployment boundary, environment separation,
  and internet-facing gates.
- [Testing](testing.md) — focused checks, database tests, browser tests, and how
  to interpret the evidence.
- [Design-partner evaluation](design-partner-evaluation.md) — a synthetic local
  walkthrough, expected authority outcomes, and a private feedback worksheet.
- [Time zones](timezones.md) — the scheduling time model.
- [Data model](data-model.md) — the current schema and ownership model.

The public pre-alpha does not include a hosted Project S service. Use synthetic
local data while evaluating it.

## I want to integrate it

- [Runnable HTTP, TypeScript SDK and local MCP examples](../examples/README.md) —
  shared synthetic preparation and refused-create walkthrough.
- [HTTP API v1](api-v1.md) — the four-operation public boundary.
- [V2 contract foundation](../packages/contracts/README.md#v2-mandate-and-booking-schema-foundation)
  — strict mandate, control, internal-context and problem schemas under
  implementation; no callable v2 API.
- [Private actor credential foundation](actor-credential-foundation.md) —
  synthetic-only verifier storage and revocation; no configured instance,
  delegated route or booking permission.
- [Private reviewed booker profiles](reviewed-booker-profile-foundation.md) —
  immutable reviewed details, explicit PII deletion and disposable Auth/RPC proof;
  routes and expiry cleanup remain gated.
- [Private mandate controls](private-mandate-controls.md) — exact principal-only
  review/approval/revocation and profile-dependent invalidation; no delegated
  booking or public controls are enabled.
- [Private delegated preparation](private-delegated-preparations.md) — current
  actor, policy and scheduling validation and bounded pending step-up requests.
- [Private step-up review HTTP foundation](private-step-up-review-http.md) —
  authenticated owner-only review serialization and an unwired read handler;
  no endpoint or approval screen is enabled.
- [Private step-up action HTTP foundation](private-step-up-actions-http.md) —
  separately constructed exact approve/revoke handlers and bounded input;
  read access does not add controls or enable routes.
- [Pending approval review component](pending-step-up-review-ui.md) —
  phone/keyboard review, exact action retry and a bounded private client;
  component/fixture proof only, with the application route still unavailable.
- [Live step-up HTTP proof](live-step-up-http-proof.md) — guarded disposable
  client and real-sign-in browser journeys through HTTP/Auth/SQL, including
  response loss after approval and exact retry;
  no normal application route or synthetic enablement.
- [Private delegated booking commit](private-delegated-booking-commit.md) —
  standing-mandate commit, one-use budget and caller-bound receipt. Delegated
  routes and the approval interface still require enablement review.
- [TypeScript SDK](../packages/sdk/README.md) — source-workspace client usage.
- [Local stdio MCP](mcp-local-stdio.md) and
  [tool manifest](mcp-tool-manifest.md) — the client-launched MCP adapter.
- [Parity contract](parity-contract.md) — shared behavior across HTTP, SDK, and
  MCP.
- [Public booking capability ledger](adr/public-booking-capability-ledger.md) —
  scopes, operation IDs, and safety gates.
- [MCP compatibility](compatibility-mcp-v1.md) — what is locally tested and what
  is not officially certified.

## I want to contribute

- [Contributing](../CONTRIBUTING.md) — contribution expectations and validation.
- [Governance](../GOVERNANCE.md) and [maintainers](../MAINTAINERS.md) — who decides
  what and how responsibility grows.
- [Support](../SUPPORT.md) — where bugs, questions, ideas, and vulnerabilities
  belong.
- [Public roadmap](../ROADMAP.md) — current outcome milestones and accepted work.
- [ADR process](adr/README.md) — when a durable technical decision is required.
- [Testing](testing.md) — the evidence expected for different kinds of changes.
- [Open issues](https://github.com/EP2-Git/project-s/issues) and
  [Discussions](https://github.com/EP2-Git/project-s/discussions) — actionable
  work and uncommitted questions or ideas.

## I want to evaluate security

- [Security model](security-model.md) — current controls and deployment duties.
- [Zod resource limits](zod-resource-limits.md) — local collection/stream
  mitigation, compatibility evidence and the remaining dependency finding.
- [Proposed Zod 4 migration](rfcs/zod-4-compatibility-migration.md) — required
  compatibility work and gates; no dependency migration is implemented.
- [Agent threat model](agent-threat-model.md) — client, transport, and authority
  threats.
- [Confirmation flow](agent-confirmation-flow.md) — explicit browser authority
  and the locked commit boundary.
- [Privacy](privacy.md) and
  [agent privacy/provenance](agent-privacy-provenance.md) — data minimization and
  disclosure rules.
- [Database authority ADR](adr/0001-agent-native-public-booking-boundary.md) —
  why the final decision remains transactional.
- [Release evidence](release-evidence-0.1.0-prealpha.md) — exact checks for the
  current public prerelease.
- [Security policy](../SECURITY.md) — private vulnerability reporting.

## Release and design context

- [Authority-provider and bounded-mandate RFC](rfcs/authority-provider-bounded-mandates.md)
  records the foundation and D1-D5 accepted in
  [ADR 0003](adr/0003-authority-provider-bounded-mandates.md). Concrete
  implementation contracts remain gated; delegation is not a current capability.
- [Bounded-mandate implementation supplement](rfcs/bounded-mandate-implementation.md)
  specifies the credential, v2 contract, step-up, lock and synthetic retention
  choices. C1-C4 are accepted in [ADR 0004](adr/0004-bounded-mandate-implementation.md);
  implementation/proof and enablement remain gated. It does not reopen D1-D5.
- [Booking approval status and requester display](rfcs/booking-approval-experience.md)
  proposes minimal owner-visible outcomes on reopening a request and a registered
  requester label while pending. It requires explicit design review.
- [0.1.1 repository operations evidence](repository-evidence-0.1.1-prealpha.md)
  records the public draft, taxonomy, milestones, Issues, Discussions, and
  remaining manual gates.
- [Publication readiness](publication-readiness.md) records source, self-hosted,
  and managed-service gates separately.
- [Cloud Preview 0.1](cloud-preview-0.1.md) is a future private operating plan,
  not a hosted product or public signup promise.
- The [hosted homepage design lab](hosted-homepage-design-lab.md) and
  [selected direction](hosted-homepage-selected-direction.md) are historical
  design records. They do not describe a live hosted service.

If a document conflicts with executable contracts or migrations, treat the code
as current behavior and open a [documentation issue](https://github.com/EP2-Git/project-s/issues/new/choose).
