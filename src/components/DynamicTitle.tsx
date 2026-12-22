'use client'

import { usePageTitle } from '@/hooks/usePageTitle';

interface DynamicTitleProps {
  pageTitle: string;
}

/** Sets the browser tab title to "<page> - <store name>". Renders nothing. */
export function DynamicTitle({ pageTitle }: DynamicTitleProps) {
  usePageTitle(pageTitle);
  return null;
}
