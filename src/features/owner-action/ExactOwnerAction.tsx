import { useEffect, useId, useRef, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';

interface ActionTarget {
  id: string;
  expectedRevision: number;
}

export interface ExactOwnerActionCopy {
  effect: string;
  action: string;
  sending: string;
  sendingStatus: string;
  retryAction: string;
  retryTitle: string;
  retryBusy: string;
  retryUncertain: string;
  successTitle: string;
  successDescription: string;
  successNote?: string;
  authenticationTitle: string;
  authenticationDescription: string;
  unavailableTitle: string;
  unavailableDescription: string;
}

interface ActionError {
  kind: 'authentication' | 'unavailable' | 'busy' | 'uncertain';
  retryAfterSeconds?: number;
}

interface ExactOwnerActionProps<Client extends object> {
  target: ActionTarget;
  sessionKey: string;
  client: Client;
  copy: ExactOwnerActionCopy;
  /** Return true only for the matching, verified durable acknowledgement. */
  run: (client: Client, id: string, input: Readonly<{ expectedRevision: number }>, signal: AbortSignal) => Promise<boolean>;
  classifyError: (error: unknown) => ActionError;
}

interface Attempt {
  id: string;
  input: Readonly<{ expectedRevision: number }>;
}

type Screen =
  | { phase: 'ready' }
  | { phase: 'sending'; attempt: Attempt }
  | { phase: 'retry'; attempt: Attempt; busy: boolean; retryAt?: number }
  | { phase: 'succeeded' }
  | { phase: 'authentication' }
  | { phase: 'unavailable' };

const clientKeys = new WeakMap<object, number>();
let nextClientKey = 0;
const clientKey = (client: object) => {
  let key = clientKeys.get(client);
  if (key === undefined) {
    key = ++nextClientKey;
    clientKeys.set(client, key);
  }
  return key;
};

function ActionControl<Client extends object>({ target, client, copy, run, classifyError }: ExactOwnerActionProps<Client>) {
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

  const execute = async () => {
    if (!mounted.current || inFlight.current || (screen.phase !== 'ready' && screen.phase !== 'retry') ||
        (retryAt !== undefined && Date.now() < retryAt)) return;
    inFlight.current = true;
    const attempt = screen.phase === 'retry' ? screen.attempt : {
      id: target.id,
      input: Object.freeze({ expectedRevision: target.expectedRevision }),
    };
    const requestController = new AbortController();
    controller.current = requestController;
    const current = () => mounted.current && controller.current === requestController && !requestController.signal.aborted;
    setScreen({ phase: 'sending', attempt });
    try {
      const confirmed = await run(client, attempt.id, attempt.input, requestController.signal);
      if (!current()) return;
      setScreen(confirmed ? { phase: 'succeeded' } : { phase: 'retry', attempt, busy: false });
    } catch (error) {
      if (!current()) return;
      const { kind, retryAfterSeconds: seconds } = classifyError(error);
      if (kind === 'authentication') setScreen({ phase: 'authentication' });
      else if (kind === 'unavailable') setScreen({ phase: 'unavailable' });
      else setScreen({ phase: 'retry', attempt, busy: kind === 'busy', ...(kind === 'busy' ? {
        retryAt: Date.now() + (seconds !== undefined && Number.isFinite(seconds) && seconds > 0 ? seconds : 1) * 1_000,
      } : {}) });
    } finally {
      if (current()) {
        inFlight.current = false;
        controller.current = null;
      }
    }
  };

  if (screen.phase === 'succeeded') return (
    <div role="status" className="space-y-3">
      <h2 ref={outcome} tabIndex={-1} className="text-lg font-semibold outline-none">{copy.successTitle}</h2>
      <p className="text-sm">{copy.successDescription}</p>
      {copy.successNote && <p className="text-sm text-muted-foreground">{copy.successNote}</p>}
    </div>
  );
  if (screen.phase === 'authentication' || screen.phase === 'unavailable') return (
    <div className="space-y-3">
      <h2 ref={outcome} tabIndex={-1} className="text-lg font-semibold outline-none">{screen.phase === 'authentication' ? copy.authenticationTitle : copy.unavailableTitle}</h2>
      <p className="text-sm text-muted-foreground">{screen.phase === 'authentication' ? copy.authenticationDescription : copy.unavailableDescription}</p>
    </div>
  );

  return (
    <div className="min-w-0 space-y-4">
      <p id={effectId} className="text-sm">{copy.effect}</p>
      {screen.phase === 'retry' && (
        <Alert>
          <h2 ref={outcome} tabIndex={-1} className="mb-2 font-semibold outline-none">{copy.retryTitle}</h2>
          <AlertDescription>{screen.busy ? copy.retryBusy : copy.retryUncertain}</AlertDescription>
        </Alert>
      )}
      {screen.phase === 'sending' && <p role="status">{copy.sendingStatus}</p>}
      <Button
        type="button"
        variant="outline"
        className="min-h-11 w-full whitespace-normal border-destructive/50 text-foreground hover:bg-destructive/10 sm:w-auto"
        aria-describedby={effectId}
        disabled={screen.phase === 'sending' || (retryAt !== undefined && Date.now() < retryAt)}
        onClick={() => void execute()}
      >
        {screen.phase === 'sending' ? copy.sending : screen.phase === 'retry' ? copy.retryAction : copy.action}
      </Button>
    </div>
  );
}

/** Replacing any account, target revision or client clears and aborts the old action. */
export default function ExactOwnerAction<Client extends object>(props: ExactOwnerActionProps<Client>) {
  const { target, sessionKey, client } = props;
  return <ActionControl key={JSON.stringify([target.id, target.expectedRevision, sessionKey, clientKey(client)])} {...props} />;
}
