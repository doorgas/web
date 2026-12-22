'use client'

import { useState, useEffect } from 'react';
import { Header } from '@/components/layout/Header';
import { MobileNav } from '@/components/layout/MobileNav';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Separator } from '@/components/ui/separator';
import { useToast } from '@/components/ui/use-toast';
import { User, Mail, Phone, MapPin, Bell, LogOut } from 'lucide-react';
import { signOut } from 'next-auth/react';
import { isPhonePlaceholderEmail } from '@/lib/identifiers';

interface UserProfile {
  name: string;
  firstName: string;
  lastName: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  country: string;
  postalCode: string;
}

interface NotificationSettings {
  orderUpdates: boolean;
  promotions: boolean;
  driverMessages: boolean;
}

/** The error message of a failed API answer, or the fallback when there is none. */
async function readApiError(response: Response, fallback: string): Promise<string> {
  try {
    const data: unknown = await response.json();
    const message = (data as { error?: unknown } | null)?.error;
    return typeof message === 'string' && message.trim() ? message : fallback;
  } catch {
    return fallback;
  }
}

export function SettingsClient() {
  const { toast } = useToast();
  
  const [profile, setProfile] = useState<UserProfile>({
    name: '',
    firstName: '',
    lastName: '',
    email: '',
    phone: '',
    address: '',
    city: '',
    state: '',
    country: '',
    postalCode: ''
  });
  
  const [notifications, setNotifications] = useState<NotificationSettings>({
    orderUpdates: true,
    promotions: false,
    driverMessages: true
  });

  const [phoneLocked, setPhoneLocked] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notificationSaving, setNotificationSaving] = useState({
    orderUpdates: false,
    promotions: false,
    driverMessages: false
  });

  // Fetch user data on component mount
  useEffect(() => {
    let cancelled = false;

    const fetchUserData = async () => {
      try {
        const response = await fetch('/api/settings/user');
        if (!response.ok) {
          throw new Error(await readApiError(response, 'Failed to load user data.'));
        }
        const userData = await response.json();
        if (cancelled) return;
        setProfile({
          name: userData.name || '',
          firstName: userData.firstName || '',
          lastName: userData.lastName || '',
          email: userData.email || '',
          phone: userData.phone || '',
          address: userData.address || '',
          city: userData.city || '',
          state: userData.state || '',
          country: userData.country || '',
          postalCode: userData.postalCode || ''
        });
        setPhoneLocked(userData.phoneLocked === true);
        setNotifications({
          orderUpdates: userData.notifyOrderUpdates || false,
          promotions: userData.notifyPromotions || false,
          driverMessages: userData.notifyDriverMessages || false
        });
      } catch (error) {
        if (cancelled) return;
        console.error('Error fetching user data');
        toast({
          title: "Error",
          description: error instanceof Error && error.message ? error.message : "Failed to load user data.",
          variant: "destructive"
        });
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    fetchUserData();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSaveProfile = async () => {
    setSaving(true);
    try {
      const response = await fetch('/api/settings/user', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        // Only the editable fields are sent: the email address is read-only and
        // a locked phone number is left out.
        body: JSON.stringify({
          name: profile.name,
          firstName: profile.firstName,
          lastName: profile.lastName,
          ...(phoneLocked ? {} : { phone: profile.phone }),
          address: profile.address,
          city: profile.city,
          state: profile.state,
          country: profile.country,
          postalCode: profile.postalCode
        }),
      });

      if (response.ok) {
        toast({
          title: "Profile updated",
          description: "Your profile has been successfully updated.",
        });
      } else {
        throw new Error(await readApiError(response, 'Failed to update profile.'));
      }
    } catch (error) {
      toast({
        title: "Error", 
        description: error instanceof Error && error.message ? error.message : "Failed to update profile.",
        variant: "destructive"
      });
    } finally {
      setSaving(false);
    }
  };

  const handleNotificationChange = async (type: keyof NotificationSettings, checked: boolean) => {
    // Update local state immediately for responsive UI
    const newNotifications = { ...notifications, [type]: checked };
    setNotifications(newNotifications);
    
    // Set loading state for this specific notification
    setNotificationSaving(prev => ({ ...prev, [type]: true }));
    
    try {
      const response = await fetch('/api/settings/user', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          notifications: newNotifications
        }),
      });

      if (response.ok) {
        toast({
          title: "Notification preference updated",
          description: `${type.charAt(0).toUpperCase() + type.slice(1).replace(/([A-Z])/g, ' $1')} ${checked ? 'enabled' : 'disabled'}.`,
        });
      } else {
        throw new Error(await readApiError(response, 'Failed to update notification preference.'));
      }
    } catch (error) {
      // Revert the change
      setNotifications(notifications);
      toast({
        title: "Error", 
        description: error instanceof Error && error.message ? error.message : "Failed to update notification preference.",
        variant: "destructive"
      });
    } finally {
      setNotificationSaving(prev => ({ ...prev, [type]: false }));
    }
  };

  const handleLogout = async () => {
    try {
      localStorage.removeItem('cart');
      localStorage.removeItem('lastOrder');
    } catch {
      // Storage may be unavailable (private mode); signing out still works.
    }
    await signOut({ callbackUrl: '/register' });
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-background pb-20">
        <Header title="Account Settings" showBack />
        <main className="container mx-auto px-4 py-6">
          <div className="animate-pulse space-y-6">
            <div className="h-32 bg-gray-200 rounded-lg"></div>
            <div className="h-96 bg-gray-200 rounded-lg"></div>
            <div className="h-64 bg-gray-200 rounded-lg"></div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background pb-20">
      <Header title="Account Settings" showBack />
      
      <main className="container mx-auto px-4 py-6 space-y-6">

        {/* Profile Information */}
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <User className="h-5 w-5" />
              Profile Information
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            
            
            <div className="space-y-2">
              <Label htmlFor="name">Name</Label>
              <Input
                id="name"
                value={profile.name}
                onChange={(e) => setProfile({ ...profile, name: e.target.value })}
              />
            </div>
            
            {/* The email address identifies the account and cannot be edited here.
                Accounts created with a phone number have no real address to show. */}
            {profile.email && !isPhonePlaceholderEmail(profile.email) && (
              <div className="space-y-2">
                <Label htmlFor="email">Email</Label>
                <div className="relative">
                  <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                  <Input
                    id="email"
                    type="email"
                    className="pl-10"
                    value={profile.email}
                    readOnly
                    aria-readonly="true"
                  />
                </div>
                <p className="text-xs text-muted-foreground">
                  Your email address cannot be changed here.
                </p>
              </div>
            )}
            
            <div className="space-y-2">
              <Label htmlFor="phone">Phone Number</Label>
              <div className="relative">
                <Phone className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                <Input
                  id="phone"
                  type="tel"
                  className="pl-10"
                  value={profile.phone}
                  maxLength={20}
                  disabled={phoneLocked}
                  onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
                />
              </div>
              {phoneLocked && (
                <p className="text-xs text-muted-foreground">
                  You sign in with this number, so it cannot be changed here. Please contact support.
                </p>
              )}
            </div>
            
            <div className="space-y-2">
              <Label htmlFor="address">Address</Label>
              <div className="relative">
                <MapPin className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                <Input
                  id="address"
                  className="pl-10"
                  value={profile.address}
                  onChange={(e) => setProfile({ ...profile, address: e.target.value })}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="city">City</Label>
                <Input
                  id="city"
                  value={profile.city}
                  onChange={(e) => setProfile({ ...profile, city: e.target.value })}
                  placeholder="New York"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="state">State</Label>
                <Input
                  id="state"
                  value={profile.state}
                  onChange={(e) => setProfile({ ...profile, state: e.target.value })}
                  placeholder="NY"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-2">
                <Label htmlFor="country">Country</Label>
                <Input
                  id="country"
                  value={profile.country}
                  onChange={(e) => setProfile({ ...profile, country: e.target.value })}
                  placeholder="United States"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="postalCode">Postal Code</Label>
                <Input
                  id="postalCode"
                  value={profile.postalCode}
                  onChange={(e) => setProfile({ ...profile, postalCode: e.target.value })}
                  placeholder="12345"
                />
              </div>
            </div>
            
            <Button 
              onClick={handleSaveProfile} 
              className="w-full"
              disabled={saving}
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </Button>
          </CardContent>
        </Card>

        {/* Notification Settings 
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Bell className="h-5 w-5" />
              Notification Settings
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-sm font-medium">Order Updates</p>
                <p className="text-xs text-muted-foreground">Get notified about order status changes</p>
              </div>
              <Switch
                checked={notifications.orderUpdates}
                disabled={notificationSaving.orderUpdates}
                onCheckedChange={(checked) => 
                  handleNotificationChange('orderUpdates', checked)
                }
              />
            </div>
            
            <Separator />
            
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-sm font-medium">Promotions</p>
                <p className="text-xs text-muted-foreground">Receive promotional offers and discounts</p>
              </div>
              <Switch
                checked={notifications.promotions}
                disabled={notificationSaving.promotions}
                onCheckedChange={(checked) => 
                  handleNotificationChange('promotions', checked)
                }
              />
            </div>
            
            <Separator />
            
            <div className="flex items-center justify-between">
              <div className="space-y-1">
                <p className="text-sm font-medium">Driver Messages</p>
                <p className="text-xs text-muted-foreground">Get notified of driver communications</p>
              </div>
              <Switch
                checked={notifications.driverMessages}
                disabled={notificationSaving.driverMessages}
                onCheckedChange={(checked) => 
                  handleNotificationChange('driverMessages', checked)
                }
              />
            </div>
          </CardContent>
        </Card>*/}

        {/* Logout */}
        <Card>
          <CardContent className="pt-6">
            <Button 
              variant="destructive" 
              className="w-full"
              onClick={handleLogout}
            >
              <LogOut className="mr-2 h-4 w-4" />
              Logout
            </Button>
          </CardContent>
        </Card>
      </main>

      <MobileNav />
    </div>
  );
}