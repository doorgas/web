'use client'

import React, { useState, useEffect, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import { MapPin, Phone, MessageCircle, Clock, Navigation } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

interface OrderItem {
  id: string;
  productName: string;
  quantity: number;
  price: number;
  totalPrice: number;
  // Variation information (customer-controlled data: render defensively)
  selectedAttributes?: { [key: string]: unknown };
  variantSku?: string;
  productImage?: string;
}

interface DriverOrder {
  id: string;
  orderNumber: string;
  userId: string;
  orderType?: 'delivery' | 'pickup';
  items: OrderItem[];
  total: number;
  status: 'pending' | 'confirmed' | 'preparing' | 'out_for_delivery' | 'delivered' | 'completed' | 'cancelled';
  deliveryStatus: 'pending' | 'assigned' | 'out_for_delivery' | 'delivered' | 'failed';
  paymentMethod: 'cod' | 'gateway';
  paymentStatus: string;
  orderNotes?: string;
  deliveryAddress: {
    street: string;
    city: string;
    state: string;
    zipCode: string;
    instructions?: string;
    latitude?: number;
    longitude?: number;
  };
  pickupLocation?: {
    id: string;
    name: string;
    address: string;
    instructions?: string;
  };
  createdAt: string;
  eta?: string;
  customerName?: string;
  customerPhone?: string;
}

type DeliveryStatus = DriverOrder['deliveryStatus'];
type UpdateKind = 'status' | 'eta';

interface DeliveryListProps {
  session: { user?: { id?: string | null } | null } | null;
}

function getDeliveryStatusColor(status: string) {
  switch (status) {
    case 'assigned': return 'bg-blue-100 text-blue-800';
    case 'out_for_delivery': return 'bg-orange-100 text-orange-800';
    case 'delivered': return 'bg-green-100 text-green-800';
    case 'failed': return 'bg-red-100 text-red-800';
    default: return 'bg-gray-100 text-gray-800';
  }
}

function formatStatus(status: string) {
  return status.split('_').map(word => 
    word.charAt(0).toUpperCase() + word.slice(1)
  ).join(' ');
}

function getNextDeliveryStatus(currentStatus: DeliveryStatus): DeliveryStatus | null {
  switch (currentStatus) {
    case 'assigned': return 'out_for_delivery';
    case 'out_for_delivery': return 'delivered';
    default: return null;
  }
}

function formatDateTime(dateString: string) {
  const date = new Date(dateString);
  const options: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true
  };
  return date.toLocaleDateString('en-US', options).replace(',', ' at');
}

function formatMoney(amount: unknown) {
  const value = typeof amount === 'number' ? amount : Number(amount);
  return (Number.isFinite(value) ? value : 0).toFixed(2);
}

/**
 * Variation attributes come from customer-controlled order data: only
 * primitive values are shown, always as text, so an unexpected object can
 * never break rendering.
 */
function attributeEntries(attributes: unknown): [string, string][] {
  if (typeof attributes !== 'object' || attributes === null || Array.isArray(attributes)) return [];
  const entries: [string, string][] = [];
  for (const [key, value] of Object.entries(attributes as Record<string, unknown>)) {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      entries.push([key, String(value)]);
    }
  }
  return entries;
}

interface OrderCardProps {
  order: DriverOrder;
  isUpdatingStatus: boolean;
  isUpdatingEta: boolean;
  onUpdateStatus: (orderId: string, newStatus: DeliveryStatus, eta: string | undefined, kind: UpdateKind) => void;
  onStartChat: (customerId: string, orderId: string) => void;
  onNavigate: (deliveryAddress: DriverOrder['deliveryAddress']) => void;
}

// Declared at module scope (not inside DeliveryList) so a card keeps its
// identity, and with it the ETA being typed, when the list re-renders.
const OrderCard = React.memo(function OrderCard({
  order,
  isUpdatingStatus,
  isUpdatingEta,
  onUpdateStatus,
  onStartChat,
  onNavigate,
}: OrderCardProps) {
  // The ETA being typed lives in the card, so typing does not re-render the list
  const [localEta, setLocalEta] = useState('');
  const nextStatus = getNextDeliveryStatus(order.deliveryStatus);

  return (
    <Card className="mb-4">
      <CardHeader className="pb-3">
        <div className="flex justify-between items-start">
          <div>
            <CardTitle className="text-lg">Order #{order.orderNumber}</CardTitle>
            <p className="text-sm text-muted-foreground">
              {formatDateTime(order.createdAt)} • ${formatMoney(order.total)}
            </p>
            {order.eta && (
              <div className="flex items-center gap-1 text-sm text-muted-foreground mt-1">
                <Clock className="h-4 w-4" />
                ETA: {order.eta}
              </div>
            )}
          </div>
          <Badge className={getDeliveryStatusColor(order.deliveryStatus)}>
            {formatStatus(order.deliveryStatus)}
          </Badge>
        </div>
      </CardHeader>
      
      <CardContent className="space-y-4">
        {/* Customer Info */}
        <div className="flex justify-between items-center p-3 bg-accent rounded-lg">
          <div>
            <p className="font-medium">{order.customerName || 'Customer'}</p>
            {order.customerPhone && (
              <p className="text-sm text-muted-foreground">{order.customerPhone}</p>
            )}
          </div>
          {order.deliveryStatus !== 'delivered' && (
            <div className="flex gap-2">
              <Button 
                size="sm" 
                variant="outline"
                onClick={() => onStartChat(order.userId, order.id)}
              >
                <MessageCircle className="h-4 w-4" />
              </Button>
              <Button size="sm" variant="outline">
                <Phone className="h-4 w-4" />
              </Button>
              <Button 
                size="sm" 
                variant="outline"
                onClick={() => onNavigate(order.deliveryAddress)}
                title="Navigate to delivery address"
              >
                <Navigation className="h-4 w-4" />
              </Button>
            </div>
          )}
        </div>

        {/* Address - Delivery or Pickup Location */}
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <MapPin className="h-4 w-4 text-muted-foreground" />
            <span className="font-medium">
              {order.orderType === 'pickup' ? 'Pickup Location' : 'Delivery Address'}
            </span>
            {order.orderType === 'pickup' && (
              <Badge variant="outline" className="text-xs">
                Pickup
              </Badge>
            )}
          </div>
          <div className="text-sm text-muted-foreground pl-6">
            {order.orderType === 'pickup' && order.pickupLocation ? (
              <>
                <p className="font-medium">{order.pickupLocation.name}</p>
                <p>{order.pickupLocation.address}</p>
                {order.pickupLocation.instructions && (
                  <p className="mt-1 text-xs italic text-blue-600">
                    Instructions: {order.pickupLocation.instructions}
                  </p>
                )}
              </>
            ) : (
              <>
                <p>{order.deliveryAddress.street}</p>
                <p>{order.deliveryAddress.city}, {order.deliveryAddress.state} {order.deliveryAddress.zipCode}</p>
                {order.deliveryAddress.instructions && (
                  <p className="mt-1 text-xs italic">Instructions: {order.deliveryAddress.instructions}</p>
                )}
              </>
            )}
          </div>
        </div>

        {/* Order Items */}
        <div className="space-y-2">
          <p className="text-sm font-medium">Items ({order.items.length})</p>
          <div className="space-y-2">
            {order.items.slice(0, 2).map((item) => (
              <div key={item.id} className="space-y-1">
                <div className="flex justify-between text-sm">
                  <span>{item.quantity}x {item.productName}</span>
                  <span>${formatMoney(item.totalPrice)}</span>
                </div>
                
                {/* Show selected variant information */}
                {attributeEntries(item.selectedAttributes).length > 0 && (
                  <div className="flex flex-wrap gap-1 ml-2">
                    {attributeEntries(item.selectedAttributes).map(([key, value]) => (
                      <span key={key} className="inline-flex items-center px-1.5 py-0.5 rounded text-xs bg-muted text-muted-foreground">
                        {key}: {value}
                      </span>
                    ))}
                  </div>
                )}
                
                {/* Show variant SKU if available */}
                {typeof item.variantSku === 'string' && item.variantSku && (
                  <p className="text-xs text-muted-foreground ml-2">SKU: {item.variantSku}</p>
                )}
              </div>
            ))}
            {order.items.length > 2 && (
              <p className="text-sm text-muted-foreground">
                +{order.items.length - 2} more items
              </p>
            )}
          </div>
        </div>

        {/* Order Notes */}
        {order.orderNotes && (
          <div className="text-sm">
            <span className="font-medium">Notes: </span>
            <span className="text-muted-foreground">{order.orderNotes}</span>
          </div>
        )}

        {/* ETA Input */}
        {order.deliveryStatus === 'out_for_delivery' && (
          <div className="space-y-2">
            <Label htmlFor={`eta-${order.id}`}>Update ETA</Label>
            <div className="flex gap-2">
              <Input
                id={`eta-${order.id}`}
                type="text"
                value={localEta}
                onChange={(e) => {
                  setLocalEta(e.target.value);
                }}
                placeholder="e.g., 5:30 PM"
                maxLength={50}
                className="flex-1"
                disabled={isUpdatingEta}
              />
              <Button 
                size="sm" 
                variant="outline"
                onClick={() => onUpdateStatus(order.id, order.deliveryStatus, localEta, 'eta')}
                disabled={isUpdatingEta || !localEta.trim()}
              >
                {isUpdatingEta ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-current mr-1"></div>
                    Updating...
                  </>
                ) : (
                  <>
                    <Clock className="h-4 w-4 mr-1" />
                    Update
                  </>
                )}
              </Button>
            </div>
          </div>
        )}

        {/* Action Buttons */}
        {order.deliveryStatus !== 'delivered' && order.deliveryStatus !== 'failed' && (
          <div className="flex gap-2 pt-2">
            {nextStatus && (
              <Button 
                size="sm" 
                onClick={() => onUpdateStatus(order.id, nextStatus, localEta, 'status')}
                className="flex-1"
                disabled={isUpdatingStatus}
              >
                {isUpdatingStatus ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-current mr-1"></div>
                    Updating...
                  </>
                ) : (
                  <>
                    <Clock className="h-4 w-4 mr-1" />
                    Mark as {formatStatus(nextStatus)}
                  </>
                )}
              </Button>
            )}
            {order.deliveryStatus === 'out_for_delivery' && (
              <Button 
                size="sm" 
                variant="destructive"
                onClick={() => onUpdateStatus(order.id, 'failed', undefined, 'status')}
                disabled={isUpdatingStatus}
              >
                {isUpdatingStatus ? (
                  <>
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-current mr-1"></div>
                    Updating...
                  </>
                ) : (
                  'Mark Failed'
                )}
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
    );
});

export function DeliveryList({ session }: DeliveryListProps) {
  const router = useRouter();
  const userId = session?.user?.id;
  const [orders, setOrders] = useState<DriverOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [updatingStatus, setUpdatingStatus] = useState<{ [orderId: string]: boolean }>({});
  const [updatingEta, setUpdatingEta] = useState<{ [orderId: string]: boolean }>({});

  useEffect(() => {
    if (!userId) return;

    const controller = new AbortController();

    // The server identifies the driver from the session
    const fetchDriverOrders = async () => {
      try {
        const response = await fetch('/api/driver/orders', { signal: controller.signal });
        if (response.ok) {
          const data = await response.json();
          if (data.success && Array.isArray(data.orders)) {
            setOrders(data.orders);
          }
        }
      } catch (error) {
        if (controller.signal.aborted) return;
        console.error('Error fetching driver orders:', error);
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };

    fetchDriverOrders();
    return () => controller.abort();
  }, [userId]);

  const updateDeliveryStatus = useCallback(async (
    orderId: string,
    newStatus: DeliveryStatus,
    eta: string | undefined,
    kind: UpdateKind
  ) => {
    // Set loading state for the specific order
    const setUpdating = kind === 'eta' ? setUpdatingEta : setUpdatingStatus;
    setUpdating(prev => ({ ...prev, [orderId]: true }));

    try {
      const response = await fetch('/api/driver/delivery-status', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ 
          orderId, 
          deliveryStatus: newStatus,
          deliveryTime: eta?.trim() || undefined
        })
      });

      if (response.ok) {
        setOrders(prevOrders => prevOrders.map(order =>
          order.id === orderId ? { ...order, deliveryStatus: newStatus } : order
        ));
      }
    } catch (error) {
      console.error('Error updating delivery status:', error);
    } finally {
      // Clear loading state
      setUpdating(prev => ({ ...prev, [orderId]: false }));
    }
  }, []);

  const activeOrders = orders.filter(order => 
    ['assigned', 'out_for_delivery'].includes(order.deliveryStatus)
  );

  const completedOrders = orders.filter(order => 
    ['delivered', 'failed'].includes(order.deliveryStatus)
  );

  const handleStartChat = useCallback(async (customerId: string, orderId: string) => {
    try {
      // Create or get existing conversation (driver initiating chat with customer)
      const response = await fetch('/api/chat/conversations', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          customerId: customerId,      // Customer to chat with
          orderId,
        }),
      });

      if (response.ok) {
        const data = await response.json();
        router.push(`/chat/${data.conversation.id}`);
      } else {
        console.error('Failed to create conversation');
      }
    } catch (error) {
      console.error('Error starting chat:', error);
    }
  }, [router]);

  const handleNavigation = useCallback((deliveryAddress: DriverOrder['deliveryAddress']) => {
    let mapUrl = '';
    
    // Use coordinates if available, otherwise use address
    if (deliveryAddress.latitude && deliveryAddress.longitude) {
      const coords = `${deliveryAddress.latitude},${deliveryAddress.longitude}`;
      mapUrl = `https://www.google.com/maps/search/?api=1&query=${coords}`;
    } else {
      // Fallback to address if coordinates not available
      const address = `${deliveryAddress.street}, ${deliveryAddress.city}, ${deliveryAddress.state} ${deliveryAddress.zipCode}`;
      const encodedAddress = encodeURIComponent(address);
      mapUrl = `https://www.google.com/maps/search/?api=1&query=${encodedAddress}`;
    }
    
    // Detect if mobile device
    const isMobile = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent);
    
    if (isMobile) {
      // On mobile, try to open native app first, fallback to web
      const nativeUrl = deliveryAddress.latitude && deliveryAddress.longitude 
        ? `google.navigation:q=${deliveryAddress.latitude},${deliveryAddress.longitude}&mode=d`
        : `google.navigation:q=${encodeURIComponent(`${deliveryAddress.street}, ${deliveryAddress.city}, ${deliveryAddress.state} ${deliveryAddress.zipCode}`)}&mode=d`;
      
      // Try native app first
      window.location.href = nativeUrl;
      
      // Fallback to web after a short delay
      setTimeout(() => {
        window.open(mapUrl, '_blank', 'noopener,noreferrer');
      }, 1000);
    } else {
      // On desktop, open in new tab
      window.open(mapUrl, '_blank', 'noopener,noreferrer');
    }
  }, []);

  if (loading) {
    return (
      <div className="text-center py-12">
        <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
        <p className="text-muted-foreground">Loading deliveries...</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Delivery Stats */}
      <div className="grid grid-cols-2 gap-4">
        <Card>
          <CardContent className="pt-6 text-center">
            <div className="text-2xl font-bold text-primary">{activeOrders.length}</div>
            <p className="text-sm text-muted-foreground">Active Deliveries</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6 text-center">
            <div className="text-2xl font-bold text-green-600">{completedOrders.length}</div>
            <p className="text-sm text-muted-foreground">Completed Today</p>
          </CardContent>
        </Card>
      </div>

      {/* Orders Tabs */}
      <Tabs defaultValue="active" className="space-y-6">
        <TabsList className="grid w-full grid-cols-2">
          <TabsTrigger value="active" className="flex items-center gap-2">
            Active Orders ({activeOrders.length})
          </TabsTrigger>
          <TabsTrigger value="completed" className="flex items-center gap-2">
            Completed ({completedOrders.length})
          </TabsTrigger>
        </TabsList>
        
        <TabsContent value="active" className="space-y-4">
          {activeOrders.length > 0 ? (
            activeOrders.map(order => (
              <OrderCard
                key={order.id}
                order={order}
                isUpdatingStatus={!!updatingStatus[order.id]}
                isUpdatingEta={!!updatingEta[order.id]}
                onUpdateStatus={updateDeliveryStatus}
                onStartChat={handleStartChat}
                onNavigate={handleNavigation}
              />
            ))
          ) : (
            <Card>
              <CardContent className="pt-6 text-center py-12">
                <div className="text-6xl mb-4">🚗</div>
                <h3 className="text-lg font-semibold mb-2">No active deliveries</h3>
                <p className="text-muted-foreground">
                  Waiting for new orders...
                </p>
              </CardContent>
            </Card>
          )}
        </TabsContent>

        <TabsContent value="completed" className="space-y-4">
          {completedOrders.length > 0 ? (
            completedOrders.map(order => (
              <OrderCard
                key={order.id}
                order={order}
                isUpdatingStatus={!!updatingStatus[order.id]}
                isUpdatingEta={!!updatingEta[order.id]}
                onUpdateStatus={updateDeliveryStatus}
                onStartChat={handleStartChat}
                onNavigate={handleNavigation}
              />
            ))
          ) : (
            <Card>
              <CardContent className="pt-6 text-center py-12">
                <div className="text-6xl mb-4">📦</div>
                <h3 className="text-lg font-semibold mb-2">No completed deliveries</h3>
                <p className="text-muted-foreground">
                  Completed orders will appear here
                </p>
              </CardContent>
            </Card>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
}