'use client';

import { useState } from 'react';
import { signOut } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';

/** Data of the signed-in customer that is kept in the browser. */
const USER_STORAGE_KEYS = ['cart', 'lastOrder'];

export default function LogoutPage() {
  const router = useRouter();
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  // Signing out needs a click: merely loading this URL (a link in a message,
  // an image tag on another site, a prefetch) must not end the session.
  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);

    try {
      for (const key of USER_STORAGE_KEYS) {
        localStorage.removeItem(key);
      }
    } catch {
      // Storage can be unavailable (private mode); signing out still goes ahead.
    }

    try {
      // Full page navigation after sign-out so no in-memory state of this
      // account (cart, session) survives.
      await signOut({
        redirect: true,
        callbackUrl: '/register'
      });
    } catch (error) {
      console.error('Logout error:', error);
      // Force redirect even if signOut fails
      router.push('/register');
    }
  };

  return (
    <div className="min-h-screen bg-background flex items-center justify-center">
      <div className="text-center space-y-4">
        {isLoggingOut ? (
          <>
            <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto"></div>
            <p className="text-muted-foreground">Logging out...</p>
          </>
        ) : (
          <>
            <p className="text-muted-foreground">Do you want to sign out?</p>
            <div className="flex items-center justify-center gap-3">
              <Button variant="outline" onClick={() => router.back()}>
                Cancel
              </Button>
              <Button onClick={handleLogout}>
                Sign Out
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
