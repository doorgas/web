import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { products, categories, productTags, tags, tagGroups, productVariants } from '@/lib/schema';
import { eq, and, sql } from 'drizzle-orm';
import { normalizeProductImages, normalizeProductTags } from '@/utils/jsonUtils';
import { requireUser } from '@/lib/api-auth';
import { asId, notFound, serverError } from '@/lib/api-utils';

const CACHE_HEADERS = { 'Cache-Control': 'private, max-age=30' };

interface TagItem {
  id: string;
  name: string;
  description?: string;
  color?: string;
  icon?: string;
  customValue?: string;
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

    // The three reads only depend on the product id, so they run together.
    const [productRows, productTagsWithGroups, variantStockRows] = await Promise.all([
      db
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
          productType: products.productType,
          outOfStock: products.outOfStock,
          tags: products.tags,
          difficulty: products.difficulty,
          floweringTime: products.floweringTime,
          yieldAmount: products.yieldAmount,
          createdAt: products.createdAt,
          categoryName: categories.name,
          categorySlug: categories.slug,
        })
        .from(products)
        .leftJoin(categories, eq(products.categoryId, categories.id))
        .where(and(eq(products.id, productId), eq(products.isActive, true)))
        .limit(1),
      db
        .select({
          tagId: tags.id,
          tagName: tags.name,
          tagDescription: tags.description,
          tagColor: tags.color,
          tagIcon: tags.icon,
          tagCustomValue: tags.customValue,
          groupSlug: tagGroups.slug,
          groupColor: tagGroups.color,
          groupIcon: tagGroups.icon,
          productCustomValue: productTags.customValue,
        })
        .from(productTags)
        .innerJoin(tags, eq(productTags.tagId, tags.id))
        .innerJoin(tagGroups, eq(tags.groupId, tagGroups.id))
        .where(and(
          eq(productTags.productId, productId),
          eq(tags.isActive, true),
          eq(tagGroups.isActive, true)
        ))
        .orderBy(tagGroups.sortOrder, tags.sortOrder)
        .limit(200),
      db
        .select({
          totalVariants: sql<number>`COUNT(*)`,
          outOfStockVariants: sql<number>`COUNT(CASE WHEN ${productVariants.outOfStock} = 1 THEN 1 END)`,
        })
        .from(productVariants)
        .where(and(eq(productVariants.productId, productId), eq(productVariants.isActive, true))),
    ]);

    const item = productRows[0];
    if (!item) {
      return notFound('Product not found');
    }

    // Group tags by the slug of their group. A Map is used because the slug
    // comes from the database and may be a name such as "constructor".
    const tagsByGroup = new Map<string, TagItem[]>();
    for (const row of productTagsWithGroups) {
      const groupSlug = row.groupSlug;
      let group = tagsByGroup.get(groupSlug);
      if (!group) {
        group = [];
        tagsByGroup.set(groupSlug, group);
      }
      group.push({
        id: row.tagId,
        name: row.productCustomValue || row.tagCustomValue || row.tagName,
        description: row.tagDescription || undefined,
        color: row.tagColor || row.groupColor || undefined,
        icon: row.tagIcon || row.groupIcon || undefined,
        customValue: row.productCustomValue || undefined,
      });
    }
    const group = (...slugs: string[]): TagItem[] => {
      for (const slug of slugs) {
        const found = tagsByGroup.get(slug);
        if (found) return found;
      }
      return [];
    };

    const images = normalizeProductImages(item.images);
    const legacyTags = normalizeProductTags(item.tags);

    // Variable products: in stock when they have variants and not ALL of them are out of stock.
    // Simple products: only the outOfStock column decides.
    let inStock: boolean;
    if (item.productType === 'variable') {
      const totalVariants = Number(variantStockRows[0]?.totalVariants) || 0;
      const outOfStockVariants = Number(variantStockRows[0]?.outOfStockVariants) || 0;
      inStock = totalVariants > 0 && totalVariants !== outOfStockVariants;
    } else {
      inStock = item.outOfStock !== true;
    }

    const transformedProduct = {
      id: item.id,
      name: item.name,
      category: item.categoryName || 'Uncategorized',
      categorySlug: item.categorySlug || 'uncategorized',
      price: parseFloat(item.price?.toString() || '0'),
      comparePrice: item.comparePrice ? parseFloat(item.comparePrice.toString()) : null,
      image: images[0] || null, // First image or null for placeholder
      images,
      description: item.description || item.shortDescription || '',
      shortDescription: item.shortDescription || '',
      thc: parseFloat(item.thc?.toString() || '0'),
      cbd: parseFloat(item.cbd?.toString() || '0'),
      strain: legacyTags.find((tag) => ['indica', 'sativa', 'hybrid'].includes(tag.toLowerCase())) || 'hybrid',
      inStock,
      isFeatured: item.isFeatured || false,
      productType: item.productType || 'simple',
      tags: legacyTags,
      // Dynamic tags organized by group
      effects: group('effects', 'effect'),
      flavors: group('flavors', 'flavor'),
      medicalUses: group('medical-uses', 'medical', 'benefits', 'may-help-with'),
      // All tags organized by group for flexibility
      tagGroups: Object.fromEntries(tagsByGroup),
      growInfo: {
        difficulty: item.difficulty || 'Medium',
        flowering: item.floweringTime || '8-10 weeks',
        yield: item.yieldAmount || 'Medium',
      },
      createdAt: item.createdAt,
    };

    return NextResponse.json(
      {
        success: true,
        data: transformedProduct,
      },
      { headers: CACHE_HEADERS }
    );
  } catch (error) {
    return serverError('products.detail', error, 'Failed to fetch product');
  }
}
