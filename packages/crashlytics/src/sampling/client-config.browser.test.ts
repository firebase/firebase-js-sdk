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

import {
  CLIENT_CONFIG_FALLBACK_REFRESH_INTERVAL_MS,
  CLIENT_CONFIG_MAX_REFRESH_INTERVAL_MS,
  CLIENT_CONFIG_MIN_REFRESH_INTERVAL_MS,
  CLIENT_CONFIG_REUSE_WINDOW_MS,
  TELEMETRY_CONFIG_NOT_FOUND_REASON,
  TELEMETRY_DEBUG_GLOBAL_FLAG
} from '../constants';
import { ClientConfig, ClientConfigStore } from './client-config';

const URL =
  'https://firebasetelemetry.googleapis.com/v1alpha/projects/123/locations/global/apps/1:123:web:abc/clientConfig';
const STORAGE_KEY = 'firebasecrashlytics.clientconfig:test';

const DEFAULT_CONFIG: ClientConfig = { samplingRate: 1, enabled: true };
const UNAVAILABLE_CONFIG: ClientConfig = { samplingRate: 0, enabled: false };

/** The `Cache-Control` header the server sends by default. */
const DEFAULT_CACHE_CONTROL = 'public, max-age=900, stale-while-revalidate=60';
/** `max-age` + `stale-while-revalidate` of {@link DEFAULT_CACHE_CONTROL}. */
const DEFAULT_REFRESH_INTERVAL_MS = 960 * 1000;

function jsonResponse(
  body: unknown,
  status = 200,
  cacheControl?: string | null
): Response {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json'
  };
  if (cacheControl) {
    headers['Cache-Control'] = cacheControl;
  }
  return new Response(JSON.stringify(body), { status, headers });
}

describe('ClientConfigStore', () => {
  let fetchStub: ReturnType<typeof vi.fn>;
  const stores: ClientConfigStore[] = [];

  /** Creates a store for {@link URL} that is stopped after the test. */
  function createStore(): ClientConfigStore {
    const store = new ClientConfigStore(URL, STORAGE_KEY);
    stores.push(store);
    return store;
  }

  /** Answers every fetch with a fresh copy of the given response. */
  function respondWith(
    body: unknown,
    cacheControl: string | null = DEFAULT_CACHE_CONTROL
  ): void {
    fetchStub.mockImplementation(() =>
      Promise.resolve(jsonResponse(body, 200, cacheControl))
    );
  }

  /** Fetches the configuration from a new store that is answered with `body`. */
  async function configFromResponse(body: unknown): Promise<ClientConfig> {
    respondWith(body);
    const store = createStore();
    await store.refreshIfStale();
    return store.config;
  }

  beforeEach(() => {
    localStorage.clear();
    fetchStub = vi.fn();
    vi.stubGlobal('fetch', fetchStub);
  });

  afterEach(() => {
    stores.splice(0).forEach(store => store.stop());
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('starts with the default config when nothing is cached', () => {
    expect(createStore().config).toEqual(DEFAULT_CONFIG);
  });

  it('loads a cached config from localStorage synchronously', () => {
    const cached = { samplingRate: 0.3, enabled: true };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cached));
    expect(createStore().config).toEqual(cached);
  });

  it('ignores a corrupt cached config', () => {
    localStorage.setItem(STORAGE_KEY, '{not json');
    expect(createStore().config).toEqual(DEFAULT_CONFIG);
  });

  it('fetches the config with an unauthenticated GET through the HTTP cache and caches the result', async () => {
    respondWith({
      enablementState: 'TELEMETRY_ENABLEMENT_STATE_ENABLED',
      samplingRate: 0.2
    });
    const store = createStore();
    store.start();
    await store.refreshIfStale();

    expect(fetchStub).toHaveBeenCalledTimes(1);
    expect(fetchStub.mock.calls[0][0]).toBe(URL);
    const init = fetchStub.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('omit');
    expect(init.mode).toBe('cors');
    // The default cache mode lets the browser's HTTP cache honor the server's Cache-Control.
    expect(init.cache).toBeUndefined();
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect((init.headers as Record<string, string>)['Accept']).toBe(
      'application/json'
    );
    expect(init.body).toBeUndefined();

    expect(store.config).toEqual({ samplingRate: 0.2, enabled: true });
    expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual({
      samplingRate: 0.2,
      enabled: true
    });
  });

  it('keeps the previous config when the fetch fails', async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ samplingRate: 0.4, enabled: true })
    );
    fetchStub.mockRejectedValue(new TypeError('network down'));
    const store = createStore();
    store.start();
    await expect(store.refreshIfStale()).resolves.toBeUndefined();
    expect(store.config.samplingRate).toBe(0.4);
  });

  it('keeps the previous config on a transient (429 or 5xx) response', async () => {
    for (const status of [429, 500, 503]) {
      localStorage.clear();
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ samplingRate: 0.4, enabled: true })
      );
      fetchStub.mockResolvedValue(jsonResponse({ error: {} }, status));
      const store = createStore();
      store.start();
      await store.refreshIfStale();
      expect(store.config).toEqual({ samplingRate: 0.4, enabled: true });
    }
  });

  it('keeps the default config on a transient response when nothing is cached', async () => {
    fetchStub.mockResolvedValue(jsonResponse({ error: {} }, 503));
    const store = createStore();
    store.start();
    await store.refreshIfStale();
    expect(store.config).toEqual(DEFAULT_CONFIG);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  describe('definitive failures (HTTP 400, 403, 404)', () => {
    /** The error body `GetClientConfig` returns for an app that isn't onboarded. */
    const NOT_ONBOARDED_ERROR = {
      error: {
        code: 404,
        message:
          'Telemetry is not set up for app 1:123:web:abc. Finish onboarding the app in the Firebase console to start collecting telemetry.',
        status: 'NOT_FOUND',
        details: [
          {
            '@type': 'type.googleapis.com/google.rpc.ErrorInfo',
            reason: TELEMETRY_CONFIG_NOT_FOUND_REASON,
            domain: 'firebasetelemetry.googleapis.com',
            metadata: { appId: '1:123:web:abc' }
          }
        ]
      }
    };

    afterEach(() => {
      delete (globalThis as Record<string, unknown>)[
        TELEMETRY_DEBUG_GLOBAL_FLAG
      ];
    });

    it('stops collecting without caching the result when the app is not onboarded', async () => {
      const cached = { samplingRate: 0.4, enabled: true };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cached));
      fetchStub.mockResolvedValue(jsonResponse(NOT_ONBOARDED_ERROR, 404));
      const store = createStore();
      store.start();
      await store.refreshIfStale();

      expect(store.config).toEqual(UNAVAILABLE_CONFIG);
      // The failure isn't cached: the stored config is left as it was.
      expect(JSON.parse(localStorage.getItem(STORAGE_KEY)!)).toEqual(cached);
    });

    it('stops collecting on any 400, 403 or 404, with or without an ErrorInfo', async () => {
      for (const status of [400, 403, 404]) {
        localStorage.clear();
        fetchStub.mockResolvedValue(new Response('not json', { status }));
        const store = createStore();
        store.start();
        await store.refreshIfStale();
        expect(store.config).toEqual(UNAVAILABLE_CONFIG);
        expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
      }
    });

    it('fetches again on the next page load and picks up the config once the app is onboarded', async () => {
      fetchStub.mockResolvedValue(jsonResponse(NOT_ONBOARDED_ERROR, 404));
      const firstPage = createStore();
      firstPage.start();
      await firstPage.refreshIfStale();
      firstPage.stop();
      expect(firstPage.config).toEqual(UNAVAILABLE_CONFIG);

      respondWith({ samplingRate: 0.5 });
      const nextPage = createStore();
      nextPage.start();
      await nextPage.refreshIfStale();
      expect(fetchStub).toHaveBeenCalledTimes(2);
      expect(nextPage.config).toEqual({ samplingRate: 0.5, enabled: true });
    });

    it('warns in debug mode that the app needs to be onboarded', async () => {
      (globalThis as Record<string, unknown>)[TELEMETRY_DEBUG_GLOBAL_FLAG] =
        true;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      fetchStub.mockResolvedValue(jsonResponse(NOT_ONBOARDED_ERROR, 404));
      const store = createStore();
      await store.refreshIfStale();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('not set up yet');
      expect(warn.mock.calls[0][0]).toContain('Finish onboarding');
    });

    it('warns in debug mode with the server message for other rejections', async () => {
      (globalThis as Record<string, unknown>)[TELEMETRY_DEBUG_GLOBAL_FLAG] =
        true;
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      fetchStub.mockResolvedValue(
        jsonResponse(
          { error: { code: 403, message: 'API key not valid.' } },
          403
        )
      );
      const store = createStore();
      await store.refreshIfStale();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0][0]).toContain('HTTP 403');
      expect(warn.mock.calls[0][0]).toContain('API key not valid.');
    });

    it('does not warn outside debug mode', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      fetchStub.mockResolvedValue(jsonResponse(NOT_ONBOARDED_ERROR, 404));
      const store = createStore();
      await store.refreshIfStale();
      expect(warn).not.toHaveBeenCalled();
    });
  });

  it('keeps the previous config on a malformed body', async () => {
    fetchStub.mockResolvedValue(new Response('not json', { status: 200 }));
    const store = createStore();
    store.start();
    await store.refreshIfStale();
    expect(store.config).toEqual(DEFAULT_CONFIG);
  });

  it('does not fetch or schedule refreshes when no URL is configured', async () => {
    vi.useFakeTimers();
    const store = new ClientConfigStore(undefined, STORAGE_KEY);
    stores.push(store);
    store.start();
    await store.refreshIfStale();
    expect(fetchStub).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    expect(store.config).toEqual(DEFAULT_CONFIG);
  });

  it('does not schedule refreshes when fetch is not available', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('fetch', undefined);
    const store = createStore();
    store.start();
    await store.refreshIfStale();
    expect(vi.getTimerCount()).toBe(0);
    expect(store.config).toEqual(DEFAULT_CONFIG);
  });

  it('aborts a fetch that exceeds the timeout', async () => {
    vi.useFakeTimers();
    fetchStub.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError'))
          );
        })
    );
    const store = createStore();
    store.start();
    const refresh = store.refreshIfStale();
    await vi.advanceTimersByTimeAsync(5000);
    await expect(refresh).resolves.toBeUndefined();
    expect(store.config).toEqual(DEFAULT_CONFIG);
  });

  describe('parsing the response', () => {
    it('uses the sampling rate of an enabled config', async () => {
      expect(
        await configFromResponse({
          enablementState: 'TELEMETRY_ENABLEMENT_STATE_ENABLED',
          samplingRate: 0.25
        })
      ).toEqual({ samplingRate: 0.25, enabled: true });
    });

    it('marks a disabled config as disabled with a sampling rate of 0.0, whatever its rate', async () => {
      expect(
        await configFromResponse({
          enablementState: 'TELEMETRY_ENABLEMENT_STATE_DISABLED',
          samplingRate: 1
        })
      ).toEqual({ samplingRate: 0, enabled: false });
    });

    it('keeps an explicit 0.0 (paused) sampling rate for an enabled config', async () => {
      expect(
        await configFromResponse({
          enablementState: 'TELEMETRY_ENABLEMENT_STATE_ENABLED',
          samplingRate: 0
        })
      ).toEqual({ samplingRate: 0, enabled: true });
    });

    it('accepts numeric strings', async () => {
      expect(await configFromResponse({ samplingRate: '0.5' })).toEqual({
        samplingRate: 0.5,
        enabled: true
      });
    });

    it('treats unknown enablement states as enabled and missing or invalid rates as 1.0', async () => {
      for (const body of [
        {},
        null,
        {
          enablementState: 'TELEMETRY_ENABLEMENT_STATE_UNSPECIFIED',
          samplingRate: 7
        },
        { samplingRate: -0.1 },
        { samplingRate: 1.5 },
        { samplingRate: 'NaN' },
        { samplingRate: 'Infinity' },
        { samplingRate: 'abc' },
        { samplingRate: {} }
      ]) {
        expect(await configFromResponse(body)).toEqual(DEFAULT_CONFIG);
      }
    });
  });

  describe('refreshIfStale', () => {
    it('reuses a refresh started within the reuse window, then fetches again', async () => {
      vi.useFakeTimers();
      respondWith({ samplingRate: 0.5 });
      const store = createStore();
      store.start();
      const startupRefresh = store.refreshIfStale();
      await startupRefresh;
      expect(store.refreshIfStale()).toBe(startupRefresh);
      expect(fetchStub).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(CLIENT_CONFIG_REUSE_WINDOW_MS);
      await store.refreshIfStale();
      expect(fetchStub).toHaveBeenCalledTimes(2);
    });

    it('reuses a failed refresh instead of retrying it', async () => {
      fetchStub.mockRejectedValue(new TypeError('network down'));
      const store = createStore();
      store.start();
      await store.refreshIfStale();
      await store.refreshIfStale();
      expect(fetchStub).toHaveBeenCalledTimes(1);
    });

    it('fetches even if the store was not started', async () => {
      respondWith({ samplingRate: 0.3 });
      const store = createStore();
      await store.refreshIfStale();
      expect(fetchStub).toHaveBeenCalledTimes(1);
      expect(store.config.samplingRate).toBe(0.3);
    });
  });

  describe('periodic refresh', () => {
    /**
     * Checks that a started store fetches again exactly `intervalMs` after its first response,
     * which carries the given `Cache-Control` header.
     */
    async function expectRefreshAfter(
      cacheControl: string | null,
      intervalMs: number
    ): Promise<void> {
      fetchStub.mockClear();
      respondWith({ samplingRate: 0.5 }, cacheControl);
      const store = createStore();
      store.start();
      await store.refreshIfStale();
      await vi.advanceTimersByTimeAsync(intervalMs - 1);
      expect(fetchStub).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchStub).toHaveBeenCalledTimes(2);
      store.stop();
    }

    it("is idempotent on start() and refreshes after each response's cache lifetime", async () => {
      vi.useFakeTimers();
      respondWith({ samplingRate: 0.5 });
      const store = createStore();
      store.start();
      store.start();
      await store.refreshIfStale();
      expect(fetchStub).toHaveBeenCalledTimes(1);

      // Later responses ask for a shorter cache lifetime; each refresh follows the latest one.
      respondWith({ samplingRate: 0.5 }, 'public, max-age=120');
      await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_INTERVAL_MS - 1);
      expect(fetchStub).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchStub).toHaveBeenCalledTimes(2);

      await store.refreshIfStale();
      await vi.advanceTimersByTimeAsync(120 * 1000 - 1);
      expect(fetchStub).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchStub).toHaveBeenCalledTimes(3);

      store.stop();
      await vi.advanceTimersByTimeAsync(CLIENT_CONFIG_MAX_REFRESH_INTERVAL_MS);
      expect(fetchStub).toHaveBeenCalledTimes(3);
    });

    it('parses the Cache-Control header leniently', async () => {
      vi.useFakeTimers();
      await expectRefreshAfter('max-age=300', 300 * 1000);
      await expectRefreshAfter(
        ' Public , MAX-AGE="120", Stale-While-Revalidate=30 ',
        150 * 1000
      );
    });

    it('falls back to the default interval when the response may not be cached', async () => {
      vi.useFakeTimers();
      for (const cacheControl of [
        null,
        'no-store',
        'public, max-age=0',
        'max-age=900, no-cache',
        's-maxage=900',
        'max-age=abc'
      ]) {
        await expectRefreshAfter(
          cacheControl,
          CLIENT_CONFIG_FALLBACK_REFRESH_INTERVAL_MS
        );
      }
    });

    it('clamps the interval', async () => {
      vi.useFakeTimers();
      await expectRefreshAfter(
        'max-age=1',
        CLIENT_CONFIG_MIN_REFRESH_INTERVAL_MS
      );
      await expectRefreshAfter(
        'max-age=31536000',
        CLIENT_CONFIG_MAX_REFRESH_INTERVAL_MS
      );
    });

    it('does not retry a failed fetch before the default interval', async () => {
      vi.useFakeTimers();
      fetchStub.mockRejectedValue(new TypeError('network down'));
      const store = createStore();
      store.start();
      await store.refreshIfStale();

      await vi.advanceTimersByTimeAsync(
        CLIENT_CONFIG_FALLBACK_REFRESH_INTERVAL_MS - 1
      );
      expect(fetchStub).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchStub).toHaveBeenCalledTimes(2);
    });

    it('defers a refresh that falls due while the page is hidden until it is visible again', async () => {
      vi.useFakeTimers();
      respondWith({ samplingRate: 0.5 });
      const store = createStore();
      store.start();
      await store.refreshIfStale();

      const visibility = vi
        .spyOn(document, 'visibilityState', 'get')
        .mockReturnValue('hidden');
      await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_INTERVAL_MS);
      expect(fetchStub).toHaveBeenCalledTimes(1);

      visibility.mockReturnValue('visible');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(fetchStub).toHaveBeenCalledTimes(2);
    });

    it('does not refresh when the page becomes visible before the refresh is due', async () => {
      vi.useFakeTimers();
      respondWith({ samplingRate: 0.5 });
      const store = createStore();
      store.start();
      await store.refreshIfStale();

      await vi.advanceTimersByTimeAsync(CLIENT_CONFIG_REUSE_WINDOW_MS);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(fetchStub).toHaveBeenCalledTimes(1);
    });

    it('stops listening for visibility changes when stopped', async () => {
      vi.useFakeTimers();
      respondWith({ samplingRate: 0.5 });
      const store = createStore();
      store.start();
      await store.refreshIfStale();
      store.stop();

      await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_INTERVAL_MS);
      document.dispatchEvent(new Event('visibilitychange'));
      expect(fetchStub).toHaveBeenCalledTimes(1);
    });

    it('does not schedule a refresh when stopped while the fetch is in flight', async () => {
      vi.useFakeTimers();
      let respond!: (response: Response) => void;
      fetchStub.mockImplementation(
        () =>
          new Promise<Response>(resolve => {
            respond = resolve;
          })
      );
      const store = createStore();
      store.start();
      // E.g. the session's sampling decision was made before the first fetch returned.
      store.stop();
      respond(jsonResponse({ samplingRate: 0.5 }, 200, DEFAULT_CACHE_CONTROL));
      await store.refreshIfStale();
      expect(store.config).toEqual({ samplingRate: 0.5, enabled: true });

      await vi.advanceTimersByTimeAsync(DEFAULT_REFRESH_INTERVAL_MS);
      expect(fetchStub).toHaveBeenCalledTimes(1);
    });
  });
});
