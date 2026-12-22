'use client'

import { signOut } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { LogOut } from 'lucide-react';

/** Data of the signed-in customer that is kept in the browser. */
const USER_STORAGE_KEYS = ['cart', 'lastOrder'];

export function LogoutButton() {
  const router = useRouter();

  const handleLogout = async () => {
    // The cart and the last order belong to this account: the next person who
    // signs in on this browser must not find them.
    try {
      for (const key of USER_STORAGE_KEYS) {
        localStorage.removeItem(key);
      }
    } catch {
      // Storage can be unavailable (private mode); signing out still goes ahead.
    }

    try {
      // Use signOut with redirect to ensure proper logout
      await signOut({ 
        callbackUrl: '/register',
        redirect: true
      });
    } catch (error) {
      console.error('Logout error:', error);
      // Fallback: the logout page offers the sign-out again
      router.push('/logout');
    }
  };

  return (
    <Button 
      variant="outline" 
      className="w-full justify-start gap-3 text-destructive hover:text-destructive"
      onClick={handleLogout}
    >
      <LogOut className="h-4 w-4" />
      Sign Out
    </Button>
  );
}
