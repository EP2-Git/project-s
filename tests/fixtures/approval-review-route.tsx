import { useMemo, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { v2UuidSchema } from '@project-s/contracts/v2';
import { Button } from '@/components/ui/button';
import StepUpReview from '@/features/step-up-review/StepUpReview';
import { useAuth } from '@/hooks/useAuth';
import { authRoute } from '@/lib/auth';
import { createStepUpReviewClient } from '@/services/stepUpReviewClient';

interface ReviewRouteProps {
  renderControl?: (input: {
    reviewId: string;
    account: { token: string; principalId: string } | null;
    signIn: () => void;
  }) => ReactNode;
}

export function ApprovalReviewRoute({ renderControl }: ReviewRouteProps) {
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
  const account = !signingOut && token && principalId && nonAnonymous ? { token, principalId } : null;
  const match = /^#review=([0-9a-f-]{36})$/.exec(location.hash);
  const reference = v2UuidSchema.safeParse(match?.[1]);
  const reviewId = !location.search && reference.success ? reference.data : '';
  const login = authRoute('/login', location.pathname + location.search + location.hash);
  const signOut = async () => {
    if (signingOut) return;
    setSigningOut(true);
    try { await handleSignOut(); } finally { setSigningOut(false); }
  };

  if (loading) return <p role="status" className="mx-auto max-w-2xl p-6">Checking your sign-in…</p>;

  const control = renderControl?.({ reviewId, account, signIn: () => navigate(login) });
  return (
    <>
      {account && (
        <div className="mx-auto flex max-w-2xl justify-end px-4 sm:px-6">
          <Button type="button" variant="outline" className="min-h-11" onClick={() => void signOut()}>Sign out</Button>
        </div>
      )}
      {control ?? (
        <StepUpReview
          reviewId={reviewId}
          sessionKey={account?.principalId ?? null}
          client={account ? client : null}
          onSignIn={() => navigate(login, { state: { requireFreshSignIn: true } })}
        />
      )}
    </>
  );
}
