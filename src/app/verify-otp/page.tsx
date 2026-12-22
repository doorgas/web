'use client';

import { useState, Suspense } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import { signIn } from 'next-auth/react';

function VerifyOTPContent() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const [verifying, setVerifying] = useState(false);
  const [message, setMessage] = useState('');

  const email = searchParams.get('email') || '';
  const token = searchParams.get('token') || '';

  // Nothing happens until the person confirms: mail scanners and link previews
  // open links automatically and must not use the link up (or sign anyone in).
  const confirm = async () => {
    if (!email || !token) {
      router.push('/register');
      return;
    }

    setVerifying(true);
    try {
      const response = await fetch('/api/auth/verify-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, token }),
      });
      const data = await response.json();

      if (data.success && data.loginToken) {
        await signIn('credentials', {
          email,
          loginToken: data.loginToken,
          redirect: true,
          callbackUrl: typeof data.redirectUrl === 'string' && data.redirectUrl.startsWith('/') ? data.redirectUrl : '/dashboard',
        });
        return;
      }

      if (data.success || data.requiresApproval || data.suspended) {
        // Account created or not approved yet: nothing to sign in to.
        setMessage(data.message || 'Your account is pending approval.');
        setVerifying(false);
        return;
      }

      router.push('/register?error=verification_failed');
    } catch {
      router.push('/register?error=verification_failed');
    }
  };

  if (!email || !token) {
    return (
      <div className="flex min-h-screen items-center justify-center p-4">
        <div className="text-center">
          <h1 className="text-2xl font-semibold mb-4">This link is incomplete</h1>
          <button className="underline" onClick={() => router.push('/register')}>
            Request a new code
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="text-center max-w-md">
        {message ? (
          <>
            <h1 className="text-2xl font-semibold mb-4">Email verified</h1>
            <p className="text-muted-foreground">{message}</p>
          </>
        ) : (
          <>
            <h1 className="text-2xl font-semibold mb-2">Confirm your sign-in</h1>
            <p className="text-muted-foreground mb-6 break-all">Continue as {email}</p>
            <button
              type="button"
              onClick={confirm}
              disabled={verifying}
              className="inline-flex items-center justify-center rounded-md bg-primary px-6 py-2 text-primary-foreground disabled:opacity-60"
            >
              {verifying ? (
                <>
                  <span className="animate-spin rounded-full h-4 w-4 border-b-2 border-current mr-2"></span>
                  Verifying...
                </>
              ) : (
                'Continue'
              )}
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export default function VerifyOTP() {
  return (
    <Suspense fallback={
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-center">
          <h1 className="text-2xl font-semibold mb-4">Loading...</h1>
          <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-gray-900 mx-auto"></div>
        </div>
      </div>
    }>
      <VerifyOTPContent />
    </Suspense>
  );
}
