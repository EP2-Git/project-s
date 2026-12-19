import { useId } from 'react';
import {
  v2BookerProfileDeleteInputSchema,
  v2BookerProfileDeletedDataSchema,
  v2UuidSchema,
} from '@project-s/contracts/v2';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import ExactOwnerAction, { type ExactOwnerActionCopy } from '@/features/owner-action/ExactOwnerAction';
import {
  ReviewedBookerProfileDeleteClientError,
  type ReviewedBookerProfileDeleteClient,
} from '@/services/reviewedBookerProfileDeleteClient';

interface RemovalTarget {
  profileId: string;
  expectedRevision: number;
}

interface BookerProfileRemovalProps {
  target: RemovalTarget | null;
  sessionKey: string | null;
  client: ReviewedBookerProfileDeleteClient | null;
}

const copy: ExactOwnerActionCopy = {
  effect: 'Removing these saved booking details removes their name, email and time zone. Unused permissions and approvals relying on them stop working. Existing bookings keep their current status.',
  action: 'Remove these booking details',
  sending: 'Removing booking details…',
  sendingStatus: 'Recording removal…',
  retryAction: 'Retry removal',
  retryTitle: 'Removal result unavailable',
  retryBusy: 'The service is busy. Wait a moment, then retry removal for these same booking details.',
  retryUncertain: 'The removal may already be recorded. Retry this same removal to check its result.',
  successTitle: 'Booking details removed',
  successDescription: 'The saved name, email and time zone have been removed. Unused permissions and approvals relying on them no longer work. Existing bookings keep their current status.',
  authenticationTitle: 'Sign in to manage booking details',
  authenticationDescription: 'Your sign-in must be checked again before this control can be used.',
  unavailableTitle: 'Booking details control unavailable',
  unavailableDescription: 'Check your account and the selected booking details before trying again. No removal is confirmed here.',
};

const run = async (client: ReviewedBookerProfileDeleteClient, profileId: string, input: Readonly<{ expectedRevision: number }>, signal: AbortSignal) => {
  const result = v2BookerProfileDeletedDataSchema.safeParse(await client.remove(profileId, input, signal));
  return result.success && result.data.profileId === profileId;
};
const classifyError = (error: unknown) => error instanceof ReviewedBookerProfileDeleteClientError
  ? { kind: error.kind, retryAfterSeconds: error.retryAfterSeconds }
  : { kind: 'uncertain' as const };

/** Explicit owner action; supplied account context is not itself authorization. */
export default function BookerProfileRemoval({ target, sessionKey, client }: BookerProfileRemovalProps) {
  const titleId = useId();
  const profileId = v2UuidSchema.safeParse(target?.profileId);
  const revision = v2BookerProfileDeleteInputSchema.safeParse({ expectedRevision: target?.expectedRevision });
  return (
    <section aria-labelledby={titleId} className="mx-auto w-full min-w-0 max-w-2xl px-4 py-6 sm:px-6">
      <Card>
        <CardHeader><h1 id={titleId} className="text-xl font-semibold">Manage booking details</h1></CardHeader>
        <CardContent>
          {sessionKey === null ? <p className="text-sm text-muted-foreground">Sign in to manage booking details.</p>
            : client === null || !profileId.success || !revision.success ? (
              <p className="text-sm text-muted-foreground">Booking details controls are unavailable here.</p>
            ) : (
              <ExactOwnerAction
                target={{ id: profileId.data, expectedRevision: revision.data.expectedRevision }}
                sessionKey={sessionKey}
                client={client}
                copy={copy}
                run={run}
                classifyError={classifyError}
              />
            )}
        </CardContent>
      </Card>
    </section>
  );
}
