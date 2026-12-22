// app/dashboard/page.tsx
import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { redirect } from 'next/navigation';
import { Header } from '@/components/layout/Header';
import { MobileNav } from '@/components/layout/MobileNav';
import { Card, CardContent } from '@/components/ui/card';
import { DriverDashboard } from '@/components/driver/DriverDashboard';
import { UserAvatar } from '@/components/dashboard/UserAvatar';
import { LoyaltySection } from '@/components/dashboard/LoyaltySection';
import { QuickActions } from '@/components/dashboard/QuickActions';
import { getLoyaltyDashboardData, type LoyaltyDashboardData } from '@/lib/loyalty';
import { isDatabaseConfigured } from '@/lib/settings';

export default async function DashboardPage() {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    redirect('/register');
  }

  // The session callback already loaded the user's type and name.
  const userType = session.user.userType || 'customer';
  const userName = session.user.name || null;

  // If user is a driver, show driver dashboard
  if (userType === 'driver') {
    return <DriverDashboard session={session} />;
  }

  // Loyalty figures (read-only; this page never writes settings). The card is
  // shown only while the programme is enabled: a missing setting means disabled.
  let loyaltyData: LoyaltyDashboardData | null = null;

  if (isDatabaseConfigured()) {
    try {
      const data = await getLoyaltyDashboardData(session.user.id);
      if (data.enabled) loyaltyData = data;
    } catch (error) {
      console.error('Error fetching loyalty data:', error);
    }
  }

  return (
    <div className="min-h-screen bg-background pb-20">
      <Header title="Profile" />
      
      <main className="container mx-auto px-4 py-6 space-y-6">
        {/* User Info */}
        <Card>
          <CardContent className="pt-6">
            <UserAvatar 
              initials="JD"
              name={userName || 'User'}
              email={session.user?.email || ''}
            />
          </CardContent>
        </Card>

        {/* Loyalty Points */}
        {loyaltyData && (
        <div className="rounded-lg border bg-card text-card-foreground shadow-sm">
          <div className="flex flex-col space-y-1.5 p-6">
            <h3 className="text-2xl font-semibold leading-none tracking-tight flex items-center gap-2"><svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="lucide lucide-star h-5 w-5 text-yellow-400"><path d="M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"></path></svg>Loyalty Rewards</h3></div>
          <div className="p-6 pt-0 space-y-4">
            <div className="text-center space-y-2">
              <div className="text-3xl font-bold text-primary">{loyaltyData.availablePoints}</div>
              <p className="text-muted-foreground">Points Available</p>
              <div className="inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-semibold transition-colors focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2 border-transparent hover:bg-primary/80 bg-success text-success-foreground">Worth $
                {loyaltyData.rewardValue.toFixed(2)} 
                &nbsp;in rewards</div>
            </div>

            <LoyaltySection pendingPoints={loyaltyData.pendingPoints} />

            <div className="grid grid-cols-2 gap-4 text-center">
              <div className="p-3 bg-accent rounded-lg backdrop-blur-sm">
                <p className="text-sm text-muted-foreground">This Month</p>
                <p className="text-lg font-semibold">+{loyaltyData.thisMonthPoints} pts</p>
              </div>
              <div className="p-3 bg-accent rounded-lg backdrop-blur-sm">
                <p className="text-sm text-muted-foreground">Redeemed</p>
                <p className="text-lg font-semibold">${loyaltyData.totalRedeemed.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}</p>
              </div>
            </div>
          </div>
        </div>
        )}

        {/* Quick Actions */}
        <QuickActions />

        {/* Active delivery section temporarily disabled - can be re-enabled when needed */}
      </main>

      <MobileNav />
    </div>
  );
}
