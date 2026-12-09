# `@project-s/sdk`

Typed HTTP access to the four current Project S Core pre-alpha public booking
operations. The `v1` suffix identifies the current wire contract; no
compatibility guarantee is made.

```ts
import { createProjectSClient, ProjectSApiError } from '@project-s/sdk';

const projectS = createProjectSClient({ baseUrl: 'https://project-s.example' });

try {
  const result = await projectS.public.getBookingPage({ username: 'demo-host' });
  console.log(result.requestId, result.data.meetingTypes);
} catch (error) {
  if (error instanceof ProjectSApiError) console.error(error.problem.code);
}
```

Methods retain the versioned success envelope. Canonical server failures throw `ProjectSApiError`; malformed responses throw `ProjectSProtocolError`; network failures throw `ProjectSTransportError`. The client never calls Supabase or a database RPC.

## Delegated booking proof

`@project-s/sdk/actor` provides the four reviewed v2 actor operations. Construct
the client with the origin of the guarded listener and a credential issued for
that actor and origin. Keep the credential in trusted process configuration.
These routes currently run only in the guarded listener.

```ts
import { createProjectSActorClient, ProjectSActorApiError } from '@project-s/sdk/actor';
import type { V2PrepareBookingInput } from '@project-s/contracts/v2';

const actor = createProjectSActorClient({ origin: instanceOrigin, credential: actorCredential });
async function prepareMeeting(input: V2PrepareBookingInput) {
  try {
    return { kind: 'prepared', data: (await actor.prepareBooking(input)).data } as const;
  } catch (error) {
    if (!(error instanceof ProjectSActorApiError) || !error.problem.stepUp) throw error;
    // Show this link to the approver. The same actor can resume with the review ID.
    return { kind: 'approval_required', data: error.problem.stepUp } as const;
  }
}
```

After human review, call `getStepUp(reviewId)` and wait for `state: 'approved'`.
Pass the prepared or approved `preparationId` and a caller-owned UUID
`idempotencyKey` to `createBooking`. If the outcome is uncertain, retry the
identical request with the same credential and key. Use `getReceipt(receiptId)`
to retrieve the original receipt. Each call keeps the versioned envelope.
`ProjectSActorApiError.problem` exposes structured refusals, including
`SLOT_UNAVAILABLE`. The client sends only the configured actor credential and
requires explicit calls for retries.

The [disposable integration proof](../../docs/live-step-up-http-proof.md)
shows the browser approval and receipt flow with synthetic data.
