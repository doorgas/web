'use client'

import React, { useState, useEffect, useCallback, useRef } from 'react';
import dynamic from 'next/dynamic';
import { useRouter } from 'next/navigation';
import { MapPin, MessageCircle, CheckCircle, Navigation, Car, Settings } from 'lucide-react';
import { Header } from '@/components/layout/Header';
import { MobileNav } from '@/components/layout/MobileNav';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';

import { Separator } from '@/components/ui/separator';
import { LogoutButton } from '@/components/auth/LogoutButton';

// The map picker (and the Google Maps loader it pulls in) is only needed once
// the driver opens "Update Location", so it is loaded on demand.
const GoogleMapsLocationPicker = dynamic(
  () => import('@/components/maps/GoogleMapsLocationPicker').then((mod) => mod.GoogleMapsLocationPicker),
  {
    ssr: false,
    loading: () => (
      <div className="flex items-center justify-center text-sm text-muted-foreground" style={{ height: '300px' }}>
        Loading map...
      </div>
    ),
  }
);

interface SelectedLocation {
  address: string;
  latitude: number;
  longitude: number;
}

/** Positions closer than this (about 1 m) count as the same place. */
const COORDINATE_TOLERANCE = 0.00001;

const isSameLocation = (a: SelectedLocation | null, b: SelectedLocation) =>
  a !== null &&
  Math.abs(a.latitude - b.latitude) < COORDINATE_TOLERANCE &&
  Math.abs(a.longitude - b.longitude) < COORDINATE_TOLERANCE &&
  a.address === b.address;



interface DriverInfo {
  id: string;
  name: string;
  email: string;
  phone?: string;
  status: 'available' | 'busy' | 'offline';
  vehicleType: string;
  vehiclePlateNumber: string;
  baseLocation: string;
  currentLatitude?: number;
  currentLongitude?: number;
  currentAddress?: string;
}

interface DriverDashboardProps {
  session: { user?: { id?: string | null; name?: string | null; email?: string | null } | null } | null;
}

export function DriverDashboard({ session }: DriverDashboardProps) {
  const router = useRouter();
  const [driverInfo, setDriverInfo] = useState<DriverInfo | null>(null);
  const [loading, setLoading] = useState(true);
  const [updatingStatus, setUpdatingStatus] = useState(false);
  const [showLocationPicker, setShowLocationPicker] = useState(false);

  const userId = session?.user?.id;

  // Location last stored on the server, a save in progress and the selection
  // waiting behind it: the picker reports its initial position and repeats
  // selections, and those must not turn into extra requests.
  const savedLocationRef = useRef<SelectedLocation | null>(null);
  const savingLocationRef = useRef(false);
  const queuedLocationRef = useRef<SelectedLocation | null>(null);

  useEffect(() => {
    const controller = new AbortController();

    // The server identifies the driver from the session
    const fetchDriverInfo = async () => {
      try {
        const response = await fetch('/api/driver/info', { signal: controller.signal });
        if (response.ok) {
          const data = await response.json();
          if (data.success && data.driver) {
            const driver: DriverInfo = data.driver;
            setDriverInfo(driver);
            if (typeof driver.currentLatitude === 'number' && typeof driver.currentLongitude === 'number') {
              savedLocationRef.current = {
                latitude: driver.currentLatitude,
                longitude: driver.currentLongitude,
                address: driver.currentAddress || '',
              };
            }
          }
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error('Error fetching driver info:', error);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    fetchDriverInfo();
    return () => controller.abort();
  }, [userId]);

  const updateDriverStatus = async (newStatus: 'available' | 'busy' | 'offline') => {
    if (!driverInfo) return;
    
    setUpdatingStatus(true);
    try {
      const response = await fetch('/api/driver/status', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: newStatus })
      });

      if (response.ok) {
        setDriverInfo(prev => prev ? { ...prev, status: newStatus } : prev);
      }
    } catch (error) {
      console.error('Error updating driver status:', error);
    } finally {
      setUpdatingStatus(false);
    }
  };

  const updateLocation = useCallback(async (selected: SelectedLocation) => {
    if (!Number.isFinite(selected.latitude) || !Number.isFinite(selected.longitude)) return;

    // Nothing changed since the last save (e.g. the picker echoing its initial position)
    if (isSameLocation(savedLocationRef.current, selected)) {
      queuedLocationRef.current = null;
      return;
    }

    // One request at a time: remember only the latest selection and send it afterwards
    if (savingLocationRef.current) {
      queuedLocationRef.current = selected;
      return;
    }

    savingLocationRef.current = true;
    let next: SelectedLocation | null = selected;

    try {
      while (next) {
        const location: SelectedLocation = next;
        try {
          const response = await fetch('/api/driver/location', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              latitude: location.latitude,
              longitude: location.longitude,
              address: location.address
            })
          });

          if (response.ok) {
            savedLocationRef.current = location;
            setDriverInfo(prev => prev ? {
              ...prev,
              currentLatitude: location.latitude,
              currentLongitude: location.longitude,
              currentAddress: location.address
            } : null);
          }
        } catch (error) {
          console.error('Error updating location:', error);
        }

        const queued: SelectedLocation | null = queuedLocationRef.current;
        queuedLocationRef.current = null;
        next = queued && !isSameLocation(savedLocationRef.current, queued) ? queued : null;
      }
    } finally {
      savingLocationRef.current = false;
    }
  }, []);

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'available': return 'bg-green-100 text-green-800';
      case 'busy': return 'bg-orange-100 text-orange-800';
      case 'offline': return 'bg-gray-100 text-gray-800';
      default: return 'bg-gray-100 text-gray-800';
    }
  };



  if (loading) {
    return (
      <div className="min-h-screen bg-background pb-20">
        <Header title="Driver Dashboard" />
        <main className="container mx-auto px-4 py-6">
          <div className="text-center py-12">
            <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
            <p className="text-muted-foreground">Loading dashboard...</p>
          </div>
        </main>
        <MobileNav userRole="driver" />
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background pb-20">
      <Header title="Driver Dashboard" />
      
      <main className="container mx-auto px-4 py-6 space-y-6">
        {/* Driver Status Card */}
        <Card>
          <CardContent className="pt-6">
            <div className="flex justify-between items-center mb-4">
              <div>
                <h2 className="text-lg font-semibold">{driverInfo?.name || session?.user?.name}</h2>
                <p className="text-sm text-muted-foreground">{driverInfo?.email || session?.user?.email}</p>
                <div className="flex items-center gap-2 mt-1">
                  <Car className="h-4 w-4 text-muted-foreground" />
                  <span className="text-sm text-muted-foreground">
                    {driverInfo?.vehicleType} • {driverInfo?.vehiclePlateNumber}
                  </span>
                </div>
              </div>
              <Badge className={getStatusColor(driverInfo?.status || 'offline')}>
                {(driverInfo?.status || 'offline').charAt(0).toUpperCase() + (driverInfo?.status || 'offline').slice(1)}
              </Badge>
            </div>
            
            {/* Current Location Display */}
            {driverInfo?.currentAddress && (
              <div className="mb-4 p-3 bg-blue-50 border border-blue-200 rounded-lg">
                <div className="flex items-start gap-2">
                  <MapPin className="h-4 w-4 text-blue-600 mt-0.5 flex-shrink-0" />
                  <div>
                    <div className="font-medium text-blue-700 text-sm">Current Location</div>
                    <div className="text-blue-600 text-sm">{driverInfo.currentAddress}</div>
                    {driverInfo.currentLatitude && driverInfo.currentLongitude && (
                      <div className="text-blue-500 text-xs mt-1">
                        {parseFloat(driverInfo.currentLatitude.toString()).toFixed(6)}, {parseFloat(driverInfo.currentLongitude.toString()).toFixed(6)}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}
            
            <div className="flex justify-between items-center">
              <div className="flex items-center gap-3">
                <Label htmlFor="availability">Available for Orders</Label>
                <Switch
                  id="availability"
                  checked={driverInfo?.status === 'available'}
                  onCheckedChange={(checked) => 
                    updateDriverStatus(checked ? 'available' : 'offline')
                  }
                  disabled={updatingStatus}
                />
              </div>
              <Button 
                size="sm" 
                variant="outline"
                onClick={() => setShowLocationPicker(!showLocationPicker)}
              >
                <Navigation className="h-4 w-4 mr-2" />
                Update Location
              </Button>
            </div>
          </CardContent>
        </Card>

        {/* Location Picker */}
        {showLocationPicker && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Navigation className="h-5 w-5" />
                  Update Your Location
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setShowLocationPicker(false)}
                >
                  Done
                </Button>
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="bg-yellow-50 border border-yellow-200 rounded-lg p-3 text-sm">
                <div className="font-medium text-yellow-700 mb-1">📍 Why update your location?</div>
                <div className="text-yellow-600 text-xs">
                  Keeping your location updated helps us show you nearby orders and provides accurate delivery estimates to customers.
                </div>
              </div>
              
              {driverInfo?.currentLatitude && driverInfo?.currentLongitude && (
                <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-sm">
                  <div className="font-medium text-green-700 mb-1 flex items-center gap-2">
                    <CheckCircle className="h-4 w-4" />
                    Location Successfully Set
                  </div>
                  {driverInfo.currentAddress && (
                    <div className="text-green-600 text-xs mb-1">
                      Address: {driverInfo.currentAddress}
                    </div>
                  )}
                  <div className="text-green-600 text-xs">
                    Coordinates: {parseFloat(driverInfo.currentLatitude.toString()).toFixed(6)}, {parseFloat(driverInfo.currentLongitude.toString()).toFixed(6)}
                  </div>
                </div>
              )}
              
              <GoogleMapsLocationPicker
                onLocationSelect={updateLocation}
                initialAddress={driverInfo?.currentAddress}
                initialLatitude={driverInfo?.currentLatitude ? parseFloat(driverInfo.currentLatitude.toString()) : undefined}
                initialLongitude={driverInfo?.currentLongitude ? parseFloat(driverInfo.currentLongitude.toString()) : undefined}
                height="300px"
              />
            </CardContent>
          </Card>
        )}

        {/* Quick Actions */}
        <Card>
          <CardHeader>
            <CardTitle>Quick Actions</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <Button 
              variant="outline" 
              className="w-full justify-start gap-3"
              onClick={() => router.push('/support')}
            >
              <MessageCircle className="h-4 w-4" />
              Contact Support
            </Button>
            
            <Button variant="outline" className="w-full justify-start gap-3">
              <Settings className="h-4 w-4" />
              Driver Settings
            </Button>
            
            <Separator />
            
            <LogoutButton />
          </CardContent>
        </Card>


      </main>

      <MobileNav />
    </div>
  );
}