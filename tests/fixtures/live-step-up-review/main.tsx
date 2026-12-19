import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { Toaster } from '@/components/ui/sonner';
import { readBoundedText } from '@project-s/contracts';
import { v2ActorRevokeInputSchema, v2BookerProfileDeleteInputSchema, v2UuidSchema } from '@project-s/contracts/v2';
import { Button } from '@/components/ui/button';
import ActorCredentialRevoke from '@/features/actor-credential-revoke/ActorCredentialRevoke';
import BookerProfileRemoval from '@/features/booker-profile-removal/BookerProfileRemoval';
import StepUpReview from '@/features/step-up-review/StepUpReview';
import { useAuth } from '@/hooks/useAuth';
import { authRoute } from '@/lib/auth';
import Login from '@/pages/Login';
import { createActorCredentialRevokeClient } from '@/services/actorCredentialRevokeClient';
import { createReviewedBookerProfileDeleteClient } from '@/services/reviewedBookerProfileDeleteClient';
import { createStepUpReviewClient } from '@/services/stepUpReviewClient';
import '@/index.css';
import { ownerAgentAccessReference, ownerAgentTargetPath } from './revoke-target.mjs';
import { ownerProfileAccessReference, ownerProfileTargetPath } from './profile-target.mjs';

type ControlKind = 'agent' | 'profile';
type ControlTarget = { reference: string; expectedRevision: number };

function OwnedControl({ token, principalId, kind }: { token: string; principalId: string; kind: ControlKind }) {
  const [selection, setSelection] = useState<{ token: string; target: ControlTarget | 'unavailable' } | null>(null);
  const operation = useMemo(() => {
    const options = { baseUrl: window.location.origin, accessToken: token };
    return kind === 'agent'
      ? { kind: 'agent', client: createActorCredentialRevokeClient(options) } as const
      : { kind: 'profile', client: createReviewedBookerProfileDeleteClient(options) } as const;
  }, [kind, token]);
  useEffect(() => {
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
    const load = async () => {
      const path = kind === 'agent' ? ownerAgentTargetPath : ownerProfileTargetPath;
      const response = await fetch(path, {
        signal, credentials: 'omit', cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
        headers: { authorization: `Bearer ${token}` },
      });
      if (!response.ok) throw new Error('Control unavailable.');
      const text = await readBoundedText(response.body, 256, {
        signal, declaredLength: response.headers.get('content-length'),
      });
      const key = kind === 'agent' ? 'actorId' : 'profileId';
      const { [key]: reference, ...revision } = JSON.parse(text);
      const id = v2UuidSchema.parse(reference);
      const schema = kind === 'agent' ? v2ActorRevokeInputSchema : v2BookerProfileDeleteInputSchema;
      const input = schema.parse(revision);
      if (!signal.aborted) setSelection({ token, target: { reference: id, ...input } });
      else if (!controller.signal.aborted) setSelection({ token, target: 'unavailable' });
    };
    void load().catch(() => {
      if (!controller.signal.aborted) setSelection({ token, target: 'unavailable' });
    });
    return () => controller.abort();
  }, [kind, token]);

  const target = selection?.token === token ? selection.target : null;
  if (target === null) return <p role="status" className="mx-auto max-w-2xl p-6">
    {kind === 'agent' ? 'Checking agent access…' : 'Checking booking details…'}
  </p>;
  if (target === 'unavailable') return <h1 className="mx-auto max-w-2xl p-6 text-xl">
    {kind === 'agent' ? 'Agent access unavailable' : 'Booking details unavailable'}
  </h1>;
  const { reference, expectedRevision } = target;
  return operation.kind === 'agent'
    ? <ActorCredentialRevoke target={{ actorId: reference, expectedRevision }} sessionKey={principalId} client={operation.client} />
    : <BookerProfileRemoval target={{ profileId: reference, expectedRevision }} sessionKey={principalId} client={operation.client} />;
}

// This entry is built and served only by the guarded disposable browser proof.
// Ordinary App routes and the production build never import it.
export function LiveReview() {
  const location = useLocation();
  const navigate = useNavigate();
  const { session, user, loading, handleSignOut } = useAuth();
  const [signingOut, setSigningOut] = useState(false);
  const token = session?.access_token;
  const principalId = user?.id;
  const nonAnonymous = user?.is_anonymous === false && session?.user.id === principalId;
  const client = useMemo(() => (
    token && principalId && nonAnonymous
      ? createStepUpReviewClient({ baseUrl: window.location.origin, accessToken: token })
      : null
  ), [token, principalId, nonAnonymous]);
  const match = /^#review=([0-9a-f-]{36})$/.exec(location.hash);
  const reference = v2UuidSchema.safeParse(match?.[1]);
  const reviewId = !location.search && reference.success ? reference.data : '';
  const destination = location.pathname + location.search + location.hash;
  const controlKind = reviewId === ownerAgentAccessReference ? 'agent'
    : reviewId === ownerProfileAccessReference ? 'profile' : null;
  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try { await handleSignOut(); } finally { setSigningOut(false); }
  };

  return (
    <>
      {client && !loading && !signingOut && (
        <div className="mx-auto flex max-w-2xl justify-end px-4 sm:px-6">
          <Button type="button" variant="outline" className="min-h-11" onClick={() => void signOut()}>Sign out</Button>
        </div>
      )}
      {loading ? <p role="status" className="mx-auto max-w-2xl p-6">Checking your sign-in…</p> : controlKind ? (
        !signingOut && token && principalId && nonAnonymous ? (
          <OwnedControl key={JSON.stringify([principalId, controlKind])} token={token} principalId={principalId} kind={controlKind} />
        ) : (
          <section className="mx-auto max-w-2xl space-y-4 p-6">
            <h1 className="text-xl font-semibold">
              {controlKind === 'agent' ? 'Sign in to manage agent access' : 'Sign in to manage booking details'}
            </h1>
            <Button type="button" className="min-h-11" onClick={() => navigate(authRoute('/login', destination))}>Sign in</Button>
          </section>
        )
      ) : (
        <StepUpReview
          reviewId={reviewId}
          sessionKey={!signingOut && client && principalId ? principalId : null}
          client={signingOut ? null : client}
          onSignIn={() => navigate(authRoute('/login', destination), { state: { requireFreshSignIn: true } })}
        />
      )}
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <main className="min-h-screen bg-background py-6 text-foreground sm:py-10">
      <aside aria-label="Synthetic local browser proof" className="mx-auto mb-6 max-w-2xl rounded-lg border border-dashed p-4 text-sm">
        <p className="font-semibold">Synthetic local browser proof</p>
        <p className="mt-1 text-muted-foreground">Disposable accounts and local test data. This records permission decisions; it does not enable the normal approval link or complete a booking.</p>
      </aside>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/authority/review" element={<LiveReview />} />
        <Route path="*" element={<p className="mx-auto max-w-2xl p-6">This page is not part of the local proof.</p>} />
      </Routes>
      <Toaster />
    </main>
  </BrowserRouter>,
);
