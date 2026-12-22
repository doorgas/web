'use client'

import { useEffect } from 'react';
import { useTheme } from '@/components/providers/ThemeProvider';

export function usePageTitle(pageTitle: string) {
  const { storeSettings, isLoading } = useTheme();
  const storeName = storeSettings.store_name;

  useEffect(() => {
    if (isLoading) return;
    document.title = storeName ? `${pageTitle} - ${storeName}` : pageTitle;
  }, [pageTitle, storeName, isLoading]);
}
