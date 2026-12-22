'use client'

import { useState, useEffect, useMemo } from 'react';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import type { PriceMatrixEntry, ProductVariantsData } from '@/hooks/useProductVariants';

type SelectedAttributes = { [key: string]: string };
type AttributeMap = { [key: string]: string[] };

interface VariationSelectorV2Props {
  productId: string;
  onVariantChange: (variant: PriceMatrixEntry | null, selectedAttributes: SelectedAttributes) => void;
}

/** The display value of one attribute value, whatever shape the admin panel stored it in. */
function valueLabel(value: unknown): string | null {
  if (typeof value === 'string') return value || null;
  if (typeof value === 'number') return String(value);
  if (value && typeof value === 'object') {
    const item = value as { value?: unknown; name?: unknown; id?: unknown };
    const label = item.value ?? item.name ?? item.id;
    if (typeof label === 'string') return label || null;
    if (typeof label === 'number') return String(label);
  }
  return null;
}

function toValueList(values: unknown): string[] {
  let list: unknown = values;
  if (typeof list === 'string') {
    // Values may arrive as a JSON string
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];

  const labels = list.map(valueLabel).filter((label): label is string => label !== null);
  return Array.from(new Set(labels));
}

function fromAttributeList(attributes: unknown[]): AttributeMap {
  const result: AttributeMap = {};
  for (const attr of attributes) {
    if (!attr || typeof attr !== 'object') continue;
    const { name, values } = attr as { name?: unknown; values?: unknown };
    if (typeof name !== 'string' || !name) continue;
    const list = toValueList(values);
    // An attribute without values offers nothing to choose from.
    if (list.length > 0) result[name] = list;
  }
  return result;
}

/** The attributes (and their values) a customer can choose from. */
function getAvailableAttributes(data: ProductVariantsData | null): AttributeMap {
  if (!data) return {};

  // Prefer the variation matrix when the API provides one
  if (Array.isArray(data.variationMatrix?.attributes)) {
    return fromAttributeList(data.variationMatrix.attributes);
  }

  // Normalised variation attributes
  if (Array.isArray(data.variationAttributes)) {
    return fromAttributeList(data.variationAttributes);
  }

  // Fallback: collect them from the variants
  if (Array.isArray(data.variants)) {
    const collected = new Map<string, Set<string>>();
    for (const variant of data.variants) {
      if (!variant?.attributes || typeof variant.attributes !== 'object') continue;
      for (const [key, value] of Object.entries(variant.attributes)) {
        if (!collected.has(key)) collected.set(key, new Set());
        collected.get(key)!.add(String(value));
      }
    }

    const result: AttributeMap = {};
    for (const [key, values] of collected) {
      if (values.size > 0) result[key] = Array.from(values).sort();
    }
    return result;
  }

  return {};
}

function attributeKeyOf(attributes: SelectedAttributes): string {
  return Object.entries(attributes)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, value]) => `${key}:${value}`)
    .join('|');
}

export function VariationSelectorV2({ productId, onVariantChange }: VariationSelectorV2Props) {
  const [data, setData] = useState<ProductVariantsData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedAttributes, setSelectedAttributes] = useState<SelectedAttributes>({});

  // Fetch variant data
  useEffect(() => {
    if (!productId) return;

    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setData(null);
    setSelectedAttributes({});

    (async () => {
      try {
        const response = await fetch(`/api/products/${encodeURIComponent(productId)}/variants`, {
          signal: controller.signal,
        });
        if (!response.ok) {
          throw new Error('Failed to fetch variants');
        }

        const result = await response.json();
        if (controller.signal.aborted) return;
        if (result.success && result.data) {
          setData(result.data);
        } else {
          throw new Error('Failed to fetch variants');
        }
      } catch {
        if (controller.signal.aborted) return;
        setError('Failed to load product options');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [productId]);

  // Computed once per payload (not on every render).
  const availableAttributes = useMemo(() => getAvailableAttributes(data), [data]);

  // Pre-select the first value of every attribute. The state is only written
  // when there is something to select; otherwise an attribute list without
  // values would set a new (empty) object on every pass and never settle.
  useEffect(() => {
    const defaultSelections: SelectedAttributes = {};
    for (const [attributeName, values] of Object.entries(availableAttributes)) {
      if (values.length > 0) defaultSelections[attributeName] = values[0];
    }

    if (Object.keys(defaultSelections).length === 0) return;

    setSelectedAttributes((previous) => (Object.keys(previous).length === 0 ? defaultSelections : previous));
  }, [availableAttributes]);

  // The variant that matches the current selection, derived once per change.
  const selectedVariant = useMemo<PriceMatrixEntry | null>(() => {
    const priceMatrix = data?.priceMatrix;
    if (!priceMatrix || Object.keys(selectedAttributes).length === 0) return null;

    const key = attributeKeyOf(selectedAttributes);
    return Object.prototype.hasOwnProperty.call(priceMatrix, key) ? priceMatrix[key] ?? null : null;
  }, [selectedAttributes, data]);

  // Notify parent of changes
  useEffect(() => {
    if (Object.keys(selectedAttributes).length > 0 && data?.priceMatrix) {
      onVariantChange(selectedVariant, selectedAttributes);
    } else {
      onVariantChange(null, {});
    }
  }, [selectedVariant, selectedAttributes, data, onVariantChange]);

  const handleAttributeChange = (attributeName: string, value: string) => {
    setSelectedAttributes((prev) => ({
      ...prev,
      [attributeName]: value,
    }));
  };

  if (loading) {
    return (
      <Card>
        <CardContent className="pt-6">
          <div className="animate-pulse space-y-4">
            <div className="h-4 bg-muted rounded w-1/4"></div>
            <div className="flex gap-2">
              <div className="h-8 bg-muted rounded w-16"></div>
              <div className="h-8 bg-muted rounded w-16"></div>
              <div className="h-8 bg-muted rounded w-16"></div>
            </div>
          </div>
        </CardContent>
      </Card>
    );
  }

  if (error) {
    return (
      <Card>
        <CardContent className="pt-6">
          <p className="text-sm text-red-600">Error: {error}</p>
        </CardContent>
      </Card>
    );
  }

  if (!data) {
    return null;
  }

  if (data.product?.productType !== 'variable') {
    return null; // Don't render anything for non-variable products
  }

  const attributeEntries = Object.entries(availableAttributes);

  if (attributeEntries.length === 0) {
    return (
      <Card>
        <CardContent className="pt-6">
          <p className="text-sm text-muted-foreground">No variations available for this product.</p>
        </CardContent>
      </Card>
    );
  }

  const selectionComplete = attributeEntries.every(([attributeName]) => !!selectedAttributes[attributeName]);

  return (
    <Card>
      <CardContent className="pt-6 space-y-4">
        <h3 className="font-semibold">Product Options</h3>

        {attributeEntries.map(([attributeName, values]) => (
          <div key={attributeName} className="space-y-2">
            <div className="flex items-center justify-between">
              <label
                htmlFor={`variation-${attributeName}`}
                className="text-sm font-medium text-muted-foreground"
              >
                {attributeName}
              </label>
              {selectedAttributes[attributeName] && (
                <Badge variant="secondary" className="text-xs">
                  {selectedAttributes[attributeName]}
                </Badge>
              )}
            </div>

            <select
              id={`variation-${attributeName}`}
              value={selectedAttributes[attributeName] || ''}
              onChange={(e) => handleAttributeChange(attributeName, e.target.value)}
              className="w-full p-3 border border-input rounded-lg focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20 bg-background"
            >
              <option value="">Select {attributeName}</option>
              {values.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
          </div>
        ))}

        {selectionComplete && !selectedVariant && (
          <p className="text-sm text-muted-foreground">
            This combination is not available. Please try a different combination.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
