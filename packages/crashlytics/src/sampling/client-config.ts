/**
 * @license
 * Copyright 2026 Google LLC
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

import { context, diag } from '@opentelemetry/api';
import { suppressTracing } from '@opentelemetry/core';
import {
  CLIENT_CONFIG_FALLBACK_REFRESH_INTERVAL_MS,
  CLIENT_CONFIG_FETCH_TIMEOUT_MS,
  CLIENT_CONFIG_MAX_REFRESH_INTERVAL_MS,
  CLIENT_CONFIG_MIN_REFRESH_INTERVAL_MS,
  CLIENT_CONFIG_REUSE_WINDOW_MS,
  TELEMETRY_CONFIG_NOT_FOUND_REASON
} from '../constants';
import { isPageHidden } from '../helpers';
import { isTelemetryDebugEnabled } from './debug-override';

/**
 * Operational telemetry configuration for a Firebase app, as served by the Firebase Telemetry
 * API's `GetClientConfig` RPC.
 *
 * @internal
 */
export interface ClientConfig {
  /**
   * Session sampling rate in `[0.0, 1.0]`. `0.0` pauses collection: only sessions forced by the
   * telemetry debug override are exported. The device applies it as served.
   */
  samplingRate: number;
  /**
   * Whether telemetry collection is enabled for the app. A disabled app exports nothing, not even
   * sessions forced by the telemetry debug override.
   */
  enabled: boolean;
}

/** Configuration used when nothing has been fetched or cached yet: collect everything. */
const DEFAULT_CLIENT_CONFIG: ClientConfig = Object.freeze({
  samplingRate: 1.0,
  enabled: true
});

/**
 * Configuration used after `GetClientConfig` definitively rejects the app (see
 * {@link isDefinitiveFailure}): the backend rejects all of its telemetry, so nothing is collected.
 */
const UNAVAILABLE_CLIENT_CONFIG: ClientConfig = Object.freeze({
  samplingRate: 0,
  enabled: false
});

/** Enablement state enum values as serialized by the `ClientConfig` proto. */
const ENABLEMENT_STATE_DISABLED = 'TELEMETRY_ENABLEMENT_STATE_DISABLED';

/** `@type` of a `google.rpc.ErrorInfo` entry in a Google API error response's `details`. */
const ERROR_INFO_TYPE = 'type.googleapis.com/google.rpc.ErrorInfo';

/**
 * Whether a failed `GetClientConfig` response is a definitive answer rather than a transient
 * failure. The backend rejects the app's telemetry in all of these cases, so collecting it would
 * only waste the user's bandwidth and the backend's capacity:
 * - 404: the app has no telemetry configuration (it hasn't been onboarded) or isn't active.
 * - 403: the request was denied, e.g. the API key doesn't allow the Firebase Telemetry API.
 * - 400: the request is invalid, e.g. a malformed app ID.
 *
 * Every other failure (network errors, timeouts, 429, 5xx) is treated as transient.
 */
function isDefinitiveFailure(status: number): boolean {
  return status === 400 || status === 403 || status === 404;
}

/** The parts of a Google API error response body (`google.rpc.Status` as JSON) the SDK reads. */
interface ApiError {
  message?: string;
  reason?: string;
}

/**
 * Reads the error `message` and the `google.rpc.ErrorInfo` `reason` from a failed response's JSON
 * body. Returns an empty object if the body isn't a Google API error.
 */
async function readApiError(response: Response): Promise<ApiError> {
  try {
    const body = (await response.json()) as {
      error?: { message?: unknown; details?: unknown };
    } | null;
    const error = body?.error;
    const message =
      typeof error?.message === 'string' ? error.message : undefined;
    const details = Array.isArray(error?.details) ? error.details : [];
    const errorInfo = details.find(
      (detail: unknown): detail is { reason?: unknown } =>
        typeof detail === 'object' &&
        detail !== null &&
        (detail as Record<string, unknown>)['@type'] === ERROR_INFO_TYPE
    );
    const reason =
      typeof errorInfo?.reason === 'string' ? errorInfo.reason : undefined;
    return { message, reason };
  } catch (e) {
    return {};
  }
}

/** Developer-facing explanation of why telemetry isn't collected after a definitive failure. */
function unavailableMessage(status: number, apiError: ApiError): string {
  const prefix =
    'Firebase Crashlytics: telemetry is not collected for this app';
  if (apiError.reason === TELEMETRY_CONFIG_NOT_FOUND_REASON) {
    return `${prefix} because it is not set up yet. Finish onboarding the app in the Firebase console.`;
  }
  const detail = apiError.message ? `: ${apiError.message}` : '.';
  if (status === 403) {
    return `${prefix} because the client config request was denied (HTTP 403). Check that the app is active and that the API key allows the Firebase Telemetry API${detail}`;
  }
  return `${prefix} because the client config request failed with HTTP ${status}${detail}`;
}

/**
 * Returns `rate` if it is a valid session sampling rate in `[0.0, 1.0]`, otherwise `1.0`
 * (keep all sessions).
 */
function normalizeSamplingRate(rate: unknown): number {
  const value = typeof rate === 'string' ? Number(rate) : rate;
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    value < 0 ||
    value > 1
  ) {
    return DEFAULT_CLIENT_CONFIG.samplingRate;
  }
  return value;
}

/**
 * Parses a `GetClientConfig` JSON response body into a {@link ClientConfig}.
 *
 * The response only contains `enablementState` and `samplingRate`.
 */
function parseClientConfigResponse(body: unknown): ClientConfig {
  const response = (body ?? {}) as Record<string, unknown>;
  if (response['enablementState'] === ENABLEMENT_STATE_DISABLED) {
    return { samplingRate: 0, enabled: false };
  }
  return {
    samplingRate: normalizeSamplingRate(response['samplingRate']),
    enabled: true
  };
}

/**
 * Returns how long a long-running page waits before re-fetching the configuration, given the
 * `Cache-Control` header of the last `GetClientConfig` response: its `max-age` plus
 * `stale-while-revalidate`.
 */
function getRefreshIntervalMs(cacheControl: string | null): number {
  const directives = new Map<string, string>();
  for (const directive of (cacheControl ?? '').split(',')) {
    const [name, value = ''] = directive.trim().toLowerCase().split('=', 2);
    if (name) {
      directives.set(name, value.replace(/^"|"$/g, ''));
    }
  }
  const maxAgeSeconds = Number(directives.get('max-age'));
  if (
    directives.has('no-store') ||
    directives.has('no-cache') ||
    !Number.isFinite(maxAgeSeconds) ||
    maxAgeSeconds <= 0
  ) {
    return CLIENT_CONFIG_FALLBACK_REFRESH_INTERVAL_MS;
  }
  const staleSeconds = Number(directives.get('stale-while-revalidate'));
  const intervalMs =
    (maxAgeSeconds + (staleSeconds > 0 ? staleSeconds : 0)) * 1000;
  return Math.min(
    Math.max(intervalMs, CLIENT_CONFIG_MIN_REFRESH_INTERVAL_MS),
    CLIENT_CONFIG_MAX_REFRESH_INTERVAL_MS
  );
}

/**
 * Holds the client telemetry configuration for one Crashlytics instance.
 *
 * Lifecycle:
 * - **Cold start**: the last known configuration is loaded synchronously from `localStorage`. If
 *   there is none, {@link DEFAULT_CLIENT_CONFIG} is used so application startup is never delayed.
 * - **Background refresh**: {@link ClientConfigStore.start} issues a non-blocking fetch of
 *   `GetClientConfig`; when it returns, the in-memory configuration and the local cache are
 *   updated.
 * - **Periodic refresh**: the configuration is re-fetched each time the last response's cache
 *   lifetime (`max-age` + `stale-while-revalidate`) passes, deferred while the page is hidden,
 *   until the session's sampling decision is made; it isn't read after that. Short-lived pages
 *   unload before the first refresh, so only long-running pages refresh.
 *
 * Fetches go through the browser's HTTP cache (the default `fetch` cache mode), which honors the
 * server's `Cache-Control` and `Age` headers, so a fetch never returns a configuration older than
 * one cache lifetime (16 minutes by default) and repeated fetches are cheap.
 *
 * Failed fetches are handled by kind:
 * - **Definitive** (HTTP 400, 403, 404; see {@link isDefinitiveFailure}): the backend rejects the
 *   app's telemetry, e.g. because the app hasn't been onboarded, so
 *   {@link UNAVAILABLE_CLIENT_CONFIG} (collect nothing) takes effect for this page. It isn't
 *   cached: the next page load starts from the cached or default configuration and fetches again.
 *   In debug mode (see {@link isTelemetryDebugEnabled}), a console warning explains why.
 * - **Transient** (network errors, timeouts, 429, 5xx): the previous configuration stays in
 *   effect (the cached one, else the default) and telemetry continues to flow; the server
 *   re-samples it with the current rate.
 *
 * Failed fetches are not retried early, because error responses are never cached and every retry
 * would reach the backend.
 *
 * @internal
 */
export class ClientConfigStore {
  private _config: ClientConfig;
  private _started = false;
  private _latestRefresh?: Promise<void>;
  private _latestRefreshStartedAt = 0;
  private _refreshTimer?: ReturnType<typeof setTimeout>;
  private _nextRefreshAt = 0;

  /**
   * @param _url - Fully-qualified `GetClientConfig` URL, or `undefined` when the configuration
   *   cannot be fetched. In that case the store only ever serves the cached
   *   or default configuration.
   * @param _storageKey - `localStorage` key.
   */
  constructor(
    private readonly _url: string | undefined,
    private readonly _storageKey: string
  ) {
    this._config = this._loadFromStorage() ?? DEFAULT_CLIENT_CONFIG;
  }

  get config(): ClientConfig {
    return this._config;
  }

  get url(): string | undefined {
    return this._url;
  }

  /**
   * Fetches the configuration without waiting for the response, and schedules periodic refreshes until {@link ClientConfigStore.stop} is called. Safe to call more than once. Does nothing when the configuration can't be fetched here: no URL is
   * configured, it isn't running in a browser, or `fetch` isn't available.
   */
  start(): void {
    if (this._started || !this._canFetch()) {
      return;
    }
    this._started = true;
    if (
      typeof document !== 'undefined' &&
      typeof document.addEventListener === 'function'
    ) {
      document.addEventListener('visibilitychange', this._onVisibilityChange);
    }
    void this.refresh();
  }

  /**
   * Stops periodic refreshes.
   */
  stop(): void {
    clearTimeout(this._refreshTimer);
    this._refreshTimer = undefined;
    if (typeof document !== 'undefined') {
      document.removeEventListener(
        'visibilitychange',
        this._onVisibilityChange
      );
    }
    this._started = false;
  }

  /**
   * Returns the refresh started less than `CLIENT_CONFIG_REUSE_WINDOW_MS` (1 minute) ago, whether
   * it is still in flight, succeeded or failed, or starts a new one. Never rejects.
   */
  refreshIfStale(): Promise<void> {
    if (
      this._latestRefresh &&
      Date.now() - this._latestRefreshStartedAt < CLIENT_CONFIG_REUSE_WINDOW_MS
    ) {
      return this._latestRefresh;
    }
    return this.refresh();
  }

  /**
   * Fetches the latest configuration. Once the store is started, also schedules the next periodic refresh. Never rejects.
   */
  refresh(): Promise<void> {
    this._latestRefreshStartedAt = Date.now();
    const refresh = this._fetchAndStore().then(refreshIntervalMs => {
      if (
        refreshIntervalMs !== undefined &&
        this._started &&
        this._latestRefresh === refresh
      ) {
        this._scheduleRefresh(refreshIntervalMs);
      }
    });
    this._latestRefresh = refresh;
    return refresh;
  }

  /**
   * Schedules the next periodic refresh. If it falls due while the page is hidden, it is deferred
   * until the page becomes visible again.
   */
  private _scheduleRefresh(delayMs: number): void {
    clearTimeout(this._refreshTimer);
    this._nextRefreshAt = Date.now() + delayMs;
    this._refreshTimer = setTimeout(() => {
      this._refreshTimer = undefined;
      if (!isPageHidden()) {
        void this.refreshIfStale();
      }
    }, delayMs);
  }

  /** Runs a periodic refresh that fell due while the page was hidden. */
  private readonly _onVisibilityChange = (): void => {
    if (!isPageHidden() && Date.now() >= this._nextRefreshAt) {
      void this.refreshIfStale();
    }
  };

  /** Whether the configuration can be fetched here: a URL is configured, in a browser with `fetch`. */
  private _canFetch(): boolean {
    return (
      !!this._url &&
      typeof window !== 'undefined' &&
      typeof fetch === 'function'
    );
  }

  /**
   * Fetches `GetClientConfig` and updates the in-memory configuration: with the served
   * configuration on success (also cached locally), or with {@link UNAVAILABLE_CLIENT_CONFIG} on a
   * definitive failure (not cached). Resolves with the delay until the next periodic refresh, or
   * `undefined` when the configuration can't be fetched at all. Never rejects.
   */
  private async _fetchAndStore(): Promise<number | undefined> {
    if (!this._canFetch()) {
      return undefined;
    }
    const abortController = new AbortController();
    const timeout = setTimeout(
      () => abortController.abort(),
      CLIENT_CONFIG_FETCH_TIMEOUT_MS
    );
    try {
      const response = await context.with(
        suppressTracing(context.active()),
        () =>
          fetch(this._url!, {
            method: 'GET',
            mode: 'cors',
            credentials: 'omit',
            // No `cache` option: the browser's HTTP cache serves the response for as long as the
            // server's `Cache-Control` allows.
            headers: { Accept: 'application/json' },
            signal: abortController.signal
          })
      );
      if (!response.ok) {
        if (isDefinitiveFailure(response.status)) {
          this._config = UNAVAILABLE_CLIENT_CONFIG;
          const message = unavailableMessage(
            response.status,
            await readApiError(response)
          );
          if (isTelemetryDebugEnabled()) {
            console.warn(message);
          } else {
            diag.debug(message);
          }
        } else {
          diag.debug(
            `Firebase Crashlytics: client config fetch failed with status ${response.status}`
          );
        }
        return CLIENT_CONFIG_FALLBACK_REFRESH_INTERVAL_MS;
      }
      const body: unknown = await response.json();
      this._config = parseClientConfigResponse(body);
      this._saveToStorage(this._config);
      return getRefreshIntervalMs(response.headers.get('Cache-Control'));
    } catch (error) {
      diag.debug('Firebase Crashlytics: client config fetch failed', error);
      return CLIENT_CONFIG_FALLBACK_REFRESH_INTERVAL_MS;
    } finally {
      clearTimeout(timeout);
    }
  }

  private _loadFromStorage(): ClientConfig | undefined {
    try {
      const raw = localStorage.getItem(this._storageKey);
      // Only the SDK writes this entry, so the stored config is used as-is.
      return raw ? (JSON.parse(raw) as ClientConfig) : undefined;
    } catch (e) {
      // localStorage is unavailable (e.g. outside a browser or blocked) or the entry is corrupt.
      return undefined;
    }
  }

  private _saveToStorage(config: ClientConfig): void {
    try {
      localStorage.setItem(this._storageKey, JSON.stringify(config));
    } catch (e) {
      // Ignore errors accessing localStorage (e.g. quota exceeded or security restrictions)
    }
  }
}
