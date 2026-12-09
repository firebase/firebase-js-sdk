/**
 * @license
 * Copyright 2020 Google LLC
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

import { FirebaseApp } from '@firebase/app';
import {
  AppCheckTokenResult,
  AppCheckTokenInternal,
  AppCheckTokenObserver,
  ListenerType
} from './types';
import { AppCheckTokenListener } from './public-types';
import { getStateReference, InFlightExchange } from './state';
import { EXCHANGE_TOKEN_TIMEOUT, TOKEN_REFRESH_TIME } from './constants';
import { Refresher } from './proactive-refresh';
import {
  ensureActivated,
  exchangeTimeoutError,
  isHiddenOrOffline,
  isOffline,
  isTabHidden,
  subscribeVisibilityAndNetworkChanges
} from './util';
import { exchangeToken, getExchangeDebugTokenRequest } from './client';
import { readTokenFromStorage, writeTokenToStorage } from './storage';
import { getDebugToken, isDebugMode } from './debug';
import { base64, Deferred, FirebaseError } from '@firebase/util';
import { logger } from './logger';
import { AppCheckService } from './factory';
import { AppCheckError, ERROR_FACTORY } from './errors';

// Initial hardcoded value agreed upon across platforms for initial launch.
// Format left open for possible dynamic error values and other fields in the future.
export const defaultTokenErrorData = { error: 'UNKNOWN_ERROR' };

/**
 * Stringify and base64 encode token error data.
 *
 * @param tokenError Error data, currently hardcoded.
 */
export function formatDummyToken(
  tokenErrorData: Record<string, string>
): string {
  return base64.encodeString(
    JSON.stringify(tokenErrorData),
    /* webSafe= */ false
  );
}

/**
 * The single synchronous path for committing every new valid token: exchange
 * results, debug tokens, a token another tab stored in IndexedDB, and the
 * token read at startup. Updates memory state, clears throttle state only when
 * a local exchange succeeded, notifies listeners, and reschedules a sleeping
 * proactive refresher.
 */
export function updateToken(
  app: FirebaseApp,
  token: AppCheckTokenInternal,
  { fromExchange }: { fromExchange: boolean }
): void {
  const state = getStateReference(app);
  if (state.deleted) {
    return;
  }
  state.token = token;
  state.wasLastFailureWhenHiddenOrOffline = false;
  if (fromExchange) {
    // Only a local exchange success clears the provider's private throttle.
    // Adopting another tab's token from IndexedDB leaves local throttle active.
    state.allowRequestsAfter = undefined;
  }
  notifyTokenListeners(app, { token: token.token });
  state.tokenRefresher?.reschedule();
}

function getThrottleInfo(
  error: unknown
): { httpStatus: number; allowRequestsAfter?: number } | undefined {
  if (
    error instanceof FirebaseError &&
    (error.code === `appCheck/${AppCheckError.THROTTLED}` ||
      error.code === `appCheck/${AppCheckError.INITIAL_THROTTLE}`)
  ) {
    const allowRequestsAfter = error.customData?.allowRequestsAfter;
    return {
      httpStatus: Number(error.customData?.httpStatus),
      allowRequestsAfter:
        typeof allowRequestsAfter === 'number' ? allowRequestsAfter : undefined
    };
  }
  return undefined;
}

function isLockoutError(error: unknown): boolean {
  const throttle = getThrottleInfo(error);
  return (
    throttle !== undefined &&
    (throttle.httpStatus === 403 || throttle.httpStatus === 404)
  );
}

/**
 * Tells public onTokenChanged observers about a failed attempt, once per
 * attempt (not once per caller that joined it): the still-valid token if
 * there is one, otherwise the error. Internal listeners skip both.
 */
function notifyFailure(app: FirebaseApp, error: unknown): void {
  const { token } = getStateReference(app);
  notifyTokenListeners(
    app,
    token && isValid(token)
      ? { token: token.token, internalError: error as Error }
      : makeDummyTokenResult(error as Error)
  );
}

function appDeletedError(): FirebaseError {
  // No app name: app.name throws once the app is deleted.
  return ERROR_FACTORY.create(AppCheckError.APP_DELETED);
}

/**
 * Starts one exchange attempt, shared by every caller until it settles, and
 * gives up on it after EXCHANGE_TOKEN_TIMEOUT so an attempt that never settles
 * (for example a reCAPTCHA call lost while the tab was in the background)
 * can't block later calls.
 *
 * Clears the deadline timer and `inFlightExchange` slot once the exchange
 * settles (before notifying listeners), starts writing to storage before
 * committing, and awaits the write before resolving so `await getToken()`
 * completes after storage writes finish without a slow IndexedDB write
 * triggering a bogus EXCHANGE_TIMEOUT or deadlocking future exchanges.
 */
function startExchange(
  appCheck: AppCheckService,
  exchange: (signal: AbortSignal) => Promise<AppCheckTokenInternal>
): Promise<AppCheckTokenInternal> {
  const { app } = appCheck;
  const state = getStateReference(app);
  const startedWhileHiddenOrOffline = isHiddenOrOffline();
  const result = new Deferred<AppCheckTokenInternal>();
  const controller = new AbortController();
  const clearInFlight = (): void => {
    clearTimeout(timer);
    if (state.inFlightExchange === inFlight) {
      state.inFlightExchange = undefined;
    }
  };
  // Time itself is the requirement here: the exchange may never answer.
  const timer = setTimeout(() => {
    clearInFlight();
    result.reject(exchangeTimeoutError());
    controller.abort();
  }, EXCHANGE_TOKEN_TIMEOUT);

  const cancel = (): void => {
    clearInFlight();
    result.reject(appDeletedError());
    controller.abort();
  };

  const inFlight: InFlightExchange = {
    promise: result.promise
      .catch(error => {
        clearInFlight();
        if (!state.deleted) {
          const throttle = getThrottleInfo(error);
          if (throttle?.allowRequestsAfter !== undefined) {
            state.allowRequestsAfter = throttle.allowRequestsAfter;
          }
          const isLockout = isLockoutError(error);
          notifyFailure(app, error);
          if (!state.deleted) {
            if (
              (inFlight.onlineDuringExchange ||
                (startedWhileHiddenOrOffline && !isHiddenOrOffline())) &&
              !isLockout &&
              !isOffline() &&
              state.tokenRefresher?.isRunning()
            ) {
              // Either the browser came back online while this attempt was
              // running, or it started while hidden/offline and the tab is now
              // visible and online, so its failure may be from a background or
              // dead-network state: try again (honoring any active throttle in
              // getWaitDuration()).
              state.wasLastFailureWhenHiddenOrOffline = false;
              state.tokenRefresher.start();
            } else if (throttle?.allowRequestsAfter !== undefined) {
              // Push out an already-sleeping refresher timer so it doesn't
              // wake early into the provider's throttle window.
              state.tokenRefresher?.syncTimer(throttle.allowRequestsAfter + 1);
            }
          }
        }
        throw error;
      })
      .finally(clearInFlight),
    cancel
  };
  // Publish the slot before running provider code, so a provider that
  // calls getToken() synchronously joins this exchange.
  state.inFlightExchange = inFlight;

  void (async () => {
    try {
      const fresh = await exchange(controller.signal);
      if (controller.signal.aborted || state.deleted) {
        return;
      }
      clearInFlight();
      const writePromise = writeTokenToStorage(app, fresh);
      updateToken(app, fresh, { fromExchange: true });
      if (state.deleted) {
        result.reject(appDeletedError());
        return;
      }
      const cancels = (state.pendingWriteCancels ??= new Set());
      cancels.add(cancel);
      try {
        await writePromise;
      } finally {
        cancels.delete(cancel);
      }
      if (controller.signal.aborted || state.deleted) {
        result.reject(appDeletedError());
        return;
      }
      result.resolve(fresh);
    } catch (e) {
      result.reject(e);
    }
  })();

  return inFlight.promise;
}

/**
 * This function always resolves.
 * The result will contain an error field if there is any error.
 * In case there is an error, the token field in the result will be populated with a dummy value
 */
export async function getToken(
  appCheck: AppCheckService,
  forceRefresh = false,
  shouldLogErrors = false
): Promise<AppCheckTokenResult> {
  const app = appCheck.app;
  ensureActivated(app);

  const state = getStateReference(app);
  if (state.deleted) {
    return makeDummyTokenResult(appDeletedError());
  }

  // Re-check whether proactive refresh should be paused or running, in case
  // an online event was missed. Only once the refresher has been set up
  // (after the cached token loads), so this doesn't start it early.
  if (state.tokenRefresher) {
    syncTokenRefresher(appCheck);
  }

  /**
   * First check if there is a token in memory from a previous `getToken()` call.
   */
  let token: AppCheckTokenInternal | undefined = state.token;
  let error: Error | undefined = undefined;

  /**
   * If an invalid token was found in memory, clear token from
   * memory and unset the local variable `token`.
   */
  if (token && !isValid(token)) {
    state.token = undefined;
    token = undefined;
  }

  /**
   * If there is no valid token in memory and forceRefresh is false, check
   * IndexedDB. An expired stored token is left in place: another tab may have
   * stored a newer one, and erasing it here used to wipe tokens other tabs
   * wrote. Explicit forceRefresh skips IndexedDB and always exchanges.
   */
  if (!token && !forceRefresh) {
    if (state.cachedTokenPromise) {
      // Wait for the startup read first; _activate() already calls
      // updateToken() if it finds a valid token.
      await state.cachedTokenPromise;
      token = state.token && isValid(state.token) ? state.token : undefined;
    } else if (!state.inFlightExchange) {
      // Startup read already settled: re-read IndexedDB in case another tab
      // stored a fresh valid token after our token expired.
      const stored = await readTokenFromStorage(app);
      if (state.deleted) {
        return makeDummyTokenResult(appDeletedError());
      }
      if (state.token && isValid(state.token)) {
        token = state.token;
      } else if (stored && isValid(stored)) {
        updateToken(app, stored, { fromExchange: false });
        token = stored;
      }
    }
  }

  if (state.deleted) {
    return makeDummyTokenResult(appDeletedError());
  }

  // Return the cached token (from either memory or indexedDB) if it's valid
  if (!forceRefresh && token && isValid(token)) {
    return {
      token: token.token
    };
  }

  /**
   * There are no valid tokens in memory or indexedDB (or forceRefresh was
   * requested). Request a new token, joining an exchange already in flight.
   */
  try {
    let exchangePromise = state.inFlightExchange?.promise;
    if (!exchangePromise) {
      if (isDebugMode()) {
        const debugToken = await getDebugToken();
        if (state.deleted) {
          return makeDummyTokenResult(appDeletedError());
        }
        // Re-check after the await: another call may have started one.
        exchangePromise =
          state.inFlightExchange?.promise ??
          startExchange(appCheck, signal =>
            exchangeToken(
              getExchangeDebugTokenRequest(app, debugToken),
              appCheck.heartbeatServiceProvider,
              signal
            )
          );
      } else {
        // state.provider is populated in initializeAppCheck()
        // ensureActivated() at the top of this function checks that
        // initializeAppCheck() has been called.
        exchangePromise = startExchange(appCheck, signal =>
          state.provider!.getToken(false, signal)
        );
      }
    }
    token = await exchangePromise;
  } catch (e) {
    if (
      (e as FirebaseError).code === `appCheck/${AppCheckError.THROTTLED}` ||
      (e as FirebaseError).code === `appCheck/${AppCheckError.INITIAL_THROTTLE}`
    ) {
      // Warn if throttled, but do not treat it as an error.
      logger.warn((e as FirebaseError).message);
    } else if (shouldLogErrors && !state.deleted) {
      logger.error(e);
    }
    // Always save error to be added to dummy token.
    error = e as FirebaseError;
  }

  if (state.deleted) {
    return makeDummyTokenResult(appDeletedError());
  }

  if (!error && token) {
    // startExchange() already persisted and committed the token.
    return { token: token.token };
  }
  const fallback = state.token && isValid(state.token) ? state.token : token;
  if (fallback && isValid(fallback)) {
    // It's also possible a valid token exists, but there's also an error.
    // (Such as if the token is almost expired, tries to refresh, and
    // the exchange request fails, or startup IndexedDB resolved mid-exchange.)
    // We add a special error property here so that the refresher will
    // count this as a failed attempt and use the backoff instead of
    // retrying repeatedly with no delay, but any 3P listeners will not
    // be hindered in getting the still-valid token.
    // (Observers were notified once for the failed attempt in notifyFailure().)
    return { token: fallback.token, internalError: error };
  }
  return makeDummyTokenResult(error!);
}

/**
 * Internal API for limited use tokens. Skips all FAC state and simply calls
 * the underlying provider.
 */
export async function getLimitedUseToken(
  appCheck: AppCheckService
): Promise<AppCheckTokenResult> {
  const app = appCheck.app;
  ensureActivated(app);

  const { provider, deleted } = getStateReference(app);
  if (deleted) {
    throw appDeletedError();
  }

  if (isDebugMode()) {
    const debugToken = await getDebugToken();
    const request = getExchangeDebugTokenRequest(app, debugToken);
    request.body['limited_use'] = true;
    const { token } = await exchangeToken(
      request,
      appCheck.heartbeatServiceProvider
    );
    return { token };
  } else {
    // provider is definitely valid since we ensure AppCheck was activated
    const { token } = await provider!.getToken(true /* isLimitedUse */);
    return { token };
  }
}

export function addTokenListener(
  appCheck: AppCheckService,
  type: ListenerType,
  listener: AppCheckTokenListener,
  onError?: (error: Error) => void
): void {
  const { app } = appCheck;
  const state = getStateReference(app);
  if (state.deleted) {
    return;
  }
  const tokenObserver: AppCheckTokenObserver = {
    next: listener,
    error: onError,
    type
  };
  state.tokenObservers = [...state.tokenObservers, tokenObserver];

  // Invoke the listener async immediately if there is a valid token
  // in memory.
  if (state.token && isValid(state.token)) {
    const validToken = state.token;
    Promise.resolve()
      .then(() => {
        if (state.deleted || !state.tokenObservers.includes(tokenObserver)) {
          return;
        }
        listener({ token: validToken.token });
        syncTokenRefresher(appCheck);
      })
      .catch(() => {
        /* we don't care about exceptions thrown in listeners */
      });
  }

  /**
   * Wait for any pending startup cached-token read to settle before starting
   * the token refresher. The refresher checks to see if there is an existing
   * token in state and calls the exchange endpoint if not. We should first let
   * the IndexedDB check have a chance to populate state if it can.
   *
   * Listener call isn't needed here because cachedTokenPromise will call any
   * listeners that exist when it resolves.
   */
  void Promise.resolve(state.cachedTokenPromise).then(() =>
    syncTokenRefresher(appCheck)
  );
}

export function removeTokenListener(
  app: FirebaseApp,
  listener: AppCheckTokenListener
): void {
  const state = getStateReference(app);

  const newObservers = state.tokenObservers.filter(
    tokenObserver => tokenObserver.next !== listener
  );
  if (newObservers.length === 0 && state.tokenRefresher?.isRunning()) {
    state.tokenRefresher.stop();
  }

  state.tokenObservers = newObservers;
}

/**
 * Registers the `online`, `offline` and `visibilitychange` listeners for an
 * app, once. They're removed in AppCheckService._delete().
 */
export function registerEventListeners(appCheck: AppCheckService): void {
  const state = getStateReference(appCheck.app);
  if (state.deleted || state.eventListenersCleanup) {
    return;
  }
  state.eventListenersCleanup = subscribeVisibilityAndNetworkChanges(event => {
    const currentState = getStateReference(appCheck.app);
    const trigger =
      event?.type === 'online'
        ? 'online'
        : event?.type === 'visibilitychange' && !isTabHidden()
          ? 'visible'
          : undefined;
    if (trigger === 'online' && currentState.inFlightExchange) {
      currentState.inFlightExchange.onlineDuringExchange = true;
    }
    // Only sync once the refresher has been set up (after the startup
    // cached token read settles), so events can't start it early.
    if (currentState.tokenRefresher) {
      syncTokenRefresher(appCheck, { trigger });
    }
  });
}

/**
 * Creates, starts, pauses, or stops the proactive token refresher based on
 * auto-refresh state, active observers, and whether the browser is offline.
 *
 * With `trigger` (`'online'` or `'visible'`), a refresher that isn't running
 * starts (honoring any active server throttle in `getWaitDuration()`). A
 * running refresher with no exchange in flight reconciles its pending timer:
 * - on `'online'`, or when its last proactive failure happened while hidden or
 *   offline, starts over (honoring any active throttle or valid non-due token
 *   wait in `getWaitDuration()`),
 * - otherwise (`'visible'`) calls `syncTimer()` to fix OS sleep drift (running
 *   right away if due, or re-arming for the remaining wall-clock time) while
 *   keeping the error backoff intact.
 */
export function syncTokenRefresher(
  appCheck: AppCheckService,
  { trigger }: { trigger?: 'online' | 'visible' } = {}
): void {
  const { app } = appCheck;
  const state = getStateReference(app);
  if (state.deleted) {
    return;
  }
  const shouldBeActive =
    !!state.isTokenAutoRefreshEnabled && state.tokenObservers.length > 0;
  if (!shouldBeActive) {
    if (state.tokenRefresher?.isRunning()) {
      state.tokenRefresher.stop();
    }
    return;
  }

  if (!state.tokenRefresher) {
    state.tokenRefresher = createTokenRefresher(appCheck);
  }

  // Pause only while offline, where a refresh can't succeed. Keep refreshing
  // in hidden tabs: while the token is still valid a failed refresh costs
  // nothing, and it's the only chance to get a new token before it expires.
  if (isOffline()) {
    if (state.tokenRefresher.isRunning()) {
      state.tokenRefresher.stop();
    }
    return;
  }

  if (!state.tokenRefresher.isRunning()) {
    state.wasLastFailureWhenHiddenOrOffline = false;
    state.tokenRefresher.start();
  } else if (trigger && !state.inFlightExchange) {
    if (trigger === 'online' || state.wasLastFailureWhenHiddenOrOffline) {
      // Either the browser just came online, or the backoff wasn't earned by a
      // real visible failure: start over (getWaitDuration() still honors any
      // active throttle or valid non-due token).
      state.wasLastFailureWhenHiddenOrOffline = false;
      state.tokenRefresher.start();
    } else {
      // Reconcile the pending timer against wall-clock time (handling both
      // full and partial OS sleep), keeping any error backoff.
      state.tokenRefresher.syncTimer();
    }
  }
}

/**
 * Cleans up everything an app's App Check state owns (used by deleteApp()):
 * marks state deleted, drops cached references, removes event listeners,
 * stops the refresher, and cancels any in-flight exchange or pending write.
 */
export function cleanUpForDelete(app: FirebaseApp): void {
  const state = getStateReference(app);
  // app.isDeleted is set only after every product finishes deleting; this
  // stops getToken(), syncTokenRefresher(), and updateToken() from restarting
  // work in the meantime.
  state.deleted = true;
  state.token = undefined;
  state.cachedTokenPromise = undefined;
  state.eventListenersCleanup?.();
  state.eventListenersCleanup = undefined;
  if (state.tokenRefresher?.isRunning()) {
    state.tokenRefresher.stop();
  }
  state.tokenRefresher = undefined;
  state.inFlightExchange?.cancel();
  if (state.pendingWriteCancels) {
    for (const cancel of [...state.pendingWriteCancels]) {
      cancel();
    }
    state.pendingWriteCancels.clear();
  }
}

function getNextRefreshTimeMillis(token: AppCheckTokenInternal): number {
  // issuedAtTime + (50% * total TTL) + 5 minutes
  const nextRefreshTimeMillis =
    token.issuedAtTimeMillis +
    (token.expireTimeMillis - token.issuedAtTimeMillis) * 0.5 +
    5 * 60 * 1000;
  // Do not allow refresh time to be past (expireTime - 5 minutes)
  const latestAllowableRefresh = token.expireTimeMillis - 5 * 60 * 1000;
  return Math.min(nextRefreshTimeMillis, latestAllowableRefresh);
}

function createTokenRefresher(appCheck: AppCheckService): Refresher {
  const { app } = appCheck;
  return new Refresher(
    // Keep in mind when this fails for any reason other than the ones
    // for which we should retry, it will effectively stop the proactive refresh.
    async isCurrent => {
      const state = getStateReference(app);
      const shouldStop = (): boolean => {
        if (state.deleted || !isCurrent()) {
          return true;
        }
        if (isOffline()) {
          state.tokenRefresher?.stop();
          return true;
        }
        return !!(
          state.token &&
          isValid(state.token) &&
          getNextRefreshTimeMillis(state.token) > Date.now()
        );
      };

      if (shouldStop()) {
        return;
      }
      if (!state.inFlightExchange) {
        if (state.cachedTokenPromise) {
          await state.cachedTokenPromise;
          if (shouldStop()) {
            return;
          }
        } else {
          // Before exchanging, check whether another tab already stored a
          // valid token.
          const tokenBeforeRead = state.token;
          const stored = await readTokenFromStorage(app);
          if (shouldStop()) {
            return;
          }
          if (stored && isValid(stored)) {
            const storedIsNotDue =
              getNextRefreshTimeMillis(stored) > Date.now();
            if (
              !state.token ||
              !isValid(state.token) ||
              (storedIsNotDue &&
                state.token === tokenBeforeRead &&
                stored.expireTimeMillis > state.token.expireTimeMillis)
            ) {
              updateToken(app, stored, { fromExchange: false });
              if (storedIsNotDue || shouldStop()) {
                return;
              }
            }
          }
        }
        if (
          state.allowRequestsAfter !== undefined &&
          Date.now() <= state.allowRequestsAfter
        ) {
          return;
        }
      }

      const result = await getToken(appCheck, true);
      if (state.deleted || !isCurrent()) {
        return;
      }

      /**
       * getToken() always resolves. In case the result has an error or
       * internalError field defined, it means the operation failed, and we
       * should retry.
       *
       * A special `internalError` field reflects that there was an error
       * getting a new token from the exchange endpoint, but there's still a
       * previous token that's valid for now and this should be passed to 2P/3P
       * requests for a token. Throwing here kicks off the Refresher's retry
       * backoff (setting `hasSucceeded` to false).
       */
      const error = result.error ?? result.internalError;
      if (error) {
        throw error;
      }
    },
    error => {
      // Runs only when this Refresher generation is still current, so stale
      // generations can never overwrite wasLastFailureWhenHiddenOrOffline.
      const state = getStateReference(app);
      if (isOffline()) {
        state.wasLastFailureWhenHiddenOrOffline = false;
        return false;
      }
      state.wasLastFailureWhenHiddenOrOffline = isLockoutError(error)
        ? false
        : isTabHidden();
      return true;
    },
    (nextErrorWait?: number) => {
      const state = getStateReference(app);
      // Providers check `Date.now() - allowRequestsAfter <= 0`, so wait 1 ms past.
      const throttleWait =
        state.allowRequestsAfter !== undefined
          ? Math.max(0, state.allowRequestsAfter + 1 - Date.now())
          : 0;
      if (nextErrorWait !== undefined) {
        return Math.max(nextErrorWait, throttleWait);
      }
      const normalRefreshWait = state.token
        ? Math.max(0, getNextRefreshTimeMillis(state.token) - Date.now())
        : 0;
      return Math.max(throttleWait, normalRefreshWait);
    },
    TOKEN_REFRESH_TIME.RETRIAL_MIN_WAIT,
    TOKEN_REFRESH_TIME.RETRIAL_MAX_WAIT
  );
}

export function notifyTokenListeners(
  app: FirebaseApp,
  token: AppCheckTokenResult
): void {
  const observers = getStateReference(app).tokenObservers;

  for (const observer of observers) {
    try {
      if (observer.type === ListenerType.EXTERNAL && token.error != null) {
        // If this listener was added by a 3P call, send any token error to
        // the supplied error handler. A 3P observer always has an error
        // handler.
        observer.error!(token.error);
      } else if (
        observer.type === ListenerType.INTERNAL &&
        (token.error != null || token.internalError != null)
      ) {
        // Internal (2P) listeners only hear about new valid tokens:
        // - `error` carries a placeholder token, not a credential.
        // - `internalError` carries the previously valid token they already
        //   received, and some consumers (e.g. RTDB) do not deduplicate.
        continue;
      } else {
        observer.next(token);
      }
    } catch (e) {
      // Errors in the listener function itself are always ignored.
    }
  }
}

export function isValid(token: AppCheckTokenInternal): boolean {
  return token.expireTimeMillis - Date.now() > 0;
}

function makeDummyTokenResult(error: Error): AppCheckTokenResult {
  return {
    token: formatDummyToken(defaultTokenErrorData),
    error
  };
}
