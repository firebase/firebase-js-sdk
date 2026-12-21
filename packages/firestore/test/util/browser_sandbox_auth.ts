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

/**
 * Browser-only Vitest setup file for routing requests to protected
 * `*.sandbox.googleapis.com` endpoints through the local Vitest Vite server
 * proxy in nightly CI without changing production SDK transport code.
 *
 * Browser WebChannel sets `encodeInitMessageHeaders = true` (omitting the HTTP
 * `Authorization` header), and attaching a cross-origin `Authorization` header
 * in the browser triggers an unauthenticated CORS `OPTIONS` preflight that
 * protected sandbox frontends reject from external CI runners. Rewriting
 * `https://*.sandbox.googleapis.com` requests to the same-origin Vite proxy
 * avoids CORS preflights while letting the Node.js Vite server attach the
 * `Authorization: Bearer` header on every upstream request.
 */

const PATCHED_SYMBOL = Symbol.for(
  'firebase.firestore.test.browserSandboxAuthPatched'
);
const PROXY_PREFIX = '/__firestore_sandbox_proxy/';
const SANDBOX_HOST_RE = /^[a-z0-9-]+\.sandbox\.googleapis\.com$/i;

function rewriteSandboxUrl(input: string | URL): string | null {
  try {
    const base =
      typeof globalThis.location !== 'undefined'
        ? globalThis.location.href
        : undefined;
    const parsed = input instanceof URL ? input : new URL(String(input), base);
    if (
      parsed.protocol === 'https:' &&
      SANDBOX_HOST_RE.test(parsed.hostname) &&
      (!parsed.port || parsed.port === '443')
    ) {
      return `${PROXY_PREFIX}${parsed.hostname}${parsed.pathname}${parsed.search}`;
    }
    return null;
  } catch {
    return null;
  }
}

const accessToken =
  process.env.FIRESTORE_TARGET_BACKEND === 'nightly'
    ? process.env.FIRESTORE_ACCESS_TOKEN
    : undefined;
const globalRecord = globalThis as Record<symbol, unknown>;

if (accessToken && !globalRecord[PATCHED_SYMBOL]) {
  globalRecord[PATCHED_SYMBOL] = true;

  if (typeof globalThis.XMLHttpRequest !== 'undefined') {
    const origOpen = XMLHttpRequest.prototype.open;

    XMLHttpRequest.prototype.open = function (
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null
    ): void {
      const rewritten = rewriteSandboxUrl(url);
      return origOpen.call(
        this,
        method,
        rewritten ?? url,
        async ?? true,
        username ?? null,
        password ?? null
      );
    };
  }

  if (typeof globalThis.fetch === 'function') {
    const origFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = async (
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> => {
      if (input instanceof Request) {
        const rewritten = rewriteSandboxUrl(input.url);
        if (rewritten) {
          const requestInit: RequestInit = {
            method: input.method,
            headers: input.headers,
            credentials: input.credentials,
            cache: input.cache,
            redirect: input.redirect,
            referrer: input.referrer,
            integrity: input.integrity,
            signal: input.signal,
            ...init
          };
          if (
            requestInit.body === undefined &&
            input.method !== 'GET' &&
            input.method !== 'HEAD' &&
            input.body !== null
          ) {
            requestInit.body = await input.arrayBuffer();
          }
          return origFetch(rewritten, requestInit);
        }
        return origFetch(input, init);
      }
      const rewritten = rewriteSandboxUrl(input);
      return origFetch(rewritten ?? input, init);
    };
  }
}
