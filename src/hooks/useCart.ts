'use client'

import { useCallback } from 'react';
import { cartLineKey, cartItemKey, useCart as useCartContext } from '@/contexts/CartContext';
import { Product } from '@/types';
// The module-level toast function: calling useToast() here would subscribe
// every cart consumer to the toast store and re-render it on every toast.
import { toast } from '@/hooks/use-toast';

export function useCart() {
  const cart = useCartContext();
  const { addToCart, removeFromCart, updateQuantity, clearCart } = cart;
  const items = cart.state.items;
  const itemCount = cart.state.itemCount;
  const cartTotal = cart.state.total;

  const addToCartWithToast = useCallback((product: Product, quantity: number = 1) => {
    addToCart(product, quantity);

    toast({
      title: "Added to cart",
      description: `${product.name} has been added to your cart`,
      duration: 2000,
    });
  }, [addToCart]);

  const removeFromCartWithToast = useCallback((productId: string, productName?: string, variantId?: string | null) => {
    removeFromCart(productId, variantId);

    toast({
      title: "Removed from cart",
      description: productName ? `${productName} has been removed from your cart` : "Item removed from cart",
      duration: 2000,
    });
  }, [removeFromCart]);

  const updateQuantityWithToast = useCallback((productId: string, quantity: number, productName?: string, variantId?: string | null) => {
    const key = cartLineKey(productId, variantId);
    const oldQuantity = items.find(item => cartItemKey(item) === key)?.quantity || 0;
    updateQuantity(productId, quantity, variantId);

    if (quantity <= 0) {
      toast({
        title: "Removed from cart",
        description: productName ? `${productName} has been removed from your cart` : "Item removed from cart",
        duration: 2000,
      });
    } else if (quantity > oldQuantity) {
      toast({
        title: "Quantity updated",
        description: `Increased quantity to ${quantity}`,
        duration: 1500,
      });
    } else if (quantity < oldQuantity) {
      toast({
        title: "Quantity updated",
        description: `Decreased quantity to ${quantity}`,
        duration: 1500,
      });
    }
  }, [items, updateQuantity]);

  const clearCartWithToast = useCallback(() => {
    clearCart();

    toast({
      title: "Cart cleared",
      description: `Removed ${itemCount} item${itemCount !== 1 ? 's' : ''} from your cart`,
      duration: 2000,
    });
  }, [clearCart, itemCount]);

  // Without a variantId these answer for the product as a whole (all of its
  // variants in the cart); with one, for that exact cart line.
  const linesFor = useCallback((productId: string, variantId?: string | null) => {
    if (variantId === undefined) return items.filter(item => item.product.id === productId);
    const key = cartLineKey(productId, variantId);
    return items.filter(item => cartItemKey(item) === key);
  }, [items]);

  const isInCart = useCallback((productId: string, variantId?: string | null): boolean => {
    return linesFor(productId, variantId).length > 0;
  }, [linesFor]);

  const getItemQuantity = useCallback((productId: string, variantId?: string | null): number => {
    return linesFor(productId, variantId).reduce((sum, item) => sum + item.quantity, 0);
  }, [linesFor]);

  const getItemSubtotal = useCallback((productId: string, variantId?: string | null): number => {
    const cents = linesFor(productId, variantId).reduce(
      (sum, item) => sum + Math.round(item.product.price * 100) * item.quantity,
      0
    );
    return cents / 100;
  }, [linesFor]);

  const getCartSummary = useCallback(() => {
    const subtotal = cartTotal;
    const deliveryFee = subtotal > 0 ? 5.99 : 0;
    const tax = subtotal * 0.08;
    const total = subtotal + deliveryFee + tax;

    return {
      subtotal,
      deliveryFee,
      tax,
      total,
      itemCount,
    };
  }, [cartTotal, itemCount]);

  return {
    // Original cart context methods
    ...cart,
    // Enhanced methods with toast notifications
    addToCartWithToast,
    removeFromCartWithToast,
    updateQuantityWithToast,
    clearCartWithToast,
    // Utility methods
    isInCart,
    getItemQuantity,
    getItemSubtotal,
    getCartSummary,
  };
}
