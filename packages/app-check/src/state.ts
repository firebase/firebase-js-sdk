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
  AppCheckProvider,
  AppCheckTokenInternal,
  AppCheckTokenObserver
} from './types';
import { Refresher } from './proactive-refresh';
import { Deferred } from '@firebase/util';
import { GreCAPTCHA } from './recaptcha';

export interface AppCheckState {
  activated: boolean;
  tokenObservers: AppCheckTokenObserver[];
  provider?: AppCheckProvider;
  token?: AppCheckTokenInternal;
  /** Pending startup read from IndexedDB; cleared once it settles. */
  cachedTokenPromise?: Promise<AppCheckTokenInternal | undefined>;
  /** The token exchange in flight, shared by concurrent getToken() calls. */
  inFlightExchange?: InFlightExchange;
  /** Unblocks getToken() callers awaiting storage writes if deleteApp() runs. */
  pendingWriteCancels?: Set<() => void>;
  tokenRefresher?: Refresher;
  /** Removes the online/offline/visibilitychange listeners. */
  eventListenersCleanup?: () => void;
  /** Set by deleteApp() before the app itself is marked deleted. */
  deleted?: boolean;
  /** End of an active provider throttle (`INITIAL_THROTTLE` / `THROTTLED`). */
  allowRequestsAfter?: number;
  /**
   * Set when a proactive refresh attempt fails while hidden or offline (never
   * on 403/404 lockouts), so returning to the tab restarts its backoff.
   */
  wasLastFailureWhenHiddenOrOffline?: boolean;
  reCAPTCHAState?: ReCAPTCHAState;
  isTokenAutoRefreshEnabled?: boolean;
}

export interface InFlightExchange {
  promise: Promise<AppCheckTokenInternal>;
  /**
   * Rejects this exchange and aborts its signal (used by deleteApp()).
   * A late result is ignored.
   */
  cancel: () => void;
  /**
   * An `online` event arrived while this exchange was running, so if it fails
   * (other than a 403/404 lockout), the failure may be from a dead network.
   */
  onlineDuringExchange?: boolean;
}

export interface ReCAPTCHAState {
  initialized: Deferred<GreCAPTCHA>;
  widgetId?: string;
  // Number of success callbacks seen so far, to ensure an execution actually
  // invoked `callback` rather than returning an error token silently.
  successCount?: number;
  // Number of error callbacks seen so far, to detect a failure during an
  // execution even if a concurrent success callback also fires.
  errorCount?: number;
  // Whether script loading or widget setup failed so getToken() can retry.
  initFailed?: boolean;
  // Whether a warning has already been logged for the current streak of
  // rejected reCAPTCHA tokens (cleared on the next successful execution).
  hasWarnedOnRejectedToken?: boolean;
  siteKey?: string;
  isEnterprise?: boolean;
}

export interface DebugState {
  initialized: boolean;
  enabled: boolean;
  token?: Deferred<string>;
}

const APP_CHECK_STATES = new Map<FirebaseApp, AppCheckState>();
export const DEFAULT_STATE: AppCheckState = {
  activated: false,
  tokenObservers: []
};

const DEBUG_STATE: DebugState = {
  initialized: false,
  enabled: false
};

/**
 * Gets a reference to the state object.
 */
export function getStateReference(app: FirebaseApp): AppCheckState {
  return APP_CHECK_STATES.get(app) || { ...DEFAULT_STATE };
}

/**
 * Set once on initialization. The map should hold the same reference to the
 * same object until this entry is deleted.
 */
export function setInitialState(
  app: FirebaseApp,
  state: AppCheckState
): AppCheckState {
  APP_CHECK_STATES.set(app, state);
  return APP_CHECK_STATES.get(app) as AppCheckState;
}

// for testing only
export function clearState(): void {
  for (const state of APP_CHECK_STATES.values()) {
    state.deleted = true;
    state.eventListenersCleanup?.();
    state.inFlightExchange?.cancel();
    if (state.pendingWriteCancels) {
      for (const cancel of [...state.pendingWriteCancels]) {
        cancel();
      }
      state.pendingWriteCancels.clear();
    }
    if (state.tokenRefresher?.isRunning()) {
      state.tokenRefresher.stop();
    }
  }
  APP_CHECK_STATES.clear();
  DEBUG_STATE.enabled = false;
  DEBUG_STATE.token = undefined;
  DEBUG_STATE.initialized = false;
}

export function getDebugState(): DebugState {
  return DEBUG_STATE;
}
