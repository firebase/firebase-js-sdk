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

/** Type constant for Firebase Crashlytics. */
export const CRASHLYTICS_TYPE = 'crashlytics';

/** The name of the tracer for Firebase Crashlytics. */
export const CRASHLYTICS_TRACER_NAME = 'firebase.crashlytics';

/**
 * Name of the logger that `recordError()` emits error records with. Error records are exported as
 * soon as they are emitted, instead of being buffered with the breadcrumbs.
 */
export const ERROR_LOGGER_NAME = 'error-logger';

/** The default endpoint for the Cloud Client Telemetry API. */
export const DEFAULT_OTLP_EXPORT_ENDPOINT =
  'https://clienttelemetry.googleapis.com';

/** Default region for telemetry data. */
export const DEFAULT_REGION = 'global';

/**
 * The default endpoint for the Firebase Telemetry API, which serves the client telemetry
 * configuration (`GetClientConfig`) used for client-side session sampling.
 */
export const DEFAULT_CLIENT_CONFIG_ENDPOINT =
  'https://firebasetelemetry.googleapis.com';

/** API version of the `GetClientConfig` RPC on the Firebase Telemetry API. */
export const CLIENT_CONFIG_API_VERSION = 'v1alpha';

/**
 * Refresh period for long-running pages when a `GetClientConfig` response does not say how long it
 * may be cached (e.g. `Cache-Control: no-store`, a missing header, or a failed fetch). Otherwise
 * the period is the response's `max-age` + `stale-while-revalidate`, which the server controls.
 */
export const CLIENT_CONFIG_FALLBACK_REFRESH_INTERVAL_MS = 15 * 60 * 1000;

/** Lower bound on the refresh period derived from a `GetClientConfig` response's `Cache-Control`. */
export const CLIENT_CONFIG_MIN_REFRESH_INTERVAL_MS = 60 * 1000;

/**
 * Upper bound on the refresh period derived from a `GetClientConfig` response's `Cache-Control`.
 * Also keeps the timer delay far below `setTimeout`'s 2^31 - 1 ms limit.
 */
export const CLIENT_CONFIG_MAX_REFRESH_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * A config refresh started less than this long ago is reused instead of fetching again (e.g. the
 * startup fetch, when a debug session refreshes the configuration right after page load).
 */
export const CLIENT_CONFIG_REUSE_WINDOW_MS = 60 * 1000;

/** Timeout for a single `GetClientConfig` fetch. */
export const CLIENT_CONFIG_FETCH_TIMEOUT_MS = 5000;

/** localStorage key prefix for the cached client telemetry configuration (per app and region). */
export const LOCAL_STORAGE_CLIENT_CONFIG_KEY_PREFIX =
  'firebasecrashlytics.clientconfig';

/**
 * sessionStorage key prefix for the persisted session sampling decision. The session ID is shared by every app on
 * the page, but each app samples it with its own configuration.
 */
export const SESSION_STORAGE_SAMPLING_DECISION_KEY_PREFIX =
  'firebasecrashlytics.sampling';

/** sessionStorage key marking that the telemetry debug override is active for this session. */
export const SESSION_STORAGE_DEBUG_KEY = 'firebasecrashlytics.debug';

/**
 * Global flag developers can set to force 100% telemetry collection, at any sampling rate, unless
 * telemetry collection is disabled.
 */
export const TELEMETRY_DEBUG_GLOBAL_FLAG = 'FIREBASE_TELEMETRY_DEBUG';

/** URL query parameter that enables the telemetry debug override for the browser session. */
export const TELEMETRY_DEBUG_QUERY_PARAM = 'firebase_telemetry_debug';

/**
 * Attribute stamped on every exported log record and span with the session sampling rate that
 * was in effect when the session's sampling decision was made. The backend uses it as the
 * extrapolation weight (`1 / rate`) and to reconcile stale client rates with the live config.
 */
export const ATTR_KEY_SESSION_SAMPLING_RATE = 'session.sampling.rate';

/**
 * Attribute stamped as `true` on every exported log record and span of a session whose sampling
 * was forced by the telemetry debug override; absent otherwise. The server keeps these sessions at
 * any configured rate, including `0.0`, but still drops them when telemetry collection is disabled.
 */
export const ATTR_KEY_SESSION_SAMPLING_FORCED = 'session.sampling.forced';

/**
 * Number of hash buckets used by the deterministic session sampling decision. The server
 * re-evaluates the same decision when the configured rate is lowered, and released SDKs keep using
 * this value, so it must never change.
 */
export const SESSION_SAMPLING_HASH_BUCKETS = 10000;

/** Label keys for resource attributes in telemetry providers. */
export const RESOURCE_ATTRIBUTE_KEYS = {
  GCP_PROJECT_ID: 'gcp.project_id',
  GCP_FIREBASE_APP_ID: 'gcp.firebase.app_id',
  CLOUD_REGION: 'cloud.region'
};

/** Symbol for the internal flag indicating an error has already been logged. */
export const ALREADY_LOGGED_FLAG = Symbol('firebase_crashlytics_logged');

/** Resource attribute key representing the web application domain in the tracing provider. */
export const GCP_FIREBASE_DOMAIN = 'gcp.firebase.domain';

/**
 * The namespace for Next.js request attributes that we write in telemetry log entries.
 */
const NEXTJS_ATTRIBUTE_NAMESPACE = 'nextjs';

/**
 * The keys for Next.js request attributes that we write in telemetry log entries.
 */
export const NEXTJS_REQUEST_ATTRIBUTE_KEYS = {
  PATH: `${NEXTJS_ATTRIBUTE_NAMESPACE}.path`,
  METHOD: `${NEXTJS_ATTRIBUTE_NAMESPACE}.method`,
  ROUTER_KIND: `${NEXTJS_ATTRIBUTE_NAMESPACE}.router_kind`,
  ROUTE_TYPE: `${NEXTJS_ATTRIBUTE_NAMESPACE}.route_type`
};

/**
 * Maximum safe payload size (in bytes) to use with keepalive: true.
 * Browsers limit total keepalive data to 64KB, which includes both the request body
 * and all HTTP request headers. We use 60,000 bytes as a safe limit to leave a buffer
 * of ~5KB for headers (such as large App Check tokens, API keys, and content-type).
 */
export const KEEPALIVE_MAX_PAYLOAD_SIZE = 60000;

/** OpenTelemetry event name emitted by `WebVitalsInstrumentation`. */
export const WEB_VITAL_EVENT_NAME = 'browser.web_vital';

/** OpenTelemetry attribute key for the Web Vital metric name (`cls`, `fcp`, `inp`, `lcp`, `ttfb`). */
export const WEB_VITAL_NAME_ATTR = 'browser.web_vital.name';

/** OpenTelemetry event name emitted by `NavigationTimingInstrumentation`. */
export const NAVIGATION_TIMING_EVENT_NAME = 'browser.navigation_timing';

/** OpenTelemetry attribute key for the navigation timing type (`navigate`, `reload`, `back_forward`, `prerender`). */
export const NAVIGATION_TIMING_TYPE_ATTR = 'browser.navigation_timing.type';

/** OpenTelemetry span name emitted by `DocumentLoadInstrumentation` for page loads. */
export const DOCUMENT_LOAD_SPAN_NAME = 'documentLoad';

/** OpenTelemetry span name emitted by `DocumentLoadInstrumentation` for the main document fetch. */
export const DOCUMENT_FETCH_SPAN_NAME = 'documentFetch';
