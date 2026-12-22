'use client';

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { ArrowLeft, Send, User } from 'lucide-react';
import VoiceCallControls from '@/components/chat/VoiceCallControls';

interface Message {
  id: string;
  conversationId: string;
  senderId: string | null;
  senderKind: string;
  message: string;
  messageType: string;
  isRead: boolean;
  createdAt: string;
  senderName: string;
}

interface ConversationInfo {
  id: string;
  customerId: string;
  driverId: string | null;
  isSupport?: boolean;
  customerName: string;
  driverName: string;
  orderNumber?: string | null;
}

interface ChatRoomProps {
  conversationId: string;
  userId: string;
}

const POLL_INTERVAL_MS = 4000;
const MAX_MESSAGE_LENGTH = 2000;

const isMessage = (value: unknown): value is Message =>
  typeof value === 'object' && value !== null && typeof (value as Message).id === 'string';

const ChatRoom: React.FC<ChatRoomProps> = ({ conversationId, userId }) => {
  const router = useRouter();
  const [messages, setMessages] = useState<Message[]>([]);
  const [newMessage, setNewMessage] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [otherUserName, setOtherUserName] = useState('');
  const [otherUserRole, setOtherUserRole] = useState('');
  const [orderNumber, setOrderNumber] = useState('');
  const messagesEndRef = useRef<HTMLDivElement>(null);

  // Refs, so the poll timer is created once and not rebuilt for every message.
  const knownIdsRef = useRef<Set<string>>(new Set());
  const lastPolledIdRef = useRef<string | null>(null);
  const pollInFlightRef = useRef(false);
  const initialScrollDoneRef = useRef(false);

  const conversationQuery = encodeURIComponent(conversationId);

  const markMessagesAsRead = useCallback(async () => {
    try {
      await fetch('/api/chat/messages/mark-read', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          conversationId,
        }),
      });

      // Signal other tabs (the conversation list) that this conversation was read
      localStorage.setItem(`chat_read_${conversationId}`, Date.now().toString());
    } catch {
      // Not critical: the next batch of messages tries again.
    }
  }, [conversationId]);

  /** Append the messages that are not on screen yet; returns how many were new. */
  const appendMessages = useCallback((incoming: Message[]) => {
    const fresh = incoming.filter((msg) => !knownIdsRef.current.has(msg.id));
    if (fresh.length === 0) return fresh;
    fresh.forEach((msg) => knownIdsRef.current.add(msg.id));
    setMessages((prev) => [...prev, ...fresh]);
    return fresh;
  }, []);

  // Initial load: the messages and this one conversation's details, in parallel.
  useEffect(() => {
    let cancelled = false;

    knownIdsRef.current = new Set();
    lastPolledIdRef.current = null;
    initialScrollDoneRef.current = false;
    setMessages([]);
    setLoading(true);

    (async () => {
      try {
        const [messagesResponse, conversationResponse] = await Promise.all([
          fetch(`/api/chat/messages?conversationId=${conversationQuery}`, { cache: 'no-store' }),
          fetch(`/api/chat/conversations?id=${conversationQuery}`, { cache: 'no-store' }),
        ]);
        if (cancelled) return;

        if (conversationResponse.ok) {
          const data: { conversations?: ConversationInfo[] } = await conversationResponse.json();
          const conversation = data.conversations?.find((conv) => conv.id === conversationId);
          if (cancelled) return;

          if (conversation) {
            const isCustomer = conversation.customerId === userId;
            // The server says whether this is a support conversation (no driver side)
            const isSupportChat = conversation.isSupport === true;
            setOtherUserName(
              isCustomer
                ? (isSupportChat ? 'Support Team' : conversation.driverName)
                : conversation.customerName
            );
            setOtherUserRole(
              isCustomer
                ? (isSupportChat ? 'Support Chat' : 'Driver')
                : 'Customer'
            );
            setOrderNumber(conversation.orderNumber || '');
          }
        }

        if (!messagesResponse.ok) {
          throw new Error('Failed to fetch messages');
        }

        const messagesData: { messages?: unknown } = await messagesResponse.json();
        if (cancelled) return;
        const fetched = Array.isArray(messagesData.messages) ? messagesData.messages.filter(isMessage) : [];

        knownIdsRef.current = new Set(fetched.map((msg) => msg.id));
        lastPolledIdRef.current = fetched.length > 0 ? fetched[fetched.length - 1].id : null;
        setMessages(fetched);

        if (fetched.some((msg) => msg.senderId !== userId && !msg.isRead)) {
          markMessagesAsRead();
        }
      } catch (error) {
        console.error('Error fetching messages:', error instanceof Error ? error.message : 'unknown error');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [conversationId, conversationQuery, userId, markMessagesAsRead]);

  // Poll for new messages: only while the tab is visible and never while the
  // previous request is still running.
  useEffect(() => {
    if (loading) return;

    let cancelled = false;

    const pollForMessages = async () => {
      if (cancelled || pollInFlightRef.current) return;
      if (document.visibilityState !== 'visible') return;

      pollInFlightRef.current = true;
      try {
        const after = lastPolledIdRef.current;
        const url = after
          ? `/api/chat/messages?conversationId=${conversationQuery}&afterMessageId=${encodeURIComponent(after)}&limit=50`
          : `/api/chat/messages?conversationId=${conversationQuery}&limit=50`;

        const response = await fetch(url, { cache: 'no-store' });
        if (cancelled || !response.ok) return;

        const data: { messages?: unknown } = await response.json();
        if (cancelled) return;
        const received = Array.isArray(data.messages) ? data.messages.filter(isMessage) : [];
        if (received.length === 0) return;

        // The server answers oldest first: the last one is the next poll's anchor.
        lastPolledIdRef.current = received[received.length - 1].id;

        // Messages already on screen are dropped; nothing new means no re-render.
        const fresh = appendMessages(received);
        if (fresh.some((msg) => msg.senderId !== userId)) {
          markMessagesAsRead();
        }
      } catch {
        // Network hiccup: the next tick tries again.
      } finally {
        pollInFlightRef.current = false;
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') pollForMessages();
    };

    const interval = setInterval(pollForMessages, POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, [conversationQuery, loading, userId, appendMessages, markMessagesAsRead]);

  // Scroll to the newest message: instantly after the first load, smoothly afterwards.
  useEffect(() => {
    if (loading || messages.length === 0) return;
    messagesEndRef.current?.scrollIntoView({ behavior: initialScrollDoneRef.current ? 'smooth' : 'auto' });
    initialScrollDoneRef.current = true;
  }, [loading, messages.length]);

  const handleSendMessage = async () => {
    const text = newMessage.trim();
    if (!text || sending) return;

    setSending(true);
    setSendError(null);
    try {
      const response = await fetch('/api/chat/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          conversationId,
          message: text,
          messageType: 'text',
        }),
      });

      if (!response.ok) {
        setSendError(
          response.status === 429
            ? 'You are sending messages too quickly. Please wait a moment.'
            : response.status === 403
              ? 'This conversation is closed.'
              : 'Message could not be sent. Please try again.'
        );
        return;
      }

      const data: { message?: unknown } = await response.json();

      // The poll anchor is left alone, so a message the other side wrote just
      // before this one is still picked up by the next poll.
      if (isMessage(data.message)) appendMessages([data.message]);

      setNewMessage('');
    } catch {
      setSendError('Message could not be sent. Please try again.');
    } finally {
      setSending(false);
    }
  };

  const handleKeyPress = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSendMessage();
    }
  };

  const formatTime = (dateString: string) => {
    const date = new Date(dateString);
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  if (loading) {
    return (
      <div className="flex flex-col h-screen">
        {/* Header */}
        <div className="bg-white border-b border-gray-200 px-4 py-4 flex items-center">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => router.back()}
            className="mr-3"
          >
            <ArrowLeft className="w-5 h-5" />
          </Button>
          <div className="animate-pulse">
            <div className="h-4 bg-gray-300 rounded w-24"></div>
          </div>
        </div>

        {/* Loading messages */}
        <div className="flex-1 p-4">
          <div className="space-y-4">
            {[...Array(5)].map((_, i) => (
              <div key={i} className="animate-pulse">
                <div className={`flex ${i % 2 === 0 ? 'justify-end' : 'justify-start'}`}>
                  <div className="max-w-xs">
                    <div className="h-10 bg-gray-300 rounded-lg"></div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-screen">
      {/* Header */}
      <div className="bg-white border-b border-gray-200 px-4 py-4 flex items-center">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => router.back()}
          className="mr-3"
        >
          <ArrowLeft className="w-5 h-5" />
        </Button>
        <div className="flex items-center space-x-3">
          <div className="w-8 h-8 bg-blue-100 rounded-full flex items-center justify-center">
            <User className="w-4 h-4 text-blue-600" />
          </div>
          <div>
            <h1 className="text-lg font-semibold text-gray-900">
              {otherUserName || 'Chat'}
            </h1>
            <div className="flex items-center gap-2">
              {otherUserRole && (
                <p className="text-sm text-gray-500">{otherUserRole}</p>
              )}
              {orderNumber && (
                <>
                  {otherUserRole && <span className="text-gray-300">•</span>}
                  <p className="text-sm font-semibold text-blue-600">Order #{orderNumber}</p>
                </>
              )}
            </div>
          </div>
        </div>
        <div className="ml-auto">
          <VoiceCallControls
            conversationId={conversationId}
            toLabel={otherUserName || 'Support'}
          />
        </div>
      </div>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.length === 0 ? (
          <div className="text-center text-gray-500 mt-8">
            <p>No messages yet. Start the conversation!</p>
          </div>
        ) : (
          messages.map((message) => (
            <div
              key={message.id}
              className={`flex ${
                message.senderId === userId ? 'justify-end' : 'justify-start'
              }`}
            >
              <div
                className={`max-w-xs lg:max-w-md px-4 py-2 rounded-lg ${
                  message.senderId === userId
                    ? 'bg-blue-600 text-white'
                    : message.senderKind === 'support_bot'
                    ? 'bg-green-600 text-white'
                    : 'bg-gray-200 text-gray-900'
                }`}
              >
                <p className="text-sm">{message.message}</p>
                <p
                  className={`text-xs mt-1 ${
                    message.senderId === userId
                      ? 'text-blue-100'
                      : message.senderKind === 'support_bot'
                      ? 'text-green-100'
                      : 'text-gray-500'
                  }`}
                >
                  {formatTime(message.createdAt)}
                </p>
              </div>
            </div>
          ))
        )}
        <div ref={messagesEndRef} />
      </div>

      {/* Message Input */}
      <div className="bg-white border-t border-gray-200 p-4">
        {sendError && (
          <p className="mb-2 text-xs text-red-600" role="alert">{sendError}</p>
        )}
        <div className="flex items-center space-x-2">
          <Input
            value={newMessage}
            onChange={(e) => setNewMessage(e.target.value)}
            onKeyPress={handleKeyPress}
            placeholder="Type a message..."
            maxLength={MAX_MESSAGE_LENGTH}
            className="flex-1"
            disabled={sending}
          />
          <Button
            onClick={handleSendMessage}
            disabled={!newMessage.trim() || sending}
            size="sm"
          >
            <Send className="w-4 h-4" />
          </Button>
        </div>
      </div>
    </div>
  );
};

export default ChatRoom;