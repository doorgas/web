'use client'

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Check, MapPin, Star, Package } from 'lucide-react';
import { Header } from '@/components/layout/Header';
import { MobileNav } from '@/components/layout/MobileNav';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';

interface OrderData {
  orderId: string;
  total: number;
  originalTotal?: number;
  pointsRedeemed?: number;
  pointsDiscount?: number;
  pointsEarned?: number;
  paymentMethod: string;
  orderNotes: string;
  deliveryAddress?: {
    street: string;
    city: string;
    state: string;
    zipCode: string;
    instructions?: string;
  };
  items?: {
    product: {
      id: string;
      name: string;
      image: string;
      price: number;
      category: string;
      selectedAttributes?: { [key: string]: string };
      variantSku?: string;
    };
    quantity: number;
  }[];
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isAmount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/** Whatever is in localStorage is only shown if it has the shape this page renders. */
function parseStoredOrder(raw: string): OrderData | null {
  const data: unknown = JSON.parse(raw);
  if (!isRecord(data) || !isAmount(data.total)) return null;

  const items = Array.isArray(data.items)
    ? data.items.filter(
        (item): item is NonNullable<OrderData['items']>[number] =>
          isRecord(item) &&
          isRecord(item.product) &&
          typeof item.product.name === 'string' &&
          isAmount(item.product.price) &&
          isAmount(item.quantity)
      )
    : undefined;

  return {
    orderId: typeof data.orderId === 'string' ? data.orderId : '',
    total: data.total,
    originalTotal: isAmount(data.originalTotal) ? data.originalTotal : undefined,
    pointsRedeemed: isAmount(data.pointsRedeemed) ? data.pointsRedeemed : 0,
    pointsDiscount: isAmount(data.pointsDiscount) ? data.pointsDiscount : 0,
    pointsEarned: isAmount(data.pointsEarned) ? data.pointsEarned : undefined,
    paymentMethod: typeof data.paymentMethod === 'string' ? data.paymentMethod : 'cod',
    orderNotes: typeof data.orderNotes === 'string' ? data.orderNotes : '',
    deliveryAddress: isRecord(data.deliveryAddress)
      ? (data.deliveryAddress as OrderData['deliveryAddress'])
      : undefined,
    items,
  };
}

export default function ThankYouPage() {
  const router = useRouter();
  const [orderData, setOrderData] = useState<OrderData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loyaltySettings, setLoyaltySettings] = useState({
    enabled: false,
    redemptionValue: 0.01, // Default: 1 point = $0.01
    earningRate: 1
  });
  const [loadingSettings, setLoadingSettings] = useState(true);

  useEffect(() => {
    // Get order data from localStorage or URL params
    try {
      const savedOrderData = localStorage.getItem('lastOrder');
      if (savedOrderData) {
        const data = parseStoredOrder(savedOrderData);
        if (data) {
          setOrderData(data);
        }
        // Clear the saved order data after loading
        localStorage.removeItem('lastOrder');
      }
    } catch (error) {
      console.error('Error loading order data:', error);
    }
    
    // Set loading to false after attempting to load data
    setIsLoading(false);

    // The cart is emptied by the checkout page when the order is placed, not
    // here: opening this page from history or a bookmark must not empty a cart.
  }, []); // Empty dependency array - only run once on mount

  // Fetch loyalty settings
  useEffect(() => {
    const fetchLoyaltySettings = async () => {
      try {
        const response = await fetch('/api/loyalty/settings');
        if (response.ok) {
          const data = await response.json();
          if (data.success) {
            setLoyaltySettings(data.settings);
          }
        }
      } catch (error) {
        console.error('Error fetching loyalty settings:', error);
      } finally {
        setLoadingSettings(false);
      }
    };

    fetchLoyaltySettings();
  }, []);

  // Redirect to home if no order data after 2 seconds
  useEffect(() => {
    if (!orderData) {
      const timer = setTimeout(() => {
        router.push('/');
      }, 2000);
      return () => clearTimeout(timer);
    }
  }, [orderData, router]);

  // Calculate loyalty points earned based on order subtotal
  const baseAmount = orderData ? (orderData.originalTotal || orderData.total) : 0;
  // Prefer the number of points the server actually booked for this order.
  const loyaltyPointsEarned = !loyaltySettings.enabled
    ? 0
    : typeof orderData?.pointsEarned === 'number'
      ? orderData.pointsEarned
      : Math.floor(baseAmount * loyaltySettings.earningRate);
  const pointsRedeemed = orderData?.pointsRedeemed || 0;
  const pointsDiscount = orderData?.pointsDiscount || 0;
  
  // Calculate total reward amount based on points earned
  const rewardAmount = loyaltyPointsEarned * loyaltySettings.redemptionValue;

  const handleTrackOrder = () => {
    router.push('/orders');
  };

  if (isLoading) {
    return (
      <div className="min-h-screen bg-background pb-20">
        <Header title="Order Confirmation" />
        
        <main className="container mx-auto px-4 py-6 max-w-2xl">
          <div className="text-center py-12 space-y-4">
            <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto"></div>
            <p className="text-muted-foreground">Loading order details...</p>
          </div>
        </main>
      </div>
    );
  }

  if (!orderData) {
    return (
      <div className="min-h-screen bg-background pb-20">
        <Header title="Order Confirmation" />
        
        <main className="container mx-auto px-4 py-6 max-w-2xl">
          <div className="text-center py-12 space-y-4">
            <div className="w-16 h-16 bg-muted rounded-full flex items-center justify-center mx-auto">
              <Package className="h-8 w-8 text-muted-foreground" />
            </div>
            <div>
              <h2 className="text-2xl font-bold">No Order Found</h2>
              <p className="text-muted-foreground">We couldn&apos;t find your order details.</p>
            </div>
            <Button onClick={() => router.push('/orders')} className="mt-4">
              View Your Orders
            </Button>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background pb-20">
      <Header title="Order Confirmation" />
      
      <main className="container mx-auto px-4 py-6 max-w-2xl space-y-6">
        {/* Success Message */}
        <Card className="border-success/20 bg-success/5">
          <CardContent className="pt-6">
            <div className="text-center space-y-4">
              <div className="w-16 h-16 bg-success rounded-full flex items-center justify-center mx-auto">
                <Check className="h-8 w-8 text-success-foreground" />
              </div>
              <div>
                <h2 className="text-2xl font-bold text-success">Order Confirmed!</h2>
                {orderData?.orderId && (
                  <p className="text-muted-foreground">Order #{orderData.orderId}</p>
                )}
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Loyalty Points */}
        {!loadingSettings && loyaltySettings.enabled && (loyaltyPointsEarned > 0 || pointsRedeemed > 0) && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Star className="h-5 w-5 text-yellow-500" />
                Loyalty Rewards
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex justify-between items-center">
                <div>
                  {loyaltyPointsEarned > 0 && (
                    <>
                      <p className="font-semibold text-lg">+{loyaltyPointsEarned} Points Earned!</p>
                      <p className="text-sm text-muted-foreground">Points can be redeemed after order completion</p>
                    
                    </>
                  )}
                  {pointsRedeemed > 0 && (
                    <div className="mt-2">
                      <p className="font-semibold text-lg text-purple-600">-{pointsRedeemed} Points Redeemed</p>
                      <p className="text-sm text-muted-foreground">Saved ${pointsDiscount.toFixed(2)}</p>
                    </div>
                  )}
                </div>
                {loyaltyPointsEarned > 0 && (
                  <Badge className="text-lg px-3 py-1 bg-success text-success-foreground">
                    ${rewardAmount.toFixed(2)} in rewards
                  </Badge>
                )}
              </div>
            </CardContent>
          </Card>
        )}

        {/* Order Items */}
        {orderData.items && orderData.items.length > 0 && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Package className="h-5 w-5" />
                Your Items ({orderData.items.length})
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              {orderData.items.map((item, index) => (
                <div key={index} className="flex gap-3 p-3 bg-muted/50 rounded-lg">
                  <img
                    src={item.product.image}
                    alt={item.product.name}
                    loading="lazy"
                    decoding="async"
                    className="w-12 h-12 object-cover rounded"
                  />
                  <div className="flex-1 min-w-0">
                    <h4 className="font-medium truncate">{item.product.name}</h4>
                    <p className="text-sm text-muted-foreground">{item.product.category}</p>
                    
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
        )}

        {/* Order Details */}
        {orderData && (
          <Card>
            <CardHeader>
              <CardTitle>Order Details</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              {orderData.originalTotal !== undefined && Math.round(orderData.originalTotal * 100) !== Math.round(orderData.total * 100) && (
                <div className="flex justify-between">
                  <span>Subtotal:</span>
                  <span>${orderData.originalTotal.toFixed(2)}</span>
                </div>
              )}
              {pointsDiscount > 0 && (
                <div className="flex justify-between text-purple-600">
                  <span>Points Discount ({pointsRedeemed} pts):</span>
                  <span>-${pointsDiscount.toFixed(2)}</span>
                </div>
              )}
              <div className="flex justify-between">
                <span className="">Total Amount:</span>
                <span className="font-semibold">${orderData.total.toFixed(2)}</span>
              </div>
              <div className="flex justify-between">
                <span>Payment Method:</span>
                <span className="capitalize">{orderData.paymentMethod === 'cod' ? 'Cash on Delivery' : orderData.paymentMethod}</span>
              </div>
              {orderData.orderNotes && (
                <div>
                  <span className="font-medium">Order Notes:</span>
                  <p className="text-sm text-muted-foreground mt-1">{orderData.orderNotes}</p>
                </div>
              )}
            </CardContent>
          </Card>
        )}

        {/* Delivery Address */}
        {orderData?.deliveryAddress && (
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <MapPin className="h-5 w-5" />
                Delivery Address
              </CardTitle>
            </CardHeader>
            <CardContent>
              <div className="space-y-1">
                <p>{orderData.deliveryAddress?.street || 'Address not available'}</p>
                <p>
                  {orderData.deliveryAddress?.city || 'City'}, {orderData.deliveryAddress?.state || 'State'} {orderData.deliveryAddress?.zipCode || ''}
                </p>
                {orderData.deliveryAddress?.instructions && (
                  <p className="text-sm text-muted-foreground">
                    Instructions: {orderData.deliveryAddress.instructions}
                  </p>
                )}
              </div>
            </CardContent>
          </Card>
        )}

        {/* Confirmation Button */}
        <Button 
          onClick={handleTrackOrder} 
          size="lg" 
          className="w-full" 
          variant="premium"
        >
          Go To My Orders
        </Button>

        {/* Next Steps */}
        <Card>
          <CardContent className="pt-6">
            <div className="text-center space-y-2">
              <h3 className="font-semibold">What&apos;s Next?</h3>
              <div className="text-sm text-muted-foreground space-y-1">
                <p>• Your order is being prepared</p>
                <p>• A delivery driver will be assigned shortly</p>
                <p>• You&apos;ll receive updates via notifications</p>
                <p>• Track your order in the Orders section</p>
              </div>
            </div>
          </CardContent>
        </Card>
      </main>
      <MobileNav />
    </div>
  );
}