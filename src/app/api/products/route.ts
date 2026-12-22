import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { products, categories, productVariants } from '@/lib/schema';
import { eq, and, desc, inArray, sql } from 'drizzle-orm';
import { normalizeProductImages, normalizeProductTags } from '@/utils/jsonUtils';
import { requireUser } from '@/lib/api-auth';
import { asId, clampInt, serverError } from '@/lib/api-utils';

const CACHE_HEADERS = { 'Cache-Control': 'private, max-age=30' };
const MAX_OFFSET = 100_000;

type VariantSummary = {
  totalVariants: number;
  outOfStockVariants: number;
  minPrice: number | null;
  maxPrice: number | null;
};

const toNumberOrNull = (value: unknown): number | null => {
  if (value === null || value === undefined) return null;
  const parsed = typeof value === 'number' ? value : parseFloat(String(value));
  return Number.isFinite(parsed) ? parsed : null;
};

function emptyList() {
  return NextResponse.json({ success: true, data: [], count: 0 }, { headers: CACHE_HEADERS });
}

export async function GET(req: NextRequest) {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    const { searchParams } = new URL(req.url);
    const rawCategoryId = searchParams.get('categoryId');
    const rawCategorySlug = searchParams.get('category');
    const limit = clampInt(searchParams.get('limit'), 20, 1, 100);
    const offset = clampInt(searchParams.get('offset'), 0, 0, MAX_OFFSET);

    const whereConditions = [eq(products.isActive, true)];

    // Filter by category if provided. A category that is unknown or inactive
    // matches nothing (it must never fall back to the whole catalogue).
    if (rawCategoryId) {
      const categoryId = asId(rawCategoryId);
      if (!categoryId) return emptyList();
      whereConditions.push(eq(products.categoryId, categoryId), eq(categories.isActive, true));
    } else if (rawCategorySlug && rawCategorySlug !== 'all') {
      const slug = rawCategorySlug.trim().toLowerCase();
      if (!slug || slug.length > 255) return emptyList();
      whereConditions.push(eq(categories.slug, slug), eq(categories.isActive, true));
    }

    // Page of products first (no GROUP BY over the whole catalogue) ...
    const rows = await db
      .select({
        id: products.id,
        name: products.name,
        description: products.description,
        shortDescription: products.shortDescription,
        price: products.price,
        comparePrice: products.comparePrice,
        images: products.images,
        thc: products.thc,
        cbd: products.cbd,
        isFeatured: products.isFeatured,
        tags: products.tags,
        productType: products.productType,
        outOfStock: products.outOfStock,
        createdAt: products.createdAt,
        categoryName: categories.name,
        categorySlug: categories.slug,
      })
      .from(products)
      .leftJoin(categories, eq(products.categoryId, categories.id))
      .where(and(...whereConditions))
      .orderBy(
        // In stock first (only the out_of_stock column decides)
        desc(sql<number>`CASE WHEN ${products.outOfStock} = 0 THEN 1 ELSE 0 END`),
        desc(products.isFeatured),
        desc(products.createdAt),
        products.id
      )
      .limit(limit)
      .offset(offset);

    // ... then one aggregate over the variants of the variable products on this page.
    const variableIds = rows.filter((row) => row.productType === 'variable').map((row) => row.id);
    const variantSummaries = new Map<string, VariantSummary>();

    if (variableIds.length > 0) {
      const summaries = await db
        .select({
          productId: productVariants.productId,
          totalVariants: sql<number>`COUNT(*)`,
          outOfStockVariants: sql<number>`COUNT(CASE WHEN ${productVariants.outOfStock} = 1 THEN 1 END)`,
          minPrice: sql<string | null>`MIN(${productVariants.price})`,
          maxPrice: sql<string | null>`MAX(${productVariants.price})`,
        })
        .from(productVariants)
        .where(and(inArray(productVariants.productId, variableIds), eq(productVariants.isActive, true)))
        .groupBy(productVariants.productId);

      for (const summary of summaries) {
        variantSummaries.set(summary.productId, {
          totalVariants: Number(summary.totalVariants) || 0,
          outOfStockVariants: Number(summary.outOfStockVariants) || 0,
          minPrice: toNumberOrNull(summary.minPrice),
          maxPrice: toNumberOrNull(summary.maxPrice),
        });
      }
    }

    // Transform the data to match the frontend Product interface
    const transformedProducts = rows.map((row) => {
      const images = normalizeProductImages(row.images);
      const tags = normalizeProductTags(row.tags);
      const isVariableProduct = row.productType === 'variable';
      const summary = variantSummaries.get(row.id);

      // Variable products: in stock when they have variants and not ALL of them are out of stock.
      // Simple products: only the outOfStock column decides.
      const inStock = isVariableProduct
        ? !!summary && summary.totalVariants > 0 && summary.totalVariants !== summary.outOfStockVariants
        : row.outOfStock !== true;

      let displayPrice = parseFloat(row.price?.toString() || '0');
      let minPrice: number | null = null;
      let maxPrice: number | null = null;

      if (isVariableProduct && summary?.minPrice && summary?.maxPrice) {
        minPrice = summary.minPrice;
        maxPrice = summary.maxPrice;
        // For variable products the lowest variant price is the display price
        displayPrice = minPrice;
      }

      return {
        id: row.id,
        name: row.name,
        category: row.categoryName || 'Uncategorized',
        categorySlug: row.categorySlug || 'uncategorized',
        price: displayPrice,
        comparePrice: row.comparePrice ? parseFloat(row.comparePrice.toString()) : null,
        minPrice,
        maxPrice,
        isVariableProduct,
        image: images[0] || null, // First image or null for placeholder
        images,
        description: row.shortDescription || row.description || '',
        thc: parseFloat(row.thc?.toString() || '0'),
        cbd: parseFloat(row.cbd?.toString() || '0'),
        strain: tags.find((tag) => ['indica', 'sativa', 'hybrid'].includes(tag.toLowerCase())) || 'hybrid',
        inStock,
        isFeatured: row.isFeatured || false,
        tags,
        createdAt: row.createdAt,
      };
    });

    return NextResponse.json(
      {
        success: true,
        data: transformedProducts,
        count: transformedProducts.length,
      },
      { headers: CACHE_HEADERS }
    );
  } catch (error) {
    return serverError('products.list', error, 'Failed to fetch products');
  }
}
