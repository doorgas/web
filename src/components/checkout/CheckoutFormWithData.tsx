'use client'

import { useState, useEffect } from 'react';
import dynamic from 'next/dynamic';
import { Truck, DollarSign, Gift, Star, User, Mail, Phone, MapPin, Package, Store, Package2 } from 'lucide-react';
import { useCart, cartItemKey } from '@/contexts/CartContext';
import { isPhonePlaceholderEmail } from '@/lib/identifiers';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Badge } from '@/components/ui/badge';

// The map (and the Google Maps loader) is only needed after "Use Map" is
// pressed: keep it out of the checkout bundle until then.
const GoogleMapsLocationPicker = dynamic(
  () => import('@/components/maps/GoogleMapsLocationPicker').then((module) => module.GoogleMapsLocationPicker),
  {
    ssr: false,
    loading: () => <div className="w-full rounded-lg bg-gray-200 animate-pulse" style={{ height: '350px' }} />,
  }
);

// Same tolerance the server uses when it converts amounts to whole cents.
const EPSILON = 1e-9;
const toCents = (amount: number): number => Math.round(amount * 100);

interface LoyaltySettings {
  enabled: boolean;
  earningRate: number;
  earningBasis: string;
  redemptionValue: number;
  expiryMonths: number;
  minimumOrder: number;
  maxRedemptionPercent: number;
  redemptionMinimum: number;
}

interface OrderSettings {
  minimumOrderValue: number;
  deliveryFee: number;
  shippingFee: number;
}

interface CustomerPoints {
  availablePoints: number;
  totalPointsEarned: number;
  totalPointsRedeemed: number;
}

interface CheckoutData {
  paymentMethod: 'cod';
  orderType: 'delivery' | 'pickup' | 'shipping';
  deliveryAddress?: {
    street: string;
    city: string;
    state: string;
    zipCode: string;
    latitude?: number;
    longitude?: number;
    instructions?: string;
  };
  pickupLocationId?: string;
  contactName?: string;
  contactPhone?: string;
  orderNotes: string;
  pointsToRedeem?: number;
  pointsDiscountAmount?: number;
  useAllPoints?: boolean;
}

interface ShippingStatus {
  enabled: boolean;
  message: string;
  timestamp: string;
}

interface DeliveryStatus {
  enabled: boolean;
  message: string;
  timestamp: string;
}

interface CheckoutProfile {
  name: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  postalCode: string;
  latitude: number | null;
  longitude: number | null;
}

interface CheckoutFormWithDataProps {
  total: number;
  loyaltySettings: LoyaltySettings;
  customerPoints: CustomerPoints;
  orderSettings: OrderSettings;
  shippingStatus: ShippingStatus;
  deliveryStatus: DeliveryStatus;
  /** The customer's contact details and saved address, loaded by the server page. */
  profile?: CheckoutProfile | null;
  /** An order is being placed: the form stays visible but cannot be submitted again. */
  isSubmitting?: boolean;
  /** Why the last attempt was refused, shown next to the submit button. */
  submitError?: string;
  onSubmit: (data: CheckoutData) => void;
}

interface PickupLocation {
  id: string;
  name: string;
  address: string;
  instructions?: string;
  latitude?: string;
  longitude?: string;
  isActive: boolean;
}

export function CheckoutFormWithData({ total, loyaltySettings, customerPoints, orderSettings, shippingStatus, deliveryStatus, profile = null, isSubmitting = false, submitError = '', onSubmit }: CheckoutFormWithDataProps) {
  const { state } = useCart();
  const [paymentMethod, setPaymentMethod] = useState<'cod'>('cod');
  const [orderType, setOrderType] = useState<'delivery' | 'pickup' | 'shipping'>('pickup');

  // Set initial order type to pickup (always available) and handle disabled options
  useEffect(() => {
    // If current order type is disabled, switch to pickup (always available)
    if (orderType === 'delivery' && !deliveryStatus.enabled) {
      setOrderType('pickup');
    } else if (orderType === 'shipping' && !shippingStatus.enabled) {
      setOrderType('pickup');
    }
  }, [orderType, shippingStatus.enabled, deliveryStatus.enabled]);
  const [pickupLocations, setPickupLocations] = useState<PickupLocation[]>([]);
  const [selectedPickupLocationId, setSelectedPickupLocationId] = useState<string>('');
  const [orderNotes, setOrderNotes] = useState('');
  // Name and phone are the contact details for THIS order (saved on the order,
  // the account is not changed). The e-mail address belongs to the account.
  const [contactName, setContactName] = useState(profile?.name || '');
  const [contactPhone, setContactPhone] = useState(profile?.phone || '');
  const accountEmail = profile?.email && !isPhonePlaceholderEmail(profile.email) ? profile.email : '';
  const [address, setAddress] = useState(() => ({
    street: profile?.address || '',
    city: profile?.city || '',
    state: profile?.state || '',
    zipCode: profile?.postalCode || '',
    latitude: profile?.latitude ?? undefined,
    longitude: profile?.longitude ?? undefined,
    instructions: ''
  }));
  const [showLocationPicker, setShowLocationPicker] = useState(false);

  // Loyalty points state: what the customer asked for. The points actually
  // redeemed and the discount are derived from it below, so they follow the
  // cart when prices change.
  const [requestedPoints, setRequestedPoints] = useState(0);
  const [useAllPoints, setUseAllPoints] = useState(false);

  // Fetch pickup locations when pickup is selected
  useEffect(() => {
    if (orderType !== 'pickup') return;

    let cancelled = false;

    const fetchPickupLocations = async () => {
      try {
        const response = await fetch('/api/pickup-locations');
        if (!response.ok) return;
        const result = await response.json();
        if (cancelled || !result.success || !Array.isArray(result.data)) return;

        const locations: PickupLocation[] = result.data;
        setPickupLocations(locations);
        // Auto-select first location if nothing (still available) is selected
        setSelectedPickupLocationId((previous) =>
          previous && locations.some((location) => location.id === previous) ? previous : locations[0]?.id || ''
        );
      } catch (error) {
        console.error('Error fetching pickup locations:', error);
      }
    };

    fetchPickupLocations();

    return () => {
      cancelled = true;
    };
  }, [orderType]);

  // Handle location selection from Google Maps
  const handleLocationSelect = (location: { address: string; latitude: number; longitude: number }) => {
    // Parse the Google Maps address to extract components
    const addressParts = location.address.split(', ');
    let street = '';
    let city = '';
    let state = '';
    let zipCode = '';

    if (addressParts.length >= 4) {
      street = addressParts[0];
      city = addressParts[1];
      const stateZip = addressParts[2].split(' ');
      state = stateZip[0];
      zipCode = stateZip.slice(1).join(' ');
    } else {
      // Fallback: use full address as street
      street = location.address;
    }

    setAddress((previous) => ({
      ...previous,
      street,
      city,
      state,
      zipCode,
      latitude: location.latitude,
      longitude: location.longitude
    }));
  };

  // --- Amounts -------------------------------------------------------------
  // All comparisons are done in whole cents, with the same rules the server
  // applies when it prices the order (see lib/order-service.ts). What is shown
  // here is a preview: the server calculates the binding amounts itself.
  const subtotal = total; // No tax applied
  const subtotalCents = toCents(subtotal);

  const meetsLoyaltyMinimumOrder = subtotalCents >= toCents(loyaltySettings.minimumOrder);

  // Calculate points that will be earned from this order
  const pointsToEarn = loyaltySettings.enabled && meetsLoyaltyMinimumOrder
    ? Math.floor((subtotalCents / 100) * loyaltySettings.earningRate + EPSILON)
    : 0;

  // The discount is capped at a percentage of the subtotal
  const redemptionPercent = Math.min(Math.max(loyaltySettings.maxRedemptionPercent, 0), 100);
  const maxDiscountCents = Math.floor((subtotalCents * redemptionPercent) / 100 + EPSILON);
  const maxPointsForOrder = loyaltySettings.redemptionValue > 0
    ? Math.floor(maxDiscountCents / 100 / loyaltySettings.redemptionValue + EPSILON)
    : 0;
  const maxRedeemablePoints = Math.max(0, Math.min(customerPoints.availablePoints, maxPointsForOrder));

  const hasEnoughPoints = customerPoints.availablePoints >= loyaltySettings.redemptionMinimum;
  const canUsePoints = loyaltySettings.enabled &&
                       hasEnoughPoints &&
                       meetsLoyaltyMinimumOrder &&
                       maxRedeemablePoints > 0 &&
                       maxRedeemablePoints >= loyaltySettings.redemptionMinimum;

  const enteredPoints = canUsePoints ? Math.min(Math.max(requestedPoints, 0), maxRedeemablePoints) : 0;
  // Fewer points than the programme minimum cannot be redeemed
  const pointsBelowMinimum = enteredPoints > 0 && enteredPoints < loyaltySettings.redemptionMinimum;
  const pointsToRedeem = pointsBelowMinimum ? 0 : enteredPoints;
  const pointsDiscountCents = Math.min(
    Math.round(pointsToRedeem * loyaltySettings.redemptionValue * 100),
    maxDiscountCents,
    subtotalCents
  );
  const pointsDiscountAmount = pointsDiscountCents / 100;

  // Points redemption functions
  const handlePointsRedemption = (points: number) => {
    const wholePoints = Number.isFinite(points) ? Math.trunc(points) : 0;
    setRequestedPoints(Math.min(Math.max(wholePoints, 0), maxRedeemablePoints));
    setUseAllPoints(false);
  };

  const handleUseAllPoints = () => {
    if (useAllPoints) {
      setRequestedPoints(0);
      setUseAllPoints(false);
    } else {
      setRequestedPoints(maxRedeemablePoints);
      setUseAllPoints(true);
    }
  };

  // Calculate fees based on order type - only one fee applies
  const deliveryFee = orderType === 'delivery' ? orderSettings.deliveryFee : 0;
  const shippingFee = orderType === 'shipping' ? orderSettings.shippingFee : 0;
  const finalTotal = (subtotalCents + toCents(deliveryFee) + toCents(shippingFee) - pointsDiscountCents) / 100;

  // Validate minimum order value - only for delivery orders
  const minimumOrderCents = toCents(orderSettings.minimumOrderValue);
  const meetsMinimumOrder = orderType !== 'delivery' || subtotalCents >= minimumOrderCents;

  const canSubmit = meetsMinimumOrder && !pointsBelowMinimum && !isSubmitting;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;

    const checkoutData: CheckoutData = {
      paymentMethod,
      orderType,
      deliveryAddress: (orderType === 'delivery' || orderType === 'shipping') ? address : undefined,
      pickupLocationId: orderType === 'pickup' ? selectedPickupLocationId : undefined,
      contactName: contactName.trim(),
      contactPhone: contactPhone.trim(),
      orderNotes,
      pointsToRedeem,
      pointsDiscountAmount,
      useAllPoints
    };

    onSubmit(checkoutData);
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6">
      {/* Cart Items */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Package className="h-5 w-5" />
            Your Items ({state.itemCount})
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {state.items.map((item) => (
            <div key={cartItemKey(item)} className="flex gap-3 p-3 bg-muted/50 rounded-lg">
              <img
                src={item.product.image}
                alt={item.product.name}
                loading="lazy"
                decoding="async"
                className="w-12 h-12 object-cover rounded"
              />
              <div className="flex-1 min-w-0">
                <h4 className="font-medium truncate">{item.product.name}</h4>
                {item.product.category && (
                  <p className="text-sm text-muted-foreground">{item.product.category}</p>
                )}
                
                {/* Show selected variant information */}
                {item.product.selectedAttributes && Object.keys(item.product.selectedAttributes).length > 0 && (
                  <div className="mt-1 flex flex-wrap gap-1">
                    {Object.entries(item.product.selectedAttributes).map(([key, value]) => (
                      <span key={key} className="inline-flex items-center px-1.5 py-0.5 rounded text-xs bg-background border">
                        {key}: {value}
                      </span>
                    ))}
                  </div>
                )}
                
                {/* Show variant SKU if available */}
                {item.product.variantSku && (
                  <p className="text-xs text-muted-foreground mt-1">SKU: {item.product.variantSku}</p>
                )}
              </div>
              <div className="text-right">
                <p className="font-medium">${(item.product.price * item.quantity).toFixed(2)}</p>
                <p className="text-sm text-muted-foreground">Qty: {item.quantity}</p>
                <p className="text-xs text-muted-foreground">${item.product.price.toFixed(2)} each</p>
              </div>
            </div>
          ))}
        </CardContent>
      </Card>


      {/* Loyalty Points Section */}
      {loyaltySettings.enabled && (
        <Card className="border-yellow-200 bg-yellow-50/50">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-yellow-700">
              <Star className="h-5 w-5" />
              Loyalty Rewards
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {/* Points Available */}
            <div className="flex justify-between items-center">
              <div>
                <p className="font-medium">Available Points</p>
                <p className="text-sm text-muted-foreground">
                  Worth ${(customerPoints.availablePoints * loyaltySettings.redemptionValue).toFixed(2)} in rewards
                </p>
              </div>
              <Badge variant="secondary" className="text-lg px-3 py-1">
                {customerPoints.availablePoints}
              </Badge>
            </div>

            {/* Points to Earn */}
            {pointsToEarn > 0 && (
              <div className="bg-green-50 border border-green-200 rounded-lg p-3">
                <div className="flex items-center gap-2 text-green-700">
                  <Gift className="h-4 w-4" />
                  <span className="font-medium">You&apos;ll earn {pointsToEarn} points from this order!</span>
                </div>
                <p className="text-sm text-green-600 mt-1">
                  Points will be available when your order is completed (${(pointsToEarn * loyaltySettings.redemptionValue).toFixed(2)} reward value)
                </p>
              </div>
            )}

            {/* Points Redemption */}
            {canUsePoints && (
              <div className="space-y-3">
                <Label htmlFor="pointsToRedeem">Redeem Points (Min: {loyaltySettings.redemptionMinimum})</Label>
                <div className="flex gap-2">
                  <Input
                    id="pointsToRedeem"
                    type="number"
                    min="0"
                    max={maxRedeemablePoints}
                    value={enteredPoints}
                    onChange={(e) => handlePointsRedemption(parseInt(e.target.value) || 0)}
                    placeholder="0"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleUseAllPoints}
                    className="whitespace-nowrap"
                  >
                    {useAllPoints ? 'Clear' : 'Use Max'}
                  </Button>
                </div>
                {pointsToRedeem > 0 && (
                  <p className="text-sm text-green-600">
                    💰 You&apos;ll save ${pointsDiscountAmount.toFixed(2)} with {pointsToRedeem} points
                  </p>
                )}
                {pointsBelowMinimum && (
                  <p className="text-sm text-red-600">
                    Enter at least {loyaltySettings.redemptionMinimum} points to redeem, or 0 to keep your points.
                  </p>
                )}
                <p className="text-xs text-muted-foreground">
                  Max {loyaltySettings.maxRedemptionPercent}% of order value (${(maxDiscountCents / 100).toFixed(2)}): up to {maxRedeemablePoints} points on this order
                </p>
              </div>
            )}

            {!canUsePoints && customerPoints.availablePoints > 0 && (
              <div className="text-sm text-muted-foreground">
                {!hasEnoughPoints
                  ? `Need ${loyaltySettings.redemptionMinimum} points minimum to redeem`
                  : !meetsLoyaltyMinimumOrder
                  ? `Minimum order of $${loyaltySettings.minimumOrder.toFixed(2)} required for points redemption`
                  : maxPointsForOrder <= 0
                  ? 'Points cannot be redeemed on this order'
                  : `At most ${maxPointsForOrder} points can be used on this order, and the minimum redemption is ${loyaltySettings.redemptionMinimum} points. Add more items to redeem points.`
                }
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Order Type Selection */}
      <Card>
        <CardHeader>
          <CardTitle>Order Type</CardTitle>
          {(!deliveryStatus.enabled || !shippingStatus.enabled) && (
            <p className="text-sm text-muted-foreground mt-1">
              {!deliveryStatus.enabled && !shippingStatus.enabled 
                ? 'Only pickup is currently available'
                : !deliveryStatus.enabled 
                ? 'Delivery is currently unavailable'
                : 'Shipping is currently unavailable'
              }
            </p>
          )}
        </CardHeader>
        <CardContent>
          <RadioGroup value={orderType} onValueChange={(value) => setOrderType(value as 'delivery' | 'pickup' | 'shipping')}>            {/* Pickup option - always available - moved to top as default */}
            <div className="flex items-center space-x-2 p-2 rounded-md transition-colors hover:bg-gray-50">
              <RadioGroupItem value="pickup" id="pickup" />
              <Label htmlFor="pickup" className="flex items-center gap-2 cursor-pointer">
                <Store className="h-4 w-4" />
                Pickup
              </Label>
            </div>
            {/* Delivery option - show only if enabled or show as disabled */}
            <div className={`flex items-center space-x-2 p-2 rounded-md transition-colors ${
              !deliveryStatus.enabled ? 'bg-gray-50 opacity-60' : 'hover:bg-gray-50'
            }`}>
              <RadioGroupItem 
                value="delivery" 
                id="delivery" 
                disabled={!deliveryStatus.enabled}
              />
              <Label 
                htmlFor="delivery" 
                className={`flex items-center gap-2 ${
                  !deliveryStatus.enabled ? 'text-muted-foreground cursor-not-allowed' : 'cursor-pointer'
                }`}
              >
                <Truck className={`h-4 w-4 ${
                  !deliveryStatus.enabled ? 'text-gray-400' : ''
                }`} />
                Delivery
                {!deliveryStatus.enabled && (
                  <span className="text-xs text-red-500 ml-1 font-medium">(Disabled)</span>
                )}
              </Label>
            </div>
            {/* Shipping option - show only if enabled or show as disabled */}
            <div className={`flex items-center space-x-2 p-2 rounded-md transition-colors ${
              !shippingStatus.enabled ? 'bg-gray-50 opacity-60' : 'hover:bg-gray-50'
            }`}>
              <RadioGroupItem 
                value="shipping" 
                id="shipping" 
                disabled={!shippingStatus.enabled}
              />
              <Label 
                htmlFor="shipping" 
                className={`flex items-center gap-2 ${
                  !shippingStatus.enabled ? 'text-muted-foreground cursor-not-allowed' : 'cursor-pointer'
                }`}
              >
                <Package2 className={`h-4 w-4 ${
                  !shippingStatus.enabled ? 'text-gray-400' : ''
                }`} />
                Shipping
                {!shippingStatus.enabled && (
                  <span className="text-xs text-red-500 ml-1 font-medium">(Disabled)</span>
                )}
              </Label>
            </div>
          </RadioGroup>
          {/* Show delivery status message if delivery is disabled and selected */}
          {!deliveryStatus.enabled && orderType === 'delivery' && (
            <div className="mt-3 p-3 bg-red-50 border border-red-200 rounded-lg">
              <p className="text-red-600 text-sm">{deliveryStatus.message}</p>
            </div>
          )}
          {/* Show shipping status message if shipping is disabled and selected */}
          {!shippingStatus.enabled && orderType === 'shipping' && (
            <div className="mt-3 p-3 bg-red-50 border border-red-200 rounded-lg">
              <p className="text-red-600 text-sm">{shippingStatus.message}</p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Pickup Location Selection */}
      {orderType === 'pickup' && (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <MapPin className="h-5 w-5" />
              Select Pickup Location
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {pickupLocations.length > 0 ? (
              <RadioGroup value={selectedPickupLocationId} onValueChange={setSelectedPickupLocationId}>
                {pickupLocations.map((location) => (
                  <div key={location.id} className="flex items-start space-x-3 p-3 border rounded-lg hover:bg-muted/50">
                    <RadioGroupItem value={location.id} id={location.id} className="mt-1" />
                    <div className="flex-1">
                      <Label htmlFor={location.id} className="font-medium cursor-pointer">
                        {location.name}
                      </Label>
                      <p className="text-sm text-muted-foreground mt-1">{location.address}</p>
                      {location.instructions && (
                        <p className="text-sm text-blue-600 mt-1 flex items-center gap-1">
                          <MapPin className="h-3 w-3" />
                          {location.instructions}
                        </p>
                      )}
                    </div>
                  </div>
                ))}
              </RadioGroup>
            ) : (
              <div className="text-center py-8 text-muted-foreground">
                <Store className="h-12 w-12 mx-auto mb-3 opacity-50" />
                <p>No pickup locations available at this time.</p>
                <p className="text-sm">Please select delivery instead.</p>
              </div>
            )}
          </CardContent>
        </Card>
      )}

      {/* Customer Information */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <User className="h-5 w-5" />
            Customer Information
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label htmlFor="name">Full Name *</Label>
            <Input
              id="name"
              required
              maxLength={200}
              autoComplete="name"
              value={contactName}
              onChange={(e) => setContactName(e.target.value)}
              placeholder="John Doe"
            />
          </div>
          {accountEmail && (
            <div>
              <Label htmlFor="email">Email Address</Label>
              <div className="relative">
                <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                <Input
                  id="email"
                  type="email"
                  className="pl-10 bg-gray-100 cursor-not-allowed"
                  value={accountEmail}
                  readOnly
                />
              </div>
            </div>
          )}
          <div>
            <Label htmlFor="phone">Phone Number *</Label>
            <div className="relative">
              <Phone className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
              <Input
                id="phone"
                type="tel"
                required
                minLength={5}
                maxLength={20}
                pattern="[+0-9\(\)\-\s.]{5,20}"
                title="Digits, spaces and + ( ) - . only"
                autoComplete="tel"
                className="pl-10"
                value={contactPhone}
                onChange={(e) => setContactPhone(e.target.value)}
                placeholder="+1 (555) 123-4567"
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Delivery/Shipping Address - Show for delivery and shipping orders */}
      {(orderType === 'delivery' || orderType === 'shipping') && (
        <Card>
        <CardHeader>
          <CardTitle className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              {orderType === 'delivery' ? (
                <Truck className="h-5 w-5" />
              ) : (
                <Package2 className="h-5 w-5" />
              )}
              {orderType === 'delivery' ? 'Delivery Address' : 'Shipping Address'}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowLocationPicker(!showLocationPicker)}
              className="flex items-center gap-2"
            >
              <MapPin className="h-4 w-4" />
              {showLocationPicker ? 'Manual Entry' : 'Use Map'}
            </Button>
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {showLocationPicker ? (
            <div className="space-y-4">
              {address.latitude && address.longitude && (
                <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-sm">
                  <div className="font-medium text-green-700 mb-1 flex items-center gap-2">
                    <MapPin className="h-4 w-4" />
                    Using Your Saved Location
                  </div>
                  <div className="text-green-600">{address.street}</div>
                  {address.city && <div className="text-green-600">{address.city}, {address.state} {address.zipCode}</div>}
                  <div className="text-green-500 text-xs mt-1">
                    Coordinates: {address.latitude?.toFixed(6)}, {address.longitude?.toFixed(6)}
                  </div>
                </div>
              )}
              <GoogleMapsLocationPicker
                onLocationSelect={handleLocationSelect}
                initialAddress={address.street + (address.city ? `, ${address.city}` : '') + (address.state ? `, ${address.state}` : '') + (address.zipCode ? ` ${address.zipCode}` : '')}
                initialLatitude={address.latitude}
                initialLongitude={address.longitude}
                height="350px"
                required={true}
              />
            </div>
          ) : (
            <>
              {address.latitude && address.longitude && (
                <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-sm">
                  <div className="font-medium text-green-700 mb-1 flex items-center gap-2">
                    <MapPin className="h-4 w-4" />
                    Using Your Saved Location
                  </div>
                  <div className="text-green-600">GPS coordinates available for accurate delivery</div>
                </div>
              )}
              <div>
                <Label htmlFor="street">Street Address *</Label>
                <Input
                  id="street"
                  required
                  value={address.street}
                  onChange={(e) => setAddress((previous) => ({ ...previous, street: e.target.value }))}
                  placeholder="123 Main St"
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label htmlFor="city">City</Label>
                  <Input
                    id="city"
                    value={address.city}
                    onChange={(e) => setAddress((previous) => ({ ...previous, city: e.target.value }))}
                    placeholder="New York"
                  />
                </div>
                <div>
                  <Label htmlFor="state">State</Label>
                  <Input
                    id="state"
                    value={address.state}
                    onChange={(e) => setAddress((previous) => ({ ...previous, state: e.target.value }))}
                    placeholder="NY"
                  />
                </div>
              </div>
              <div>
                <Label htmlFor="zipCode">ZIP Code</Label>
                <Input
                  id="zipCode"
                  value={address.zipCode}
                  onChange={(e) => setAddress((previous) => ({ ...previous, zipCode: e.target.value }))}
                  placeholder="10001"
                />
              </div>
            </>
          )}
          <div>
            <Label htmlFor="instructions">Delivery Instructions</Label>
            <Textarea
              id="instructions"
              value={address.instructions}
              onChange={(e) => setAddress((previous) => ({ ...previous, instructions: e.target.value }))}
              placeholder="Leave at door, ring bell, etc."
            />
          </div>
        </CardContent>
      </Card>
      )}

      {/* Payment Method */}
      <Card>
        <CardHeader>
          <CardTitle>Payment Method</CardTitle>
        </CardHeader>
        <CardContent>
          <RadioGroup value={paymentMethod} onValueChange={(value) => setPaymentMethod(value as 'cod')}>
            <div className="flex items-center space-x-2">
              <RadioGroupItem value="cod" id="cod" />
              <Label htmlFor="cod">Cash on Delivery</Label>
            </div>
          </RadioGroup>
        </CardContent>
      </Card>

      {/* Order Notes 
      <Card>
        <CardHeader>
          <CardTitle>Order Notes (Optional)</CardTitle>
        </CardHeader>
        <CardContent>
          <Textarea
            value={orderNotes}
            onChange={(e) => setOrderNotes(e.target.value)}
            placeholder="Any special instructions for your order..."
          />
        </CardContent>
      </Card>*/}

      {/* Order Summary - Moved before Submit Button */}
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <DollarSign className="h-5 w-5" />
            Order Summary
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex justify-between">
            <span>Subtotal</span>
            <span>${subtotal.toFixed(2)}</span>
          </div>
          {deliveryFee > 0 && (
            <div className="flex justify-between">
              <span>Delivery Fee</span>
              <span>${deliveryFee.toFixed(2)}</span>
            </div>
          )}
          {shippingFee > 0 && orderType === 'shipping' && (
            <div className="flex justify-between">
              <span>Shipping Fee</span>
              <span>${shippingFee.toFixed(2)}</span>
            </div>
          )}
          <div className="flex justify-between">
            <span>Tax</span>
            <span>$0.00</span>
          </div>
          {pointsDiscountAmount > 0 && (
            <div className="flex justify-between text-green-600">
              <span>Points Discount (-{pointsToRedeem} pts)</span>
              <span>-${pointsDiscountAmount.toFixed(2)}</span>
            </div>
          )}
          <div className="border-t pt-2">
            <div className="flex justify-between font-bold text-lg">
              <span>Total</span>
              <span>${finalTotal.toFixed(2)}</span>
            </div>
          </div>
          {!meetsMinimumOrder && orderType === 'delivery' && orderSettings.minimumOrderValue > 0 && (
            <div className="bg-red-50 border border-red-200 rounded-lg p-3 mt-4">
              <p className="text-red-700 text-sm font-medium">
                Minimum order value for delivery: ${orderSettings.minimumOrderValue.toFixed(2)}
              </p>
              <p className="text-red-600 text-xs mt-1">
                Add ${((minimumOrderCents - subtotalCents) / 100).toFixed(2)} more to proceed
              </p>
            </div>
          )}
        </CardContent>
      </Card>

      {/* Why the last attempt was refused */}
      {submitError && !isSubmitting && (
        <div className="bg-red-50 border border-red-200 rounded-lg p-3" role="alert">
          <p className="text-red-700 text-sm font-medium">{submitError}</p>
        </div>
      )}

      {/* Submit Button */}
      <Button 
        type="submit" 
        className="w-full" 
        size="lg"
        disabled={!canSubmit}
      >
        {isSubmitting ? (
          'Processing your order...'
        ) : pointsBelowMinimum ? (
          `Minimum redemption: ${loyaltySettings.redemptionMinimum} points`
        ) : meetsMinimumOrder ? (
          <>
            Place Order - ${finalTotal.toFixed(2)}
            {pointsToEarn > 0 && (
              <span className="ml-2 text-xs">
                (+{pointsToEarn} pts)
              </span>
            )}
          </>
        ) : (
          `Minimum order: $${orderSettings.minimumOrderValue.toFixed(2)}`
        )}
      </Button>
    </form>
  );
}