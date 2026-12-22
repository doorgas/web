'use client';

import { useState } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';

export default function LicenseDebugPage() {
  const [licenseKey, setLicenseKey] = useState('');
  const [domain, setDomain] = useState('');
  const [loading, setLoading] = useState(false);
  const [debugResult, setDebugResult] = useState<any>(null);

  const handleDebug = async () => {
    setLoading(true);
    setDebugResult(null);

    try {
      const response = await fetch('/api/debug/license-debug', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          licenseKey: licenseKey.trim(),
          domain: domain.trim() || window.location.hostname
        })
      });

      const result = await response.json();
      setDebugResult(result);
    } catch (error) {
      setDebugResult({
        error: 'Failed to debug license',
        message: error instanceof Error ? error.message : 'Unknown error'
      });
    } finally {
      setLoading(false);
    }
  };

  const getStepIcon = (step: string) => {
    if (step.startsWith('✅')) return '✅';
    if (step.startsWith('❌')) return '❌';
    if (step.startsWith('🔍')) return '🔍';
    return '📝';
  };

  const getStepColor = (step: string) => {
    if (step.startsWith('✅')) return 'text-green-600';
    if (step.startsWith('❌')) return 'text-red-600';
    if (step.startsWith('🔍')) return 'text-blue-600';
    return 'text-gray-600';
  };

  return (
    <div className="min-h-screen bg-gray-50 p-4">
      <div className="max-w-4xl mx-auto">
        <Card className="mb-6">
          <CardHeader>
            <CardTitle>License Debug Tool</CardTitle>
            <p className="text-gray-600">Debug license verification issues</p>
          </CardHeader>
          <CardContent>
            <div className="space-y-4">
              <div>
                <Label htmlFor="licenseKey">License Key</Label>
                <Input
                  id="licenseKey"
                  type="text"
                  value={licenseKey}
                  onChange={(e) => setLicenseKey(e.target.value)}
                  placeholder="Enter license key to debug"
                  className="font-mono"
                />
              </div>
              <div>
                <Label htmlFor="domain">Domain (optional)</Label>
                <Input
                  id="domain"
                  type="text"
                  value={domain}
                  onChange={(e) => setDomain(e.target.value)}
                  placeholder={`Leave empty to use current domain: ${typeof window !== 'undefined' ? window.location.hostname : 'localhost'}`}
                />
              </div>
              <Button 
                onClick={handleDebug} 
                disabled={loading || !licenseKey.trim()}
                className="w-full"
              >
                {loading ? 'Debugging...' : 'Debug License'}
              </Button>
            </div>
          </CardContent>
        </Card>

        {debugResult && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                Debug Results
                <Badge variant={debugResult.result === 'SUCCESS' ? 'default' : 'destructive'}>
                  {debugResult.result || 'FAILED'}
                </Badge>
              </CardTitle>
              <p className="text-sm text-gray-500">{debugResult.timestamp}</p>
            </CardHeader>
            <CardContent>
              <div className="space-y-6">
                {/* Steps */}
                {debugResult.steps && (
                  <div>
                    <h3 className="font-semibold mb-2">Debug Steps</h3>
                    <div className="space-y-2">
                      {debugResult.steps.map((step: string, index: number) => (
                        <div key={index} className={`flex items-start gap-2 ${getStepColor(step)}`}>
                          <span className="text-lg">{getStepIcon(step)}</span>
                          <span className="text-sm">{step.replace(/^[✅❌🔍]\s*/, '')}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Errors */}
                {debugResult.error && (
                  <Alert className="border-red-200 bg-red-50">
                    <AlertDescription>
                      <div><strong>Error:</strong> {debugResult.error}</div>
                    </AlertDescription>
                  </Alert>
                )}
              </div>
            </CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}