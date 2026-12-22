'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { validateLicense } from '@/lib/license';

interface UseLicenseGuardOptions {
  checkInterval?: number; // in milliseconds, default 60 seconds
  redirectOnFailure?: boolean; // default true
  skipCheck?: boolean; // skip license checking entirely, default false
  onLicenseInvalid?: () => void;
  onLicenseValid?: () => void;
}

export function useLicenseGuard(options: UseLicenseGuardOptions = {}) {
  const {
    // The check runs in the visitor's own browser, so polling faster adds no protection.
    checkInterval = 60000,
    redirectOnFailure = true,
    skipCheck = false,
    onLicenseInvalid,
    onLicenseValid
  } = options;

  const router = useRouter();

  // Callers usually pass inline callbacks; keeping them in refs means a
  // re-render never rebuilds the interval below.
  const onInvalidRef = useRef(onLicenseInvalid);
  const onValidRef = useRef(onLicenseValid);
  const routerRef = useRef(router);
  const redirectRef = useRef(redirectOnFailure);
  onInvalidRef.current = onLicenseInvalid;
  onValidRef.current = onLicenseValid;
  routerRef.current = router;
  redirectRef.current = redirectOnFailure;

  const inFlightRef = useRef(false);
  const lastCheckAtRef = useRef(0);

  const performLicenseCheck = useCallback(async (): Promise<boolean> => {
    // Never start a second check while one is still running.
    if (inFlightRef.current) return true;
    inFlightRef.current = true;

    try {
      const result = await validateLicense();
      lastCheckAtRef.current = Date.now();

      // A network error or time-out says nothing about the licence: keep the session.
      if (result.indeterminate) return true;

      if (result.isValid) {
        onValidRef.current?.();
        return true;
      }

      // Check if we're on the license setup page to prevent redirect loops
      const isOnLicenseSetup = window.location.pathname === '/license-setup';

      // Special handling for deleted clients - immediate redirect
      const isDeletedClient = Boolean(
        result.error?.includes('Invalid license key') || result.error?.includes('License key not found')
      );

      onInvalidRef.current?.();

      if (redirectRef.current && !isOnLicenseSetup) {
        if (isDeletedClient) {
          // Force immediate redirect for deleted clients
          window.location.href = '/license-invalid';
        } else if (result.needsSetup) {
          routerRef.current.push('/license-setup');
        } else {
          routerRef.current.push('/license-invalid');
        }
      }

      return false;
    } catch (error) {
      // Unexpected failure of the check itself: not a licence verdict.
      console.error('License check failed:', error);
      return true;
    } finally {
      inFlightRef.current = false;
    }
  }, []);

  useEffect(() => {
    // Skip all license checking if skipCheck is true
    if (skipCheck) return;

    // Initial check
    performLicenseCheck();

    // Periodic check, paused while the tab is in the background
    const intervalId = setInterval(() => {
      if (document.visibilityState !== 'visible') return;
      performLicenseCheck();
    }, checkInterval);

    // Catch up when the tab comes back after missing a tick
    const handleVisibilityChange = () => {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - lastCheckAtRef.current >= checkInterval) performLicenseCheck();
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [performLicenseCheck, checkInterval, skipCheck]);

  return {
    checkLicense: performLicenseCheck
  };
}
