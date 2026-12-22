import { NextResponse } from 'next/server';
import { debugToolsEnabled, debugToolsDisabledResponse } from '@/lib/debug-tools';
import { LICENSE_SERVER_TIMEOUT_MS, getAdminPanelUrl } from '@/lib/license-server';

type TestStatus = 'PASS' | 'FAIL' | 'PARTIAL';

interface DiagnosticTest {
  test: string;
  status: TestStatus;
  statusCode?: number;
  responseTimeMs?: number;
}

/**
 * Connection diagnostics for the operator. Off unless ENABLE_DEBUG_TOOLS=true,
 * and even then it reports status codes, timings and pass / fail only: no
 * addresses, environment values, upstream headers, bodies or error texts.
 */
export async function GET() {
  if (!debugToolsEnabled()) return debugToolsDisabledResponse();

  const adminPanelUrl = getAdminPanelUrl();
  const tests: DiagnosticTest[] = [
    { test: 'ADMIN_PANEL_URL_CONFIGURED', status: adminPanelUrl ? 'PASS' : 'FAIL' },
  ];

  if (adminPanelUrl) {
    const probe = async (test: string, url: string, init: RequestInit, passBelow: number): Promise<DiagnosticTest> => {
      const startedAt = Date.now();
      try {
        const response = await fetch(url, {
          ...init,
          cache: 'no-store',
          signal: AbortSignal.timeout(LICENSE_SERVER_TIMEOUT_MS),
        });
        return {
          test,
          status: response.status < passBelow ? 'PASS' : 'PARTIAL',
          statusCode: response.status,
          responseTimeMs: Date.now() - startedAt,
        };
      } catch {
        return { test, status: 'FAIL', responseTimeMs: Date.now() - startedAt };
      }
    };

    tests.push(
      ...(await Promise.all([
        probe('BASIC_CONNECTIVITY', adminPanelUrl, { method: 'GET' }, 400),
        probe('API_ENDPOINT', `${adminPanelUrl}/api/saas/test`, { method: 'GET' }, 500),
      ]))
    );
  }

  const failed = tests.filter((t) => t.status === 'FAIL').length;
  const passed = tests.filter((t) => t.status === 'PASS').length;

  return NextResponse.json(
    {
      timestamp: new Date().toISOString(),
      adminPanelConfigured: Boolean(adminPanelUrl),
      tests,
      summary: {
        totalTests: tests.length,
        passed,
        failed,
        overall: failed === 0 ? 'HEALTHY' : failed === tests.length ? 'CRITICAL' : 'DEGRADED',
      },
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
}
