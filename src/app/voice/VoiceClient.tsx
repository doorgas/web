'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams, useRouter } from 'next/navigation';
import type { DailyCall } from '@daily-co/daily-js';
import { Button } from '@/components/ui/button';
import { Phone, PhoneOff, Mic, MicOff } from 'lucide-react';

type CreateRoomResponse = { url: string; token: string; roomName?: string };

type CallDetails = {
  id: string;
  conversationId: string;
  status: string | null;
  role: 'caller' | 'receiver';
  isSupport: boolean;
  peerName: string | null;
};

type TrackEvent = {
  participant?: { local?: boolean; session_id?: string } | null;
  track?: MediaStreamTrack | null;
};

/** Record ids as the API accepts them; anything else in the URL is ignored. */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
/** The other side is rung for one minute (support calls are picked up from a queue and are not cut off). */
const RING_TIMEOUT_MS = 60_000;
const MAX_CALL_SECONDS = 4 * 60 * 60;

function readId(value: string | null) {
  return value && ID_PATTERN.test(value) ? value : '';
}

/** The `error` text of an API response, never the raw body. */
async function readError(res: Response, fallback: string) {
  try {
    const data: unknown = await res.json();
    const message = (data as { error?: unknown } | null)?.error;
    return typeof message === 'string' && message ? message : fallback;
  } catch {
    return fallback;
  }
}

function patchCallStatus(callId: string, status: 'ended' | 'missed', duration?: number) {
  const seconds = duration == null ? undefined : Math.min(Math.max(Math.round(duration), 0), MAX_CALL_SECONDS);
  // keepalive: the request also goes out while the page is being left.
  return fetch(`/api/chat/calls/${encodeURIComponent(callId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, ...(seconds != null && { duration: seconds }) }),
    keepalive: true,
  }).catch(() => undefined);
}

function formatDuration(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function isTransientError(msg: string): boolean {
  const l = msg.toLowerCase();
  return ['transport', 'disconnected', 'ice', 'network', 'not-found'].some((p) => l.includes(p));
}

function attachRemoteAudio(ev: TrackEvent) {
  if (!ev?.participant || ev.participant.local) return;
  if (!ev.track || ev.track.kind !== 'audio') return;
  const id = `daily-audio-${ev.participant.session_id}`;
  let el = document.getElementById(id) as HTMLAudioElement | null;
  if (!el) {
    el = document.createElement('audio');
    el.id = id;
    el.autoplay = true;
    document.body.appendChild(el);
  }
  el.srcObject = new MediaStream([ev.track]);
  el.play().catch(() => {});
}

function detachRemoteAudio(ev: TrackEvent) {
  if (!ev?.participant) return;
  const el = document.getElementById(`daily-audio-${ev.participant.session_id}`);
  if (el) el.remove();
}

function cleanupAllAudioEls() {
  document.querySelectorAll('audio[id^="daily-audio-"]').forEach((el) => el.remove());
}

export default function VoiceClient() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const conversationId = readId(searchParams.get('conversationId'));
  const callId = readId(searchParams.get('callId'));

  const callObjectRef = useRef<DailyCall | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const ringTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const joinStartRef = useRef<number>(0);
  const answeredAtRef = useRef<number>(0);
  const startedRef = useRef(false);
  const busyRef = useRef(false);
  const unmountedRef = useRef(false);
  /** True while this page holds a call the server still considers ringing / answered. */
  const liveRef = useRef(false);

  const [status, setStatus] = useState<'checking' | 'idle' | 'joining' | 'joined' | 'leaving'>('checking');
  const [error, setError] = useState<string | null>(null);
  const [label, setLabel] = useState('Voice call');
  const [canRejoin, setCanRejoin] = useState(false);
  const [muted, setMuted] = useState(false);
  const [duration, setDuration] = useState(0);
  const [participantCount, setParticipantCount] = useState(0);
  const [networkState, setNetworkState] = useState<'connected' | 'interrupted'>('connected');

  const stopTimers = useCallback(() => {
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
    if (ringTimeoutRef.current) { clearTimeout(ringTimeoutRef.current); ringTimeoutRef.current = null; }
  }, []);

  const destroyCallObject = useCallback(async () => {
    stopTimers();
    const co = callObjectRef.current;
    callObjectRef.current = null;
    if (co) {
      try { await co.leave().catch(() => {}); } finally {
        try { co.destroy(); } catch {}
      }
    }
    cleanupAllAudioEls();
  }, [stopTimers]);

  /** Seconds both sides were connected (0 while the call was only ringing). */
  const talkSeconds = useCallback(
    () => (answeredAtRef.current ? Math.round((Date.now() - answeredAtRef.current) / 1000) : 0),
    []
  );

  /** Tell the server the call is over (once). */
  const finishCall = useCallback(
    (outcome: 'ended' | 'missed') => {
      if (!callId || !liveRef.current) return;
      liveRef.current = false;
      patchCallStatus(callId, outcome, outcome === 'ended' ? talkSeconds() : undefined);
    },
    [callId, talkSeconds]
  );

  const join = useCallback(async (isSupport: boolean) => {
    if (!conversationId || !callId || busyRef.current || callObjectRef.current) return;
    busyRef.current = true;
    liveRef.current = true;

    setError(null);
    setCanRejoin(false);
    setStatus('joining');

    try {
      const res = await fetch('/api/create-room', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId }),
      });
      if (!res.ok) throw new Error(await readError(res, 'Failed to join call'));
      const { url, token } = (await res.json()) as CreateRoomResponse;

      // The call SDK is only downloaded when a call is actually joined.
      const { default: DailyIframe } = await import('@daily-co/daily-js');
      if (unmountedRef.current) return;

      const callObject = DailyIframe.createCallObject();
      callObjectRef.current = callObject;

      const updateParticipants = () => {
        const count = Object.keys(callObject.participants()).length;
        setParticipantCount(count);
        return count;
      };

      callObject.on('track-started', attachRemoteAudio);
      callObject.on('track-stopped', detachRemoteAudio);

      callObject.on('joined-meeting', () => {
        setStatus('joined');
        setDuration(0);
        joinStartRef.current = Date.now();
        if (timerRef.current) clearInterval(timerRef.current);
        timerRef.current = setInterval(() => setDuration((d) => d + 1), 1000);

        if (updateParticipants() > 1) {
          answeredAtRef.current = Date.now();
        } else if (!isSupport) {
          // Nobody picked up: stop ringing instead of waiting forever.
          ringTimeoutRef.current = setTimeout(() => {
            if (callObjectRef.current !== callObject || answeredAtRef.current) return;
            finishCall('missed');
            destroyCallObject().then(() => {
              setError('No answer');
              setStatus('idle');
            });
          }, RING_TIMEOUT_MS);
        }
      });

      callObject.on('left-meeting', () => {
        setStatus('idle');
        stopTimers();
        setParticipantCount(0);
        cleanupAllAudioEls();
      });

      callObject.on('participant-joined', () => {
        updateParticipants();
        setNetworkState('connected');
        if (!answeredAtRef.current) answeredAtRef.current = Date.now();
        if (ringTimeoutRef.current) { clearTimeout(ringTimeoutRef.current); ringTimeoutRef.current = null; }
      });

      callObject.on('participant-left', () => {
        if (updateParticipants() <= 1) {
          finishCall('ended');
          destroyCallObject().then(() => setStatus('idle'));
        }
      });

      callObject.on('network-connection', (ev) => {
        if (ev?.event === 'connected') setNetworkState('connected');
        else if (ev?.event === 'interrupted') setNetworkState('interrupted');
      });

      callObject.on('error', (e) => {
        const msg = e?.errorMsg || '';
        if (isTransientError(msg)) return;
        setError(msg || 'Call error');
      });

      await callObject.join({ url, token, startVideoOff: true, startAudioOff: false });
      callObject.setLocalVideo(false);
    } catch (e) {
      if (!unmountedRef.current) {
        setError(e instanceof Error && e.message ? e.message : 'Failed to join call');
        setStatus('idle');
      }
      await destroyCallObject();
    } finally {
      busyRef.current = false;
    }
  }, [conversationId, callId, destroyCallObject, finishCall, stopTimers]);

  const leave = useCallback(async () => {
    finishCall('ended');
    if (!callObjectRef.current) return;
    setStatus('leaving');
    setError(null);
    await destroyCallObject();
    setStatus('idle');
  }, [destroyCallObject, finishCall]);

  const toggleMute = useCallback(() => {
    const co = callObjectRef.current;
    if (!co) return;
    const next = !muted;
    co.setLocalAudio(!next);
    setMuted(next);
  }, [muted]);

  const [supportCall, setSupportCall] = useState(false);

  // The ids in the URL are not proof of anything: ask the server whose call
  // this is. The microphone is only opened automatically for a call this user
  // has just placed and that is still ringing.
  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;

    if (!conversationId || !callId) {
      setError('This call link is not valid.');
      setStatus('idle');
      return;
    }

    (async () => {
      try {
        const res = await fetch(`/api/chat/calls/${encodeURIComponent(callId)}`);
        if (!res.ok) throw new Error('unavailable');
        const call = (await res.json()) as CallDetails;
        if (unmountedRef.current) return;

        if (call.conversationId !== conversationId) throw new Error('unavailable');

        setLabel(call.isSupport ? 'Support Team' : call.peerName || 'Voice call');
        setSupportCall(call.isSupport === true);

        const ringing = call.status === 'ringing' || call.status === 'initiated';
        if (call.role === 'caller' && ringing) {
          await join(call.isSupport === true);
        } else if (call.status === 'answered') {
          // A call that is already running is only re-joined after an explicit tap.
          setCanRejoin(true);
          setStatus('idle');
        } else {
          setStatus('idle');
        }
      } catch {
        if (unmountedRef.current) return;
        setError('This call is no longer available.');
        setStatus('idle');
      }
    })();
  }, [conversationId, callId, join]);

  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      // Leaving the page hangs up (also while the call is still being set up).
      finishCall('ended');
      destroyCallObject();
    };
  }, [destroyCallObject, finishCall]);

  const isActive = status === 'joined';
  const waitingForUser = isActive && participantCount <= 1;

  function statusText() {
    if (status === 'checking') return 'Connecting…';
    if (status === 'idle') return canRejoin ? 'Call in progress' : 'Call ended';
    if (status === 'joining') return 'Connecting…';
    if (status === 'leaving') return 'Ending call…';
    if (waitingForUser) return 'Ringing… waiting for answer';
    if (networkState === 'interrupted') return 'Reconnecting…';
    return formatDuration(duration);
  }

  return (
    <div className="min-h-screen bg-background p-4">
      <div className="mx-auto flex w-full max-w-md flex-col items-center gap-6 pt-12">
        <button onClick={() => { leave(); router.back(); }} className="self-start text-sm text-muted-foreground hover:text-foreground">
          &larr; Back
        </button>

        <div className="flex w-full flex-col items-center gap-6 rounded-2xl border bg-card p-8 shadow-sm">
          <div className={`flex h-20 w-20 items-center justify-center rounded-full text-white text-2xl font-bold ${
            isActive && !waitingForUser ? 'bg-green-500 animate-pulse' : status === 'joining' || status === 'checking' || waitingForUser ? 'bg-yellow-500 animate-pulse' : 'bg-gray-400'
          }`}>
            <Phone className="h-8 w-8" />
          </div>

          <div className="text-center">
            <div className="text-lg font-semibold">{label}</div>
            <div className="mt-1 text-sm text-muted-foreground">{statusText()}</div>
            {isActive && participantCount > 1 && (
              <div className="mt-1 text-xs text-muted-foreground">{participantCount} in call</div>
            )}
          </div>

          {error && (
            <div className="w-full rounded-md border border-destructive/40 bg-destructive/10 p-3 text-center text-sm text-destructive">{error}</div>
          )}

          <div className="flex items-center gap-4">
            {isActive && !waitingForUser && (
              <Button variant={muted ? 'destructive' : 'outline'} size="lg" className="h-14 w-14 rounded-full p-0" onClick={toggleMute} title={muted ? 'Unmute' : 'Mute'}>
                {muted ? <MicOff className="h-6 w-6" /> : <Mic className="h-6 w-6" />}
              </Button>
            )}
            {(isActive || status === 'joining' || status === 'leaving') && (
              <Button variant="destructive" size="lg" className="h-14 w-14 rounded-full p-0" onClick={leave} disabled={status === 'leaving'} title="End call">
                <PhoneOff className="h-6 w-6" />
              </Button>
            )}
            {status === 'idle' && canRejoin && (
              <Button onClick={() => join(supportCall)}>Rejoin call</Button>
            )}
            {status === 'idle' && (
              <Button variant="outline" onClick={() => router.back()}>Go back</Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
