'use client';

import React, { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Phone, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';

interface VoiceCallControlsProps {
  conversationId: string;
  toLabel: string;
}

export default function VoiceCallControls({ conversationId, toLabel }: VoiceCallControlsProps) {
  const router = useRouter();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const startVoiceCall = async () => {
    if (!conversationId || starting) return;
    setStarting(true);
    setError(null);
    try {
      const res = await fetch('/api/chat/calls', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId }),
      });
      if (!res.ok) {
        setError(
          res.status === 409
            ? 'A call is already in progress'
            : res.status === 429
              ? 'Too many calls. Please wait a moment.'
              : res.status === 403
                ? 'Calls are closed for this conversation'
                : 'Could not start the call'
        );
        setStarting(false);
        return;
      }
      const data: { id?: unknown } = await res.json();
      if (typeof data.id !== 'string') throw new Error('Unexpected response');

      // The call screen loads the peer's name from the server; only ids travel in the URL.
      const qs = new URLSearchParams({ conversationId, callId: data.id });
      router.push(`/voice?${qs.toString()}`);
    } catch {
      setError('Could not start the call');
      setStarting(false);
    }
  };

  return (
    <div className="flex items-center gap-2">
      {error && <span className="max-w-[9rem] text-right text-xs text-red-600">{error}</span>}
      <Button
        variant="ghost"
        size="sm"
        onClick={startVoiceCall}
        disabled={!conversationId || starting}
        title={`Start voice call with ${toLabel}`}
      >
        {starting ? <Loader2 className="w-5 h-5 animate-spin" /> : <Phone className="w-5 h-5" />}
      </Button>
    </div>
  );
}
