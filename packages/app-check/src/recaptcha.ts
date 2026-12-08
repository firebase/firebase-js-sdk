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

import { FirebaseApp, _setTrustedScriptSrc } from '@firebase/app';
import { getStateReference } from './state';
import { Deferred } from '@firebase/util';
import { AppCheckError, ERROR_FACTORY } from './errors';
import { logger } from './logger';
import {
  getRecaptcha,
  isRecaptchaClientLoaded,
  ensureActivated,
  exchangeTimeoutError,
  throwIfGivenUp
} from './util';

export const RECAPTCHA_URL = 'https://www.google.com/recaptcha/api.js';
export const RECAPTCHA_ENTERPRISE_URL =
  'https://www.google.com/recaptcha/enterprise.js';
const RECAPTCHA_CLIENT_SCRIPT_ORIGIN = 'https://www.gstatic.com/recaptcha/';

// Maps an in-flight initialization Deferred to its fail/cleanup callback so an
// exchange-deadline abort in getToken() can mark initFailed and clean up
// stalled script tags without adding a separate init timer.
const INIT_FAIL_HANDLERS = new WeakMap<Deferred<GreCAPTCHA>, () => void>();

export function initializeV3(
  app: FirebaseApp,
  siteKey: string
): Promise<GreCAPTCHA> {
  return initialize(app, siteKey, false);
}

export function initializeEnterprise(
  app: FirebaseApp,
  siteKey: string
): Promise<GreCAPTCHA> {
  return initialize(app, siteKey, true);
}

function initialize(
  app: FirebaseApp,
  siteKey: string,
  isEnterprise: boolean,
  isRetry: boolean = false
): Promise<GreCAPTCHA> {
  const initialized = new Deferred<GreCAPTCHA>();
  // Attach a no-op handler so an ignored background init failure does not
  // trigger an unhandled rejection.
  void initialized.promise.catch(() => {});

  const state = getStateReference(app);
  state.reCAPTCHAState = {
    initialized,
    siteKey,
    isEnterprise,
    successCount: 0,
    errorCount: 0,
    initFailed: false
  };

  let apiScript: HTMLScriptElement | undefined;
  let clientScript: HTMLScriptElement | undefined;
  let onClientScriptError: (() => void) | undefined;

  const cleanup = (): void => {
    INIT_FAIL_HANDLERS.delete(initialized);
    if (clientScript && onClientScriptError) {
      clientScript.removeEventListener('error', onClientScriptError);
      onClientScriptError = undefined;
    }
  };

  const fail = (removeApiScript: boolean): void => {
    cleanup();
    if (getStateReference(app).reCAPTCHAState?.initialized === initialized) {
      if (removeApiScript) {
        apiScript?.remove();
      }
      clientScript?.remove();
    }
    apiScript = undefined;
    clientScript = undefined;
    failInitialization(app, initialized);
  };

  INIT_FAIL_HANDLERS.set(initialized, () => fail(true));

  const divId = makeDiv(app);

  const grecaptcha = getRecaptcha(isEnterprise);
  // On a retry after init failure, only skip reloading if the full client
  // (render + execute) has loaded, not just the loader's { ready } stub.
  const canUseExisting = isRetry
    ? isRecaptchaClientLoaded(grecaptcha)
    : Boolean(grecaptcha);

  if (!canUseExisting) {
    const scriptUrl = isEnterprise
      ? // This param is required when we plan to render a widget explicitly.
        RECAPTCHA_ENTERPRISE_URL + '?render=explicit'
      : RECAPTCHA_URL;
    const scriptsBefore = new Set(Array.from(document.scripts));
    apiScript = loadReCAPTCHAScript(
      scriptUrl,
      () => {
        if (
          getStateReference(app).reCAPTCHAState?.initialized !== initialized ||
          getStateReference(app).reCAPTCHAState?.initFailed
        ) {
          cleanup();
          return;
        }
        const loadedGrecaptcha = getRecaptcha(isEnterprise);
        if (!loadedGrecaptcha) {
          fail(true);
          return;
        }
        if (!isRecaptchaClientLoaded(loadedGrecaptcha)) {
          // api.js / enterprise.js only installs a { ready } stub and injects
          // the real client script from gstatic.com; fail immediately if that
          // second script errors instead of waiting for the 60 s exchange
          // deadline.
          clientScript = Array.from(document.scripts).find(
            script =>
              !scriptsBefore.has(script) &&
              script !== apiScript &&
              script.src.startsWith(RECAPTCHA_CLIENT_SCRIPT_ORIGIN)
          );
          if (clientScript) {
            onClientScriptError = () => {
              fail(true);
            };
            clientScript.addEventListener('error', onClientScriptError, {
              once: true
            });
          }
        }
        queueWidgetRender(
          app,
          siteKey,
          isEnterprise,
          loadedGrecaptcha,
          divId,
          initialized,
          cleanup,
          () => fail(true)
        );
      },
      () => {
        fail(false);
      }
    );
  } else {
    queueWidgetRender(
      app,
      siteKey,
      isEnterprise,
      grecaptcha!,
      divId,
      initialized,
      cleanup,
      () => fail(true)
    );
  }

  return initialized.promise;
}

function failInitialization(
  app: FirebaseApp,
  initialized: Deferred<GreCAPTCHA>
): void {
  const reCAPTCHAState = getStateReference(app).reCAPTCHAState;
  if (reCAPTCHAState?.initialized === initialized) {
    reCAPTCHAState.initFailed = true;
  }
  initialized.reject(ERROR_FACTORY.create(AppCheckError.RECAPTCHA_ERROR));
}

/**
 * Add listener to render the widget and resolve the promise when
 * the grecaptcha.ready() event fires.
 */
function queueWidgetRender(
  app: FirebaseApp,
  siteKey: string,
  isEnterprise: boolean,
  grecaptcha: GreCAPTCHA,
  container: string,
  initialized: Deferred<GreCAPTCHA>,
  onSettled: () => void,
  onFail: () => void
): void {
  grecaptcha.ready(() => {
    // Ignore stale ready() callbacks from an attempt that already failed or
    // was superseded by a retry so we don't render twice into the same div.
    const currentState = getStateReference(app).reCAPTCHAState;
    if (currentState?.initialized !== initialized || currentState.initFailed) {
      return;
    }
    const activeGrecaptcha = isRecaptchaClientLoaded(grecaptcha)
      ? grecaptcha
      : (getRecaptcha(isEnterprise) ?? grecaptcha);
    if (!isRecaptchaClientLoaded(activeGrecaptcha)) {
      onFail();
      return;
    }
    try {
      // Invisible widgets allow us to set a different siteKey for each widget,
      // so we use them to support multiple apps
      renderInvisibleWidget(app, siteKey, activeGrecaptcha, container);
      onSettled();
      initialized.resolve(activeGrecaptcha);
    } catch (e) {
      logger.warn(
        `Failed to render reCAPTCHA widget: ${(e as Error)?.message || e}`
      );
      onFail();
    }
  });
}

function awaitWithSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal,
  onAbortCallback?: () => void
): Promise<T> {
  if (!signal) {
    return promise;
  }
  if (signal.aborted) {
    promise.catch(() => {});
    return Promise.reject(exchangeTimeoutError());
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      reject(exchangeTimeoutError());
      onAbortCallback?.();
    };
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      err => {
        signal.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });
}

/**
 * Add invisible div to page.
 */
function makeDiv(app: FirebaseApp): string {
  const divId = `fire_app_check_${app.name}`;
  if (!document.getElementById(divId)) {
    const invisibleDiv = document.createElement('div');
    invisibleDiv.id = divId;
    invisibleDiv.style.display = 'none';

    (document.body || document.documentElement).appendChild(invisibleDiv);
  }
  return divId;
}

/**
 * Obtains a reCAPTCHA attestation token. `signal` is the exchange-deadline
 * signal from `startExchange()` (not a per-caller abort signal); if it aborts
 * while initialization is still pending, initialization is marked failed so a
 * later call reloads the script.
 */
export async function getToken(
  app: FirebaseApp,
  signal?: AbortSignal
): Promise<string> {
  ensureActivated(app);
  throwIfGivenUp(signal);

  // ensureActivated() guarantees that reCAPTCHAState is set
  let reCAPTCHAState = getStateReference(app).reCAPTCHAState!;
  if (reCAPTCHAState.initFailed && reCAPTCHAState.siteKey) {
    // A previous script load failed (e.g. while offline); retry loading it.
    initialize(
      app,
      reCAPTCHAState.siteKey,
      !!reCAPTCHAState.isEnterprise,
      /* isRetry= */ true
    ).catch(() => {
      /* handled below via reCAPTCHAState.initialized.promise */
    });
    reCAPTCHAState = getStateReference(app).reCAPTCHAState!;
  }
  const initialized = reCAPTCHAState.initialized;
  const recaptcha = await awaitWithSignal(initialized.promise, signal, () => {
    INIT_FAIL_HANDLERS.get(initialized)?.();
  });
  throwIfGivenUp(signal);

  const stateBefore = getStateReference(app).reCAPTCHAState!;
  const successCountBefore = stateBefore.successCount ?? 0;
  const errorCountBefore = stateBefore.errorCount ?? 0;

  const token = await awaitWithSignal(
    new Promise<string>((resolve, reject) => {
      // Updated after initialization is complete.
      const reCAPTCHAState = getStateReference(app).reCAPTCHAState!;
      recaptcha.ready(() => {
        if (signal?.aborted) {
          reject(exchangeTimeoutError());
          return;
        }
        try {
          // widgetId is guaranteed to be available if reCAPTCHAState.initialized.promise resolved.
          recaptcha
            .execute(reCAPTCHAState.widgetId!, {
              action: 'fire_app_check'
            })
            .then(resolve, _e => {
              // grecaptcha.execute() rejects with null, which is not very descriptive.
              reject(ERROR_FACTORY.create(AppCheckError.RECAPTCHA_ERROR));
            });
        } catch (_e) {
          reject(ERROR_FACTORY.create(AppCheckError.RECAPTCHA_ERROR));
        }
      });
    }),
    signal
  );
  throwIfGivenUp(signal);

  /**
   * `grecaptcha.render()` only exposes widget-wide `callback` and
   * `error-callback` handlers rather than per-call status, and an `execute()`
   * call has three possible outcomes inside the reCAPTCHA client:
   * 1. Attestation succeeds: `callback` fires (`successCount` increases) and
   *    `execute()` resolves with a valid token.
   * 2. Network/iframe error: `error-callback` fires (`errorCount` increases).
   * 3. Silent client-side failure ("no response" from callbacks, e.g. in a
   *    throttled background tab): neither `callback` nor `error-callback`
   *    fires (`successCount` and `errorCount` stay unchanged), yet `execute()`
   *    still resolves with a client-generated error token.
   *
   * Tracking both counters detects case (3) after an earlier success and
   * rejects case (2) even if an overlapping call's `callback` fires, while
   * allowing two healthy concurrent calls (`getToken()` and
   * `getLimitedUseToken()`) to both pass without clobbering a shared boolean.
   * Limitation: because widget callbacks share one `successCount`, an
   * overlapping pair where one call succeeds and another silently fails
   * (case 3) still passes for both calls.
   */
  const stateAfter = getStateReference(app).reCAPTCHAState;
  if (
    (stateAfter?.successCount ?? 0) <= successCountBefore ||
    (stateAfter?.errorCount ?? 0) !== errorCountBefore
  ) {
    if (stateAfter && !stateAfter.hasWarnedOnRejectedToken) {
      stateAfter.hasWarnedOnRejectedToken = true;
      logger.warn(
        'reCAPTCHA did not report a successful attestation for this request; ' +
          'skipping the App Check token exchange.'
      );
    }
    throw ERROR_FACTORY.create(AppCheckError.RECAPTCHA_ERROR);
  }
  if (stateAfter) {
    stateAfter.hasWarnedOnRejectedToken = false;
  }

  return token;
}

/**
 *
 * @param app
 * @param container - Id of a HTML element.
 */
function renderInvisibleWidget(
  app: FirebaseApp,
  siteKey: string,
  grecaptcha: GreCAPTCHA,
  container: string
): void {
  const widgetId = grecaptcha.render(container, {
    sitekey: siteKey,
    size: 'invisible',
    // Success callback - increment counter
    callback: () => {
      const reCAPTCHAState = getStateReference(app).reCAPTCHAState;
      if (reCAPTCHAState) {
        reCAPTCHAState.successCount = (reCAPTCHAState.successCount ?? 0) + 1;
      }
    },
    // Failure callback - increment counter
    'error-callback': () => {
      const reCAPTCHAState = getStateReference(app).reCAPTCHAState;
      if (reCAPTCHAState) {
        reCAPTCHAState.errorCount = (reCAPTCHAState.errorCount ?? 0) + 1;
      }
    }
  });

  const state = getStateReference(app);

  state.reCAPTCHAState = {
    ...state.reCAPTCHAState!, // state.reCAPTCHAState is set in the initialize()
    widgetId
  };
}

function loadReCAPTCHAScript(
  url: string,
  onload: () => void,
  onerror: () => void
): HTMLScriptElement {
  const script = document.createElement('script');
  _setTrustedScriptSrc(script, url);
  script.onload = onload;
  script.onerror = () => {
    script.remove();
    onerror();
  };
  document.head.appendChild(script);
  return script;
}

declare global {
  interface Window {
    grecaptcha: GreCAPTCHATopLevel | undefined;
  }
}

export interface GreCAPTCHATopLevel extends GreCAPTCHA {
  enterprise: GreCAPTCHA;
}

export interface GreCAPTCHA {
  ready: (callback: () => void) => void;
  execute: (siteKey: string, options: { action: string }) => Promise<string>;
  render: (
    container: string | HTMLElement,
    parameters: GreCAPTCHARenderOption
  ) => string;
}

export interface GreCAPTCHARenderOption {
  sitekey: string;
  size: 'invisible';
  callback: () => void;
  'error-callback': () => void;
}
