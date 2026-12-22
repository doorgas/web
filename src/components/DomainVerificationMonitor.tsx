'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter, usePathname } from 'next/navigation';

interface DomainVerificationMonitorProps {
  children: React.ReactNode;
  checkInterval?: number; // in milliseconds, default 2 minutes
  skipCheck?: boolean; // skip domain verification entirely
}

interface DomainCheckResult {
  success?: boolean;
  result?: {
    exists?: boolean;
    domain?: string;
    client?: {
      status?: string | null;
      subscriptionStatus?: string | null;
      subscriptionEndDate?: string | null;
    } | null;
  };
  error?: string;
}

// Pages where domain verification should be skipped
const EXEMPT_ROUTES = [
  '/test-admin-connection',
  '/debug/',
  '/license-setup',
  '/license-invalid',
  '/logout'
];

const REQUEST_TIMEOUT_MS = 10000;
/** Page navigations re-check at most this often; the interval covers the rest. */
const MIN_NAVIGATION_GAP_MS = 30000;

/**
 * Watches the registration and subscription status of this domain for
 * signed-in users. The check runs in the background: the page is always
 * rendered, and the visitor is only redirected when the licence server gives
 * an explicit negative answer. Network errors and time-outs change nothing.
 */
export default function DomainVerificationMonitor({
  children,
  // The check runs in the visitor's own browser, so polling faster adds no protection.
  checkInterval = 120000,
  skipCheck = false
}: DomainVerificationMonitorProps) {
  const router = useRouter();
  const pathname = usePathname() || '';
  const [denied, setDenied] = useState(false);

  const routerRef = useRef(router);
  routerRef.current = router;

  const isCheckingRef = useRef(false);
  const lastCheckAtRef = useRef(0);
  const activeRef = useRef(false);

  const skip = skipCheck || EXEMPT_ROUTES.some(route => pathname.startsWith(route));
  activeRef.current = !skip;

  const performDomainCheck = useCallback(async (): Promise<void> => {
    // Never start a second check while one is still running.
    if (isCheckingRef.current) return;
    isCheckingRef.current = true;

    try {
      const response = await fetch('/api/debug/check-domain', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          domain: window.location.hostname
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
      });

      // Signed out, rate limited or licence server unavailable: not a verdict.
      if (!response.ok) return;

      const result: DomainCheckResult = await response.json();
      if (result.success !== true || typeof result.result?.exists !== 'boolean') return;

      lastCheckAtRef.current = Date.now();

      // The visitor left the checked area while the request was running.
      if (!activeRef.current) return;

      const deny = (target: string) => {
        setDenied(true);
        routerRef.current.push(target);
      };

      const client = result.result.exists ? result.result.client : null;
      if (!client) {
        // Domain is not registered in the admin panel
        deny('/license-setup?error=domain_not_found');
        return;
      }

      // Check client status
      if (client.status !== 'active') {
        deny(`/license-setup?error=client_status&status=${encodeURIComponent(client.status ?? '')}`);
        return;
      }

      // Check subscription status
      if (client.subscriptionStatus !== 'active') {
        deny(`/license-setup?error=subscription_status&status=${encodeURIComponent(client.subscriptionStatus ?? '')}`);
        return;
      }

      // Check subscription expiry date
      if (client.subscriptionEndDate) {
        const expiryDate = new Date(client.subscriptionEndDate);

        if (new Date() > expiryDate) {
          deny(`/license-setup?error=subscription_expired&expiry=${encodeURIComponent(client.subscriptionEndDate)}`);
          return;
        }
      }

      // All checks passed
      setDenied(false);
    } catch {
      // Network error or time-out: could be temporary, keep the current session.
    } finally {
      isCheckingRef.current = false;
    }
  }, []);

  // Check when monitoring starts and on page changes (throttled)
  useEffect(() => {
    if (skip) {
      setDenied(false);
      return;
    }

    if (Date.now() - lastCheckAtRef.current >= MIN_NAVIGATION_GAP_MS) {
      performDomainCheck();
    }
  }, [pathname, skip, performDomainCheck]);

  // Periodic checks, paused while the tab is in the background
  useEffect(() => {
    if (skip) return;

    const intervalId = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      performDomainCheck();
    }, checkInterval);

    // Catch up when the tab comes back after missing a tick
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastCheckAtRef.current >= checkInterval) performDomainCheck();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [checkInterval, skip, performDomainCheck]);

  // The children stay mounted in every state; the notice is an overlay that is
  // only shown for the moment between a failed check and the redirect.
  return (
    <>
      {children}
      {denied && !skip && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-red-50">
          <div className="text-center max-w-md mx-auto p-6">
            <div className="w-16 h-16 bg-red-100 rounded-full flex items-center justify-center mx-auto mb-4">
              <svg className="w-8 h-8 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.732-.833-2.5 0L4.268 18.5c-.77.833.192 2.5 1.732 2.5z" />
              </svg>
            </div>
            <h2 className="text-xl font-semibold text-red-800 mb-2">Access Denied</h2>
            <p className="text-red-600 mb-4">
              Your domain access has been restricted. This could be due to domain registration, account status, or subscription issues.
            </p>
            <p className="text-sm text-red-500">
              Redirecting to license setup for more information...
            </p>
          </div>
        </div>
      )}
    </>
  );
}
