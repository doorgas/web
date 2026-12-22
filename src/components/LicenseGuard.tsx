'use client';

import { usePathname } from 'next/navigation';
import { useLicenseGuard } from '@/hooks/useLicenseGuard';

interface LicenseGuardProps {
  children: React.ReactNode;
  skipCheck?: boolean; // skip license checking entirely (signed-out visitors, public routes)
}

// Routes that should be exempt from license checking
const EXEMPT_ROUTES = [
  '/license-setup',
  '/license-invalid',
  '/register',
  '/verify-otp',
  // Debug and testing routes - allow access without license verification
  '/debug/',
  '/test-admin-connection'
];

function isLicenseExemptRoute(pathname: string): boolean {
  return EXEMPT_ROUTES.some(route => pathname.startsWith(route));
}

export default function LicenseGuard({ children, skipCheck = false }: LicenseGuardProps) {
  const pathname = usePathname() || '';

  useLicenseGuard({
    checkInterval: 60000,
    redirectOnFailure: true,
    skipCheck: skipCheck || isLicenseExemptRoute(pathname)
  });

  return <>{children}</>;
}
