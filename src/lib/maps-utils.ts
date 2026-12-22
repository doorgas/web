export interface TravelTimeEstimate {
  duration: string; // e.g., "15 mins"
  durationValue: number; // duration in seconds
  distance: string; // e.g., "3.2 mi"
  distanceValue: number; // distance in miles (when using imperial units)
}

export interface LocationCoordinates {
  latitude: number;
  longitude: number;
}

const DISTANCE_MATRIX_URL = 'https://maps.googleapis.com/maps/api/distancematrix/json';
const DISTANCE_MATRIX_TIMEOUT_MS = 4000;
/** The Distance Matrix API accepts at most 25 destinations per request. */
const MAX_DESTINATIONS_PER_REQUEST = 25;

function isValidCoordinate(point: LocationCoordinates): boolean {
  return (
    Number.isFinite(point.latitude) &&
    Number.isFinite(point.longitude) &&
    Math.abs(point.latitude) <= 90 &&
    Math.abs(point.longitude) <= 180
  );
}

function toEstimate(element: unknown): TravelTimeEstimate | null {
  if (typeof element !== 'object' || element === null) return null;
  const { status, duration, duration_in_traffic: inTraffic, distance } = element as {
    status?: unknown;
    duration?: { text?: unknown; value?: unknown };
    duration_in_traffic?: { text?: unknown; value?: unknown };
    distance?: { text?: unknown; value?: unknown };
  };
  if (status !== 'OK') return null;

  // The request asks for live traffic, so prefer the traffic-aware duration.
  const time = typeof inTraffic?.value === 'number' ? inTraffic : duration;
  if (
    typeof time?.text !== 'string' ||
    typeof time.value !== 'number' ||
    typeof distance?.text !== 'string' ||
    typeof distance.value !== 'number'
  ) {
    return null;
  }

  return {
    duration: time.text,
    durationValue: time.value,
    distance: distance.text,
    distanceValue: distance.value,
  };
}

/**
 * Travel time estimates from one origin to several destinations with a single
 * Google Maps Distance Matrix request. The result has one entry per
 * destination, in the same order; an entry is null when no estimate is
 * available (and every entry is null when the request fails or times out).
 *
 * Server-side only: it uses the server API key.
 */
export async function getTravelTimeEstimates(
  origin: LocationCoordinates,
  destinations: LocationCoordinates[]
): Promise<(TravelTimeEstimate | null)[]> {
  const results: (TravelTimeEstimate | null)[] = destinations.map(() => null);
  if (destinations.length === 0) return results;

  const apiKey = process.env.GOOGLE_MAPS_API_KEY; // Server-side API key
  if (!apiKey) {
    console.error('Google Maps API key not configured on server');
    return results;
  }

  if (!isValidCoordinate(origin)) return results;

  // Only valid destinations are sent (at most one request's worth); `sent`
  // maps each element of the response back to its position in `destinations`.
  const sent: number[] = [];
  destinations.forEach((destination, index) => {
    if (sent.length < MAX_DESTINATIONS_PER_REQUEST && isValidCoordinate(destination)) sent.push(index);
  });
  if (sent.length === 0) return results;

  try {
    const params = new URLSearchParams({
      units: 'imperial',
      origins: `${origin.latitude},${origin.longitude}`,
      destinations: sent.map((index) => `${destinations[index].latitude},${destinations[index].longitude}`).join('|'),
      mode: 'driving',
      traffic_model: 'best_guess',
      departure_time: 'now',
      key: apiKey,
    });

    const response = await fetch(`${DISTANCE_MATRIX_URL}?${params.toString()}`, {
      signal: AbortSignal.timeout(DISTANCE_MATRIX_TIMEOUT_MS),
      cache: 'no-store',
    });

    if (!response.ok) {
      console.error('Google Maps Distance Matrix request failed with HTTP status', response.status);
      return results;
    }

    const data: unknown = await response.json();
    const { status, rows } = (data ?? {}) as { status?: unknown; rows?: unknown };
    if (status !== 'OK' || !Array.isArray(rows)) {
      console.error('Google Maps Distance Matrix answered with status', typeof status === 'string' ? status : 'unknown');
      return results;
    }

    const elements = (rows[0] as { elements?: unknown } | undefined)?.elements;
    if (!Array.isArray(elements)) return results;

    sent.forEach((destinationIndex, position) => {
      results[destinationIndex] = toEstimate(elements[position]);
    });
    return results;
  } catch (error) {
    // Never log the request URL: it contains the API key.
    console.error('Error calculating travel time:', error instanceof Error ? error.name : 'unknown error');
    return results;
  }
}

/**
 * Get travel time estimates between two coordinates using Google Maps Distance Matrix API
 * This function should be called from the server-side only due to API key security
 */
export async function getTravelTimeEstimate(
  origin: LocationCoordinates,
  destination: LocationCoordinates
): Promise<TravelTimeEstimate | null> {
  const [estimate] = await getTravelTimeEstimates(origin, [destination]);
  return estimate ?? null;
}

/**
 * Format duration from seconds to a human-readable string
 */
export function formatDuration(seconds: number): string {
  if (seconds < 60) {
    return `${seconds} sec`;
  } else if (seconds < 3600) {
    const minutes = Math.round(seconds / 60);
    return `${minutes} min${minutes !== 1 ? 's' : ''}`;
  } else {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.round((seconds % 3600) / 60);
    return `${hours}h ${minutes}m`;
  }
}

/**
 * Convert kilometers to miles
 */
export function kmToMiles(km: number): number {
  return km * 0.621371;
}

/**
 * Convert meters to miles
 */
export function metersToMiles(meters: number): number {
  return meters * 0.000621371;
}

/**
 * Format distance in miles
 */
export function formatDistanceInMiles(meters: number): string {
  const miles = metersToMiles(meters);
  if (miles < 0.1) {
    return `${Math.round(meters * 3.28084)} ft`;
  } else if (miles < 1) {
    return `${Math.round(miles * 10) / 10} mi`;
  } else {
    return `${miles.toFixed(1)} mi`;
  }
}

/**
 * Format time in AM/PM format
 */
export function formatTimeAMPM(date: Date): string {
  return date.toLocaleTimeString('en-US', { 
    hour: 'numeric', 
    minute: '2-digit',
    hour12: true 
  });
}

/**
 * Calculate estimated arrival time based on current time and duration
 */
export function getEstimatedArrivalTime(durationInSeconds: number): string {
  const now = new Date();
  const arrivalTime = new Date(now.getTime() + (durationInSeconds * 1000));
  return formatTimeAMPM(arrivalTime);
}