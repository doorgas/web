import { NextRequest, NextResponse } from 'next/server';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import { db } from '@/lib/db';
import { chatConversations, twilioCallSessions } from '@/lib/schema';
import { forbidden, requireUser } from '@/lib/api-auth';
import { asId, badRequest, notFound, readJsonObject } from '@/lib/api-utils';
import { rateLimit, tooManyRequests } from '@/lib/rate-limit';

const DAILY_TIMEOUT_MS = 8000;
const ROOM_LIFETIME_SECONDS = 2 * 60 * 60;
const TOKEN_LIFETIME_SECONDS = 60 * 60;
/** The caller asks for the room right after starting the call (ring timeout plus slack). */
const RINGING_WINDOW_MS = 2 * 60_000;
/** An answered call cannot outlive the room. */
const ANSWERED_WINDOW_MS = ROOM_LIFETIME_SECONDS * 1000;

type DailyRoom = { name?: string; url?: string; error?: string; info?: string };
type DailyToken = { token?: string };

function sanitizeRoomNamePart(value: string) {
  return value.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 110);
}

async function dailyFetch<T>(
  apiKey: string,
  path: string,
  body: unknown
): Promise<{ ok: boolean; status: number; json?: T }> {
  const res = await fetch(`https://api.daily.co/v1${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    cache: 'no-store',
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(DAILY_TIMEOUT_MS),
  });
  const text = await res.text().catch(() => '');
  try {
    return { ok: res.ok, status: res.status, json: text ? (JSON.parse(text) as T) : undefined };
  } catch {
    return { ok: res.ok, status: res.status };
  }
}

const unavailable = () => NextResponse.json({ error: 'Voice calls are not available' }, { status: 503 });

/** Upstream details stay in the server log (status only, never the response body). */
function callFailed(step: string, status?: number) {
  console.error(`[create-room] ${step} failed`, status ?? '');
  return NextResponse.json({ error: 'Could not start the call. Please try again.' }, { status: 502 });
}

// POST /api/create-room { conversationId } - Room URL and a personal token
// for the live call of a conversation the user is part of.
export async function POST(request: NextRequest) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;
  const userId = auth.user.id;

  try {
    const limited = rateLimit(`create-room:${userId}`, 10, 60_000);
    if (!limited.ok) return tooManyRequests(limited.retryAfterSeconds);

    const body = await readJsonObject(request);
    const conversationId = asId(body.conversationId);
    if (!conversationId) return badRequest('Conversation ID is required');

    const [conversationRows, liveCalls] = await Promise.all([
      db
        .select({ id: chatConversations.id })
        .from(chatConversations)
        .where(
          and(
            eq(chatConversations.id, conversationId),
            or(eq(chatConversations.customerId, userId), eq(chatConversations.driverId, userId))
          )
        )
        .limit(1),
      db
        .select({
          callerId: twilioCallSessions.callerId,
          receiverId: twilioCallSessions.receiverId,
          status: twilioCallSessions.status,
          startedAt: twilioCallSessions.startedAt,
          createdAt: twilioCallSessions.createdAt,
        })
        .from(twilioCallSessions)
        .where(
          and(
            eq(twilioCallSessions.conversationId, conversationId),
            inArray(twilioCallSessions.status, ['ringing', 'initiated', 'answered'])
          )
        )
        .orderBy(desc(twilioCallSessions.createdAt))
        .limit(10),
    ]);

    if (conversationRows.length === 0) return notFound('Conversation not found');

    // A token is only issued for a call this user placed, or one they accepted.
    const now = Date.now();
    const hasLiveCall = liveCalls.some((call) => {
      if (call.status === 'answered') {
        const since = call.startedAt ?? call.createdAt;
        return (
          (call.callerId === userId || call.receiverId === userId) &&
          !!since &&
          now - since.getTime() < ANSWERED_WINDOW_MS
        );
      }
      return call.callerId === userId && !!call.createdAt && now - call.createdAt.getTime() < RINGING_WINDOW_MS;
    });
    if (!hasLiveCall) return forbidden('There is no active call for this conversation');

    const apiKey = process.env.DAILY_API_KEY;
    if (!apiKey) {
      console.error('[create-room] voice calls are not configured');
      return unavailable();
    }

    const roomName = `dg_conv_${sanitizeRoomNamePart(conversationId)}`.slice(0, 128);
    const nowSec = Math.floor(now / 1000);
    const roomSettings = {
      privacy: 'private',
      properties: {
        exp: nowSec + ROOM_LIFETIME_SECONDS,
        eject_at_room_exp: true,
        max_participants: 2,
      },
    };

    let roomRes = await dailyFetch<DailyRoom>(apiKey, '/rooms', { name: roomName, ...roomSettings });

    const roomAlreadyExists =
      !roomRes.ok &&
      (roomRes.status === 409 ||
        (roomRes.json?.error === 'invalid-request-error' &&
          typeof roomRes.json?.info === 'string' &&
          roomRes.json.info.includes('already exists')));

    if (roomAlreadyExists) {
      // The room of an earlier call in this conversation: refresh its expiry and limits.
      roomRes = await dailyFetch<DailyRoom>(apiKey, `/rooms/${encodeURIComponent(roomName)}`, roomSettings);
    }

    const room = roomRes.json;
    if (!roomRes.ok || !room?.name || !room.url) {
      if (roomRes.status === 401 || roomRes.status === 403) {
        console.error('[create-room] the voice provider rejected the API key');
        return unavailable();
      }
      return callFailed('room request', roomRes.status);
    }

    const tokenRes = await dailyFetch<DailyToken>(apiKey, '/meeting-tokens', {
      properties: {
        room_name: room.name,
        exp: nowSec + TOKEN_LIFETIME_SECONDS,
        user_id: userId.slice(0, 36),
        user_name: (auth.user.name || 'User').slice(0, 80),
        is_owner: false,
        start_video_off: true,
        start_audio_off: false,
        enable_screenshare: false,
      },
    });

    if (!tokenRes.ok || !tokenRes.json?.token) {
      return callFailed('token request', tokenRes.status);
    }

    return NextResponse.json({
      url: room.url,
      token: tokenRes.json.token,
      roomName: room.name,
    });
  } catch (error) {
    // Includes the request timeout; nothing from the provider is passed on.
    console.error('[create-room]', error);
    return NextResponse.json({ error: 'Could not start the call. Please try again.' }, { status: 502 });
  }
}
