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

import { FirebaseSqlErrorCategory, Code, FirebaseSqlError } from './error';

/**
 * Connection and routing configuration for a {@link FirebaseSql} service client instance
 * initialized via {@link (getSql:1) | getSql()}.
 *
 * @remarks
 * Passed to {@link (getSql:1) | getSql()}, which validates `serviceId`, `location`, `host`, and `port`,
 * creates a shallow frozen copy, and resolves the PostgREST endpoint URL as
 * `{http|https}://{host}[:{port}]/v1/projects/{projectId}/locations/{location}/services/{serviceId}/postgrest`.
 *
 * Instance caching and HTTP headers: {@link (getSql:1) | getSql()} deduplicates instances by
 * `(app, restUrl, schemaName)`. Use {@link FirebaseSql.setHeaders} to configure
 * client-wide static headers while {@link FirebaseSql.isMutable} is `true`, and use
 * {@link Builder.setHeader} for per-request header overrides. See {@link (getSql:1) | getSql()} for
 * client initialization and error rules.
 *
 * @example
 * Configure a `ServiceConfig` using the default schema:
 * ```ts
 * import type { ServiceConfig } from 'firebase/sql';
 *
 * const serviceConfig: ServiceConfig = {
 *   serviceId: 'events-db',
 *   location: 'us-central1'
 * };
 * ```
 *
 * @example
 * Configure a `ServiceConfig` targeting a non-default PostgreSQL schema:
 * ```ts
 * import type { ServiceConfig } from 'firebase/sql';
 *
 * const analyticsServiceConfig: ServiceConfig = {
 *   serviceId: 'events-db',
 *   location: 'us-central1',
 *   schemaName: 'analytics'
 * };
 * ```
 *
 * @public
 */
export interface ServiceConfig {
  /**
   * Target PostgreSQL schema exposed by PostgREST (for example, `'analytics'`).
   *
   * @remarks
   * Defaults to `undefined`. When specified, sends `Accept-Profile: <schemaName>` on `GET` and
   * `HEAD` requests and `Content-Profile: <schemaName>` on `POST`, `PATCH`, and `DELETE` mutations.
   * Omitting `schemaName` (or passing `undefined`) omits profile headers and uses the server's
   * default exposed schema, so specifying `'public'` is unnecessary when `'public'` is the default
   * schema.
   *
   * Do not pass an empty string `''`—it sends an empty profile header that PostgREST rejects with
   * HTTP `406` (`'PGRST106'`). Must be a valid HTTP header value (Latin-1 characters with no CR or
   * LF); otherwise awaiting any builder on the client rejects with a `TypeError` when setting the
   * profile header. Note that omitting `schemaName` and passing an explicit `schemaName` string
   * produce distinct cached {@link FirebaseSql} instances.
   */
  schemaName?: string | undefined;

  /**
   * Non-empty Firebase SQL service identifier within the Firebase project (for example, `'events-db'`).
   *
   * @remarks
   * Required. Passing an empty string, `'.'`, or `'..'` causes {@link (getSql:1) | getSql()} to
   * throw {@link FirebaseSqlError} (`invalid-argument`). Percent-encoded when constructing the
   * `/services/{serviceId}/postgrest` URL path.
   */
  serviceId: string;

  /**
   * Non-empty Google Cloud region hosting the Firebase SQL service (for example, `'us-central1'`).
   *
   * @remarks
   * Required. Passing an empty string, `'.'`, or `'..'` causes {@link (getSql:1) | getSql()} to
   * throw {@link FirebaseSqlError} (`invalid-argument`). Percent-encoded when constructing the
   * `/locations/{location}/` URL path.
   */
  location: string;

  /**
   * Custom endpoint hostname (without protocol, port, or path) overriding the default Firebase SQL service host.
   *
   * @remarks
   * Defaults to `'firebasedataconnect.googleapis.com'`. Must be a non-empty bare hostname (for
   * example, `'localhost'`, `'127.0.0.1'`, `'[::1]'`, or `'example.com'`). Hostnames containing
   * schemes, embedded ports, userinfo, paths/queries/fragments, ASCII whitespace or control
   * characters, URL syntax characters (`/`, `?`, `#`, `@`, `\`, `%`), leading or consecutive dots
   * (`.example.com`, `example..com`), unbracketed or malformed IPv6 addresses, or other invalid
   * host code points cause {@link (getSql:1) | getSql()} to throw
   * {@link FirebaseSqlError} (`invalid-argument`).
   */
  host?: string | undefined;

  /**
   * Custom TCP port number appended to the resolved service endpoint URL.
   *
   * @remarks
   * Defaults to `undefined`. When provided, must be an integer between `1` and `65535` inclusive;
   * non-integers or out-of-range values cause {@link (getSql:1) | getSql()} to throw
   * {@link FirebaseSqlError} (`invalid-argument`).
   */
  port?: number | undefined;

  /**
   * Controls whether requests use `https:` (`true` or `undefined`) or `http:` (`false`).
   *
   * @remarks
   * Defaults to `true`. Omitting `sslEnabled` and setting `sslEnabled: true` resolve to the same
   * `https:` endpoint and share the same cached {@link FirebaseSql} instance.
   */
  sslEnabled?: boolean | undefined;
}

/**
 * Creates a mutable shallow copy of a `ServiceConfig` object (`Object.assign({}, serviceConfig)`).
 * @internal
 */
export function copyServiceConfig(serviceConfig: ServiceConfig): ServiceConfig {
  return Object.assign({}, serviceConfig);
}

/**
 * Freezes a `ServiceConfig` object in place using `Object.freeze` and returns `void`.
 * @internal
 */
export function freezeServiceConfig(serviceConfig: ServiceConfig): void {
  Object.freeze(serviceConfig);
}

/**
 * Validates that a required URL path segment (`projectId`, `serviceId`, or `location`) is a
 * non-empty string and not a dot path segment (`'.'` or `'..'`).
 *
 * @throws `FirebaseSqlError` with `Code.INVALID_ARGUMENT` and `FirebaseSqlErrorCategory.SQL_CLIENT` if the value is missing, empty, `'.'`, or `'..'`.
 * @internal
 */
export function validateRequiredPathSegment(
  name: string,
  value: unknown
): asserts value is string {
  if (typeof value !== 'string') {
    throw new FirebaseSqlError(
      Code.INVALID_ARGUMENT,
      `${name} is required.`,
      FirebaseSqlErrorCategory.SQL_CLIENT
    );
  }
  if (value.length === 0) {
    throw new FirebaseSqlError(
      Code.INVALID_ARGUMENT,
      `${name} must not be empty.`,
      FirebaseSqlErrorCategory.SQL_CLIENT
    );
  }
  if (value === '.' || value === '..') {
    throw new FirebaseSqlError(
      Code.INVALID_ARGUMENT,
      `${name} must not be "${value}".`,
      FirebaseSqlErrorCategory.SQL_CLIENT
    );
  }
}

// ASCII control/whitespace characters (`\x00`-`\x20`, `\x7f`) and URL syntax
// delimiters (`/`, `?`, `#`, `@`, `\`, `%`) that are never valid in a bare
// hostname.
// eslint-disable-next-line no-control-regex
const INVALID_HOST_CHARS_REGEX = /[\x00-\x20\x7f/?#@\\%]/;

/**
 * Validates that the provided host is a valid hostname.
 *
 * @throws `FirebaseSqlError` with `Code.INVALID_ARGUMENT` and `FirebaseSqlErrorCategory.SQL_CLIENT` if host is invalid.
 */
function validateHost(host: unknown): void {
  if (host === undefined) {
    return;
  }

  // Per the WHATWG URL standard, delegating solely to `url.hostname = host` is
  // too permissive for validating a bare hostname:
  // - `/`, `?`, `#`, and `\` silently truncate the remainder of the string
  //   (e.g., `example.com/path` becomes `example.com`).
  // - ASCII tabs and newlines (`\t`, `\n`, `\r`) are silently stripped before
  //   parsing (e.g., `exa\tmple.com` becomes `example.com`).
  // - Leading dots (`.example.com`) and consecutive dots (`example..com`) are
  //   accepted as valid hostnames.
  // - Percent-encoded sequences like `%2e` are decoded rather than rejected.
  // Reject non-strings, empty strings, ASCII control/whitespace characters,
  // URL delimiters/syntax characters (`/`, `?`, `#`, `@`, `\`, `%`), and empty
  // DNS labels explicitly before delegating the remaining hostname checks
  // (embedded ports like `example.com:8080`, unbracketed/malformed IPv6 like
  // `::1` or `[::1`, and forbidden host code points like `<`, `>`, `|`, `^`) to
  // `URL.hostname`.
  if (
    typeof host !== 'string' ||
    host.length === 0 ||
    INVALID_HOST_CHARS_REGEX.test(host) ||
    (!host.startsWith('[') && (host.startsWith('.') || host.includes('..')))
  ) {
    throw new FirebaseSqlError(
      Code.INVALID_ARGUMENT,
      `Invalid host: "${String(host)}".`,
      FirebaseSqlErrorCategory.SQL_CLIENT
    );
  }

  const placeholder =
    host === 'placeholder.invalid'
      ? 'placeholder2.invalid'
      : 'placeholder.invalid';
  const url = new URL(`https://${placeholder}`);
  url.hostname = host;
  if (url.hostname === placeholder || url.hostname === '') {
    throw new FirebaseSqlError(
      Code.INVALID_ARGUMENT,
      `Invalid host: "${String(host)}".`,
      FirebaseSqlErrorCategory.SQL_CLIENT
    );
  }
}

/**
 * Validates that the provided port is a valid TCP port number.
 *
 * @throws `FirebaseSqlError` with `Code.INVALID_ARGUMENT` and `FirebaseSqlErrorCategory.SQL_CLIENT` if port is invalid.
 */
function validatePort(port: unknown): void {
  if (port === undefined) {
    return;
  }
  if (
    typeof port !== 'number' ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535
  ) {
    throw new FirebaseSqlError(
      Code.INVALID_ARGUMENT,
      `Port must be a valid integer between 1 and 65535 if provided. Received: ${String(port)}.`,
      FirebaseSqlErrorCategory.SQL_CLIENT
    );
  }
}

/**
 * Copies the given `ServiceConfig` via {@link copyServiceConfig}, freezes the copy in
 * place, validates required fields (`serviceId`, `location`) and optional `host` and `port`, and
 * returns the frozen copy.
 *
 * @returns a frozen shallow copy of the ServiceConfig.
 * @throws `FirebaseSqlError` with `Code.INVALID_ARGUMENT` and `FirebaseSqlErrorCategory.SQL_CLIENT` if `serviceConfig` is missing or any validated field is invalid.
 * @internal
 */
export function validateServiceConfig(
  serviceConfig: ServiceConfig
): ServiceConfig {
  if (!serviceConfig) {
    throw new FirebaseSqlError(
      Code.INVALID_ARGUMENT,
      'ServiceConfig must be provided.',
      FirebaseSqlErrorCategory.SQL_CLIENT
    );
  }

  serviceConfig = copyServiceConfig(serviceConfig);
  freezeServiceConfig(serviceConfig);

  validateRequiredPathSegment('serviceId', serviceConfig.serviceId);
  validateRequiredPathSegment('location', serviceConfig.location);
  validateHost(serviceConfig.host);
  validatePort(serviceConfig.port);

  return serviceConfig;
}
