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

import type { MockInstance } from 'vitest';
import {
  setTokenAutoRefreshEnabled,
  initializeAppCheck,
  getToken,
  onTokenChanged,
  getLimitedUseToken
} from './api';
import {
  FAKE_SITE_KEY,
  getFullApp,
  getFakeApp,
  getFakeGreCAPTCHA,
  getFakeAppCheck,
  removegreCAPTCHAScriptsOnPage
} from '../test/util';
import {
  clearState,
  DEFAULT_STATE,
  getStateReference,
  setInitialState
} from './state';
import { logger } from './logger';
import * as internalApi from './internal-api';
import {
  _addOrOverwriteComponent,
  _getProvider,
  deleteApp,
  FirebaseApp
} from '@firebase/app';
import {
  Component,
  ComponentType,
  InstantiationMode
} from '@firebase/component';
import {
  CustomProvider,
  ReCaptchaEnterpriseProvider,
  ReCaptchaV3Provider
} from './providers';
import { AppCheckService, factory, internalFactory } from './factory';
import { AppCheckToken } from './public-types';
import { getDebugToken } from './debug';

import * as storage from './storage';
import * as util from './util';
import * as indexeddb from './indexeddb';
import * as debug from './debug';
import * as recaptcha from './recaptcha';
import * as client from './client';

vi.mock('./storage', { spy: true });
vi.mock('./util', { spy: true });
vi.mock('./indexeddb', { spy: true });
vi.mock('./debug', { spy: true });
vi.mock('./recaptcha', { spy: true });
vi.mock('./client', { spy: true });
vi.mock('./internal-api', { spy: true });

describe('api', () => {
  let app: FirebaseApp;

  function stubGetRecaptchaToken(
    token: string = 'fake-recaptcha-token',
    isSuccess: boolean = true
  ): MockInstance {
    return vi.spyOn(recaptcha, 'getToken').mockImplementation(async () => {
      const reCAPTCHAState = getStateReference(app).reCAPTCHAState!;
      if (isSuccess) {
        reCAPTCHAState.successCount = (reCAPTCHAState.successCount ?? 0) + 1;
      } else {
        reCAPTCHAState.errorCount = (reCAPTCHAState.errorCount ?? 0) + 1;
      }
      return token;
    });
  }

  beforeEach(() => {
    app = getFullApp();
    vi.spyOn(storage, 'readTokenFromStorage').mockResolvedValue(undefined);
    vi.spyOn(storage, 'writeTokenToStorage').mockResolvedValue(undefined);
    vi.spyOn(util, 'getRecaptcha').mockReturnValue(getFakeGreCAPTCHA());
  });

  afterEach(async () => {
    clearState();
    removegreCAPTCHAScriptsOnPage();
    self.FIREBASE_APPCHECK_DEBUG_TOKEN = undefined;
    return deleteApp(app);
  });

  describe('initializeAppCheck()', () => {
    it('can only be called once (if given different provider classes)', () => {
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      expect(() =>
        initializeAppCheck(app, {
          provider: new CustomProvider({
            getToken: () => Promise.resolve({ token: 'mm' } as AppCheckToken)
          })
        })
      ).toThrow(/appCheck\/already-initialized/);
    });
    it('can only be called once (if given different ReCaptchaV3Providers)', () => {
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      expect(() =>
        initializeAppCheck(app, {
          provider: new ReCaptchaV3Provider(FAKE_SITE_KEY + 'X')
        })
      ).toThrow(/appCheck\/already-initialized/);
    });
    it('can only be called once (if given different ReCaptchaEnterpriseProviders)', () => {
      initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY)
      });
      expect(() =>
        initializeAppCheck(app, {
          provider: new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY + 'X')
        })
      ).toThrow(/appCheck\/already-initialized/);
    });
    it('can only be called once (if given different CustomProviders)', () => {
      initializeAppCheck(app, {
        provider: new CustomProvider({
          getToken: () => Promise.resolve({ token: 'ff' } as AppCheckToken)
        })
      });
      expect(() =>
        initializeAppCheck(app, {
          provider: new CustomProvider({
            getToken: () => Promise.resolve({ token: 'gg' } as AppCheckToken)
          })
        })
      ).toThrow(/appCheck\/already-initialized/);
    });
    it('can be called multiple times (if given equivalent ReCaptchaV3Providers)', () => {
      const appCheckInstance = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      expect(
        initializeAppCheck(app, {
          provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
        })
      ).toBe(appCheckInstance);
    });
    it('can be called multiple times (if given equivalent ReCaptchaEnterpriseProviders)', () => {
      const appCheckInstance = initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY)
      });
      expect(
        initializeAppCheck(app, {
          provider: new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY)
        })
      ).toBe(appCheckInstance);
    });
    it('can be called multiple times (if given equivalent CustomProviders)', () => {
      const appCheckInstance = initializeAppCheck(app, {
        provider: new CustomProvider({
          getToken: () => Promise.resolve({ token: 'ff' } as AppCheckToken)
        })
      });
      expect(
        initializeAppCheck(app, {
          provider: new CustomProvider({
            getToken: () => Promise.resolve({ token: 'ff' } as AppCheckToken)
          })
        })
      ).toBe(appCheckInstance);
    });
    it('starts debug mode on first call', async () => {
      let token: string = '';
      const fakeWrite = (tokenToWrite: string): Promise<void> => {
        token = tokenToWrite;
        return Promise.resolve();
      };
      vi.spyOn(indexeddb, 'writeDebugTokenToIndexedDB').mockImplementation(
        fakeWrite
      );
      vi.spyOn(indexeddb, 'readDebugTokenFromIndexedDB').mockResolvedValue(
        token
      );
      const consoleStub = vi.spyOn(console, 'log').mockImplementation(() => {});
      self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      // Ensure getDebugToken() call inside `initializeAppCheck()`
      // has time to resolve, and double check its value matches that
      // written to indexedDB.
      expect(await getDebugToken()).toBe(token);
      expect(consoleStub.mock.calls[0][0]).toContain(token);
    });
    it('does not call initializeDebugMode on second call', async () => {
      self.FIREBASE_APPCHECK_DEBUG_TOKEN = 'abcdefg';
      const consoleStub = vi.spyOn(console, 'log').mockImplementation(() => {});
      const initializeDebugModeSpy = vi.spyOn(debug, 'initializeDebugMode');
      // First call, should call initializeDebugMode()
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      expect(initializeDebugModeSpy).toHaveBeenCalled();
      initializeDebugModeSpy.mockClear();
      // Second call, should not call initializeDebugMode()
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      const token = await getDebugToken();
      expect(token).toBe('abcdefg');
      // Two console logs of the token, for each initializeAppCheck call.
      expect(consoleStub.mock.calls[0][0]).toContain(token);
      expect(consoleStub.mock.calls[1][0]).toContain(token);
      expect(consoleStub.mock.calls[1][0]).toBe(consoleStub.mock.calls[0][0]);
      expect(initializeDebugModeSpy).not.toHaveBeenCalled();
    });

    it('initialize reCAPTCHA when a ReCaptchaV3Provider is provided', () => {
      const initReCAPTCHAStub = vi
        .spyOn(recaptcha, 'initializeV3')
        .mockResolvedValue({} as any);
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      expect(initReCAPTCHAStub).toHaveBeenCalledWith(app, FAKE_SITE_KEY);
    });

    it('initialize reCAPTCHA when a ReCaptchaEnterpriseProvider is provided', () => {
      const initReCAPTCHAStub = vi
        .spyOn(recaptcha, 'initializeEnterprise')
        .mockResolvedValue({} as any);
      initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY)
      });
      expect(initReCAPTCHAStub).toHaveBeenCalledWith(app, FAKE_SITE_KEY);
    });

    it('sets activated to true', () => {
      expect(getStateReference(app).activated).toBe(false);
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      expect(getStateReference(app).activated).toBe(true);
    });

    it('global false + local unset = false', () => {
      app.automaticDataCollectionEnabled = false;
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      expect(getStateReference(app).isTokenAutoRefreshEnabled).toBe(false);
    });

    it('global false + local true = false', () => {
      vi.spyOn(logger, 'warn').mockImplementation(() => {});
      app.automaticDataCollectionEnabled = false;
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });
      expect(getStateReference(app).isTokenAutoRefreshEnabled).toBe(false);
    });

    it('global false + local false = false', () => {
      app.automaticDataCollectionEnabled = false;
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: false
      });
      expect(getStateReference(app).isTokenAutoRefreshEnabled).toBe(false);
    });

    it('global unset + local unset = false', () => {
      // Global unset should default to true.
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      expect(getStateReference(app).isTokenAutoRefreshEnabled).toBe(false);
    });

    it('global unset + local false = false', () => {
      // Global unset should default to true.
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: false
      });
      expect(getStateReference(app).isTokenAutoRefreshEnabled).toBe(false);
    });

    it('global unset + local true = true', () => {
      // Global unset should default to true.
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });
      expect(getStateReference(app).isTokenAutoRefreshEnabled).toBe(true);
    });

    it('global true + local unset = false', () => {
      app.automaticDataCollectionEnabled = true;
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      expect(getStateReference(app).isTokenAutoRefreshEnabled).toBe(false);
    });

    it('global true + local false = false', () => {
      app.automaticDataCollectionEnabled = true;
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: false
      });
      expect(getStateReference(app).isTokenAutoRefreshEnabled).toBe(false);
    });

    it('global true + local true = true', () => {
      app.automaticDataCollectionEnabled = true;
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });
      expect(getStateReference(app).isTokenAutoRefreshEnabled).toBe(true);
    });

    it('sets isTokenAutoRefreshEnabled correctly, overriding global setting', () => {
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });
      expect(getStateReference(app).isTokenAutoRefreshEnabled).toBe(true);
    });

    it('notifies product listeners registered via onInit before initializeAppCheck()', async () => {
      _addOrOverwriteComponent(
        app,
        new Component(
          'app-check',
          container => {
            const firebaseApp = container.getProvider('app').getImmediate();
            const heartbeatServiceProvider = container.getProvider('heartbeat');
            return factory(firebaseApp, heartbeatServiceProvider);
          },
          ComponentType.PUBLIC
        )
          .setInstantiationMode(InstantiationMode.EXPLICIT)
          .setInstanceCreatedCallback(container => {
            container.getProvider('app-check-internal').initialize();
          }) as unknown as Component
      );
      _addOrOverwriteComponent(
        app,
        new Component(
          'app-check-internal',
          container => {
            const appCheck = container.getProvider('app-check').getImmediate();
            return internalFactory(appCheck);
          },
          ComponentType.PUBLIC
        ).setInstantiationMode(
          InstantiationMode.EXPLICIT
        ) as unknown as Component
      );

      const productListener = vi.fn();
      // Simulate another Firebase SDK (e.g. Firestore) instantiated before
      // initializeAppCheck() is called.
      _getProvider(app, 'app-check-internal').onInit(appCheckInternal => {
        appCheckInternal.addTokenListener(productListener);
      });

      vi.spyOn(storage, 'readTokenFromStorage').mockResolvedValue({
        token: 'cached-token',
        issuedAtTimeMillis: 0,
        expireTimeMillis: Date.now() + 60000
      });

      const appCheck = initializeAppCheck(app, {
        provider: new CustomProvider({
          getToken: () =>
            Promise.resolve({
              token: 'fresh-token',
              expireTimeMillis: Date.now() + 60000
            })
        })
      });

      expect(getStateReference(app).tokenObservers.length).toBe(1);
      await getStateReference(app).cachedTokenPromise;
      expect(productListener).toHaveBeenCalledWith({ token: 'cached-token' });

      await getToken(appCheck, true);
      expect(productListener).toHaveBeenCalledWith({ token: 'fresh-token' });
    });
  });
  describe('setTokenAutoRefreshEnabled()', () => {
    it('sets isTokenAutoRefreshEnabled correctly', () => {
      const app = getFakeApp({ automaticDataCollectionEnabled: false });
      const appCheck = getFakeAppCheck(app);
      setInitialState(app, { ...DEFAULT_STATE });
      setTokenAutoRefreshEnabled(appCheck, true);
      expect(getStateReference(app).isTokenAutoRefreshEnabled).toBe(true);
    });
  });
  describe('getToken()', () => {
    it('getToken() calls the internal getToken() function', async () => {
      const app = getFakeApp({ automaticDataCollectionEnabled: true });
      const appCheck = getFakeAppCheck(app);
      const internalGetToken = vi
        .spyOn(internalApi, 'getToken')
        .mockResolvedValue({
          token: 'a-token-string'
        });
      await getToken(appCheck, true);
      expect(internalGetToken).toHaveBeenCalledWith(appCheck, true);
    });
    it('getToken() throws errors returned with token', async () => {
      const app = getFakeApp({ automaticDataCollectionEnabled: true });
      const appCheck = getFakeAppCheck(app);
      // If getToken() errors, it returns a dummy token with an error field
      // instead of throwing.
      vi.spyOn(internalApi, 'getToken').mockResolvedValue({
        token: 'a-dummy-token',
        error: Error('there was an error')
      });
      await expect(getToken(appCheck, true)).rejects.toThrow(
        'there was an error'
      );
    });
  });
  describe('getLimitedUseToken()', () => {
    it('getLimitedUseToken() calls the internal getLimitedUseToken() function', async () => {
      const app = getFakeApp({ automaticDataCollectionEnabled: true });
      const appCheck = getFakeAppCheck(app);
      const internalgetLimitedUseToken = vi
        .spyOn(internalApi, 'getLimitedUseToken')
        .mockResolvedValue({
          token: 'a-token-string'
        });
      expect(await getLimitedUseToken(appCheck)).toEqual({
        token: 'a-token-string'
      });
      expect(internalgetLimitedUseToken).toHaveBeenCalledWith(appCheck);
    });
  });
  describe('onTokenChanged()', () => {
    it('Listeners work when using top-level parameters pattern', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });

      expect(getStateReference(app).tokenObservers.length).toBe(1);

      const fakeRecaptchaToken = 'fake-recaptcha-token';
      const fakeRecaptchaAppCheckToken = {
        token: 'fake-recaptcha-app-check-token',
        expireTimeMillis: 123,
        issuedAtTimeMillis: 0
      };
      stubGetRecaptchaToken(fakeRecaptchaToken);
      vi.spyOn(client, 'exchangeToken').mockResolvedValue(
        fakeRecaptchaAppCheckToken
      );

      const listener1 = vi.fn().mockImplementation(() => {
        throw new Error();
      });
      const listener2 = vi.fn();

      const errorFn1 = vi.fn();
      const errorFn2 = vi.fn();

      const unsubscribe1 = onTokenChanged(appCheck, listener1, errorFn1);
      const unsubscribe2 = onTokenChanged(appCheck, listener2, errorFn2);

      expect(getStateReference(app).tokenObservers.length).toBe(3);

      await internalApi.getToken(appCheck as AppCheckService);

      expect(listener1).toHaveBeenCalled();
      expect(listener2).toHaveBeenCalledWith({
        token: fakeRecaptchaAppCheckToken.token
      });
      // onError should not be called on listener errors.
      expect(errorFn1).not.toHaveBeenCalled();
      expect(errorFn2).not.toHaveBeenCalled();
      unsubscribe1();
      unsubscribe2();
      expect(getStateReference(app).tokenObservers.length).toBe(1);
    });

    it('Listeners work when using Observer pattern', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });

      expect(getStateReference(app).tokenObservers.length).toBe(1);

      const fakeRecaptchaToken = 'fake-recaptcha-token';
      const fakeRecaptchaAppCheckToken = {
        token: 'fake-recaptcha-app-check-token',
        expireTimeMillis: 123,
        issuedAtTimeMillis: 0
      };
      stubGetRecaptchaToken(fakeRecaptchaToken);
      vi.spyOn(client, 'exchangeToken').mockResolvedValue(
        fakeRecaptchaAppCheckToken
      );

      const listener1 = vi.fn().mockImplementation(() => {
        throw new Error();
      });
      const listener2 = vi.fn();

      const errorFn1 = vi.fn();
      const errorFn2 = vi.fn();

      /**
       * Reverse the order of adding the failed and successful handler, for extra
       * testing.
       */
      const unsubscribe2 = onTokenChanged(appCheck, {
        next: listener2,
        error: errorFn2
      });
      const unsubscribe1 = onTokenChanged(appCheck, {
        next: listener1,
        error: errorFn1
      });

      expect(getStateReference(app).tokenObservers.length).toBe(3);

      await internalApi.getToken(appCheck as AppCheckService);

      expect(listener1).toHaveBeenCalled();
      expect(listener2).toHaveBeenCalledWith({
        token: fakeRecaptchaAppCheckToken.token
      });
      // onError should not be called on listener errors.
      expect(errorFn1).not.toHaveBeenCalled();
      expect(errorFn2).not.toHaveBeenCalled();
      unsubscribe1();
      unsubscribe2();
      expect(getStateReference(app).tokenObservers.length).toBe(1);
    });

    it('onError() catches token errors', async () => {
      vi.spyOn(logger, 'error').mockImplementation(() => {});
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: false
      });

      expect(getStateReference(app).tokenObservers.length).toBe(0);

      const fakeRecaptchaToken = 'fake-recaptcha-token';
      stubGetRecaptchaToken(fakeRecaptchaToken);
      vi.spyOn(client, 'exchangeToken').mockRejectedValue(
        new Error('exchange error')
      );

      const listener1 = vi.fn();

      const errorFn1 = vi.fn();

      const unsubscribe1 = onTokenChanged(appCheck, listener1, errorFn1);

      await internalApi.getToken(appCheck as AppCheckService);

      expect(getStateReference(app).tokenObservers.length).toBe(1);

      expect(errorFn1).toHaveBeenCalledTimes(1);
      expect(errorFn1.mock.calls[0][0].message).toContain('exchange error');

      unsubscribe1();
      expect(getStateReference(app).tokenObservers.length).toBe(0);
    });
  });
});
