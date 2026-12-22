import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { categories, products } from '@/lib/schema';
import { eq, and, count } from 'drizzle-orm';
import { requireUser } from '@/lib/api-auth';
import { serverError } from '@/lib/api-utils';

const CACHE_HEADERS = { 'Cache-Control': 'private, max-age=30' };
const MAX_CATEGORIES = 200;

export async function GET() {
  const auth = await requireUser();
  if (!auth.ok) return auth.response;

  try {
    // Fetch active categories with product counts
    const categoriesWithCounts = await db
      .select({
        id: categories.id,
        name: categories.name,
        slug: categories.slug,
        description: categories.description,
        image: categories.image,
        icon: categories.icon,
        iconName: categories.iconName,
        isFeatured: categories.isFeatured,
        sortOrder: categories.sortOrder,
        productCount: count(products.id),
      })
      .from(categories)
      .leftJoin(
        products,
        and(
          eq(products.categoryId, categories.id),
          eq(products.isActive, true)
        )
      )
      .where(eq(categories.isActive, true))
      .groupBy(categories.id)
      .orderBy(categories.sortOrder, categories.name)
      .limit(MAX_CATEGORIES);

    const transformedCategories = categoriesWithCounts.map((item) => ({
      id: item.id,
      name: item.name,
      slug: item.slug,
      description: item.description,
      image: item.image,
      icon: item.icon,
      iconName: item.iconName,
      isFeatured: item.isFeatured || false,
      sortOrder: item.sortOrder || 0,
      productCount: Number(item.productCount) || 0,
    }));

    // Add "All" category at the beginning
    const allCategories = [
      {
        id: 'all',
        name: 'All',
        slug: 'all',
        description: 'All products',
        image: null,
        icon: null,
        iconName: null,
        isFeatured: false,
        sortOrder: -1,
        productCount: transformedCategories.reduce((sum, cat) => sum + cat.productCount, 0),
      },
      ...transformedCategories,
    ];

    return NextResponse.json(
      {
        success: true,
        data: allCategories,
      },
      { headers: CACHE_HEADERS }
    );
  } catch (error) {
    return serverError('categories.list', error, 'Failed to fetch categories');
  }
}
