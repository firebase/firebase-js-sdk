/**
 * @license
 * Copyright 2025 Google LLC
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *   http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { Crashlytics, CrashlyticsOptions } from './public-types';
import {
  BreadcrumbInstrumentationInternal,
  CrashlyticsFeatureInternal,
  CrashlyticsInternal,
  ErrorWithSymbol,
  MarkerInstrumentationName
} from './types';
import { Attributes, SeverityNumber, type TimeInput } from '@opentelemetry/api';
import { hrTimeToMilliseconds, timeInputToHrTime } from '@opentelemetry/core';
import type { FirebaseOptions } from '@firebase/app-types';
import {
  ALREADY_LOGGED_FLAG,
  CLIENT_CONFIG_API_VERSION,
  DEFAULT_CLIENT_CONFIG_ENDPOINT,
  DEFAULT_OTLP_EXPORT_ENDPOINT,
  DEFAULT_REGION
} from './constants';
import { recordError } from './api';

/**
 * Returns the breadcrumbs feature implementation if enabled in options.
 *
 * @internal
 */
export function getBreadcrumbsFeature(
  options?: CrashlyticsOptions
): CrashlyticsFeatureInternal | undefined {
  return options?.features?.find(
    (feature): feature is CrashlyticsFeatureInternal =>
      Boolean(
        feature &&
        (feature as CrashlyticsFeatureInternal).name === 'breadcrumbs'
      )
  );
}

/**
 * Returns true if the breadcrumbs feature is enabled and captures the marker instrumentation with
 * the given name.
 *
 * @internal
 */
export function hasBreadcrumbInstrumentation(
  options: CrashlyticsOptions | undefined,
  name: MarkerInstrumentationName
): boolean {
  return Boolean(
    getBreadcrumbsFeature(options)?.instrumentations?.some(
      instrumentation =>
        (instrumentation as BreadcrumbInstrumentationInternal).name === name
    )
  );
}

/**
 * Converts OpenTelemetry TimeInput to milliseconds since epoch.
 */
export function timeInputToMilliseconds(time: TimeInput): number {
  return hrTimeToMilliseconds(timeInputToHrTime(time));
}

/**
 * Generates a unique UUID v4 format string using the Web Crypto API.
 * Uses `crypto.randomUUID()` when available (Secure Contexts), otherwise falls back to
 * `crypto.getRandomValues()` for non-HTTPS contexts.
 *
 * @internal
 */
export function generateUuid(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID();
  }
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.getRandomValues === 'function'
  ) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    // Set RFC 4122 version 4 (0100xxxx) and variant 1 (10xxxxxx) bits.
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join(
      ''
    );
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
  }
  throw new Error('Web Crypto API is not available to generate a UUID.');
}

/**
 * Generate a new session UUID. We record it in two places:
 * 1. The client browser's sessionStorage (via attributesStore)
 * 2. In Cloud Logging as its own log entry
 */
export function startNewSession(crashlytics: Crashlytics): void {
  // Cast to CrashlyticsInternal to access internal loggerProvider
  const { loggerProvider, attributesStore } =
    crashlytics as CrashlyticsInternal;
  if (typeof sessionStorage !== 'undefined') {
    try {
      const sessionId = generateUuid();
      attributesStore.setSessionId(sessionId);

      const customAttributes = attributesStore.getLogAttributes();

      // Emit session creation log
      const logger = loggerProvider.getLogger('session-logger');
      logger.emit({
        severityNumber: SeverityNumber.DEBUG,
        body: 'Session created',
        attributes: customAttributes
      });
    } catch (e) {
      // Ignore errors accessing sessionStorage (e.g. security restrictions)
    }
  }
}

/**
 * Registers event listeners to flush logs when the page is hidden. In some cases multiple listeners
 * may trigger at the same time, but flushing only occurs once per batch.
 */
export function registerListeners(crashlytics: Crashlytics): () => void {
  if (typeof window !== 'undefined' && typeof document !== 'undefined') {
    const onVisibilityChange = async (): Promise<void> => {
      if (
        hasBreadcrumbInstrumentation(
          (crashlytics as CrashlyticsInternal).options,
          'lifecycleEvents'
        ) &&
        (document.visibilityState === 'visible' ||
          document.visibilityState === 'hidden')
      ) {
        logVisibilityEvent(crashlytics, document.visibilityState);
      }

      if (document.visibilityState === 'hidden') {
        await flush(crashlytics);
      }
    };

    const onPageHide = async (): Promise<void> => {
      await flush(crashlytics);
    };

    window.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);

    return () => {
      window.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
    };
  }
  return () => {};
}

let activeGlobalErrorListener: {
  crashlytics: Crashlytics;
  unsubscribe: () => void;
} | null = null;

/**
 * Registers global event listeners for uncaught errors and promise rejections.
 * Automatically avoids double logging if the error was already logged.
 *
 * @internal
 */
export function registerGlobalErrorListeners(
  crashlytics: Crashlytics
): () => void {
  if (
    typeof window === 'undefined' ||
    (crashlytics as CrashlyticsInternal).options?.captureUnhandledErrors ===
      false
  ) {
    return () => {};
  }

  if (activeGlobalErrorListener) {
    if (activeGlobalErrorListener.crashlytics === crashlytics) {
      return () => {};
    }
    activeGlobalErrorListener.unsubscribe();
  }

  const errorListener = (event: ErrorEvent): void => {
    if (event.error && (event.error as ErrorWithSymbol)[ALREADY_LOGGED_FLAG]) {
      return;
    }
    recordError(crashlytics, event.error);
  };

  const unhandledRejectionListener = (event: PromiseRejectionEvent): void => {
    if (
      event.reason &&
      (event.reason as ErrorWithSymbol)[ALREADY_LOGGED_FLAG]
    ) {
      return;
    }
    recordError(crashlytics, event.reason);
  };

  try {
    window.addEventListener('error', errorListener);
    window.addEventListener('unhandledrejection', unhandledRejectionListener);
  } catch (error) {
    console.warn(`Firebase Crashlytics was not initialized:\n`, error);
    return () => {};
  }

  let isUnsubscribed = false;
  const unsubscribe = (): void => {
    if (isUnsubscribed) {
      return;
    }
    isUnsubscribed = true;
    if (activeGlobalErrorListener?.unsubscribe === unsubscribe) {
      activeGlobalErrorListener = null;
    }
    window.removeEventListener('error', errorListener);
    window.removeEventListener(
      'unhandledrejection',
      unhandledRejectionListener
    );
  };

  activeGlobalErrorListener = {
    crashlytics,
    unsubscribe
  };

  return unsubscribe;
}

/**
 * Flushes all enqueued Crashlytics data immediately, instead of waiting for default batching.
 *
 * @beta
 *
 * @param crashlytics - The {@link Crashlytics} instance.
 * @returns a promise which is resolved when all flushes are complete
 */
export function flush(crashlytics: Crashlytics): Promise<void> {
  // Cast to CrashlyticsInternal to access internal loggerProvider
  return (crashlytics as CrashlyticsInternal).loggerProvider
    .forceFlush()
    .catch(err => {
      console.error('Error flushing logs from Firebase Crashlytics:', err);
    });
}

/**
 * Logs a page visibility transition event (foreground or background).
 *
 * @internal
 *
 * @param crashlytics - The {@link Crashlytics} instance.
 * @param visibilityState - The current page visibility state ('visible' or 'hidden').
 */
export function logVisibilityEvent(
  crashlytics: Crashlytics,
  visibilityState: 'visible' | 'hidden'
): void {
  const { loggerProvider, attributesStore } =
    crashlytics as CrashlyticsInternal;
  const logger = loggerProvider.getLogger('visibility-logger');
  const customAttributes: Attributes = attributesStore.getLogAttributes();

  const body =
    visibilityState === 'hidden'
      ? 'Background lifecycle event'
      : 'Foreground lifecycle event';

  logger.emit({
    severityNumber: SeverityNumber.INFO,
    body,
    attributes: customAttributes
  });
}

/**
 * Whether the page is currently hidden. Browsers set `visibilityState` to `hidden` before
 * dispatching `pagehide` when a document is unloaded, so this is also true during the unload flush.
 *
 * @internal
 */
export function isPageHidden(): boolean {
  return (
    typeof document !== 'undefined' && document.visibilityState === 'hidden'
  );
}

/**
 * Resolves the base telemetry endpoint URL based on the provided options.
 * Uses the regional endpoint (REP) format (`https://clienttelemetry.{region}.rep.googleapis.com`)
 * when a non-global region is specified and no custom `endpointUrl` override is provided.
 *
 * @internal
 */
export function getOtlpExportEndpointUrl(
  crashlyticsOptions: CrashlyticsOptions = {}
): string {
  const options = crashlyticsOptions || {};
  if (options.endpointUrl) {
    let end = options.endpointUrl.length;
    while (end > 0 && options.endpointUrl[end - 1] === '/') {
      end--;
    }
    return options.endpointUrl.slice(0, end);
  }
  const region = options.region || DEFAULT_REGION;
  if (region !== DEFAULT_REGION) {
    return `https://clienttelemetry.${region}.rep.googleapis.com`;
  }
  return DEFAULT_OTLP_EXPORT_ENDPOINT;
}

function getClientConfigEndpointUrl(
  crashlyticsOptions: CrashlyticsOptions = {}
): string {
  const region = crashlyticsOptions?.region || DEFAULT_REGION;
  if (region !== DEFAULT_REGION) {
    return `https://firebasetelemetry.${region}.rep.googleapis.com`;
  }
  return DEFAULT_CLIENT_CONFIG_ENDPOINT;
}

/**
 * Builds the fully-qualified `GetClientConfig` URL for an app, or returns `undefined` when the
 * app options are missing the project ID or the app ID.
 *
 * @internal
 */
export function getClientConfigUrl(
  firebaseOptions: FirebaseOptions,
  crashlyticsOptions: CrashlyticsOptions = {}
): string | undefined {
  const { projectId, appId } = firebaseOptions;
  if (!projectId || !appId) {
    return undefined;
  }
  const region = crashlyticsOptions?.region || DEFAULT_REGION;
  const base = getClientConfigEndpointUrl(crashlyticsOptions);
  return (
    `${base}/${CLIENT_CONFIG_API_VERSION}/projects/${projectId}` +
    `/locations/${region}/apps/${appId}/clientConfig`
  );
}

/**
 * Determines whether a given URL string targets an OTLP export endpoint: the Firebase Crashlytics
 * telemetry ingestion endpoint, or the custom endpoint when one is configured.
 * Used to automatically drop self-referential telemetry records (e.g. from ResourceTiming or Fetch instrumentations).
 *
 * @internal
 */
export function isOtlpExportUrl(
  url: unknown,
  customEndpoint?: string
): boolean {
  if (typeof url !== 'string' || !url) {
    return false;
  }
  if (
    /^https?:\/\/clienttelemetry\.(googleapis\.com|[a-z0-9-]+\.rep\.googleapis\.com)(\/|$)/.test(
      url
    )
  ) {
    return true;
  }
  if (customEndpoint && url.startsWith(customEndpoint)) {
    return true;
  }
  return false;
}

/**
 * Determines whether a given URL string is a `GetClientConfig` request, which the SDK sends to the
 * Firebase Telemetry API to fetch its sampling configuration.
 * Used to drop records about those requests (e.g. from ResourceTiming or Fetch instrumentations).
 *
 * @internal
 */
export function isClientConfigUrl(url: unknown): boolean {
  return (
    typeof url === 'string' &&
    /^https?:\/\/firebasetelemetry\.(googleapis\.com|[a-z0-9-]+\.rep\.googleapis\.com)\/[^?#]*\/clientConfig([?#]|$)/.test(
      url
    )
  );
}

/**
 * Replaces the pathname of an `http:` or `https:` URL with a templated route pattern while
 * preserving its origin, query string, and fragment. Returns the original URL unchanged if
 * `pathname` is empty, the URL cannot be parsed, or the URL does not use `http:` or `https:`.
 *
 * @internal
 */
export function templateUrlPathname(url: string, pathname: string): string {
  if (!pathname) {
    return url;
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return url;
  }
  const normalizedPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  return `${parsed.origin}${normalizedPath}${parsed.search}${parsed.hash}`;
}

/**
 * Strips query strings and fragments from a URL by removing everything from the first `?` or `#`
 * onward.
 *
 * @internal
 */
export function stripUrlQueryAndFragment(url: string): string {
  const queryIndex = url.indexOf('?');
  const hashIndex = url.indexOf('#');
  let cutIndex = -1;
  if (queryIndex !== -1 && hashIndex !== -1) {
    cutIndex = Math.min(queryIndex, hashIndex);
  } else if (queryIndex !== -1) {
    cutIndex = queryIndex;
  } else if (hashIndex !== -1) {
    cutIndex = hashIndex;
  }
  return cutIndex === -1 ? url : url.slice(0, cutIndex);
}

/**
 * Parses a JSON string and strips query strings and fragments from any `http(s)://` URLs or
 * root-relative URLs (starting with `/`), while leaving non-URL strings (such as CSS selectors
 * containing `#id`) untouched. Returns the original string if parsing fails, the root value is
 * not an object, or no URLs required stripping.
 *
 * @internal
 */
export function sanitizeUrlsInJson(json: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return json;
  }

  if (!parsed || typeof parsed !== 'object') {
    return json;
  }

  let changed = false;

  const parseValue = (value: unknown): unknown => {
    if (typeof value === 'string') {
      if (/^https?:\/\//i.test(value) || /^\/[^?#\s]*[?#]/.test(value)) {
        const stripped = stripUrlQueryAndFragment(value);
        if (stripped !== value) {
          changed = true;
          return stripped;
        }
      }
      return value;
    }

    if (Array.isArray(value)) {
      return value.map(item => parseValue(item));
    }

    if (value && typeof value === 'object') {
      const record = value as Record<string, unknown>;
      const result: Record<string, unknown> = {};
      for (const [entryKey, entryValue] of Object.entries(record)) {
        result[entryKey] = parseValue(entryValue);
      }
      return result;
    }

    return value;
  };

  const sanitized = parseValue(parsed);
  return changed ? JSON.stringify(sanitized) : json;
}
