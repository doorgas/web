'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { 
  ShieldX, 
  RefreshCw, 
  Settings, 
  Clock, 
  AlertTriangle,
  ExternalLink 
} from 'lucide-react';
import { validateLicense } from '@/lib/license';

export default function LicenseInvalidPage() {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [licenseError, setLicenseError] = useState<string | null>(null);
  const [retryCount, setRetryCount] = useState(0);

  // Show why the licence was rejected (the check is shared with the guards, so this is cheap).
  useEffect(() => {
    let cancelled = false;

    validateLicense().then((result) => {
      if (!cancelled && !result.isValid && !result.indeterminate) {
        setLicenseError(result.error ?? null);
      }
    });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleRetryValidation = async () => {
    setLoading(true);
    setRetryCount(prev => prev + 1);

    try {
      const result = await validateLicense({ force: true });

      if (result.isValid) {
        router.push('/');
      } else {
        setLicenseError(result.error ?? null);
      }
    } catch (error) {
      console.error('License validation error:', error);
    } finally {
      setLoading(false);
    }
  };

  const handleReconfigureLicense = () => {
    router.push('/license-setup');
  };

  const normalizedError = licenseError?.toLowerCase() ?? '';

  const getErrorMessage = () => {
    if (!licenseError) {
      return 'Your license could not be verified. Please contact your administrator.';
    }

    if (normalizedError.includes('expired')) {
      return 'Your license has expired. Please renew your subscription to continue using this service.';
    }

    if (normalizedError.includes('suspended')) {
      return 'Your license has been suspended. Please contact your administrator for assistance.';
    }

    if (normalizedError.includes('domain')) {
      return 'This domain is not authorized for your license. Please contact your administrator to update your domain settings.';
    }

    if (normalizedError.includes('not found') || normalizedError.includes('invalid license key')) {
      return 'The license key is invalid or not found. Please check your license key and try again.';
    }

    return licenseError;
  };

  const getStatusIcon = () => {
    if (normalizedError.includes('expired')) {
      return <Clock className="w-8 h-8 text-orange-600" />;
    }

    if (normalizedError.includes('suspended')) {
      return <AlertTriangle className="w-8 h-8 text-red-600" />;
    }

    return <ShieldX className="w-8 h-8 text-red-600" />;
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-red-50 to-rose-100 flex items-center justify-center p-4">
      <Card className="w-full max-w-lg">
        <CardHeader className="text-center">
          <div className="mx-auto mb-4 w-16 h-16 bg-red-100 rounded-full flex items-center justify-center">
            {getStatusIcon()}
          </div>
          <CardTitle className="text-2xl font-bold text-gray-900">
            License Verification Failed
          </CardTitle>
          <p className="text-gray-600 mt-2">
            Access to this website is currently restricted
          </p>
        </CardHeader>
        
        <CardContent className="space-y-6">
          <Alert className="border-red-200 bg-red-50">
            <AlertTriangle className="h-4 w-4 text-red-600" />
            <AlertDescription className="text-red-700">
              {getErrorMessage()}
            </AlertDescription>
          </Alert>

          <div className="space-y-3">
            <Button 
              onClick={handleRetryValidation}
              disabled={loading}
              className="w-full"
              variant="default"
            >
              {loading ? (
                <>
                  <RefreshCw className="mr-2 h-4 w-4 animate-spin" />
                  Retrying Validation...
                </>
              ) : (
                <>
                  <RefreshCw className="mr-2 h-4 w-4" />
                  Retry Validation {retryCount > 0 && `(${retryCount})`}
                </>
              )}
            </Button>

            <Button 
              onClick={handleReconfigureLicense}
              variant="outline"
              className="w-full"
            >
              <Settings className="mr-2 h-4 w-4" />
              Reconfigure License
            </Button>
          </div>

          <div className="pt-4 border-t border-gray-200">
            <h4 className="font-medium text-gray-900 mb-3">What can you do?</h4>
            <div className="space-y-2 text-sm text-gray-600">
              <div className="flex items-start gap-2">
                <div className="w-1.5 h-1.5 bg-gray-400 rounded-full mt-2"></div>
                <div>
                  <strong>Contact Administrator:</strong> Reach out to your service administrator for license renewal or domain authorization
                </div>
              </div>
              <div className="flex items-start gap-2">
                <div className="w-1.5 h-1.5 bg-gray-400 rounded-full mt-2"></div>
                <div>
                  <strong>Check Subscription:</strong> Ensure your subscription is active and not expired
                </div>
              </div>
              <div className="flex items-start gap-2">
                <div className="w-1.5 h-1.5 bg-gray-400 rounded-full mt-2"></div>
                <div>
                  <strong>Verify Domain:</strong> Make sure this domain is authorized for your license
                </div>
              </div>
              <div className="flex items-start gap-2">
                <div className="w-1.5 h-1.5 bg-gray-400 rounded-full mt-2"></div>
                <div>
                  <strong>Network Issues:</strong> Check your internet connection and try again
                </div>
              </div>
            </div>
          </div>

          {retryCount >= 3 && (
            <Alert className="border-blue-200 bg-blue-50">
              <ExternalLink className="h-4 w-4 text-blue-600" />
              <AlertDescription className="text-blue-700">
                <strong>Still having issues?</strong> After multiple retry attempts, 
                please contact technical support with your license key and error details.
              </AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>
    </div>
  );
}