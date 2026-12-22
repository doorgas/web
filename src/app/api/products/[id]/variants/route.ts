import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { products, productVariants } from '@/lib/schema';
import { eq, and } from 'drizzle-orm';
import { normalizeVariationAttributes, normalizeVariantOptions } from '@/utils/jsonUtils';
import { requireUser } from '@/lib/api-auth';
import { asId, notFound, serverError } from '@/lib/api-utils';

const CACHE_HEADERS = { 'Cache-Control': 'private, max-age=30' };
const MAX_VARIANTS = 500;

interface PriceMatrixEntry {
  price: number;
  comparePrice: number | null;
  variantId: string;
  sku: string | null;
  outOfStock: boolean;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    const { id: rawProductId } = await params;
    const productId = asId(rawProductId);

    if (!productId) {
      return notFound('Product not found');
    }

    // Both reads only depend on the product id, so they run together. Cost
    // price and stock counts are internal and deliberately not selected.
    const [productRows, variants] = await Promise.all([
      db
        .select({
          id: products.id,
          name: products.name,
          productType: products.productType,
          variationAttributes: products.variationAttributes,
          basePrice: products.price,
        })
        .from(products)
        .where(and(eq(products.id, productId), eq(products.isActive, true)))
        .limit(1),
      db
        .select({
          id: productVariants.id,
          title: productVariants.title,
          sku: productVariants.sku,
          price: productVariants.price,
          comparePrice: productVariants.comparePrice,
          weight: productVariants.weight,
          image: productVariants.image,
          variantOptions: productVariants.variantOptions,
          isActive: productVariants.isActive,
          outOfStock: productVariants.outOfStock,
        })
        .from(productVariants)
        .where(and(
          eq(productVariants.productId, productId),
          eq(productVariants.isActive, true)
        ))
        .orderBy(productVariants.position)
        .limit(MAX_VARIANTS),
    ]);

    const productData = productRows[0];
    if (!productData) {
      return notFound('Product not found');
    }

    const productSummary = {
      id: productData.id,
      name: productData.name,
      productType: productData.productType,
      basePrice: parseFloat(productData.basePrice?.toString() || '0'),
    };

    // If it's not a variable product, return empty variants
    if (productData.productType !== 'variable') {
      return NextResponse.json(
        {
          success: true,
          data: {
            product: productSummary,
            variants: [],
            priceMatrix: {},
            totalVariants: 0,
          },
        },
        { headers: CACHE_HEADERS }
      );
    }

    // Parse variation attributes for the frontend
    let variationAttributes = null;
    try {
      if (productData.variationAttributes) {
        variationAttributes = normalizeVariationAttributes(productData.variationAttributes);
      }
    } catch {
      console.warn('Failed to parse variation attributes for product', productData.id);
    }

    const transformedVariants = variants.map((variant) => {
      let attributes: { [key: string]: string } = {};
      try {
        if (variant.variantOptions) {
          attributes = normalizeVariantOptions(variant.variantOptions);
        }
      } catch {
        console.warn('Failed to parse variant options for variant', variant.id);
      }

      return {
        id: variant.id,
        title: variant.title,
        sku: variant.sku,
        price: parseFloat(variant.price?.toString() || '0'),
        comparePrice: variant.comparePrice ? parseFloat(variant.comparePrice.toString()) : null,
        weight: variant.weight ? parseFloat(variant.weight.toString()) : null,
        image: variant.image || '',
        attributes,
        isActive: variant.isActive || false,
        outOfStock: Boolean(variant.outOfStock), // 1 becomes true, 0/null becomes false
      };
    });

    // Price matrix for quick attribute-based lookups. The keys are built from
    // attribute names stored in the database, so the object has no prototype.
    const priceMatrix: Record<string, PriceMatrixEntry> = Object.create(null);
    for (const variant of transformedVariants) {
      const attributeKey = Object.entries(variant.attributes)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, value]) => `${key}:${value}`)
        .join('|');

      priceMatrix[attributeKey] = {
        price: variant.price,
        comparePrice: variant.comparePrice,
        variantId: variant.id,
        sku: variant.sku,
        outOfStock: variant.outOfStock,
      };
    }

    return NextResponse.json(
      {
        success: true,
        data: {
          product: productSummary,
          variants: transformedVariants,
          variationAttributes,
          priceMatrix,
          totalVariants: transformedVariants.length,
        },
      },
      { headers: CACHE_HEADERS }
    );
  } catch (error) {
    return serverError('products.variants', error, 'Failed to fetch product variants');
  }
}
