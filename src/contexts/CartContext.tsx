'use client'

import React, { createContext, useCallback, useContext, useEffect, useMemo, useReducer, ReactNode } from 'react';
import { CartItem, Product } from '@/types';

const STORAGE_KEY = 'cart';
const MAX_LINES = 100;
const MAX_QUANTITY_PER_LINE = 999;

interface CartState {
  items: CartItem[];
  total: number;
  itemCount: number;
  isLoading: boolean;
}

/** Current unit price of one cart line, as reported by the server. */
export interface CartPriceUpdate {
  productId: string;
  variantId?: string | null;
  unitPrice: number;
}

type CartAction =
  | { type: 'ADD_TO_CART'; payload: { product: Product; quantity: number } }
  | { type: 'REMOVE_FROM_CART'; payload: { productId: string; variantId?: string | null } }
  | { type: 'UPDATE_QUANTITY'; payload: { productId: string; variantId?: string | null; quantity: number } }
  | { type: 'UPDATE_PRICES'; payload: CartPriceUpdate[] }
  | { type: 'CLEAR_CART' }
  | { type: 'LOAD_CART'; payload: CartItem[] }
  | { type: 'SET_LOADING'; payload: boolean };

interface CartContextType {
  state: CartState;
  addToCart: (product: Product, quantity: number) => void;
  /** Lines are addressed by product id plus variant id (omit for a product without variant). */
  removeFromCart: (productId: string, variantId?: string | null) => void;
  updateQuantity: (productId: string, quantity: number, variantId?: string | null) => void;
  /** Replace the unit prices of cart lines with the server's current prices. */
  updatePrices: (updates: CartPriceUpdate[]) => void;
  clearCart: () => void;
  getCartTotal: () => number;
  getCartItemCount: () => number;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

/**
 * A cart line is one product in one variant: two variants of the same product
 * are two lines.
 */
export const cartLineKey = (productId: string, variantId?: string | null): string =>
  `${productId}::${variantId ?? ''}`;

export const cartItemKey = (item: CartItem): string => cartLineKey(item.product.id, item.product.variantId);

// Sum in whole cents so that totals do not pick up binary floating point noise.
const calculateTotal = (items: CartItem[]): number => {
  const cents = items.reduce((total, item) => total + Math.round(item.product.price * 100) * item.quantity, 0);
  return cents / 100;
};

const calculateItemCount = (items: CartItem[]): number => {
  return items.reduce((count, item) => count + item.quantity, 0);
};

const clampQuantity = (quantity: number): number =>
  Math.min(Math.max(Math.trunc(Number.isFinite(quantity) ? quantity : 0), 0), MAX_QUANTITY_PER_LINE);

const withItems = (state: CartState, items: CartItem[], isLoading = state.isLoading): CartState => ({
  items,
  total: calculateTotal(items),
  itemCount: calculateItemCount(items),
  isLoading,
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * localStorage can hold anything (old formats, manual edits, another app on
 * the same origin). Keep only well-formed lines; prices stored here are for
 * display only, the server prices every order from the database.
 */
function sanitizeStoredCart(raw: unknown): CartItem[] {
  if (!Array.isArray(raw)) return [];

  const lines = new Map<string, CartItem>();

  for (const entry of raw) {
    if (lines.size >= MAX_LINES) break;
    if (!isRecord(entry) || !isRecord(entry.product)) continue;

    const stored = entry.product;
    const quantity = entry.quantity;
    if (typeof stored.id !== 'string' || stored.id.length === 0 || stored.id.length > 255) continue;
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1) continue;

    const variantId =
      typeof stored.variantId === 'string' && stored.variantId.length > 0 && stored.variantId.length <= 255
        ? stored.variantId
        : undefined;

    const selectedAttributes: { [key: string]: string } = {};
    if (isRecord(stored.selectedAttributes)) {
      for (const [key, value] of Object.entries(stored.selectedAttributes).slice(0, 20)) {
        if (typeof value === 'string' || typeof value === 'number') {
          selectedAttributes[key.slice(0, 100)] = String(value).slice(0, 255);
        }
      }
    }

    const price = typeof stored.price === 'number' && Number.isFinite(stored.price) && stored.price >= 0 ? stored.price : 0;
    const text = (value: unknown): string => (typeof value === 'string' ? value : '');

    const amount = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
    const optionalAmount = (value: unknown): number | undefined =>
      typeof value === 'number' && Number.isFinite(value) ? value : undefined;

    // Built field by field: nothing unexpected from storage ends up in the cart.
    const product: Product = {
      id: stored.id,
      name: text(stored.name),
      category: text(stored.category),
      image: text(stored.image),
      description: text(stored.description),
      price,
      thc: amount(stored.thc),
      cbd: amount(stored.cbd),
      strain: stored.strain === 'indica' || stored.strain === 'sativa' ? stored.strain : 'hybrid',
      inStock: stored.inStock !== false,
      minPrice: optionalAmount(stored.minPrice),
      maxPrice: optionalAmount(stored.maxPrice),
      isVariableProduct: typeof stored.isVariableProduct === 'boolean' ? stored.isVariableProduct : undefined,
      variantId,
      variantSku: typeof stored.variantSku === 'string' ? stored.variantSku.slice(0, 255) : undefined,
      selectedAttributes: Object.keys(selectedAttributes).length > 0 ? selectedAttributes : undefined,
    };

    const key = cartLineKey(product.id, product.variantId);
    const existing = lines.get(key);
    if (existing) {
      existing.quantity = clampQuantity(existing.quantity + quantity);
    } else {
      lines.set(key, { product, quantity: clampQuantity(quantity) });
    }
  }

  return [...lines.values()];
}

const cartReducer = (state: CartState, action: CartAction): CartState => {
  switch (action.type) {
    case 'ADD_TO_CART': {
      const { product } = action.payload;
      const quantity = clampQuantity(action.payload.quantity);
      if (quantity < 1) return state;

      const key = cartLineKey(product.id, product.variantId);
      const exists = state.items.some(item => cartItemKey(item) === key);

      let newItems: CartItem[];
      if (exists) {
        newItems = state.items.map(item =>
          cartItemKey(item) === key
            ? { ...item, quantity: clampQuantity(item.quantity + quantity) }
            : item
        );
      } else {
        if (state.items.length >= MAX_LINES) return state;
        newItems = [...state.items, { product, quantity }];
      }

      return withItems(state, newItems);
    }

    case 'REMOVE_FROM_CART': {
      const key = cartLineKey(action.payload.productId, action.payload.variantId);
      return withItems(state, state.items.filter(item => cartItemKey(item) !== key));
    }

    case 'UPDATE_QUANTITY': {
      const key = cartLineKey(action.payload.productId, action.payload.variantId);
      const quantity = clampQuantity(action.payload.quantity);

      if (quantity <= 0) {
        return withItems(state, state.items.filter(item => cartItemKey(item) !== key));
      }

      return withItems(
        state,
        state.items.map(item => (cartItemKey(item) === key ? { ...item, quantity } : item))
      );
    }

    case 'UPDATE_PRICES': {
      const prices = new Map<string, number>();
      for (const update of action.payload) {
        if (typeof update.unitPrice === 'number' && Number.isFinite(update.unitPrice) && update.unitPrice >= 0) {
          prices.set(cartLineKey(update.productId, update.variantId), update.unitPrice);
        }
      }

      let changed = false;
      const newItems = state.items.map(item => {
        const price = prices.get(cartItemKey(item));
        if (price === undefined || price === item.product.price) return item;
        changed = true;
        return { ...item, product: { ...item.product, price } };
      });

      return changed ? withItems(state, newItems) : state;
    }

    case 'CLEAR_CART':
      return {
        items: [],
        total: 0,
        itemCount: 0,
        isLoading: false,
      };

    case 'LOAD_CART':
      return withItems(state, action.payload, false);

    case 'SET_LOADING':
      return {
        ...state,
        isLoading: action.payload,
      };

    default:
      return state;
  }
};

const initialState: CartState = {
  items: [],
  total: 0,
  itemCount: 0,
  isLoading: true,
};

interface CartProviderProps {
  children: ReactNode;
}

export function CartProvider({ children }: CartProviderProps) {
  const [state, dispatch] = useReducer(cartReducer, initialState);

  // Load cart from localStorage on mount
  useEffect(() => {
    let items: CartItem[] = [];
    try {
      const savedCart = localStorage.getItem(STORAGE_KEY);
      if (savedCart) {
        items = sanitizeStoredCart(JSON.parse(savedCart));
      }
    } catch (error) {
      console.error('Error loading cart from localStorage:', error);
    }
    dispatch({ type: 'LOAD_CART', payload: items });
  }, []);

  // Save cart to localStorage whenever it changes. Nothing is written until the
  // initial load has finished, otherwise the empty initial state would replace
  // the saved cart.
  useEffect(() => {
    if (state.isLoading) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.items));
    } catch (error) {
      console.error('Error saving cart to localStorage:', error);
    }
  }, [state.items, state.isLoading]);

  const addToCart = useCallback((product: Product, quantity: number) => {
    dispatch({ type: 'ADD_TO_CART', payload: { product, quantity } });
  }, []);

  const removeFromCart = useCallback((productId: string, variantId?: string | null) => {
    dispatch({ type: 'REMOVE_FROM_CART', payload: { productId, variantId } });
  }, []);

  const updateQuantity = useCallback((productId: string, quantity: number, variantId?: string | null) => {
    dispatch({ type: 'UPDATE_QUANTITY', payload: { productId, variantId, quantity } });
  }, []);

  const updatePrices = useCallback((updates: CartPriceUpdate[]) => {
    dispatch({ type: 'UPDATE_PRICES', payload: updates });
  }, []);

  const clearCart = useCallback(() => {
    dispatch({ type: 'CLEAR_CART' });
  }, []);

  const value = useMemo<CartContextType>(
    () => ({
      state,
      addToCart,
      removeFromCart,
      updateQuantity,
      updatePrices,
      clearCart,
      getCartTotal: () => state.total,
      getCartItemCount: () => state.itemCount,
    }),
    [state, addToCart, removeFromCart, updateQuantity, updatePrices, clearCart]
  );

  return (
    <CartContext.Provider value={value}>
      {children}
    </CartContext.Provider>
  );
}

export function useCart() {
  const context = useContext(CartContext);
  if (context === undefined) {
    throw new Error('useCart must be used within a CartProvider');
  }
  return context;
}
