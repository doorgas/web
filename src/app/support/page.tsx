import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { redirect } from 'next/navigation';
import SupportChat from '@/components/support/SupportChat';

export default async function SupportPage() {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    redirect('/register');
  }

  return <SupportChat userId={session.user.id} userType={session.user.userType || 'customer'} />;
}
