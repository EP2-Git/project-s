# Self-serve local approval demo

- **Accepted for implementation on 2026-12-18. Enablement requires evidence.**
- Date: 2026-12-12
- Tracks: [#17](https://github.com/EP2-Git/project-s/issues/17)
- Decision: [ADR 0007](../adr/0007-local-synthetic-approval-demo.md)
- Builds on [ADR 0003](../adr/0003-authority-provider-bounded-mandates.md),
  [ADR 0004](../adr/0004-bounded-mandate-implementation.md) and the
  [connected step-up proof](../live-step-up-http-proof.md).

## Original decision requested

May a developer deliberately start a separate, loopback-only demo that keeps
the current synthetic booking proof open long enough for a person to use the
approval link? The smallest version keeps the existing pending-only review and
lets the person choose Approve or Decline. The actor continues through the
reviewed HTTP/SDK flow. A disposable run ends with an explicit finish action.

Approve that scope only if the existing neutral unavailable screen is acceptable
for a reopened or expired link in this labeled demo. The setup explains that it
uses one local demo agent. An agent's name from its registration and a verified
status on reopening require the separate [approval UX decision in PR #82](https://github.com/EP2-Git/project-s/pull/82).
The lead maintainer accepted the first version described here, including its
neutral unavailable screen. The registered requester name and verified
reopening status remain separate decisions in #82. This review does not decide
[PR #98](https://github.com/EP2-Git/project-s/pull/98) or change where a database
deadline is applied.

## What a first-time evaluator would do

After the [local prerequisites](../local-development.md), one documented command
checks setup, creates a fresh disposable run and opens the agent's request in
the local browser. The run provisions the fictional host, owner, reviewed
profile, agent and one-booking permission through the existing guarded fixture.
The walkthrough shows that permission in plain language, including which meeting
type and hours it covers. Show the fictional owner email, and let the evaluator
set a disposable password through a hidden local prompt and use it in the
ordinary sign-in form. Keep it out of command arguments, logs and screenshots.
The actor requests the exception when the evaluator is ready. If the existing
deadline passes, finish and clean up the attempt before starting a fresh run.

The existing sign-in page returns the person to that exact request. At a
phone-sized viewport on the same computer, the review shows who the meeting is
with, the exact date, time and time zone, duration and why approval is needed.
Keep the existing “Approve this request” and “Decline this request” controls.
Explain that the agent can try to book the reviewed slot after approval and
that it might already be taken. Acknowledge the recorded permission. The actor
reads the approval, commits through Core and reports a booking only when it
has a verified receipt.
Decline ends this exception without a booking and preserves any still-valid
original permission. If continuation is unavailable, the agent reports that and
gives a specific reason only when the response supports it.
A fresh run can exercise the other decision or the in-bounds path. Keyboard
users can act right away.

## Where the demo runs

Start from the [disposable proof's guarded setup](../live-step-up-http-proof.md#guarded-setup-and-teardown),
test-only browser entry, native listener and existing issuer/actor factories.
Give the manual walkthrough its own deliberate start. The normal app, deployed
handlers and public v1 contract receive no new routes or delegated flag. This
demo uses a published fictional host policy. Independent host-agent permission
is still tracked in [#18](https://github.com/EP2-Git/project-s/issues/18).

- Admit only a fresh, separately owned local stack after checking its ownership,
  backend, schema and empty authority state. Refuse existing or ambiguous state.
  Bind to an ephemeral port on `127.0.0.1` and select that exact origin as the
  audience before issuing credentials. Validate the expected Host and browser
  Origin at the listener. Refuse foreign values and forwarded-header overrides.
  The launch instructions require a local browser with no LAN exposure,
  forwarding or tunnels. Never rebind an existing instance to a new origin.
- Serve the fixture login and its generated review link, the owner's exact
  read/approve/decline, and the original actor's prepare/continue/commit/receipt
  operations. Use the request created by the agent. The link is navigation.
  Fresh account Auth and the private owner check precede disclosure or exact
  approval. The actor credential remains with the local actor process. Core
  retains the authority and availability checks and one-booking budget.
  Evidence may show fictional meeting details. Exclude credentials, links,
  retry keys and raw transport logs.
- On finish or timeout, stop admission, close browsers and actor clients, and
  wait for the listener and admitted work to terminate. Use the authority
  proof's run-scoped cleanup only after quiescence and ownership are verified.
  Verify deletion of the run-owned Auth accounts and refusal of the old
  credential. If ownership or quiescence is uncertain, preserve the stack and
  give a redacted recovery step. Keep it closed to writes until the reviewed
  recovery and invalidation procedure applies.

The [signup-to-deletion demo](../local-repeatable-demo.md) is a separate working
walkthrough. Its cleanup deliberately refuses linked authority state. Do not
broaden that deletion guard or point this proposal at that demo's database.
Account removal here would be disposal of run-owned fixtures by the local
operator. User-facing account deletion and real-user retention remain separate.

## Evidence required before enablement

1. From a fresh checkout, follow the draft guide with no private setup steps.
   Run twice on separately owned disposable data. Verify clean account/actor
   teardown, refusal of old credentials, and preservation of unrelated records.
   Exercise a setup refusal, deliberate stop and uncertain teardown.
2. Verify the signed-out link and return, phone layout and a returning keyboard
   user with full-page Axe. A foreign account sees neither private details nor
   controls. Reload after a closed request shows neutral recovery. Save sanitized
   screenshots and record automated evidence separately from evaluator feedback.
3. Verify an in-bounds booking and an approved exception. Exercise separate
   declined and expired requests and verify that neither can commit.
   Drop a committed reply and recover the same receipt through an exact retry.
   A competing booking must leave the actor with a slot-unavailable result and
   no second booking. Check committed rows and audit rather than UI text alone.
4. Pass the full pipeline on the exact candidate against current main. Review
   the actual ownership, cleanup, route and publication boundaries before any
   implementation is enabled.

Keeping the automated proof as the only path avoids a new operator entry point
but leaves evaluators watching scripted interactions. Wiring the ordinary app
would expand the entry point to general configuration and data. A separately
started fixture gives the evaluator a real choice within the reviewed authority
model and narrows the enablement decision to disposable data on one machine.
