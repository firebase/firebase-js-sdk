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
  TEST_KEY,
  TEST_SCHEME,
  TEST_TOKEN_HOST,
  testAuth,
  TestAuth,
  testUser
} from '../../../test/helpers/mock_auth';
import * as mockFetch from '../../../test/helpers/mock_fetch';
import { Endpoint } from '../../api';
import { ServerError } from '../../api/errors';
import { UserInternal } from '../../model/user';
import { AuthErrorCode } from '../errors';
import { _createError } from '../util/assert';
import { Duration, ProactiveRefresh } from './proactive_refresh';
import { MockInstance } from 'vitest';

const STS_TOKEN_URL = `${TEST_SCHEME}://${TEST_TOKEN_HOST}${Endpoint.TOKEN}?key=${TEST_KEY}`;

describe('core/user/proactive_refresh', () => {
  let auth: TestAuth;
  let user: UserInternal;
  let proactiveRefresh: ProactiveRefresh;
  let getTokenStub: MockInstance;

  // Sets the expiration time in accordance with the offset in proactive refresh
  // This translates to the interval between updates
  function setExpirationTime(offset: number): void {
    user.stsTokenManager.expirationTime = Duration.OFFSET + offset;
  }

  // Advances to the next timer and returns the current fake timestamp
  async function nextTimer(): Promise<number> {
    vi.advanceTimersToNextTimer();
    await Promise.resolve();
    await Promise.resolve();
    return Date.now();
  }

  // Advances to the next timer and returns the amount of time *for that one
  // timeout* rather than the time since the epoch
  async function nextAsync(): Promise<number> {
    const now = Date.now();
    return (await nextTimer()) - now;
  }

  beforeEach(async () => {
    auth = await testAuth();
    user = testUser(auth, 'uid');

    proactiveRefresh = new ProactiveRefresh(user);
    getTokenStub = vi
      .spyOn(user, 'getIdToken')
      .mockReturnValue(Promise.resolve('foo'));

    vi.useFakeTimers({
      now: 0,
      shouldAdvanceTime: false
    });
  });

  afterEach(() => {
    try {
      proactiveRefresh?._stop();
    } finally {
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  });

  it('calls getToken at regular intervals', async () => {
    setExpirationTime(1000);
    proactiveRefresh._start();
    expect(await nextTimer()).toBe(1000);
    expect(await nextTimer()).toBe(1000);
    expect(await nextTimer()).toBe(1000);
    expect(getTokenStub.mock.calls.length).toBe(3);
  });

  it('does not force a refresh of an expired token', async () => {
    user.stsTokenManager.expirationTime = 1;
    proactiveRefresh._start();
    await nextTimer();
    expect(getTokenStub).toHaveBeenCalledWith(false);
  });

  it('stops getting token when _stop is called', async () => {
    setExpirationTime(1000);
    proactiveRefresh._start();
    await nextTimer();
    proactiveRefresh._stop();
    await nextTimer();
    await nextTimer();
    await nextTimer();
    expect(getTokenStub.mock.calls.length).toBe(1);
  });

  it('stops getting token when a non-network error occurs', async () => {
    setExpirationTime(1000);
    getTokenStub.mockImplementation(() => Promise.reject(new Error('no')));
    proactiveRefresh._start();
    await nextTimer();
    await nextTimer();
    await nextTimer();
    expect(getTokenStub.mock.calls.length).toBe(1);
  });

  it('allows _start() to restart after stopping on a non-retryable error', async () => {
    setExpirationTime(1000);
    getTokenStub.mockImplementationOnce(() => Promise.reject(new Error('no')));
    proactiveRefresh._start();
    await nextTimer();
    expect(getTokenStub).toHaveBeenCalledTimes(1);

    // Subsequent timer advances should not retry automatically
    await nextTimer();
    expect(getTokenStub).toHaveBeenCalledTimes(1);

    // Calling _start() again should restart rather than no-oping on stale isRunning
    setExpirationTime(Date.now() + 1000);
    proactiveRefresh._start();
    expect(await nextAsync()).toBe(1000);
    expect(getTokenStub).toHaveBeenCalledTimes(2);
  });

  it.each([
    AuthErrorCode.TOKEN_EXPIRED,
    AuthErrorCode.USER_DISABLED,
    AuthErrorCode.INTERNAL_ERROR,
    AuthErrorCode.INVALID_API_KEY
  ])(
    'stops cleanly without retrying on non-retryable auth/%s and allows restart',
    async code => {
      const error = _createError(code, { appName: 'app' });
      setExpirationTime(1000);
      getTokenStub.mockImplementationOnce(() => Promise.reject(error));
      proactiveRefresh._start();
      await nextTimer();
      await nextTimer();
      expect(getTokenStub).toHaveBeenCalledTimes(1);

      setExpirationTime(Date.now() + 1000);
      proactiveRefresh._start();
      expect(await nextAsync()).toBe(1000);
      expect(getTokenStub).toHaveBeenCalledTimes(2);
    }
  );

  describe('in-flight lifecycle races', () => {
    it('does not schedule another refresh if _stop() is called while getIdToken is pending', async () => {
      let resolveToken!: (token: string) => void;
      getTokenStub.mockImplementationOnce(
        () =>
          new Promise<string>(resolve => {
            resolveToken = resolve;
          })
      );
      setExpirationTime(1000);
      proactiveRefresh._start();
      await nextTimer();
      expect(getTokenStub).toHaveBeenCalledTimes(1);

      proactiveRefresh._stop();
      resolveToken('fresh-token');
      await Promise.resolve();
      await Promise.resolve();

      await nextTimer();
      expect(getTokenStub).toHaveBeenCalledTimes(1);
    });

    it('does not duplicate timers when _stop() and _start() run while previous iteration resolves', async () => {
      let resolveFirst!: (token: string) => void;
      getTokenStub.mockImplementationOnce(
        () =>
          new Promise<string>(resolve => {
            resolveFirst = resolve;
          })
      );
      setExpirationTime(1000);
      proactiveRefresh._start();
      await nextTimer();
      expect(getTokenStub).toHaveBeenCalledTimes(1);

      // Stop and restart with a longer delay while iteration #1 is still pending
      proactiveRefresh._stop();
      setExpirationTime(Date.now() + 5000);
      proactiveRefresh._start();

      // Now iteration #1 resolves; it must NOT schedule a second timer on top of the new run
      resolveFirst('stale-token');
      await Promise.resolve();
      await Promise.resolve();

      // Advance to the new run's timer (5000ms) -> only ONE call should fire
      expect(await nextAsync()).toBe(5000);
      expect(getTokenStub).toHaveBeenCalledTimes(2);

      // Stop should cancel everything cleanly (no leaked duplicate timer)
      proactiveRefresh._stop();
      await nextTimer();
      expect(getTokenStub).toHaveBeenCalledTimes(2);
    });

    it('does not schedule backoff on new run when stale iteration rejects with retryable error', async () => {
      let rejectFirst!: (err: unknown) => void;
      getTokenStub.mockImplementationOnce(
        () =>
          new Promise<string>((_, reject) => {
            rejectFirst = reject;
          })
      );
      setExpirationTime(1000);
      proactiveRefresh._start();
      await nextTimer();
      expect(getTokenStub).toHaveBeenCalledTimes(1);

      proactiveRefresh._stop();
      setExpirationTime(Date.now() + 120_000);
      proactiveRefresh._start();

      rejectFirst(
        _createError(AuthErrorCode.NETWORK_REQUEST_FAILED, { appName: 'app' })
      );
      await Promise.resolve();
      await Promise.resolve();

      // Next timer must be the new run's 120s timer, NOT a 30s backoff from the stale run
      expect(await nextAsync()).toBe(120_000);
      expect(getTokenStub).toHaveBeenCalledTimes(2);
    });

    it('does not stop new run when stale iteration rejects with non-retryable error', async () => {
      let rejectFirst!: (err: unknown) => void;
      getTokenStub.mockImplementationOnce(
        () =>
          new Promise<string>((_, reject) => {
            rejectFirst = reject;
          })
      );
      setExpirationTime(1000);
      proactiveRefresh._start();
      await nextTimer();
      expect(getTokenStub).toHaveBeenCalledTimes(1);

      proactiveRefresh._stop();
      setExpirationTime(Date.now() + 5000);
      proactiveRefresh._start();

      rejectFirst(new Error('stale permanent error'));
      await Promise.resolve();
      await Promise.resolve();

      // New run must still be alive and fire at 5000ms
      expect(await nextAsync()).toBe(5000);
      expect(getTokenStub).toHaveBeenCalledTimes(2);
    });
  });

  describe('error backoff', () => {
    const error = _createError(AuthErrorCode.NETWORK_REQUEST_FAILED, {
      appName: 'app'
    });
    beforeEach(() => {
      getTokenStub.mockImplementation(() => Promise.reject(error));
    });

    it('schedules a backoff when a network error occurs', async () => {
      setExpirationTime(1000);
      proactiveRefresh._start();
      expect(await nextAsync()).toBe(1000);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN);
    });

    it('backoff continues to increase until the max', async () => {
      setExpirationTime(1000);
      proactiveRefresh._start();
      expect(await nextAsync()).toBe(1000);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 2);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 4);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 8);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 16);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 32);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 32);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 32);
    });

    it('backoff resets after one success', async () => {
      setExpirationTime(1000);
      proactiveRefresh._start();
      expect(await nextAsync()).toBe(1000);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 2);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 4);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 8);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 16);
      setExpirationTime(1000 + Date.now() + Duration.RETRY_BACKOFF_MIN * 32);
      getTokenStub.mockImplementation(() => Promise.resolve());
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 32);
      expect(await nextAsync()).toBe(1000);
      getTokenStub.mockImplementation(() => Promise.reject(error));
      await nextAsync();
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 2);
      expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 4);
    });

    it.each([
      AuthErrorCode.TOO_MANY_ATTEMPTS_TRY_LATER,
      AuthErrorCode.QUOTA_EXCEEDED
    ])(
      'retries with exponential backoff and recovers on auth/%s',
      async code => {
        const retryableErr = _createError(code, { appName: 'app' });
        getTokenStub.mockImplementation(() => Promise.reject(retryableErr));

        setExpirationTime(1000);
        proactiveRefresh._start();
        expect(await nextAsync()).toBe(1000);
        expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN);
        expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 2);

        // Recover on next attempt -> resets backoff
        setExpirationTime(1000 + Date.now() + Duration.RETRY_BACKOFF_MIN * 4);
        getTokenStub.mockImplementation(() => Promise.resolve('recovered'));
        expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN * 4);
        expect(await nextAsync()).toBe(1000);

        // Next failure starts fresh from RETRY_BACKOFF_MIN
        getTokenStub.mockImplementation(() => Promise.reject(retryableErr));
        await nextAsync();
        expect(await nextAsync()).toBe(Duration.RETRY_BACKOFF_MIN);
      }
    );
  });

  describe('end-to-end STS HTTP error handling', () => {
    let realUser: UserInternal;
    let realProactiveRefresh: ProactiveRefresh;
    let pendingGetIdToken: Promise<unknown> | null = null;

    async function advanceOneStep(): Promise<number> {
      pendingGetIdToken = null;
      const before = Date.now();
      await vi.advanceTimersToNextTimerAsync();
      if (pendingGetIdToken) {
        await pendingGetIdToken;
        // Allow ProactiveRefresh.iteration() to finish scheduling or stopping
        await Promise.resolve();
        await Promise.resolve();
      }
      return Date.now() - before;
    }

    beforeEach(async () => {
      mockFetch.setUp();
      realUser = testUser(auth, 'real-uid', 'user@example.com', true);
      await auth._updateCurrentUser(realUser);
      realUser.stsTokenManager.expirationTime =
        Date.now() + Duration.OFFSET + 1000;
      const origGetIdToken = realUser.getIdToken.bind(realUser);
      vi.spyOn(realUser, 'getIdToken').mockImplementation(forceRefresh => {
        const promise = origGetIdToken(forceRefresh);
        pendingGetIdToken = promise.catch(() => {});
        return promise;
      });
      realProactiveRefresh = new ProactiveRefresh(realUser);
    });

    afterEach(() => {
      try {
        realProactiveRefresh?._stop();
      } finally {
        mockFetch.tearDown();
      }
    });

    it.each([
      [500, 'Internal error encountered.', 'INTERNAL'],
      [502, 'Bad gateway.', 'UNAVAILABLE'],
      [503, 'The service is currently unavailable.', 'UNAVAILABLE'],
      [504, 'Deadline exceeded.', 'DEADLINE_EXCEEDED'],
      [
        429,
        'Quota exceeded for quota metric token requests.',
        'RESOURCE_EXHAUSTED'
      ]
    ])(
      'retries with exponential backoff and recovers on HTTP %i JSON STS error',
      async (status, message, statusText) => {
        const route = mockFetch.mock(
          STS_TOKEN_URL,
          {
            error: {
              code: status,
              message,
              status: statusText
            }
          },
          status
        );

        realProactiveRefresh._start();
        // Initial refresh attempt hits HTTP 429/5xx
        expect(await advanceOneStep()).toBe(1000);
        expect(route.calls.length).toBe(1);

        // First retry after 30s backoff still hits HTTP 429/5xx
        expect(await advanceOneStep()).toBe(Duration.RETRY_BACKOFF_MIN);
        expect(route.calls.length).toBe(2);

        // Switch STS to 200 OK before the 60s retry fires
        route.status = 200;
        route.response = {
          'access_token': 'refreshed-access-token',
          'refresh_token': 'refreshed-refresh-token',
          'expires_in': '3600'
        };

        expect(await advanceOneStep()).toBe(Duration.RETRY_BACKOFF_MIN * 2);
        expect(route.calls.length).toBe(3);
        expect(realUser.stsTokenManager.accessToken).toBe(
          'refreshed-access-token'
        );
        expect(auth.currentUser).toBe(realUser);
      }
    );

    it('retries HTTP 500 JSON error with custom " : " server message', async () => {
      const route = mockFetch.mock(
        STS_TOKEN_URL,
        {
          error: {
            code: 500,
            message: 'INTERNAL_ERROR : Backend temporarily overloaded'
          }
        },
        500
      );

      realProactiveRefresh._start();
      expect(await advanceOneStep()).toBe(1000);
      expect(route.calls.length).toBe(1);

      route.status = 200;
      route.response = {
        'access_token': 'recovered-token',
        'refresh_token': 'refresh-token',
        'expires_in': '3600'
      };
      expect(await advanceOneStep()).toBe(Duration.RETRY_BACKOFF_MIN);
      expect(route.calls.length).toBe(2);
      expect(realUser.stsTokenManager.accessToken).toBe('recovered-token');
    });

    it.each([
      ServerError.TOO_MANY_ATTEMPTS_TRY_LATER,
      ServerError.QUOTA_EXCEEDED,
      'TRY_AGAIN_LATER'
    ])(
      'retries HTTP 400 STS response with transient server error %s',
      async serverError => {
        const route = mockFetch.mock(
          STS_TOKEN_URL,
          {
            error: {
              code: 400,
              message: serverError
            }
          },
          400
        );

        realProactiveRefresh._start();
        expect(await advanceOneStep()).toBe(1000);
        expect(route.calls.length).toBe(1);

        route.status = 200;
        route.response = {
          'access_token': 'recovered-after-throttle',
          'refresh_token': 'refresh-token',
          'expires_in': '3600'
        };
        expect(await advanceOneStep()).toBe(Duration.RETRY_BACKOFF_MIN);
        expect(route.calls.length).toBe(2);
        expect(realUser.stsTokenManager.accessToken).toBe(
          'recovered-after-throttle'
        );
      }
    );

    it.each([
      [400, 'INVALID_REFRESH_TOKEN'],
      [400, 'API_KEY_INVALID'],
      [403, 'PERMISSION_DENIED']
    ])(
      'stops cleanly without retrying on permanent HTTP %i (%s) and allows restart',
      async (status, message) => {
        const route = mockFetch.mock(
          STS_TOKEN_URL,
          {
            error: {
              code: status,
              message
            }
          },
          status
        );

        realProactiveRefresh._start();
        expect(await advanceOneStep()).toBe(1000);
        expect(route.calls.length).toBe(1);

        // No further retries should be scheduled
        await vi.advanceTimersByTimeAsync(Duration.RETRY_BACKOFF_MAX);
        expect(route.calls.length).toBe(1);

        // Restarting via _start() works cleanly (not stuck in zombie isRunning=true)
        route.status = 200;
        route.response = {
          'access_token': 'restarted-token',
          'refresh_token': 'refresh-token',
          'expires_in': '3600'
        };
        realUser.stsTokenManager.expirationTime =
          Date.now() + Duration.OFFSET + 1000;
        realProactiveRefresh._start();
        expect(await advanceOneStep()).toBe(1000);
        expect(route.calls.length).toBe(2);
        expect(realUser.stsTokenManager.accessToken).toBe('restarted-token');
      }
    );

    it.each([
      [400, ServerError.TOKEN_EXPIRED],
      [400, ServerError.USER_DISABLED],
      [500, ServerError.TOKEN_EXPIRED],
      [500, ServerError.USER_DISABLED]
    ])(
      'never retries terminal user invalidation HTTP %i (%s) and signs user out',
      async (status, serverError) => {
        const route = mockFetch.mock(
          STS_TOKEN_URL,
          {
            error: {
              code: status,
              message: serverError
            }
          },
          status
        );

        realProactiveRefresh._start();
        expect(await advanceOneStep()).toBe(1000);
        expect(route.calls.length).toBe(1);
        expect(auth.currentUser).toBeNull();

        await vi.advanceTimersByTimeAsync(Duration.RETRY_BACKOFF_MAX);
        expect(route.calls.length).toBe(1);
      }
    );

    it('retries HTTP 503 non-JSON response (maps to network-request-failed) and recovers', async () => {
      mockFetch.tearDown();
      let calls = 0;
      mockFetch.setUpWithOverride(() => {
        calls++;
        if (calls === 1) {
          return Promise.resolve(
            new Response('<html>503 Service Unavailable</html>', {
              status: 503
            })
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({
              'access_token': 'recovered-from-html-503',
              'refresh_token': 'refresh-token',
              'expires_in': '3600'
            }),
            { status: 200 }
          )
        );
      });

      realProactiveRefresh._start();
      expect(await advanceOneStep()).toBe(1000);
      expect(calls).toBe(1);

      expect(await advanceOneStep()).toBe(Duration.RETRY_BACKOFF_MIN);
      expect(calls).toBe(2);
      expect(realUser.stsTokenManager.accessToken).toBe(
        'recovered-from-html-503'
      );
    });
  });
});
