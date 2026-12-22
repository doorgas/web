import type { Metadata } from "next";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster"
import { CartProvider } from "@/contexts/CartContext"
import { SessionProvider } from "@/components/providers/SessionProvider"
import { ChatProvider } from "@/contexts/ChatContext"
import { ThemeProvider } from "@/components/providers/ThemeProvider"
import AuthenticatedLicenseGuard from "@/components/AuthenticatedLicenseGuard"
import IncomingCallPopup from "@/components/IncomingCallPopup"

export const metadata: Metadata = {
  title: "Store name",
  description: "Store description",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>
        <SessionProvider>
          <ThemeProvider>
            <CartProvider>
              <ChatProvider>
                <AuthenticatedLicenseGuard>
                  <Toaster />
                  <IncomingCallPopup />
                  {children}
                </AuthenticatedLicenseGuard>
              </ChatProvider>
            </CartProvider>
          </ThemeProvider>
        </SessionProvider>
      </body>
    </html>
  );
}
