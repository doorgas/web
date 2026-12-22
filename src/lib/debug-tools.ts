import { NextResponse } from 'next/server';

/**
 * The diagnostic pages and endpoints (/debug/*, /test-admin-connection,
 * /api/debug/*) reveal configuration details and call the licence server on
 * behalf of anybody. They are switched off unless the deployment explicitly
 * sets ENABLE_DEBUG_TOOLS=true, and should be switched off again after use.
 */
export function debugToolsEnabled(): boolean {
  return process.env.ENABLE_DEBUG_TOOLS === 'true';
}

export function debugToolsDisabledResponse() {
  return NextResponse.json({ success: false, error: 'Not found' }, { status: 404 });
}
