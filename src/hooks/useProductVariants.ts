/**
 * Shapes of the payload returned by GET /api/products/[id]/variants.
 *
 * Cost prices and stock counts are internal and are not part of the payload.
 */

export interface VariantData {
  id: string;
  title: string;
  sku: string | null;
  price: number;
  comparePrice: number | null;
  weight: number | null;
  image: string;
  attributes: { [key: string]: string };
  isActive: boolean;
  outOfStock: boolean;
}

export interface PriceMatrixEntry {
  price: number;
  comparePrice: number | null;
  variantId: string;
  sku: string | null;
  outOfStock: boolean;
}

export interface ProductVariantsData {
  product: {
    id: string;
    name: string;
    productType: string;
    basePrice: number;
  };
  variants: VariantData[];
  variationAttributes?: any;
  variationMatrix?: any;
  priceMatrix: { [key: string]: PriceMatrixEntry };
  totalVariants: number;
}
