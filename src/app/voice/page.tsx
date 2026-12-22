import React, { Suspense } from 'react';
import { getServerSession } from 'next-auth';
import { redirect } from 'next/navigation';
import { authOptions } from '@/lib/auth';
import VoiceClient from './VoiceClient';

export default async function VoicePage() {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    redirect('/register');
  }

  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-background p-4">
          <div className="mx-auto w-full max-w-md pt-12 text-center text-sm text-muted-foreground">
            Connecting…
          </div>
        </div>
      }
    >
      <VoiceClient />
    </Suspense>
  );
}
