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
import {
  getRecaptcha,
  ensureActivated,
  exchangeTimeoutError,
  throwIfGivenUp
} from './util';

export const RECAPTCHA_URL = 'https://www.google.com/recaptcha/api.js';
export const RECAPTCHA_ENTERPRISE_URL =
  'https://www.google.com/recaptcha/enterprise.js';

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
  isEnterprise: boolean
): Promise<GreCAPTCHA> {
  const initialized = new Deferred<GreCAPTCHA>();

  const state = getStateReference(app);
  state.reCAPTCHAState = {
    initialized,
    siteKey,
    isEnterprise,
    successCount: 0,
    errorCount: 0,
    initFailed: false
  };

  const divId = makeDiv(app);

  const grecaptcha = getRecaptcha(isEnterprise);
  if (!grecaptcha) {
    const scriptUrl = isEnterprise
      ? // This param is required when we plan to render a widget explicitly.
        RECAPTCHA_ENTERPRISE_URL + '?render=explicit'
      : RECAPTCHA_URL;
    loadReCAPTCHAScript(
      scriptUrl,
      () => {
        const loadedGrecaptcha = getRecaptcha(isEnterprise);
        if (!loadedGrecaptcha) {
          failInitialization(app, initialized);
          return;
        }
        queueWidgetRender(app, siteKey, loadedGrecaptcha, divId, initialized);
      },
      () => {
        failInitialization(app, initialized);
      }
    );
  } else {
    queueWidgetRender(app, siteKey, grecaptcha, divId, initialized);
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
  grecaptcha: GreCAPTCHA,
  container: string,
  initialized: Deferred<GreCAPTCHA>
): void {
  grecaptcha.ready(() => {
    // Invisible widgets allow us to set a different siteKey for each widget,
    // so we use them to support multiple apps
    renderInvisibleWidget(app, siteKey, grecaptcha, container);
    initialized.resolve(grecaptcha);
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
      !!reCAPTCHAState.isEnterprise
    ).catch(() => {
      /* handled below via reCAPTCHAState.initialized.promise */
    });
    reCAPTCHAState = getStateReference(app).reCAPTCHAState!;
  }
  const recaptcha = await reCAPTCHAState.initialized.promise;
  throwIfGivenUp(signal);

  const stateBefore = getStateReference(app).reCAPTCHAState!;
  const successCountBefore = stateBefore.successCount ?? 0;
  const errorCountBefore = stateBefore.errorCount ?? 0;

  const token = await new Promise<string>((resolve, reject) => {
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
  });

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
   * Tracking both counters is necessary to detect case (3) ("no response" from
   * either callback) after an earlier success without a shared boolean getting
   * clobbered by concurrent `getToken()` / `getLimitedUseToken()` calls, while
   * also rejecting case (2) if an overlapping call's `callback` fired.
   */
  const stateAfter = getStateReference(app).reCAPTCHAState;
  if (
    (stateAfter?.successCount ?? 0) <= successCountBefore ||
    (stateAfter?.errorCount ?? 0) !== errorCountBefore
  ) {
    throw ERROR_FACTORY.create(AppCheckError.RECAPTCHA_ERROR);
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
      const reCAPTCHAState = getStateReference(app).reCAPTCHAState!;
      reCAPTCHAState.successCount = (reCAPTCHAState.successCount ?? 0) + 1;
    },
    // Failure callback - increment counter
    'error-callback': () => {
      const reCAPTCHAState = getStateReference(app).reCAPTCHAState!;
      reCAPTCHAState.errorCount = (reCAPTCHAState.errorCount ?? 0) + 1;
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
): void {
  const script = document.createElement('script');
  _setTrustedScriptSrc(script, url);
  script.onload = onload;
  script.onerror = () => {
    script.remove();
    onerror();
  };
  document.head.appendChild(script);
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
