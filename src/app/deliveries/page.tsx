'use client'

import { useEffect } from 'react';
import { useSession } from 'next-auth/react';
import { useRouter } from 'next/navigation';
import { Header } from '@/components/layout/Header';
import { MobileNav } from '@/components/layout/MobileNav';
import { DeliveryList } from '@/components/driver/DeliveryList';
import { Button } from '@/components/ui/button';
import { HeadphonesIcon } from 'lucide-react';

export default function DeliveriesPage() {
  const { data: session, status } = useSession();
  const router = useRouter();

  // The role is part of the session; the driver APIs enforce it again on the server.
  const userId = session?.user?.id;
  const isDriver = session?.user?.userType === 'driver';

  useEffect(() => {
    if (status === 'loading') return;

    if (status === 'unauthenticated' || !userId) {
      router.replace('/register');
    } else if (!isDriver) {
      // Not a driver: this page is not for them
      router.replace('/orders');
    }
  }, [status, userId, isDriver, router]);

  if (status === 'loading' || !session || !userId || !isDriver) {
    return (
      <div className="min-h-screen bg-background pb-20">
        <Header title="Deliveries" />
        <main className="container mx-auto px-4 py-6">
          <div className="text-center py-12">
            <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
            <p className="text-muted-foreground">Loading deliveries...</p>
          </div>
        </main>
        <MobileNav userRole="driver" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background pb-20">
      <Header title="Deliveries" />
      
      <main className="container mx-auto px-4 py-6">
        <DeliveryList session={session} />
      </main>

      {/* Floating Support Button */}
      <Button
        className="fixed bottom-24 right-4 h-14 w-14 rounded-full shadow-lg bg-green-600 hover:bg-green-700"
        onClick={() => router.push('/support')}
        title="Contact Support"
      >
        <HeadphonesIcon className="h-6 w-6" />
      </Button>

      <MobileNav userRole="driver" />
    </div>
  );
}
