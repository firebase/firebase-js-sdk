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

import { GreCAPTCHA } from './recaptcha';
import { getStateReference } from './state';
import { ERROR_FACTORY, AppCheckError } from './errors';
import { FirebaseApp } from '@firebase/app';
import { FirebaseError, isBrowserExtension } from '@firebase/util';
import { EXCHANGE_TOKEN_TIMEOUT } from './constants';

export function getRecaptcha(
  isEnterprise: boolean = false
): GreCAPTCHA | undefined {
  const recaptcha = isEnterprise
    ? self.grecaptcha?.enterprise
    : self.grecaptcha;
  return typeof recaptcha?.ready === 'function' ? recaptcha : undefined;
}

/**
 * Returns true when the full reCAPTCHA client has loaded (`render` and
 * `execute` are defined), not just the loader stub that only provides `ready`.
 */
export function isRecaptchaClientLoaded(
  grecaptcha: GreCAPTCHA | undefined
): grecaptcha is GreCAPTCHA {
  return (
    typeof grecaptcha?.render === 'function' &&
    typeof grecaptcha?.execute === 'function'
  );
}

export function ensureActivated(app: FirebaseApp): void {
  if (!getStateReference(app).activated) {
    throw ERROR_FACTORY.create(AppCheckError.USE_BEFORE_ACTIVATION, {
      appName: app.name
    });
  }
}

export function exchangeTimeoutError(): FirebaseError {
  return ERROR_FACTORY.create(AppCheckError.EXCHANGE_TIMEOUT, {
    timeoutMillis: EXCHANGE_TOKEN_TIMEOUT
  });
}

/**
 * Throws if App Check has given up on the exchange that `signal` belongs to.
 */
export function throwIfGivenUp(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw exchangeTimeoutError();
  }
}

export interface VisibilityNetworkEnv {
  document?: Pick<
    Document,
    'visibilityState' | 'addEventListener' | 'removeEventListener'
  >;
  navigator?: Partial<Pick<Navigator, 'onLine'>>;
  window?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  self?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  location?: Pick<Location, 'protocol'>;
  isBrowserExtension?: boolean;
}

function getDefaultEnv(): VisibilityNetworkEnv {
  return {
    document: typeof document !== 'undefined' ? document : undefined,
    navigator: typeof navigator !== 'undefined' ? navigator : undefined,
    window: typeof window !== 'undefined' ? window : undefined,
    self: typeof self !== 'undefined' ? self : undefined,
    location: typeof location !== 'undefined' ? location : undefined,
    isBrowserExtension: isBrowserExtension()
  };
}

/**
 * Whether `navigator.onLine` can be trusted here. Matches Auth's `_isOnline()`:
 * only on http(s) pages, in browser extensions, or when `navigator.connection`
 * exists (for example Cordova with cordova-plugin-network-information).
 * Elsewhere (Cordova/Capacitor/Ionic file:// or custom schemes) the `online`
 * event is known to not always fire, which could leave refresh paused.
 */
function canTrustOnLine(env: VisibilityNetworkEnv): boolean {
  const protocol = env.location?.protocol;
  return (
    protocol === 'http:' ||
    protocol === 'https:' ||
    !!env.isBrowserExtension ||
    (!!env.navigator && 'connection' in env.navigator)
  );
}

export function isTabHidden(
  env: VisibilityNetworkEnv = getDefaultEnv()
): boolean {
  return env.document?.visibilityState === 'hidden';
}

export function isOffline(
  env: VisibilityNetworkEnv = getDefaultEnv()
): boolean {
  return env.navigator?.onLine === false && canTrustOnLine(env);
}

export function isPausedEnvironment(
  env: VisibilityNetworkEnv = getDefaultEnv()
): boolean {
  return isTabHidden(env) || isOffline(env);
}

function getNetworkEventTarget(
  env: VisibilityNetworkEnv
): Pick<EventTarget, 'addEventListener' | 'removeEventListener'> | undefined {
  if (
    env.window &&
    typeof env.window.addEventListener === 'function' &&
    typeof env.window.removeEventListener === 'function'
  ) {
    return env.window;
  }
  if (
    env.self &&
    typeof env.self.addEventListener === 'function' &&
    typeof env.self.removeEventListener === 'function'
  ) {
    return env.self;
  }
  return undefined;
}

/**
 * Subscribes to tab visibility and browser network status events when those
 * APIs exist. Returns an unsubscribe function (safe no-op in Node or React
 * Native).
 */
export function subscribeVisibilityAndNetworkChanges(
  onChange: (event?: Event) => void,
  env: VisibilityNetworkEnv = getDefaultEnv()
): () => void {
  const cleanups: Array<() => void> = [];

  if (
    env.document &&
    typeof env.document.addEventListener === 'function' &&
    typeof env.document.removeEventListener === 'function'
  ) {
    const doc = env.document;
    doc.addEventListener('visibilitychange', onChange);
    cleanups.push(() => {
      doc.removeEventListener('visibilitychange', onChange);
    });
  }

  const networkTarget = getNetworkEventTarget(env);
  if (networkTarget) {
    networkTarget.addEventListener('online', onChange);
    networkTarget.addEventListener('offline', onChange);
    cleanups.push(() => {
      networkTarget.removeEventListener('online', onChange);
      networkTarget.removeEventListener('offline', onChange);
    });
  }

  return () => {
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}

export function getDurationString(durationInMillis: number): string {
  const totalSeconds = Math.round(durationInMillis / 1000);
  const days = Math.floor(totalSeconds / (3600 * 24));
  const hours = Math.floor((totalSeconds - days * 3600 * 24) / 3600);
  const minutes = Math.floor(
    (totalSeconds - days * 3600 * 24 - hours * 3600) / 60
  );
  const seconds = totalSeconds - days * 3600 * 24 - hours * 3600 - minutes * 60;

  let result = '';
  if (days) {
    result += pad(days) + 'd:';
  }
  if (hours) {
    result += pad(hours) + 'h:';
  }
  result += pad(minutes) + 'm:' + pad(seconds) + 's';
  return result;
}

function pad(value: number): string {
  if (value === 0) {
    return '00';
  }
  return value >= 10 ? value.toString() : '0' + value;
}
