'use client'

import { useState, useEffect, useCallback, useRef } from 'react';
import { useSession } from 'next-auth/react';
import { Header } from '@/components/layout/Header';
import { MobileNav } from '@/components/layout/MobileNav';
import { Footer } from '@/components/layout/Footer';
import { ProductCard } from '@/components/products/ProductCard';
import { NearbyOrders } from '@/components/driver/NearbyOrders';
import { ThemedButton } from '@/components/ui/themed-button';
import { Badge } from '@/components/ui/badge';
import { Product } from '@/types';
import { useCart } from '@/hooks/useCart';
import { DynamicTitle } from '@/components/DynamicTitle';

interface Category {
  id: string;
  name: string;
  slug: string;
  productCount: number;
}

// Cards in the first grid row (4 columns on the widest layout) load their image eagerly.
const EAGER_IMAGE_COUNT = 4;

export default function Home() {
  const { data: session, status } = useSession();
  const [selectedCategory, setSelectedCategory] = useState('all');
  const [categories, setCategories] = useState<Category[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);
  const { addToCartWithToast } = useCart();

  // Effects are keyed on these primitives. The session object itself gets a new
  // identity whenever next-auth re-validates it (e.g. on every tab re-focus).
  const userId = session?.user?.id;
  const isDriver = session?.user?.userType === 'driver';

  // Redirect to register if not authenticated
  useEffect(() => {
    if (status === 'unauthenticated') {
      window.location.href = '/register';
    }
  }, [status]);

  // Reset loading state when user type changes to driver
  useEffect(() => {
    if (isDriver) {
      setLoading(false);
      setCategories([]);
      setProducts([]);
    }
  }, [isDriver]);

  // Fetch categories once per signed-in user (only for non-driver users)
  useEffect(() => {
    if (isDriver || !userId) return;

    const controller = new AbortController();

    (async () => {
      try {
        const response = await fetch('/api/categories', { signal: controller.signal });
        if (!response.ok) return;
        const result = await response.json();
        if (!controller.signal.aborted && result.success && Array.isArray(result.data)) {
          setCategories(result.data);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error('Error fetching categories');
        }
      }
    })();

    return () => controller.abort();
  }, [isDriver, userId]);

  // Fetch products when the category changes (only for non-driver users).
  // Aborting in the cleanup makes sure a slow answer for a previous category
  // can never overwrite the list of the current one.
  useEffect(() => {
    if (isDriver || !userId) return;

    const controller = new AbortController();
    setLoading(true);

    (async () => {
      try {
        const url = selectedCategory === 'all'
          ? '/api/products'
          : `/api/products?category=${encodeURIComponent(selectedCategory)}`;

        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) return;
        const result = await response.json();
        if (!controller.signal.aborted && result.success && Array.isArray(result.data)) {
          setProducts(result.data);
        }
      } catch (error) {
        if (!controller.signal.aborted) {
          console.error('Error fetching products');
        }
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      }
    })();

    return () => controller.abort();
  }, [selectedCategory, isDriver, userId]);

  // A stable callback, so memoised product cards do not re-render when the
  // cart (or a toast) changes.
  const addToCartRef = useRef(addToCartWithToast);
  useEffect(() => {
    addToCartRef.current = addToCartWithToast;
  });
  const handleAddToCart = useCallback((product: Product, quantity: number) => {
    addToCartRef.current(product, quantity);
  }, []);

  // Show loading while checking authentication
  if (status === 'loading') {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center space-y-4">
          <div className="w-8 h-8 border-2 border-primary border-t-transparent rounded-full animate-spin mx-auto"></div>
          <p className="text-muted-foreground">Loading...</p>
        </div>
      </div>
    );
  }

  // Don't render content if not authenticated
  if (!session) {
    return null;
  }

  // Skeletons only stand in for an empty grid; while another category loads,
  // the products already on screen stay visible.
  const showSkeleton = loading && products.length === 0;

  return (
    <div className="min-h-screen bg-background flex flex-col">
      <DynamicTitle pageTitle="Home" />
      <Header title="Store name" showSearch notifications={2} />
      
      <main className="container mx-auto px-4 py-6 flex-1 mb-6">
        {/* Driver Dashboard - Show Nearby Orders at top if user is a driver */}
        {isDriver && userId && (
          <div className="mb-6">
            <NearbyOrders userId={userId} />
          </div>
        )} 

        {/* Categories - Only show for non-driver users */}
        {!isDriver && (
          <div className="flex gap-2 overflow-x-auto pb-4 mb-6">
            {categories.map((category) => (
              <ThemedButton
                key={category.id}
                variant={selectedCategory === category.slug ? "default" : "outline"}
                size="sm"
                onClick={() => setSelectedCategory(category.slug)}
                className="whitespace-nowrap"
              >
                {category.name}
                {category.productCount > 0 && (
                  <Badge variant="secondary" className="ml-2 text-xs">
                    {category.productCount}
                  </Badge>
                )}
              </ThemedButton>
            ))}
          </div>
        )}

        {/* Products Section - Only show for non-driver users */}
        {!isDriver && (
          <>
            {/* Loading State */}
            {showSkeleton && (
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
                {[...Array(8)].map((_, i) => (
                  <div key={i} className="bg-card rounded-lg p-4 animate-pulse">
                    <div className="aspect-square bg-muted rounded-lg mb-4"></div>
                    <div className="space-y-2">
                      <div className="h-4 bg-muted rounded w-3/4"></div>
                      <div className="h-3 bg-muted rounded w-1/2"></div>
                      <div className="h-6 bg-muted rounded w-1/4"></div>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {/* Products Grid */}
            {!showSkeleton && (
              <div
                className={`grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6 transition-opacity ${loading ? 'opacity-60' : ''}`}
                aria-busy={loading}
              >
                {products.map((product, index) => (
                  <ProductCard
                    key={product.id}
                    product={product}
                    onAddToCart={handleAddToCart}
                    eager={index < EAGER_IMAGE_COUNT}
                  />
                ))}
              </div>
            )}

            {!loading && products.length === 0 && (
              <div className="text-center py-12">
                <p className="text-muted-foreground">No products found in this category.</p>
              </div>
            )}
          </>
        )}
      </main>

      <Footer />
      <MobileNav />
    </div>
  );
}
