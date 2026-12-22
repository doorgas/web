'use client';

import { useSession } from 'next-auth/react';
import { usePathname } from 'next/navigation';
import LicenseGuard from '@/components/LicenseGuard';
import RealtimeLicenseCheck from '@/components/RealtimeLicenseCheck';
import DomainVerificationMonitor from '@/components/DomainVerificationMonitor';

interface AuthenticatedLicenseGuardProps {
  children: React.ReactNode;
}

// Routes that should never have license checking (public routes)
const PUBLIC_ROUTES = [
  '/register',
  '/verify-otp',
  '/license-setup',
  '/license-invalid',
  // Debug and testing routes
  '/debug/',
  '/test-admin-connection'
];

function isPublicRoute(pathname: string): boolean {
  return PUBLIC_ROUTES.some(route => pathname.startsWith(route));
}

export default function AuthenticatedLicenseGuard({ children }: AuthenticatedLicenseGuardProps) {
  const { status } = useSession();
  const pathname = usePathname() || '';

  // Only signed-in users on non-public routes get the licence checks.
  const enabled = status === 'authenticated' && !isPublicRoute(pathname);

  // The same wrappers are rendered in every session state. Returning a
  // different tree once the session resolves would unmount and remount the
  // whole page (and repeat all of its data fetching).
  return (
    <DomainVerificationMonitor checkInterval={120000} skipCheck={!enabled}>
      <LicenseGuard skipCheck={!enabled}>
        <RealtimeLicenseCheck skipCheck={!enabled}>
          {children}
        </RealtimeLicenseCheck>
      </LicenseGuard>
    </DomainVerificationMonitor>
  );
}
