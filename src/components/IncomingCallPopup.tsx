'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSession } from 'next-auth/react';
import type { DailyCall } from '@daily-co/daily-js';
import { Phone, PhoneOff, Mic, MicOff } from 'lucide-react';
import { Button } from '@/components/ui/button';

const POLL_INTERVAL_MS = 5000;
/** A call nobody answered stops ringing after a minute (the server ignores it from then on). */
const RING_TIMEOUT_MS = 60_000;
const MAX_CALL_SECONDS = 4 * 60 * 60;

function createRingtone() {
  const ctx = new AudioContext();
  const gainNode = ctx.createGain();
  gainNode.gain.value = 0.3;
  gainNode.connect(ctx.destination);

  let stopped = false;
  let timeout: ReturnType<typeof setTimeout>;

  function ring() {
    if (stopped) return;
    const osc1 = ctx.createOscillator();
    const osc2 = ctx.createOscillator();
    osc1.type = 'sine';
    osc2.type = 'sine';
    osc1.frequency.value = 440;
    osc2.frequency.value = 480;
    osc1.connect(gainNode);
    osc2.connect(gainNode);
    osc1.start();
    osc2.start();
    osc1.stop(ctx.currentTime + 0.8);
    osc2.stop(ctx.currentTime + 0.8);
    timeout = setTimeout(() => {
      if (!stopped) ring();
    }, 2000);
  }

  ring();
  return {
    stop() {
      stopped = true;
      clearTimeout(timeout);
      ctx.close().catch(() => {});
    },
  };
}

type IncomingCall = {
  id: string;
  conversationId: string;
  callerId: string;
  callerName: string | null;
  isSupport?: boolean;
  status: string;
  createdAt: string;
};

type CreateRoomResponse = {
  url: string;
  token: string;
  roomName?: string;
};

type CallState = 'ringing' | 'joining' | 'joined' | 'idle';

type TrackEvent = {
  participant?: { local?: boolean; session_id?: string } | null;
  track?: MediaStreamTrack | null;
};

async function patchCallStatus(callId: string, status: 'answered' | 'ended' | 'missed', duration?: number) {
  const seconds = duration == null ? undefined : Math.min(Math.max(Math.round(duration), 0), MAX_CALL_SECONDS);
  try {
    const res = await fetch(`/api/chat/calls/${encodeURIComponent(callId)}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ status, ...(seconds != null && { duration: seconds }) }),
      keepalive: true,
    });
    return res.ok;
  } catch {
    return false;
  }
}

function removeRemoteAudio() {
  document.querySelectorAll('audio[id^="daily-audio-"]').forEach((el) => el.remove());
}

function formatDuration(seconds: number) {
  const m = Math.floor(seconds / 60);
  const s = seconds % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export default function IncomingCallPopup() {
  const { data: session } = useSession();
  const userId = session?.user?.id;

  // Polling state
  const [incomingCall, setIncomingCall] = useState<IncomingCall | null>(null);
  const dismissedCallsRef = useRef<Set<string>>(new Set());

  // In-call state
  const [callState, setCallStateValue] = useState<CallState>('idle');
  const callStateRef = useRef<CallState>('idle');
  const [muted, setMuted] = useState(false);
  const [duration, setDuration] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const callObjectRef = useRef<DailyCall | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const joinStartRef = useRef(0);
  const acceptingRef = useRef(false);
  const unmountedRef = useRef(false);

  /** The ref mirrors the state so the poll timer never has to be rebuilt. */
  const setCallState = useCallback((next: CallState) => {
    callStateRef.current = next;
    setCallStateValue(next);
  }, []);

  // Poll for incoming calls: only while signed in and the tab is visible, one
  // request at a time, and not while a call is being joined or running.
  useEffect(() => {
    if (!userId) return;

    let stopped = false;
    let inFlight = false;
    let interval: ReturnType<typeof setInterval> | null = null;

    const stop = () => {
      stopped = true;
      if (interval) { clearInterval(interval); interval = null; }
    };

    const poll = async () => {
      if (stopped || inFlight) return;
      if (document.visibilityState !== 'visible') return;
      const state = callStateRef.current;
      if (state === 'joining' || state === 'joined' || acceptingRef.current) return;

      inFlight = true;
      try {
        const res = await fetch('/api/chat/calls/incoming', { cache: 'no-store' });
        if (stopped) return;
        if (res.status === 401) {
          // Signed out (or the session ended): nothing to poll for any more.
          stop();
          return;
        }
        if (!res.ok) return;
        const data: { call?: IncomingCall | null } = await res.json();
        if (stopped || acceptingRef.current) return;

        const call = data.call;
        const current = callStateRef.current;
        if (call && typeof call.id === 'string' && !dismissedCallsRef.current.has(call.id)) {
          if (current === 'idle') {
            setIncomingCall(call);
            setCallState('ringing');
          }
        } else if (current === 'ringing') {
          setIncomingCall(null);
          setCallState('idle');
        }
      } catch {
        // Network hiccup: try again on the next tick.
      } finally {
        inFlight = false;
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') poll();
    };

    poll();
    interval = setInterval(poll, POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      stop();
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [userId, setCallState]);

  const stopTimer = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const destroyCallObject = useCallback(async () => {
    stopTimer();
    const co = callObjectRef.current;
    callObjectRef.current = null;
    if (co) {
      try { await co.leave().catch(() => {}); } finally {
        try { co.destroy(); } catch {}
      }
    }
    removeRemoteAudio();
  }, [stopTimer]);

  const resetCall = useCallback(() => {
    setCallState('idle');
    setIncomingCall(null);
    setMuted(false);
    setDuration(0);
  }, [setCallState]);

  const accept = useCallback(async () => {
    if (!incomingCall || acceptingRef.current) return;
    acceptingRef.current = true;
    const call = incomingCall;
    setCallState('joining');
    setError(null);

    let answered = false;
    try {
      // The server only hands out a room token for a call that was accepted.
      answered = await patchCallStatus(call.id, 'answered');
      if (!answered) throw new Error('unavailable');

      const res = await fetch('/api/create-room', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ conversationId: call.conversationId }),
      });
      if (!res.ok) throw new Error('room');
      const { url, token } = (await res.json()) as CreateRoomResponse;

      // The call SDK is large and this component is on every page: load it on demand.
      const { default: DailyIframe } = await import('@daily-co/daily-js');
      if (unmountedRef.current) {
        patchCallStatus(call.id, 'ended', 0);
        return;
      }

      const callObject = DailyIframe.createCallObject();
      callObjectRef.current = callObject;

      callObject.on('track-started', (ev: TrackEvent) => {
        if (!ev?.participant || ev.participant.local) return;
        if (!ev.track || ev.track.kind !== 'audio') return;
        const id = `daily-audio-${ev.participant.session_id}`;
        let el = document.getElementById(id) as HTMLAudioElement | null;
        if (!el) { el = document.createElement('audio'); el.id = id; el.autoplay = true; document.body.appendChild(el); }
        el.srcObject = new MediaStream([ev.track]);
        el.play().catch(() => {});
      });
      callObject.on('track-stopped', (ev: TrackEvent) => {
        if (!ev?.participant) return;
        document.getElementById(`daily-audio-${ev.participant.session_id}`)?.remove();
      });

      callObject.on('joined-meeting', () => {
        setCallState('joined');
        setDuration(0);
        joinStartRef.current = Date.now();
        if (timerRef.current) clearInterval(timerRef.current);
        timerRef.current = setInterval(() => setDuration((d) => d + 1), 1000);
      });
      callObject.on('left-meeting', () => {
        setCallState('idle');
        stopTimer();
        removeRemoteAudio();
      });
      callObject.on('participant-left', () => {
        const remaining = Object.keys(callObject.participants());
        if (remaining.length <= 1) {
          const elapsed = joinStartRef.current ? Math.round((Date.now() - joinStartRef.current) / 1000) : 0;
          patchCallStatus(call.id, 'ended', elapsed);
          dismissedCallsRef.current.add(call.id);
          destroyCallObject().then(resetCall);
        }
      });
      callObject.on('error', (e) => {
        const msg = e?.errorMsg || '';
        const lower = msg.toLowerCase();
        if (['transport', 'disconnected', 'ice', 'network'].some((p) => lower.includes(p))) return;
        setError(msg || 'Call error');
      });

      await callObject.join({ url, token, startVideoOff: true, startAudioOff: false });
      callObject.setLocalVideo(false);
    } catch {
      dismissedCallsRef.current.add(call.id);
      if (answered) patchCallStatus(call.id, 'ended', 0);
      await destroyCallObject();
      if (!unmountedRef.current) {
        setError('Failed to join call');
        resetCall();
      }
    } finally {
      acceptingRef.current = false;
    }
  }, [incomingCall, destroyCallObject, resetCall, setCallState, stopTimer]);

  const decline = useCallback(() => {
    if (incomingCall) {
      dismissedCallsRef.current.add(incomingCall.id);
      patchCallStatus(incomingCall.id, 'missed');
    }
    setIncomingCall(null);
    setCallState('idle');
  }, [incomingCall, setCallState]);

  const hangUp = useCallback(async () => {
    if (incomingCall) {
      const elapsed = joinStartRef.current ? Math.round((Date.now() - joinStartRef.current) / 1000) : 0;
      patchCallStatus(incomingCall.id, 'ended', elapsed);
      dismissedCallsRef.current.add(incomingCall.id);
    }
    await destroyCallObject();
    resetCall();
  }, [incomingCall, destroyCallObject, resetCall]);

  const toggleMute = useCallback(() => {
    const co = callObjectRef.current;
    if (!co) return;
    const next = !muted;
    co.setLocalAudio(!next);
    setMuted(next);
  }, [muted]);

  // Ringtone: play while ringing, stop on accept/decline/unmount
  const ringtoneRef = useRef<{ stop: () => void } | null>(null);
  const ringingCallId = callState === 'ringing' ? incomingCall?.id : undefined;
  useEffect(() => {
    if (!ringingCallId) return;

    try {
      ringtoneRef.current = createRingtone();
    } catch {}

    // Also ends the ring when polling is paused (hidden tab) or offline.
    const timeout = setTimeout(() => {
      if (callStateRef.current !== 'ringing') return;
      dismissedCallsRef.current.add(ringingCallId);
      setIncomingCall(null);
      setCallState('idle');
    }, RING_TIMEOUT_MS);

    return () => {
      clearTimeout(timeout);
      ringtoneRef.current?.stop();
      ringtoneRef.current = null;
    };
  }, [ringingCallId, setCallState]);

  // Cleanup on unmount
  useEffect(() => {
    unmountedRef.current = false;
    return () => {
      unmountedRef.current = true;
      destroyCallObject();
    };
  }, [destroyCallObject]);

  // Nothing to show
  if (callState === 'idle' && !incomingCall) return null;

  // "Support" is shown only when the server says this is a support conversation.
  const callerLabel = incomingCall?.isSupport ? 'Support' : incomingCall?.callerName || 'Unknown caller';

  // --- Ringing popup ---
  if (callState === 'ringing' && incomingCall) {
    return (
      <div className="fixed inset-x-0 top-0 z-[9999] flex justify-center p-4 pointer-events-none">
        <div className="pointer-events-auto w-full max-w-sm animate-in slide-in-from-top-4 duration-300 rounded-2xl border bg-white p-5 shadow-2xl">
          <div className="flex items-center gap-4">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-green-100 text-green-600 animate-pulse">
              <Phone className="h-6 w-6" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="font-semibold text-gray-900 truncate">Incoming voice call</div>
              <div className="text-sm text-gray-500 truncate">{callerLabel}</div>
            </div>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                className="h-10 w-10 rounded-full bg-green-600 p-0 hover:bg-green-700"
                onClick={accept}
                title="Accept"
              >
                <Phone className="h-5 w-5 text-white" />
              </Button>
              <Button
                size="sm"
                variant="destructive"
                className="h-10 w-10 rounded-full p-0"
                onClick={decline}
                title="Decline"
              >
                <PhoneOff className="h-5 w-5" />
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // --- In-call bar (joining / joined) ---
  if (callState === 'joining' || callState === 'joined') {
    return (
      <div className="fixed inset-x-0 top-0 z-[9999] flex justify-center p-4 pointer-events-none">
        <div className="pointer-events-auto w-full max-w-sm rounded-2xl border bg-white p-4 shadow-2xl">
          <div className="flex items-center gap-3">
            <div className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white ${
              callState === 'joined' ? 'bg-green-500' : 'bg-yellow-500 animate-pulse'
            }`}>
              <Phone className="h-5 w-5" />
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-semibold text-gray-900 truncate">{callerLabel}</div>
              <div className="text-xs text-gray-500">
                {callState === 'joining' ? 'Connecting…' : formatDuration(duration)}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {callState === 'joined' && (
                <button
                  onClick={toggleMute}
                  className={`flex h-9 w-9 items-center justify-center rounded-full transition ${
                    muted ? 'bg-red-100 text-red-600' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                  title={muted ? 'Unmute' : 'Mute'}
                >
                  {muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
                </button>
              )}
              <button
                onClick={hangUp}
                className="flex h-9 w-9 items-center justify-center rounded-full bg-red-600 text-white hover:bg-red-700 transition"
                title="End call"
              >
                <PhoneOff className="h-4 w-4" />
              </button>
            </div>
          </div>
          {error && (
            <div className="mt-2 text-xs text-red-600">{error}</div>
          )}
        </div>
      </div>
    );
  }

  return null;
}
