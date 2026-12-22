'use client';

import type { ReactNode } from 'react';

/**
 * Chat messages and calls go through the /api/chat endpoints; there is no
 * client-side realtime connection to set up. The provider is kept as a
 * pass-through so the root layout does not have to change.
 */
export function ChatProvider({ children }: { children: ReactNode }) {
  return <>{children}</>;
}
