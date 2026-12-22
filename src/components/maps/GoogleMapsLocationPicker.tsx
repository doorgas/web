'use client';

import React, { useEffect, useRef, useState, useCallback } from 'react';
import { Loader } from '@googlemaps/js-api-loader';
import { MapPin, Search, Crosshair, AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';

interface LocationData {
  address: string;
  latitude: number;
  longitude: number;
}

interface GoogleMapsLocationPickerProps {
  onLocationSelect: (location: LocationData) => void;
  initialAddress?: string;
  initialLatitude?: number;
  initialLongitude?: number;
  className?: string;
  height?: string;
  required?: boolean;
}

export function GoogleMapsLocationPicker({
  onLocationSelect,
  initialAddress = '',
  initialLatitude,
  initialLongitude,
  className = '',
  height = '400px',
  required = false
}: GoogleMapsLocationPickerProps) {
  const mapRef = useRef<HTMLDivElement>(null);
  const mapInstanceRef = useRef<google.maps.Map | null>(null);
  const markerRef = useRef<google.maps.Marker | null>(null);
  const autocompleteRef = useRef<google.maps.places.Autocomplete | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const [isLoaded, setIsLoaded] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchValue, setSearchValue] = useState(initialAddress);
  const [currentLocation, setCurrentLocation] = useState<LocationData>({
    address: initialAddress,
    latitude: initialLatitude || 39.8283,
    longitude: initialLongitude || -98.5795
  });

  // The parent passes a new callback (and usually a new address) on every
  // render. Keep the latest values in refs so the map is built exactly once.
  const onLocationSelectRef = useRef(onLocationSelect);
  useEffect(() => {
    onLocationSelectRef.current = onLocationSelect;
  }, [onLocationSelect]);

  // Position the map opens at; later prop changes only move the marker.
  const initialPositionRef = useRef({
    // Default to center USA coordinates if no initial coordinates provided
    lat: initialLatitude || 39.8283,
    lng: initialLongitude || -98.5795
  });

  // Move the map and marker without telling the parent (nothing was selected).
  const showPosition = useCallback((lat: number, lng: number) => {
    if (mapInstanceRef.current && markerRef.current) {
      const position = { lat, lng };
      mapInstanceRef.current.setCenter(position);
      markerRef.current.setPosition(position);
    }
  }, []);

  // A location chosen by the user: update the picker and notify the parent.
  const updateLocation = useCallback((lat: number, lng: number, address: string) => {
    const locationData: LocationData = {
      latitude: lat,
      longitude: lng,
      address: address
    };

    setCurrentLocation(locationData);
    setSearchValue(address);
    showPosition(lat, lng);

    // Notify parent component
    onLocationSelectRef.current(locationData);
  }, [showPosition]);

  // Build the map once. The initial position is only displayed; it is not
  // reported back to the parent, which already has it.
  useEffect(() => {
    let cancelled = false;
    const listeners: google.maps.MapsEventListener[] = [];

    const reverseGeocode = (lat: number, lng: number) => {
      const geocoder = new google.maps.Geocoder();
      geocoder.geocode(
        { location: { lat, lng } },
        (results, status) => {
          if (cancelled) return;
          if (status === 'OK' && results && results[0]) {
            updateLocation(lat, lng, results[0].formatted_address);
          } else {
            updateLocation(lat, lng, `${lat.toFixed(6)}, ${lng.toFixed(6)}`);
          }
        }
      );
    };

    const initializeMap = async () => {
      if (!mapRef.current) return;

      try {
        setIsLoading(true);
        setError(null);

        // Get API key from environment variables
        const apiKey = process.env.NEXT_PUBLIC_GOOGLE_MAPS_API_KEY;

        if (!apiKey) {
          throw new Error('Google Maps API key is not configured. Please add NEXT_PUBLIC_GOOGLE_MAPS_API_KEY to your environment variables.');
        }

        const loader = new Loader({
          apiKey: apiKey,
          version: 'weekly',
          libraries: ['places']
        });

        const google = await loader.load();
        if (cancelled || !mapRef.current) return;

        // Initialize map
        const map = new google.maps.Map(mapRef.current, {
          center: initialPositionRef.current,
          zoom: 15,
          mapTypeControl: false,
          streetViewControl: false,
          fullscreenControl: false,
          styles: [
            {
              featureType: 'poi',
              elementType: 'labels',
              stylers: [{ visibility: 'off' }]
            }
          ]
        });

        mapInstanceRef.current = map;

        // Initialize marker
        const marker = new google.maps.Marker({
          position: initialPositionRef.current,
          map: map,
          draggable: true,
          title: 'Selected Location'
        });

        markerRef.current = marker;

        // Initialize autocomplete for search input
        if (searchInputRef.current) {
          const autocomplete = new google.maps.places.Autocomplete(searchInputRef.current, {
            types: ['address'],
            componentRestrictions: { country: 'us' } // Restrict to USA
          });

          autocompleteRef.current = autocomplete;

          // Handle place selection from autocomplete
          listeners.push(
            autocomplete.addListener('place_changed', () => {
              const place = autocomplete.getPlace();

              if (place.geometry && place.geometry.location) {
                const lat = place.geometry.location.lat();
                const lng = place.geometry.location.lng();
                const address = place.formatted_address || '';

                updateLocation(lat, lng, address);
              }
            })
          );
        }

        // Handle map clicks
        listeners.push(
          map.addListener('click', (event: google.maps.MapMouseEvent) => {
            if (event.latLng) {
              reverseGeocode(event.latLng.lat(), event.latLng.lng());
            }
          })
        );

        // Handle marker drag
        listeners.push(
          marker.addListener('dragend', () => {
            const position = marker.getPosition();
            if (position) {
              reverseGeocode(position.lat(), position.lng());
            }
          })
        );

        setIsLoaded(true);
        setIsLoading(false);
      } catch (err) {
        if (cancelled) return;
        console.error('Error initializing Google Maps:', err);
        setError(err instanceof Error ? err.message : 'Failed to load Google Maps');
        setIsLoading(false);
      }
    };

    initializeMap();

    return () => {
      cancelled = true;
      listeners.forEach((listener) => listener.remove());
      if (typeof window !== 'undefined' && window.google?.maps?.event) {
        if (autocompleteRef.current) window.google.maps.event.clearInstanceListeners(autocompleteRef.current);
        if (markerRef.current) window.google.maps.event.clearInstanceListeners(markerRef.current);
        if (mapInstanceRef.current) window.google.maps.event.clearInstanceListeners(mapInstanceRef.current);
      }
      markerRef.current?.setMap(null);
      autocompleteRef.current = null;
      markerRef.current = null;
      mapInstanceRef.current = null;
    };
  }, [updateLocation]);

  // Coordinates supplied later by the parent (for example a saved address that
  // finished loading): move the marker there. Positions the user picked here
  // come back through the same props and are already shown.
  useEffect(() => {
    if (!isLoaded || !initialLatitude || !initialLongitude) return;
    const shown = markerRef.current?.getPosition();
    if (shown && Math.abs(shown.lat() - initialLatitude) < 1e-7 && Math.abs(shown.lng() - initialLongitude) < 1e-7) {
      return;
    }
    showPosition(initialLatitude, initialLongitude);
    setCurrentLocation((previous) => ({ ...previous, latitude: initialLatitude, longitude: initialLongitude }));
  }, [isLoaded, initialLatitude, initialLongitude, showPosition]);

  const getCurrentLocation = useCallback(() => {
    if (!navigator.geolocation) {
      alert('Geolocation is not supported by this browser.');
      return;
    }

    setIsLoading(true);
    navigator.geolocation.getCurrentPosition(
      (position) => {
        const lat = position.coords.latitude;
        const lng = position.coords.longitude;

        // Reverse geocode to get address
        if (window.google) {
          const geocoder = new google.maps.Geocoder();
          geocoder.geocode(
            { location: { lat, lng } },
            (results, status) => {
              setIsLoading(false);
              if (status === 'OK' && results && results[0]) {
                updateLocation(lat, lng, results[0].formatted_address);
              } else {
                updateLocation(lat, lng, `${lat.toFixed(6)}, ${lng.toFixed(6)}`);
              }
            }
          );
        } else {
          setIsLoading(false);
          updateLocation(lat, lng, `${lat.toFixed(6)}, ${lng.toFixed(6)}`);
        }
      },
      (error) => {
        setIsLoading(false);
        console.error('Error getting current location:', error);
        alert('Unable to get your current location. Please search for an address or click on the map.');
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
        maximumAge: 60000
      }
    );
  }, [updateLocation]);

  if (error) {
    return (
      <div className={`border border-red-300 rounded-lg p-4 bg-red-50 ${className}`}>
        <div className="flex items-center space-x-2 text-red-700">
          <AlertCircle className="w-5 h-5" />
          <span className="font-medium">Google Maps Error</span>
        </div>
        <p className="text-red-600 text-sm mt-2">{error}</p>
        <p className="text-red-600 text-xs mt-1">
          Please ensure you have added your Google Maps API key to the environment variables.
        </p>
      </div>
    );
  }

  return (
    <div className={`space-y-4 ${className}`}>
      {/* Search Input */}
      <div className="space-y-2">
        <Label htmlFor="location-search">
          Search Address{required && <span className="text-red-500 ml-1">*</span>}
        </Label>
        <div className="relative">
          <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
            <Search className="h-4 w-4 text-muted-foreground" />
          </div>
          <Input
            ref={searchInputRef}
            id="location-search"
            type="text"
            value={searchValue}
            onChange={(e) => setSearchValue(e.target.value)}
            placeholder="Search for an address..."
            className="pl-10 pr-12"
            required={required}
          />
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={getCurrentLocation}
            disabled={isLoading}
            className="absolute inset-y-0 right-0 pr-3 flex items-center hover:text-primary disabled:opacity-50"
            title="Use current location"
          >
            <Crosshair className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Map Container */}
      <div className="relative border border-border rounded-lg overflow-hidden">
        <div
          ref={mapRef}
          style={{ height }}
          className="w-full"
        />
        
        {isLoading && (
          <div className="absolute inset-0 bg-white bg-opacity-75 flex items-center justify-center">
            <div className="flex items-center space-x-2 text-muted-foreground">
              <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-primary"></div>
              <span>Loading map...</span>
            </div>
          </div>
        )}

        {/* Map Instructions */}
        {isLoaded && (
          <div className="absolute top-3 left-3 bg-white bg-opacity-90 rounded-lg px-3 py-2 text-xs text-muted-foreground shadow-sm">
            <div className="flex items-center space-x-1">
              <MapPin className="w-3 h-3" />
              <span>Click on map or drag marker to set location</span>
            </div>
          </div>
        )}
      </div>

      {/* Selected Location Info */}
      {currentLocation.address && (
        <div className="bg-muted rounded-lg p-3 text-sm">
          <div className="font-medium text-foreground mb-1">Selected Location:</div>
          <div className="text-muted-foreground">{currentLocation.address}</div>
          <div className="text-muted-foreground text-xs mt-1">
            Lat: {currentLocation.latitude.toFixed(6)}, Lng: {currentLocation.longitude.toFixed(6)}
          </div>
        </div>
      )}
    </div>
  );
}

export default GoogleMapsLocationPicker;