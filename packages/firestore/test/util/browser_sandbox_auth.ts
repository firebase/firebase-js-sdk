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
 * Browser-only Vitest setup file for authenticating requests to protected
 * `*.sandbox.googleapis.com` endpoints in nightly CI without changing
 * production SDK transport code.
 *
 * Browser WebChannel sets `encodeInitMessageHeaders = true` (encoding
 * `Authorization` inside the POST payload rather than as an HTTP header, and
 * omitting HTTP `Authorization` on subsequent backchannel/forward-channel
 * requests), which causes sandbox frontend proxies to reject unauthenticated
 * HTTP requests from external CI runners. Attaching the real HTTP
 * `Authorization: Bearer` header strictly for `https://*.sandbox.googleapis.com`
 * requests unblocks browser WebChannel and fetch requests in tests.
 */

const PATCHED_SYMBOL = Symbol.for(
  'firebase.firestore.test.browserSandboxAuthPatched'
);

function isSandboxUrl(input: string | URL): boolean {
  try {
    const base =
      typeof globalThis.location !== 'undefined'
        ? globalThis.location.href
        : undefined;
    const parsed = input instanceof URL ? input : new URL(String(input), base);
    return (
      parsed.protocol === 'https:' &&
      parsed.hostname.endsWith('.sandbox.googleapis.com')
    );
  } catch {
    return false;
  }
}

const accessToken = process.env.FIRESTORE_ACCESS_TOKEN;
const globalRecord = globalThis as Record<symbol, unknown>;

if (accessToken && !globalRecord[PATCHED_SYMBOL]) {
  globalRecord[PATCHED_SYMBOL] = true;
  const authHeaderValue = `Bearer ${accessToken}`;

  if (typeof globalThis.XMLHttpRequest !== 'undefined') {
    interface XhrState {
      url: string | URL;
      hasAuth: boolean;
    }
    const xhrStates = new WeakMap<XMLHttpRequest, XhrState>();
    const origOpen = XMLHttpRequest.prototype.open;
    const origSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader;
    const origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (
      method: string,
      url: string | URL,
      async?: boolean,
      username?: string | null,
      password?: string | null
    ): void {
      xhrStates.set(this, { url, hasAuth: false });
      return origOpen.call(
        this,
        method,
        url,
        async ?? true,
        username ?? null,
        password ?? null
      );
    };

    XMLHttpRequest.prototype.setRequestHeader = function (
      name: string,
      value: string
    ): void {
      const state = xhrStates.get(this);
      if (state && name.toLowerCase() === 'authorization') {
        state.hasAuth = true;
      }
      return origSetRequestHeader.call(this, name, value);
    };

    XMLHttpRequest.prototype.send = function (
      body?: Document | XMLHttpRequestBodyInit | null
    ): void {
      const state = xhrStates.get(this);
      if (state && !state.hasAuth && isSandboxUrl(state.url)) {
        origSetRequestHeader.call(this, 'Authorization', authHeaderValue);
        state.hasAuth = true;
      }
      return origSend.call(this, body);
    };
  }

  if (typeof globalThis.fetch === 'function') {
    const origFetch = globalThis.fetch.bind(globalThis);
    globalThis.fetch = (
      input: RequestInfo | URL,
      init?: RequestInit
    ): Promise<Response> => {
      const url = input instanceof Request ? input.url : input;
      if (isSandboxUrl(url)) {
        const headers = new Headers(
          init?.headers ??
            (input instanceof Request ? input.headers : undefined)
        );
        if (!headers.has('authorization')) {
          headers.set('Authorization', authHeaderValue);
        }
        return origFetch(input, { ...init, headers });
      }
      return origFetch(input, init);
    };
  }
}
