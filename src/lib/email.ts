const BREVO_ENDPOINT = 'https://api.brevo.com/v3/smtp/email';
const SEND_TIMEOUT_MS = 10_000;

async function sendViaBrevo(to: string, subject: string, text: string) {
  const apiKey = process.env.BREVO_API_KEY;
  if (!apiKey) {
    throw new Error('Email is not configured (BREVO_API_KEY is missing)');
  }

  const res = await fetch(BREVO_ENDPOINT, {
    method: 'POST',
    headers: {
      'api-key': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      sender: { name: 'No-reply', email: 'info@doorgas.co' },
      to: [{ email: to }],
      subject,
      textContent: text,
    }),
    // Never let a slow mail provider hold a request (and a server instance) open.
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });

  if (!res.ok) {
    const error = await res.json().catch(() => null);
    console.error('Brevo Error:', res.status, error);
    throw new Error('Failed to send email');
  }

  return await res.json().catch(() => ({}));
}

export async function sendTextEmail(to: string, subject: string, text: string) {
  return sendViaBrevo(to, subject, text);
}

export async function sendWelcomeEmail(to: string, name?: string) {
  // The name is user-supplied: keep it short and on one line.
  const safeName = name ? name.replace(/[\r\n]+/g, ' ').trim().slice(0, 100) : '';
  return sendViaBrevo(to, 'Welcome to the Platform!', `Hello${safeName ? ` ${safeName}` : ''}, thanks for signing up!`);
}
