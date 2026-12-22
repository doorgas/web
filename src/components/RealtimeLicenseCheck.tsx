'use client';

import { useEffect, useRef } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { validateLicense } from '@/lib/license';

interface RealtimeLicenseCheckProps {
  children: React.ReactNode;
  skipCheck?: boolean;
}

// Pages where real-time license checking should be skipped
const EXEMPT_ROUTES = [
  '/test-admin-connection',
  '/debug/',
  '/license-setup',
  '/license-invalid',
  '/logout'
];

/**
 * Checks the licence when a page is opened. The check runs in the background:
 * the page is always rendered, and the visitor is only redirected when the
 * licence server explicitly says the licence is not valid.
 */
export default function RealtimeLicenseCheck({ children, skipCheck = false }: RealtimeLicenseCheckProps) {
  const router = useRouter();
  const pathname = usePathname() || '';

  const routerRef = useRef(router);
  routerRef.current = router;

  const skip = skipCheck || EXEMPT_ROUTES.some(route => pathname.startsWith(route));

  useEffect(() => {
    if (skip) return;

    let cancelled = false;

    const performImmediateLicenseCheck = async () => {
      try {
        const result = await validateLicense();

        // The visitor moved on, or the answer is "don't know" (network error, time-out).
        if (cancelled || result.isValid || result.indeterminate) return;

        // Check if client was deleted
        const isDeletedClient = Boolean(
          result.error?.includes('Invalid license key') || result.error?.includes('License key not found')
        );

        if (isDeletedClient) {
          window.location.href = '/license-setup';
        } else if (result.needsSetup) {
          routerRef.current.push('/license-setup');
        } else {
          routerRef.current.push('/license-invalid');
        }
      } catch (error) {
        // A failing check is not a licence verdict: keep the session.
        console.error('Real-time license check error:', error);
      }
    };

    performImmediateLicenseCheck();

    return () => {
      cancelled = true;
    };
  }, [pathname, skip]);

  return <>{children}</>;
}
