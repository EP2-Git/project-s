
import React, { useState, useEffect, useRef } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { supabase } from '@/lib/supabaseClient';
import { toast } from 'sonner';
import Logo from '@/components/common/Logo';
import { authRoute, getAuthReturnTo, isApprovalReviewDestination } from '@/lib/auth';

const Login = ({ approvalDemo = false }: { approvalDemo?: boolean }) => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const navigate = useNavigate();
  const location = useLocation();
  const destination = getAuthReturnTo(location.search);
  const returnTo = approvalDemo && !isApprovalReviewDestination(destination) ? '/authority/review' : destination;
  const autoReturnGeneration = useRef(0);
  const navigationState: unknown = location.state;
  // This navigation hint requests a manual form; it never supplies authority.
  const requireFreshSignIn = isApprovalReviewDestination(returnTo)
    && typeof navigationState === 'object' && navigationState !== null && !Array.isArray(navigationState)
    && 'requireFreshSignIn' in navigationState && navigationState.requireFreshSignIn === true;

  // Set dark mode as default
  useEffect(() => {
    document.documentElement.classList.add('dark');
  }, []);

  // An explicit approval recovery must not bounce through the rejected cache.
  useEffect(() => {
    const generation = ++autoReturnGeneration.current;
    if (requireFreshSignIn) return;
    let active = true;
    const checkUser = async () => {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (active && generation === autoReturnGeneration.current && !error && data.session) {
          navigate(returnTo, { replace: true });
        }
      } catch { /* Keep the manual form available without exposing Auth diagnostics. */ }
    };

    void checkUser();
    return () => { active = false; };
  }, [navigate, returnTo, requireFreshSignIn]);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    // A late cached read cannot overrule an explicit sign-in, including failure.
    autoReturnGeneration.current++;
    setIsSubmitting(true);

    try {
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
      });

      if (error) {
        // Check if it's an email verification error
        if (!approvalDemo && error.message.includes('Email not confirmed')) {
          toast.error('Please verify your email address before logging in');
          navigate(authRoute('/email-verification', returnTo), { state: { email: email.trim().toLowerCase() } });
          return;
        }
        throw error;
      }

      // Returning to the review confirms sign-in and keeps its controls clear.
      if (!approvalDemo && !isApprovalReviewDestination(returnTo)) toast.success('Logged in successfully');
      navigate(returnTo, { replace: true });
    } catch {
      toast.error(approvalDemo
        ? 'Unable to sign in. Use the email and password for this demo and try again.'
        : 'Unable to sign in. Check your credentials and try again.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-background flex flex-col items-center justify-center p-6">
      {approvalDemo
        ? <img className="mb-8 h-8 w-8" src="/favicon.svg" alt="Project S" />
        : <Logo className="mb-8" showBanner={false} />}

      <Card className="w-full max-w-md animate-scale-in">
        <CardHeader>
          <CardTitle className="text-2xl">Welcome back</CardTitle>
          <CardDescription>
            {approvalDemo ? 'Use the email and password for this local demo.' : 'Sign in to your Project S account'}
          </CardDescription>
        </CardHeader>
        <form onSubmit={handleLogin}>
          <CardContent className="space-y-4">
            <div className="form-field-stack">
              <Label htmlFor="email">Email</Label>
              <Input
                id="email"
                type="email"
                placeholder="you@example.invalid"
                autoComplete="email"
                maxLength={320}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div className="form-field-stack">
              <div>
                <Label htmlFor="password">Password</Label>
              </div>
              <Input
                id="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
            </div>
          </CardContent>
          <CardFooter className="flex flex-col space-y-4">
            <Button
              className="w-full bg-lavender hover:bg-lavender-light"
              type="submit"
              disabled={isSubmitting}
            >
              {isSubmitting ? 'Logging in...' : 'Log in'}
            </Button>
            {!approvalDemo && (
              <div className="text-center">
                <span className="text-foreground/70 text-sm">
                  Don't have an account?{' '}
                  <Link to={authRoute('/signup', returnTo)} className="text-indigo-300 hover:underline">
                    Sign up
                  </Link>
                </span>
              </div>
            )}
          </CardFooter>
        </form>
      </Card>
    </div>
  );
};

export default Login;
