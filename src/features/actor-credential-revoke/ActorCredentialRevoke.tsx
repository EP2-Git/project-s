import { useEffect, useId, useRef, useState } from 'react';
import { v2ActorRevokeInputSchema, v2UuidSchema } from '@project-s/contracts/v2';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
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

interface Attempt {
  actorId: string;
  input: Readonly<{ expectedRevision: number }>;
}

type Screen =
  | { phase: 'ready' }
  | { phase: 'sending'; attempt: Attempt }
  | { phase: 'retry'; attempt: Attempt; busy: boolean; retryAt?: number }
  | { phase: 'revoked' }
  | { phase: 'authentication' }
  | { phase: 'unavailable' };

const clientKeys = new WeakMap<ActorCredentialRevokeClient, number>();
let nextClientKey = 0;
const clientKey = (client: ActorCredentialRevokeClient) => {
  let key = clientKeys.get(client);
  if (key === undefined) {
    key = ++nextClientKey;
    clientKeys.set(client, key);
  }
  return key;
};

function RevokeControl({ target, client }: { target: RevokeTarget; client: ActorCredentialRevokeClient }) {
  const [screen, setScreen] = useState<Screen>({ phase: 'ready' });
  const [, updateClock] = useState(0);
  const mounted = useRef(false);
  const inFlight = useRef(false);
  const controller = useRef<AbortController | null>(null);
  const outcome = useRef<HTMLHeadingElement>(null);
  const effectId = useId();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      controller.current?.abort();
      inFlight.current = false;
    };
  }, []);

  const retryAt = screen.phase === 'retry' ? screen.retryAt : undefined;
  useEffect(() => {
    if (retryAt === undefined) return;
    let timer: number;
    const schedule = () => {
      timer = window.setTimeout(() => {
        if (Date.now() < retryAt) schedule();
        else updateClock((tick) => tick + 1);
      }, Math.min(Math.max(0, retryAt - Date.now()), 2_147_483_647));
    };
    schedule();
    return () => window.clearTimeout(timer);
  }, [retryAt]);

  useEffect(() => {
    if (screen.phase !== 'ready' && screen.phase !== 'sending') outcome.current?.focus();
  }, [screen.phase]);

  const revoke = async () => {
    if (!mounted.current || inFlight.current || (screen.phase !== 'ready' && screen.phase !== 'retry') ||
        (retryAt !== undefined && Date.now() < retryAt)) return;
    inFlight.current = true;
    const attempt = screen.phase === 'retry' ? screen.attempt : {
      actorId: target.actorId,
      input: Object.freeze({ expectedRevision: target.expectedRevision }),
    };
    const requestController = new AbortController();
    controller.current = requestController;
    const current = () => mounted.current && controller.current === requestController && !requestController.signal.aborted;
    setScreen({ phase: 'sending', attempt });
    try {
      const result = await client.revoke(attempt.actorId, attempt.input, requestController.signal);
      if (!current()) return;
      setScreen(result.actorId === attempt.actorId && result.revision === attempt.input.expectedRevision + 1
        ? { phase: 'revoked' }
        : { phase: 'retry', attempt, busy: false });
    } catch (error) {
      if (!current()) return;
      const kind = error instanceof ActorCredentialRevokeClientError ? error.kind : 'uncertain';
      if (kind === 'authentication') setScreen({ phase: 'authentication' });
      else if (kind === 'unavailable') setScreen({ phase: 'unavailable' });
      else {
        const seconds = error instanceof ActorCredentialRevokeClientError ? error.retryAfterSeconds : undefined;
        setScreen({ phase: 'retry', attempt, busy: kind === 'busy', ...(kind === 'busy' ? {
          retryAt: Date.now() + (seconds !== undefined && Number.isFinite(seconds) && seconds > 0 ? seconds : 1) * 1_000,
        } : {}) });
      }
    } finally {
      if (current()) {
        inFlight.current = false;
        controller.current = null;
      }
    }
  };

  if (screen.phase === 'revoked') return (
    <div role="status" className="space-y-3">
      <h2 ref={outcome} tabIndex={-1} className="text-lg font-semibold outline-none">Agent access revoked</h2>
      <p className="text-sm">This agent can no longer make new bookings or access its receipts. Existing bookings have not been cancelled.</p>
      <p className="text-sm text-muted-foreground">Using an agent again requires a new credential and new permission.</p>
    </div>
  );
  if (screen.phase === 'authentication') return (
    <div className="space-y-3">
      <h2 ref={outcome} tabIndex={-1} className="text-lg font-semibold outline-none">Sign in to manage agent access</h2>
      <p className="text-sm text-muted-foreground">Your sign-in must be checked again before this control can be used.</p>
    </div>
  );
  if (screen.phase === 'unavailable') return (
    <div className="space-y-3">
      <h2 ref={outcome} tabIndex={-1} className="text-lg font-semibold outline-none">Agent access control unavailable</h2>
      <p className="text-sm text-muted-foreground">Check your account and the selected agent before trying again. No revocation is confirmed here.</p>
    </div>
  );

  return (
    <div className="min-w-0 space-y-4">
      <p id={effectId} className="text-sm">Revoking this agent’s access stops future bookings and receipt access. Existing bookings will not be cancelled.</p>
      {screen.phase === 'retry' && (
        <Alert>
          <h2 ref={outcome} tabIndex={-1} className="mb-2 font-semibold outline-none">Revocation result unavailable</h2>
          <AlertDescription>{screen.busy
            ? 'The service is busy. Wait a moment, then retry revocation for this same agent.'
            : 'The revocation may already be recorded. Retry this same revocation to check its result.'}</AlertDescription>
        </Alert>
      )}
      {screen.phase === 'sending' && <p role="status">Recording revocation…</p>}
      <Button
        type="button"
        variant="outline"
        className="min-h-11 w-full whitespace-normal border-destructive/50 text-foreground hover:bg-destructive/10 sm:w-auto"
        aria-describedby={effectId}
        disabled={screen.phase === 'sending' || (retryAt !== undefined && Date.now() < retryAt)}
        onClick={() => void revoke()}
      >
        {screen.phase === 'sending' ? 'Revoking access…' : screen.phase === 'retry' ? 'Retry revocation' : 'Revoke this agent’s access'}
      </Button>
    </div>
  );
}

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
              <RevokeControl
                key={JSON.stringify([actorId.data, revision.data.expectedRevision, sessionKey, clientKey(client)])}
                target={{ actorId: actorId.data, expectedRevision: revision.data.expectedRevision }}
                client={client}
              />
            )}
        </CardContent>
      </Card>
    </section>
  );
}
