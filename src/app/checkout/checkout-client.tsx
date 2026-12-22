'use client'

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Header } from '@/components/layout/Header';
import { MobileNav } from '@/components/layout/MobileNav';
import { CheckoutFormWithData } from '@/components/checkout/CheckoutFormWithData';
import { useCart } from '@/hooks/useCart';
import { toast } from '@/hooks/use-toast';
import { processCheckout } from './actions';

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

interface CustomerPoints {
  availablePoints: number;
  totalPointsEarned: number;
  totalPointsRedeemed: number;
}

export interface CheckoutData {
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
  /** Contact name and phone for this order (kept on the order, not on the account). */
  contactName?: string;
  contactPhone?: string;
  orderNotes: string;
  pointsToRedeem?: number;
  pointsDiscountAmount?: number;
  useAllPoints?: boolean;
}

/** Contact details and saved address of the signed-in customer (loaded on the server). */
export interface CheckoutProfile {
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

interface OrderSettings {
  minimumOrderValue: number;
  deliveryFee: number;
  shippingFee: number;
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

interface CheckoutClientPageProps {
  loyaltySettings: LoyaltySettings;
  customerPoints: CustomerPoints;
  orderSettings: OrderSettings;
  shippingStatus: ShippingStatus;
  deliveryStatus: DeliveryStatus;
  profile?: CheckoutProfile | null;
  user: {
    id: string;
    name?: string | null;
    email?: string | null;
  };
}

const PRICE_CHANGED_MESSAGE = 'Prices or fees have changed. Please review your order and try again.';
const GENERIC_FAILURE_MESSAGE = 'Something went wrong. Please try again.';

const toCents = (amount: number): number => Math.round(amount * 100);

export function CheckoutClientPage({ loyaltySettings, customerPoints, orderSettings, shippingStatus, deliveryStatus, profile }: CheckoutClientPageProps) {
  const router = useRouter();
  const { state, clearCart, updatePrices } = useCart();
  const [isProcessing, setIsProcessing] = useState(false);
  const [checkoutSuccess, setCheckoutSuccess] = useState(false);
  const [submitError, setSubmitError] = useState('');
  // Fees reported by the server when it refused an order because they changed.
  const [currentFees, setCurrentFees] = useState<{ deliveryFee?: number; shippingFee?: number }>({});
  const submittingRef = useRef(false);

  const effectiveOrderSettings: OrderSettings = {
    ...orderSettings,
    deliveryFee: currentFees.deliveryFee ?? orderSettings.deliveryFee,
    shippingFee: currentFees.shippingFee ?? orderSettings.shippingFee,
  };

  // Cart subtotal (no tax is charged)
  const subtotal = state.total;
  const total = subtotal;

  const cartIsEmpty = state.items.length === 0 && !state.isLoading;

  // Redirect to cart if empty (but not after successful checkout)
  useEffect(() => {
    if (cartIsEmpty && !checkoutSuccess && !submittingRef.current) {
      router.replace('/cart');
    }
  }, [cartIsEmpty, checkoutSuccess, router]);

  const handleCheckoutSubmit = async (data: CheckoutData) => {
    // One order per click: ignore further submits while one is in flight.
    if (submittingRef.current) return;
    submittingRef.current = true;
    setIsProcessing(true);
    setSubmitError('');

    let placed = false;

    try {
      // The total the customer is looking at, in whole cents. The server
      // calculates the real amounts itself and only uses this to detect that
      // prices or fees changed since the page was loaded.
      const deliveryFee = data.orderType === 'delivery' ? effectiveOrderSettings.deliveryFee : 0;
      const shippingFee = data.orderType === 'shipping' ? effectiveOrderSettings.shippingFee : 0;
      const expectedTotalCents =
        toCents(subtotal) + toCents(deliveryFee) + toCents(shippingFee) - toCents(data.pointsDiscountAmount || 0);

      // Only what is being ordered is sent: no names, prices or customer details.
      const items = state.items.map((item) => ({
        productId: item.product.id,
        variantId: item.product.variantId ?? null,
        quantity: item.quantity,
        selectedAttributes: item.product.selectedAttributes ?? {},
      }));

      const formData = new FormData();
      formData.append('items', JSON.stringify(items));
      formData.append('total', (expectedTotalCents / 100).toFixed(2));
      formData.append('paymentMethod', data.paymentMethod);
      formData.append('orderType', data.orderType);
      if (data.deliveryAddress) {
        formData.append('deliveryAddress', JSON.stringify(data.deliveryAddress));
      }
      if (data.pickupLocationId) {
        formData.append('pickupLocationId', data.pickupLocationId);
      }
      formData.append('contactName', data.contactName ?? '');
      formData.append('contactPhone', data.contactPhone ?? '');
      formData.append('orderNotes', data.orderNotes);
      formData.append('pointsToRedeem', String(data.pointsToRedeem || 0));

      // Process checkout via server action
      const result = await processCheckout(formData);

      if (result.success) {
        placed = true;

        // Save order data to localStorage for the thank you page
        const orderData = {
          orderId: result.orderNumber,
          total: result.total,
          originalTotal: result.totals.subtotal,
          pointsRedeemed: result.totals.pointsRedeemed,
          pointsDiscount: result.totals.pointsDiscount,
          pointsEarned: result.pointsEarned || 0,
          paymentMethod: data.paymentMethod,
          orderNotes: data.orderNotes,
          deliveryAddress: data.deliveryAddress,
          // Cart lines with variation data, as shown to the customer
          items: state.items.map((item) => ({
            product: {
              id: item.product.id,
              name: item.product.name,
              image: item.product.image,
              price: item.product.price,
              category: item.product.category,
              selectedAttributes: item.product.selectedAttributes,
              variantSku: item.product.variantSku,
            },
            quantity: item.quantity,
          })),
        };

        try {
          localStorage.setItem('lastOrder', JSON.stringify(orderData));
        } catch {
          // The thank-you page falls back to the orders list.
        }

        toast({
          title: "Order placed successfully! 🎉",
          description: `Your order #${result.orderNumber} has been confirmed. ${result.pointsEarned ? `You earned ${result.pointsEarned} loyalty points!` : ''}`,
        });

        // Mark checkout as successful to prevent the empty-cart redirect,
        // then empty the cart: the order now exists on the server.
        setCheckoutSuccess(true);
        clearCart();

        router.push('/thank-you');
        return;
      }

      // The refusal usually means something on this page is out of date
      // (prices, fees, availability, points balance): reload the server data.
      if (result.code !== 'NOT_AUTHENTICATED' && result.code !== 'SERVER_ERROR') {
        router.refresh();
      }

      if (result.code === 'PRICE_CHANGED') {
        // Show the customer what the order costs now and let them resubmit.
        if (result.lines) {
          updatePrices(result.lines);
        }
        if (result.totals) {
          const totals = result.totals;
          setCurrentFees((previous) => ({
            deliveryFee: data.orderType === 'delivery' ? totals.deliveryFee : previous.deliveryFee,
            shippingFee: data.orderType === 'shipping' ? totals.shippingFee : previous.shippingFee,
          }));
        }
        setSubmitError(PRICE_CHANGED_MESSAGE);
        toast({
          title: "Order not placed",
          description: PRICE_CHANGED_MESSAGE,
          variant: "destructive"
        });
        return;
      }

      const message = result.message || GENERIC_FAILURE_MESSAGE;
      setSubmitError(message);
      toast({
        title: "Order failed",
        description: message,
        variant: "destructive"
      });

      if (result.code === 'NOT_AUTHENTICATED') {
        router.push('/register');
      }
    } catch (error) {
      console.error('Order processing error:', error instanceof Error ? error.message : 'unknown error');
      setSubmitError(GENERIC_FAILURE_MESSAGE);
      toast({
        title: "Order failed",
        description: GENERIC_FAILURE_MESSAGE,
        variant: "destructive"
      });
    } finally {
      // After a successful order the page stays locked until the thank-you
      // page has loaded.
      if (!placed) {
        submittingRef.current = false;
        setIsProcessing(false);
      }
    }
  };

  if (cartIsEmpty && !checkoutSuccess) {
    // The effect above sends the customer to the cart page.
    return null;
  }

  return (
    <div className="min-h-screen bg-background pb-20">
      <Header title="Checkout" />
      
      <main className="container mx-auto px-4 py-6 max-w-2xl">

        {isProcessing && (
          <div
            className={checkoutSuccess ? 'text-center py-12 space-y-4' : 'fixed inset-0 z-50 bg-background/95 flex flex-col items-center justify-center text-center space-y-4 px-4'}
            role="status"
            aria-live="polite"
          >
            <div className="w-16 h-16 border-4 border-primary border-t-transparent rounded-full animate-spin mx-auto"></div>
            <h2 className="text-xl font-semibold">Processing your order...</h2>
            <p className="text-muted-foreground">Please wait while we confirm your order</p>
            {loyaltySettings.enabled && (
              <p className="text-sm text-muted-foreground">
                🎁 Loyalty points will be awarded when your order is completed!
              </p>
            )}
          </div>
        )}

        {/* The form stays mounted while the order is submitted, so nothing the
            customer typed is lost when the order is refused. */}
        {!checkoutSuccess && (
          <CheckoutFormWithData
            total={total}
            loyaltySettings={loyaltySettings}
            customerPoints={customerPoints}
            orderSettings={effectiveOrderSettings}
            shippingStatus={shippingStatus}
            deliveryStatus={deliveryStatus}
            profile={profile ?? null}
            isSubmitting={isProcessing}
            submitError={submitError}
            onSubmit={handleCheckoutSubmit}
          />
        )}
      </main>
      <MobileNav />
    </div>
  );
}
