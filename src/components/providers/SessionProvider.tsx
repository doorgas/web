'use client'

import { SessionProvider as NextAuthSessionProvider } from 'next-auth/react'

export function SessionProvider({ children }: { children: React.ReactNode }) {
  // Re-reading the session every time the tab regains focus re-rendered the
  // whole app (and re-ran every data fetch keyed on the session). The server
  // re-validates the account on every API request anyway, so check on a slow
  // timer instead.
  return (
    <NextAuthSessionProvider refetchOnWindowFocus={false} refetchInterval={10 * 60}>
      {children}
    </NextAuthSessionProvider>
  )
}
