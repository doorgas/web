import { getServerSession } from 'next-auth';
import { authOptions } from '@/lib/auth';
import { notFound, redirect } from 'next/navigation';
import ChatRoom from '@/components/chat/ChatRoom';

interface ChatPageProps {
  params: Promise<{
    conversationId: string;
  }>;
}

/** Same shape the API accepts for record ids. */
const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

export default async function ChatPage({ params }: ChatPageProps) {
  const session = await getServerSession(authOptions);

  if (!session?.user?.id) {
    redirect('/register');
  }

  const { conversationId } = await params;
  if (!ID_PATTERN.test(conversationId)) {
    notFound();
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <div className="max-w-md mx-auto bg-white min-h-screen">
        <ChatRoom conversationId={conversationId} userId={session.user.id} />
      </div>
    </div>
  );
}
