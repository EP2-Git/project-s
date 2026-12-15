import { useId } from 'react';
import { v2ActorRevokeInputSchema, v2UuidSchema } from '@project-s/contracts/v2';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import ExactOwnerAction, { type ExactOwnerActionCopy } from '@/features/owner-action/ExactOwnerAction';
import {
  ActorCredentialRevokeClientError,
  type ActorCredentialRevokeClient,
} from '@/services/actorCredentialRevokeClient';

interface RevokeTarget {
  actorId: string;
  expectedRevision: number;
}

interface ActorCredentialRevokeProps {
  target: RevokeTarget | null;
  sessionKey: string | null;
  client: ActorCredentialRevokeClient | null;
}

const copy: ExactOwnerActionCopy = {
  effect: 'Revoking this agent’s access stops future bookings and receipt access. Existing bookings will not be cancelled.',
  action: 'Revoke this agent’s access',
  sending: 'Revoking access…',
  sendingStatus: 'Recording revocation…',
  retryAction: 'Retry revocation',
  retryTitle: 'Revocation result unavailable',
  retryBusy: 'The service is busy. Wait a moment, then retry revocation for this same agent.',
  retryUncertain: 'The revocation may already be recorded. Retry this same revocation to check its result.',
  successTitle: 'Agent access revoked',
  successDescription: 'This agent can no longer make new bookings or access its receipts. Existing bookings have not been cancelled.',
  successNote: 'Using an agent again requires a new credential and new permission.',
  authenticationTitle: 'Sign in to manage agent access',
  authenticationDescription: 'Your sign-in must be checked again before this control can be used.',
  unavailableTitle: 'Agent access control unavailable',
  unavailableDescription: 'Check your account and the selected agent before trying again. No revocation is confirmed here.',
};

const run = async (client: ActorCredentialRevokeClient, actorId: string, input: Readonly<{ expectedRevision: number }>, signal: AbortSignal) => {
  const result = await client.revoke(actorId, input, signal);
  return result.actorId === actorId && result.revision === input.expectedRevision + 1;
};
const classifyError = (error: unknown) => error instanceof ActorCredentialRevokeClientError
  ? { kind: error.kind, retryAfterSeconds: error.retryAfterSeconds }
  : { kind: 'uncertain' as const };

export default function ActorCredentialRevoke({ target, sessionKey, client }: ActorCredentialRevokeProps) {
  const titleId = useId();
  const actorId = v2UuidSchema.safeParse(target?.actorId);
  const revision = v2ActorRevokeInputSchema.safeParse({ expectedRevision: target?.expectedRevision });
  return (
    <section aria-labelledby={titleId} className="mx-auto w-full min-w-0 max-w-2xl px-4 py-6 sm:px-6">
      <Card>
        <CardHeader><h1 id={titleId} className="text-xl font-semibold">Manage agent access</h1></CardHeader>
        <CardContent>
          {sessionKey === null ? <p className="text-sm text-muted-foreground">Sign in to manage agent access.</p>
            : client === null || !actorId.success || !revision.success ? (
              <p className="text-sm text-muted-foreground">Agent access controls are unavailable here.</p>
            ) : (
              <ExactOwnerAction
                target={{ id: actorId.data, expectedRevision: revision.data.expectedRevision }}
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
