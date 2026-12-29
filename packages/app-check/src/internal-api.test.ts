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
import { deleteApp, FirebaseApp } from '@firebase/app';
import {
  FAKE_SITE_KEY,
  getFullApp,
  getFakeCustomTokenProvider,
  removegreCAPTCHAScriptsOnPage,
  getFakeGreCAPTCHA
} from '../test/util';
import {
  getToken as publicGetToken,
  initializeAppCheck,
  setTokenAutoRefreshEnabled
} from './api';
import {
  getToken,
  addTokenListener,
  removeTokenListener,
  formatDummyToken,
  defaultTokenErrorData,
  getLimitedUseToken,
  registerEventListeners,
  updateToken
} from './internal-api';
import { logger } from './logger';
import {
  getStateReference,
  clearState,
  setInitialState,
  getDebugState
} from './state';
import { AppCheckToken, AppCheckTokenListener } from './public-types';
import { Deferred, FirebaseError } from '@firebase/util';
import {
  CustomProvider,
  ReCaptchaEnterpriseProvider,
  ReCaptchaV3Provider
} from './providers';
import { AppCheckService } from './factory';
import {
  AppCheckTokenInternal,
  AppCheckTokenResult,
  ListenerType
} from './types';
import { EXCHANGE_TOKEN_TIMEOUT } from './constants';
import { AppCheckError, ERROR_FACTORY } from './errors';

import * as storage from './storage';
import * as client from './client';
import * as recaptcha from './recaptcha';
import * as util from './util';

vi.mock('./storage', { spy: true });
vi.mock('./client', { spy: true });
vi.mock('./recaptcha', { spy: true });
vi.mock('./util', { spy: true });

const fakeRecaptchaToken = 'fake-recaptcha-token';
const fakeRecaptchaAppCheckToken = {
  token: 'fake-recaptcha-app-check-token',
  expireTimeMillis: Date.now() + 60000,
  issuedAtTimeMillis: 0
};

const fakeCachedAppCheckToken = {
  token: 'fake-cached-app-check-token',
  expireTimeMillis: Date.now() + 60000,
  issuedAtTimeMillis: 0
};

describe('internal api', () => {
  let app: FirebaseApp;
  let storageReadStub: MockInstance;
  let storageWriteStub: MockInstance;

  function stubGetRecaptchaToken(
    token: string = fakeRecaptchaToken,
    isSuccess: boolean = true
  ): MockInstance {
    if (!isSuccess) {
      return vi
        .spyOn(recaptcha, 'getToken')
        .mockRejectedValue(ERROR_FACTORY.create(AppCheckError.RECAPTCHA_ERROR));
    }
    return vi.spyOn(recaptcha, 'getToken').mockResolvedValue(token);
  }

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    app = getFullApp();
    storageReadStub = vi
      .spyOn(storage, 'readTokenFromStorage')
      .mockResolvedValue(undefined);
    storageWriteStub = vi
      .spyOn(storage, 'writeTokenToStorage')
      .mockResolvedValue(undefined);
    vi.spyOn(storage, 'readOrCreateDebugTokenFromStorage').mockResolvedValue(
      'my-debug-token'
    );
    vi.spyOn(util, 'getRecaptcha').mockReturnValue(getFakeGreCAPTCHA());
  });

  afterEach(() => {
    clearState();
    removegreCAPTCHAScriptsOnPage();
    return deleteApp(app);
  });
  // TODO: test error conditions
  describe('getToken()', () => {
    it('uses customTokenProvider to get an AppCheck token', async () => {
      const customTokenProvider = getFakeCustomTokenProvider();
      const customProviderSpy = vi.spyOn(customTokenProvider, 'getToken');

      const appCheck = initializeAppCheck(app, {
        provider: customTokenProvider
      });
      const token = await getToken(appCheck as AppCheckService);

      expect(customProviderSpy).toHaveBeenCalled();
      expect(token).toEqual({
        token: 'fake-custom-app-check-token'
      });
    });

    it('uses reCAPTCHA (V3) token to exchange for AppCheck token', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });

      const reCAPTCHASpy = stubGetRecaptchaToken();
      const exchangeTokenStub = vi
        .spyOn(client, 'exchangeToken')
        .mockResolvedValue(fakeRecaptchaAppCheckToken);

      const token = await getToken(appCheck as AppCheckService);

      expect(reCAPTCHASpy).toHaveBeenCalled();

      expect(
        exchangeTokenStub.mock.calls[0][0].body['recaptcha_v3_token']
      ).toBe(fakeRecaptchaToken);
      expect(token).toEqual({ token: fakeRecaptchaAppCheckToken.token });
    });

    it('uses reCAPTCHA (Enterprise) token to exchange for AppCheck token', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY)
      });

      const reCAPTCHASpy = stubGetRecaptchaToken();

      const exchangeTokenStub = vi
        .spyOn(client, 'exchangeToken')
        .mockResolvedValue(fakeRecaptchaAppCheckToken);

      const token = await getToken(appCheck as AppCheckService);

      expect(reCAPTCHASpy).toHaveBeenCalled();

      expect(
        exchangeTokenStub.mock.calls[0][0].body['recaptcha_enterprise_token']
      ).toBe(fakeRecaptchaToken);
      expect(token).toEqual({ token: fakeRecaptchaAppCheckToken.token });
    });

    it('resolves with a dummy token and an error if failed to get a token', async () => {
      const errorStub = vi.spyOn(console, 'error').mockImplementation(() => {});
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });

      const reCAPTCHASpy = stubGetRecaptchaToken();

      const error = new Error('oops, something went wrong');
      vi.spyOn(client, 'exchangeToken').mockRejectedValue(error);

      const token = await getToken(appCheck as AppCheckService, false, true);

      expect(reCAPTCHASpy).toHaveBeenCalled();
      expect(token).toEqual({
        token: formatDummyToken(defaultTokenErrorData),
        error
      });
      expect(errorStub.mock.calls[0][1].message).toContain(
        'oops, something went wrong'
      );
    });

    it('resolves with a dummy token and an error if failed to get a token in debug mode', async () => {
      const errorStub = vi.spyOn(console, 'error').mockImplementation(() => {});
      window.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });

      const error = new Error('oops, something went wrong');
      vi.spyOn(client, 'exchangeToken').mockRejectedValue(error);

      const token = await getToken(appCheck as AppCheckService, false, true);

      expect(token).toEqual({
        token: formatDummyToken(defaultTokenErrorData),
        error
      });
      expect(errorStub.mock.calls[0][1].message).toContain(
        'oops, something went wrong'
      );
      delete window.FIREBASE_APPCHECK_DEBUG_TOKEN;
    });

    it('resolves with a dummy token and an error if recaptcha failed', async () => {
      const errorStub = vi.spyOn(console, 'error').mockImplementation(() => {});
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });

      const reCAPTCHASpy = stubGetRecaptchaToken('', false);
      const exchangeTokenStub = vi
        .spyOn(client, 'exchangeToken')
        .mockImplementation(vi.fn());

      const token = await getToken(appCheck as AppCheckService, false, true);

      expect(reCAPTCHASpy).toHaveBeenCalled();
      expect(exchangeTokenStub).not.toHaveBeenCalled();
      expect(token.token).toBe(formatDummyToken(defaultTokenErrorData));
      expect(errorStub.mock.calls[0][1].message).toContain(
        AppCheckError.RECAPTCHA_ERROR
      );
    });

    it('notifies listeners using cached token', async () => {
      storageReadStub.mockResolvedValue(fakeCachedAppCheckToken);
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: false
      });

      vi.useFakeTimers({ now: 0 });

      const listener1 = vi.fn();
      const listener2 = vi.fn();
      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.INTERNAL,
        listener1
      );
      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.INTERNAL,
        listener2
      );

      await getToken(appCheck as AppCheckService);

      await vi.advanceTimersByTimeAsync(1);

      expect(listener1).toHaveBeenCalledWith({
        token: fakeCachedAppCheckToken.token
      });
      expect(listener2).toHaveBeenCalledWith({
        token: fakeCachedAppCheckToken.token
      });
    });

    it('notifies listeners using new token', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });

      stubGetRecaptchaToken();
      vi.spyOn(client, 'exchangeToken').mockResolvedValue(
        fakeRecaptchaAppCheckToken
      );

      const listener1 = vi.fn();
      const listener2 = vi.fn();
      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.INTERNAL,
        listener1
      );
      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.INTERNAL,
        listener2
      );

      await getToken(appCheck as AppCheckService);

      expect(listener1).toHaveBeenCalledWith({
        token: fakeRecaptchaAppCheckToken.token
      });
      expect(listener2).toHaveBeenCalledWith({
        token: fakeRecaptchaAppCheckToken.token
      });
    });

    it('calls 3P error handler if there is an error getting a token', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });
      stubGetRecaptchaToken();
      vi.spyOn(client, 'exchangeToken').mockRejectedValue(
        new Error('exchange error')
      );
      const listener1 = vi.fn();
      const errorFn1 = vi.fn();

      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.EXTERNAL,
        listener1,
        errorFn1
      );

      await getToken(appCheck as AppCheckService);

      expect(errorFn1).toHaveBeenCalledTimes(1);
      expect(errorFn1.mock.calls[0][0].message).toContain('exchange error');
    });

    it('does not notify INTERNAL listeners on error results, only on real tokens', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: false
      });
      stubGetRecaptchaToken();
      const exchangeStub = vi
        .spyOn(client, 'exchangeToken')
        .mockRejectedValueOnce(new Error('exchange error'))
        .mockResolvedValueOnce(fakeRecaptchaAppCheckToken);
      const internalListener = vi.fn();
      const externalListener = vi.fn();
      const externalErrorFn = vi.fn();

      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.INTERNAL,
        internalListener
      );
      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.EXTERNAL,
        externalListener,
        externalErrorFn
      );

      const errorResult = await getToken(appCheck as AppCheckService);
      expect(errorResult.error?.message).toContain('exchange error');
      expect(internalListener).not.toHaveBeenCalled();
      expect(externalListener).not.toHaveBeenCalled();
      expect(externalErrorFn).toHaveBeenCalledTimes(1);

      const validResult = await getToken(appCheck as AppCheckService);
      expect(validResult).toEqual({ token: fakeRecaptchaAppCheckToken.token });
      expect(internalListener).toHaveBeenCalledTimes(1);
      expect(internalListener).toHaveBeenCalledWith({
        token: fakeRecaptchaAppCheckToken.token
      });
      expect(externalListener).toHaveBeenCalledTimes(1);
      expect(externalListener).toHaveBeenCalledWith({
        token: fakeRecaptchaAppCheckToken.token
      });
      expect(exchangeStub).toHaveBeenCalledTimes(2);
    });

    it('does not notify INTERNAL listeners on internalError results while EXTERNAL listeners still receive the valid token', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: false
      });
      setInitialState(app, {
        ...getStateReference(app),
        token: fakeCachedAppCheckToken
      });
      stubGetRecaptchaToken();
      const refreshError = new Error('refresh failed');
      vi.spyOn(client, 'exchangeToken').mockRejectedValue(refreshError);

      const internalListener = vi.fn();
      const externalListener = vi.fn();
      const externalErrorFn = vi.fn();
      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.INTERNAL,
        internalListener
      );
      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.EXTERNAL,
        externalListener,
        externalErrorFn
      );
      // Flush initial valid-token notification from addTokenListener().
      await Promise.resolve();
      internalListener.mockClear();
      externalListener.mockClear();

      const result = await getToken(appCheck as AppCheckService, true);
      expect(result).toEqual({
        token: fakeCachedAppCheckToken.token,
        internalError: refreshError
      });
      expect(internalListener).not.toHaveBeenCalled();
      expect(externalErrorFn).not.toHaveBeenCalled();
      expect(externalListener).toHaveBeenCalledTimes(1);
      expect(externalListener).toHaveBeenCalledWith({
        token: fakeCachedAppCheckToken.token,
        internalError: refreshError
      });
    });

    it('notifies listeners when a new token is exchanged in debug mode and skips INTERNAL listeners on debug errors', async () => {
      const debugState = getDebugState();
      debugState.enabled = true;
      debugState.token = new Deferred();
      debugState.token.resolve('my-debug-token');

      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: false
      });
      const exchangeStub = vi
        .spyOn(client, 'exchangeToken')
        .mockRejectedValueOnce(new Error('debug exchange failed'))
        .mockResolvedValueOnce(fakeRecaptchaAppCheckToken);

      const internalListener = vi.fn();
      const externalListener = vi.fn();
      const externalErrorFn = vi.fn();
      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.INTERNAL,
        internalListener
      );
      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.EXTERNAL,
        externalListener,
        externalErrorFn
      );

      const failedResult = await getToken(appCheck as AppCheckService);
      expect(failedResult.error?.message).toContain('debug exchange failed');
      expect(internalListener).not.toHaveBeenCalled();
      expect(externalListener).not.toHaveBeenCalled();
      expect(externalErrorFn).toHaveBeenCalledTimes(1);

      const appCheckService = appCheck as AppCheckService;
      const [token1, token2] = await Promise.all([
        getToken(appCheckService),
        getToken(appCheckService)
      ]);
      expect(token1).toEqual({ token: fakeRecaptchaAppCheckToken.token });
      expect(token2).toEqual({ token: fakeRecaptchaAppCheckToken.token });
      expect(internalListener).toHaveBeenCalledTimes(1);
      expect(internalListener).toHaveBeenCalledWith({
        token: fakeRecaptchaAppCheckToken.token
      });
      expect(externalListener).toHaveBeenCalledTimes(1);
      expect(externalListener).toHaveBeenCalledWith({
        token: fakeRecaptchaAppCheckToken.token
      });
      expect(exchangeStub).toHaveBeenCalledTimes(2);
    });

    it('ignores listeners that throw', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });
      stubGetRecaptchaToken();
      vi.spyOn(client, 'exchangeToken').mockResolvedValue(
        fakeRecaptchaAppCheckToken
      );
      const listener1 = vi.fn().mockImplementation(() => {
        throw new Error();
      });
      const listener2 = vi.fn();

      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.INTERNAL,
        listener1
      );
      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.INTERNAL,
        listener2
      );

      await getToken(appCheck as AppCheckService);

      expect(listener1).toHaveBeenCalledWith({
        token: fakeRecaptchaAppCheckToken.token
      });
      expect(listener2).toHaveBeenCalledWith({
        token: fakeRecaptchaAppCheckToken.token
      });
    });

    it('loads persisted token to memory and returns it', async () => {
      vi.useFakeTimers({ now: 0 });

      storageReadStub.mockResolvedValue(fakeCachedAppCheckToken);
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });

      const clientStub = vi
        .spyOn(client, 'exchangeToken')
        .mockImplementation(vi.fn());

      expect(getStateReference(app).token).toBe(undefined);
      expect(await getToken(appCheck as AppCheckService)).toEqual({
        token: fakeCachedAppCheckToken.token
      });
      expect(getStateReference(app).token).toBe(fakeCachedAppCheckToken);
      expect(clientStub).not.toHaveBeenCalled();
    });

    it('persists token to storage', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });

      stubGetRecaptchaToken();
      vi.spyOn(client, 'exchangeToken').mockResolvedValue(
        fakeRecaptchaAppCheckToken
      );
      storageWriteStub.mockClear();
      const result = await getToken(appCheck as AppCheckService);
      expect(result).toEqual({ token: fakeRecaptchaAppCheckToken.token });
      expect(storageWriteStub).toHaveBeenCalledWith(
        app,
        fakeRecaptchaAppCheckToken
      );
    });

    it('returns the valid token in memory without making network request', async () => {
      vi.useFakeTimers({ now: 0 });
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      setInitialState(app, {
        ...getStateReference(app),
        token: fakeRecaptchaAppCheckToken
      });

      const clientStub = vi
        .spyOn(client, 'exchangeToken')
        .mockImplementation(vi.fn());
      expect(await getToken(appCheck as AppCheckService)).toEqual({
        token: fakeRecaptchaAppCheckToken.token
      });
      expect(clientStub).not.toHaveBeenCalled();
    });

    it('force to get new token when forceRefresh is true', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      setInitialState(app, {
        ...getStateReference(app),
        token: fakeRecaptchaAppCheckToken
      });

      stubGetRecaptchaToken();
      vi.spyOn(client, 'exchangeToken').mockResolvedValue({
        token: 'new-recaptcha-app-check-token',
        expireTimeMillis: Date.now() + 60000,
        issuedAtTimeMillis: 0
      });

      expect(await getToken(appCheck as AppCheckService, true)).toEqual({
        token: 'new-recaptcha-app-check-token'
      });
    });

    it('no dangling exchangeToken promise internal', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });

      setInitialState(app, {
        ...getStateReference(app),
        token: fakeRecaptchaAppCheckToken,
        cachedTokenPromise: undefined
      });

      stubGetRecaptchaToken();
      vi.spyOn(client, 'exchangeToken').mockResolvedValue({
        token: 'new-recaptcha-app-check-token',
        expireTimeMillis: Date.now() + 60000,
        issuedAtTimeMillis: 0
      });

      const getTokenPromise = getToken(appCheck as AppCheckService, true);

      expect(getStateReference(app).inFlightExchange?.promise).toBeInstanceOf(
        Promise
      );

      await getTokenPromise;

      expect(getStateReference(app).inFlightExchange?.promise).toBe(undefined);
    });

    it('no dangling exchangeToken promise', async () => {
      vi.useFakeTimers({ now: 0 });

      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });

      const soonExpiredToken = {
        token: `recaptcha-app-check-token-old`,
        expireTimeMillis: Date.now() + 1000,
        issuedAtTimeMillis: 0
      };

      setInitialState(app, {
        ...getStateReference(app),
        token: soonExpiredToken,
        cachedTokenPromise: undefined
      });

      stubGetRecaptchaToken();
      let count = 0;
      vi.spyOn(client, 'exchangeToken').mockImplementation(
        () =>
          new Promise(res =>
            setTimeout(
              () =>
                res({
                  token: `recaptcha-app-check-token-new-${count++}`,
                  expireTimeMillis: Date.now() + 60000,
                  issuedAtTimeMillis: 0
                }),
              3000
            )
          )
      );

      // start fetch token
      void getToken(appCheck as AppCheckService, true);

      await vi.advanceTimersByTimeAsync(2000);

      // save expired `token-old` with copied state and wait fetch token
      void getToken(appCheck as AppCheckService);

      // wait fetch token with copied state
      void getToken(appCheck as AppCheckService);

      // stored copied state with `token-new-0`
      await vi.advanceTimersByTimeAsync(1500);

      // fetch token with copied state
      const newToken = getToken(appCheck as AppCheckService, true);

      await vi.advanceTimersByTimeAsync(3500);

      expect(await newToken).toEqual({
        token: 'recaptcha-app-check-token-new-1'
      });
    });

    describe('an exchange that never settles', () => {
      // Longer than any deadline the exchange could reasonably use.
      const LONG_WAIT = 5 * 60 * 1000;

      // Replaces the reCAPTCHA call with one that never returns. The returned
      // Deferred resolves once the call has started.
      function stubLostRecaptchaToken(): {
        spy: MockInstance;
        started: Deferred<void>;
      } {
        const started = new Deferred<void>();
        const spy = vi.spyOn(recaptcha, 'getToken').mockImplementation(() => {
          started.resolve();
          return new Promise(() => {});
        });
        return { spy, started };
      }

      function trackSettled(promise: Promise<unknown>): () => boolean {
        let settled = false;
        void promise.then(() => {
          settled = true;
        });
        return () => settled;
      }

      it('releases the caller with a timeout error', async () => {
        vi.useFakeTimers({ now: 0 });
        vi.spyOn(logger, 'error').mockImplementation(() => {});
        const appCheck = initializeAppCheck(app, {
          provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
        });
        const { spy, started } = stubLostRecaptchaToken();
        const exchangeSpy = vi.spyOn(client, 'exchangeToken');

        const resultPromise = getToken(appCheck as AppCheckService);
        await started.promise;

        expect(spy).toHaveBeenCalledTimes(1);
        expect(getStateReference(app).inFlightExchange?.promise).toBeInstanceOf(
          Promise
        );

        const isSettled = trackSettled(resultPromise);
        await vi.advanceTimersByTimeAsync(LONG_WAIT);
        expect(isSettled()).toBe(true);

        const result = await resultPromise;
        expect(result.token).toBe(formatDummyToken(defaultTokenErrorData));
        expect((result.error as FirebaseError).code).toBe(
          'appCheck/exchange-timeout'
        );
        expect(
          getStateReference(app).inFlightExchange?.promise
        ).toBeUndefined();
        expect(exchangeSpy).not.toHaveBeenCalled();
      });

      it('lets the next call start a new exchange', async () => {
        vi.useFakeTimers({ now: 0 });
        vi.spyOn(logger, 'error').mockImplementation(() => {});
        const appCheck = initializeAppCheck(app, {
          provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
        });
        const { started } = stubLostRecaptchaToken();

        const firstPromise = getToken(appCheck as AppCheckService);
        await started.promise;

        const isSettled = trackSettled(firstPromise);
        await vi.advanceTimersByTimeAsync(LONG_WAIT);
        expect(isSettled()).toBe(true);
        await firstPromise;

        // The stuck step now answers.
        const reCAPTCHASpy = stubGetRecaptchaToken();
        vi.spyOn(client, 'exchangeToken').mockResolvedValue({
          token: 'new-recaptcha-app-check-token',
          expireTimeMillis: Date.now() + 60000,
          issuedAtTimeMillis: 0
        });

        expect(await getToken(appCheck as AppCheckService)).toEqual({
          token: 'new-recaptcha-app-check-token'
        });
        expect(reCAPTCHASpy).toHaveBeenCalledTimes(2);
      });

      it('releases every caller waiting on the same exchange', async () => {
        vi.useFakeTimers({ now: 0 });
        vi.spyOn(logger, 'error').mockImplementation(() => {});
        const appCheck = initializeAppCheck(app, {
          provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
        });
        const { spy, started } = stubLostRecaptchaToken();

        const firstPromise = getToken(appCheck as AppCheckService);
        await started.promise;
        // Joins the exchange already in flight.
        const secondPromise = getToken(appCheck as AppCheckService);
        await vi.advanceTimersByTimeAsync(0);

        expect(spy).toHaveBeenCalledTimes(1);
        expect(getStateReference(app).inFlightExchange?.promise).toBeInstanceOf(
          Promise
        );

        const isFirstSettled = trackSettled(firstPromise);
        const isSecondSettled = trackSettled(secondPromise);
        await vi.advanceTimersByTimeAsync(LONG_WAIT);
        expect(isFirstSettled()).toBe(true);
        expect(isSecondSettled()).toBe(true);

        const [first, second] = await Promise.all([
          firstPromise,
          secondPromise
        ]);
        expect((first.error as FirebaseError).code).toBe(
          'appCheck/exchange-timeout'
        );
        expect((second.error as FirebaseError).code).toBe(
          'appCheck/exchange-timeout'
        );
      });

      it('releases the caller in debug mode', async () => {
        vi.useFakeTimers({ now: 0 });
        vi.spyOn(logger, 'error').mockImplementation(() => {});
        const debugState = getDebugState();
        debugState.enabled = true;
        debugState.token = new Deferred();
        debugState.token.resolve('my-debug-token');
        const appCheck = initializeAppCheck(app, {
          provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
        });

        const started = new Deferred<void>();
        const exchangeSpy = vi
          .spyOn(client, 'exchangeToken')
          .mockImplementation(() => {
            started.resolve();
            return new Promise(() => {});
          });

        const resultPromise = getToken(appCheck as AppCheckService);
        await started.promise;

        expect(exchangeSpy).toHaveBeenCalledTimes(1);
        expect(getStateReference(app).inFlightExchange?.promise).toBeInstanceOf(
          Promise
        );

        const isSettled = trackSettled(resultPromise);
        await vi.advanceTimersByTimeAsync(LONG_WAIT);
        expect(isSettled()).toBe(true);

        const result = await resultPromise;
        expect(result.token).toBe(formatDummyToken(defaultTokenErrorData));
        expect((result.error as FirebaseError).code).toBe(
          'appCheck/exchange-timeout'
        );
      });

      it('returns the still valid token with an internalError', async () => {
        vi.useFakeTimers({ now: 0 });
        vi.spyOn(logger, 'error').mockImplementation(() => {});
        const appCheck = initializeAppCheck(app, {
          provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
        });
        setInitialState(app, {
          ...getStateReference(app),
          token: {
            token: 'still-valid-app-check-token',
            expireTimeMillis: Date.now() + 2 * LONG_WAIT,
            issuedAtTimeMillis: 0
          }
        });
        const { spy, started } = stubLostRecaptchaToken();

        const resultPromise = getToken(appCheck as AppCheckService, true);
        await started.promise;

        expect(spy).toHaveBeenCalledTimes(1);
        expect(getStateReference(app).inFlightExchange?.promise).toBeInstanceOf(
          Promise
        );

        const isSettled = trackSettled(resultPromise);
        await vi.advanceTimersByTimeAsync(LONG_WAIT);
        expect(isSettled()).toBe(true);

        const result = await resultPromise;
        expect(result.token).toBe('still-valid-app-check-token');
        expect((result.internalError as FirebaseError).code).toBe(
          'appCheck/exchange-timeout'
        );
      });

      // Waits, with the fake clock frozen, until `condition` holds.
      async function until(condition: () => boolean): Promise<void> {
        for (let i = 0; i < 100 && !condition(); i++) {
          await vi.advanceTimersByTimeAsync(0);
        }
        expect(condition()).toBe(true);
      }

      function makeAppToken(token: string): AppCheckToken {
        return { token, expireTimeMillis: Date.now() + 10 * 60 * 1000 };
      }

      // A provider whose attempts are settled by the test. It gets no signal,
      // so it keeps running after App Check has given up on an attempt.
      function getControlledProvider(): {
        provider: CustomProvider;
        calls: Array<Deferred<AppCheckToken>>;
      } {
        const calls: Array<Deferred<AppCheckToken>> = [];
        const provider = new CustomProvider({
          getToken: () => {
            const call = new Deferred<AppCheckToken>();
            calls.push(call);
            return call.promise;
          }
        });
        return { provider, calls };
      }

      function okResponse(token: string): Response {
        return new Response(JSON.stringify({ token, ttl: '3600s' }), {
          status: 200
        });
      }

      // Replaces fetch with one that answers when the test says so, and that
      // ignores abort signals.
      function stubDeferredFetch(): {
        fetchSpy: MockInstance;
        responses: Array<Deferred<Response>>;
      } {
        const responses: Array<Deferred<Response>> = [];
        const fetchSpy = vi.spyOn(window, 'fetch').mockImplementation(() => {
          const response = new Deferred<Response>();
          responses.push(response);
          return response.promise;
        });
        return { fetchSpy, responses };
      }

      // Resolves when `promise` has settled, whichever way.
      function settledOf(promise: Promise<unknown>): Promise<unknown> {
        return promise.catch(() => {});
      }

      it('is still waiting just before the deadline and gives up at it', async () => {
        vi.useFakeTimers({ now: 0 });
        vi.spyOn(logger, 'error').mockImplementation(() => {});
        const appCheck = initializeAppCheck(app, {
          provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
        });
        const { spy, started } = stubLostRecaptchaToken();

        const resultPromise = getToken(appCheck as AppCheckService);
        await started.promise;
        const signal = spy.mock.calls[0][1] as AbortSignal;
        const isSettled = trackSettled(resultPromise);

        await vi.advanceTimersByTimeAsync(EXCHANGE_TOKEN_TIMEOUT - 1);
        expect(isSettled()).toBe(false);
        expect(signal.aborted).toBe(false);

        await vi.advanceTimersByTimeAsync(1);
        expect(isSettled()).toBe(true);
        expect(signal.aborted).toBe(true);
      });

      it('gives the client a signal that is aborted at the deadline in debug mode', async () => {
        vi.useFakeTimers({ now: 0 });
        vi.spyOn(logger, 'error').mockImplementation(() => {});
        const debugState = getDebugState();
        debugState.enabled = true;
        debugState.token = new Deferred();
        debugState.token.resolve('my-debug-token');
        const appCheck = initializeAppCheck(app, {
          provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
        });
        const started = new Deferred<void>();
        const exchangeSpy = vi
          .spyOn(client, 'exchangeToken')
          .mockImplementation(() => {
            started.resolve();
            return new Promise(() => {});
          });

        const resultPromise = getToken(appCheck as AppCheckService);
        await started.promise;
        const signal = exchangeSpy.mock.calls[0][2] as AbortSignal;
        expect(signal.aborted).toBe(false);

        await vi.advanceTimersByTimeAsync(EXCHANGE_TOKEN_TIMEOUT);
        expect(signal.aborted).toBe(true);
        expect(((await resultPromise).error as FirebaseError).code).toBe(
          'appCheck/exchange-timeout'
        );
      });

      it('keeps the exchange in flight when an exchange it gave up on settles', async () => {
        vi.useFakeTimers({ now: 0 });
        vi.spyOn(logger, 'error').mockImplementation(() => {});
        const { provider, calls } = getControlledProvider();
        const appCheck = initializeAppCheck(app, {
          provider,
          isTokenAutoRefreshEnabled: false
        });

        const first = getToken(appCheck as AppCheckService);
        await until(() => calls.length === 1);
        await vi.advanceTimersByTimeAsync(EXCHANGE_TOKEN_TIMEOUT);
        expect(((await first).error as FirebaseError).code).toBe(
          'appCheck/exchange-timeout'
        );

        const second = getToken(appCheck as AppCheckService);
        await until(() => calls.length === 2);
        const slot = getStateReference(app).inFlightExchange?.promise;
        expect(slot).toBeInstanceOf(Promise);
        const joiner = getToken(appCheck as AppCheckService);
        await vi.advanceTimersByTimeAsync(0);

        calls[0].resolve(makeAppToken('token-a'));
        await vi.advanceTimersByTimeAsync(0);
        expect(getStateReference(app).inFlightExchange?.promise).toBe(slot);

        calls[1].resolve(makeAppToken('token-b'));
        expect(await second).toEqual({ token: 'token-b' });
        expect(await joiner).toEqual({ token: 'token-b' });
        expect(calls.length).toBe(2);
        expect(
          getStateReference(app).inFlightExchange?.promise
        ).toBeUndefined();
      });

      it('does not notify listeners or write a token for an exchange it gave up on', async () => {
        vi.useFakeTimers({ now: 0 });
        vi.spyOn(logger, 'error').mockImplementation(() => {});
        const { provider, calls } = getControlledProvider();
        const appCheck = initializeAppCheck(app, {
          provider,
          isTokenAutoRefreshEnabled: false
        });
        const internalListener = vi.fn();
        const externalListener = vi.fn();
        const externalErrorFn = vi.fn();
        addTokenListener(
          appCheck as AppCheckService,
          ListenerType.INTERNAL,
          internalListener
        );
        addTokenListener(
          appCheck as AppCheckService,
          ListenerType.EXTERNAL,
          externalListener,
          externalErrorFn
        );

        const first = getToken(appCheck as AppCheckService);
        await until(() => calls.length === 1);
        await vi.advanceTimersByTimeAsync(EXCHANGE_TOKEN_TIMEOUT);
        await first;
        const second = getToken(appCheck as AppCheckService);
        await until(() => calls.length === 2);
        calls[1].resolve(makeAppToken('token-b'));
        expect(await second).toEqual({ token: 'token-b' });

        expect(internalListener).toHaveBeenCalledTimes(1);
        expect(internalListener.mock.calls[0][0]).toEqual({ token: 'token-b' });
        expect(externalErrorFn).toHaveBeenCalledTimes(1);
        expect((externalErrorFn.mock.calls[0][0] as FirebaseError).code).toBe(
          'appCheck/exchange-timeout'
        );
        expect(externalListener).toHaveBeenCalledTimes(1);
        expect(externalListener.mock.calls[0][0]).toEqual({ token: 'token-b' });
        const writesBefore = storageWriteStub.mock.calls.length;

        calls[0].resolve(makeAppToken('token-a'));
        await vi.advanceTimersByTimeAsync(0);

        expect(internalListener).toHaveBeenCalledTimes(1);
        expect(externalListener).toHaveBeenCalledTimes(1);
        expect(storageWriteStub.mock.calls.length).toBe(writesBefore);
        expect(getStateReference(app).token?.token).toBe('token-b');
      });

      it('ignores the late failure of an exchange it gave up on', async () => {
        vi.useFakeTimers({ now: 0 });
        vi.spyOn(logger, 'error').mockImplementation(() => {});
        const { provider, calls } = getControlledProvider();
        const appCheck = initializeAppCheck(app, {
          provider,
          isTokenAutoRefreshEnabled: false
        });
        const internalListener = vi.fn();
        const externalListener = vi.fn();
        const externalErrorFn = vi.fn();
        addTokenListener(
          appCheck as AppCheckService,
          ListenerType.INTERNAL,
          internalListener
        );
        addTokenListener(
          appCheck as AppCheckService,
          ListenerType.EXTERNAL,
          externalListener,
          externalErrorFn
        );

        const first = getToken(appCheck as AppCheckService);
        await until(() => calls.length === 1);
        await vi.advanceTimersByTimeAsync(EXCHANGE_TOKEN_TIMEOUT);
        await first;
        expect(internalListener).not.toHaveBeenCalled();
        expect(externalErrorFn).toHaveBeenCalledTimes(1);
        const writesBefore = storageWriteStub.mock.calls.length;

        calls[0].reject(new Error('late failure'));
        await vi.advanceTimersByTimeAsync(0);

        expect(internalListener).not.toHaveBeenCalled();
        expect(externalErrorFn).toHaveBeenCalledTimes(1);
        expect(storageWriteStub.mock.calls.length).toBe(writesBefore);
        expect(getStateReference(app).token).toBeUndefined();
        expect(
          getStateReference(app).inFlightExchange?.promise
        ).toBeUndefined();
      });

      it('does not throttle the provider when a late 403 arrives for an exchange it gave up on', async () => {
        vi.useFakeTimers({ now: 0 });
        vi.spyOn(logger, 'error').mockImplementation(() => {});
        vi.spyOn(logger, 'warn').mockImplementation(() => {});
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const providerSpy = vi.spyOn(provider, 'getToken');
        const appCheck = initializeAppCheck(app, { provider });
        stubGetRecaptchaToken();
        const { fetchSpy, responses } = stubDeferredFetch();

        const first = getToken(appCheck as AppCheckService);
        await until(() => responses.length === 1);
        const firstProviderPromise = providerSpy.mock.results[0]
          .value as Promise<unknown>;
        const firstProviderCall = settledOf(firstProviderPromise);
        await vi.advanceTimersByTimeAsync(EXCHANGE_TOKEN_TIMEOUT);
        expect(((await first).error as FirebaseError).code).toBe(
          'appCheck/exchange-timeout'
        );

        const second = getToken(appCheck as AppCheckService);
        await until(() => responses.length === 2);
        responses[1].resolve(okResponse('token-b'));
        expect(await second).toEqual({ token: 'token-b' });

        // The exchange that was given up on is answered with a 403.
        responses[0].resolve(new Response('', { status: 403 }));
        await firstProviderCall;
        const firstError = (await firstProviderPromise.catch(
          e => e
        )) as FirebaseError;
        expect(firstError).toBeInstanceOf(FirebaseError);
        expect(firstError.code).toBe('appCheck/fetch-status-error');
        expect(firstError.customData?.httpStatus).toBe(403);

        const third = getToken(appCheck as AppCheckService, true);
        await until(() => responses.length === 3);
        responses[2].resolve(okResponse('token-c'));
        expect(await third).toEqual({ token: 'token-c' });

        const limitedUse = getLimitedUseToken(appCheck as AppCheckService);
        await until(() => responses.length === 4);
        responses[3].resolve(okResponse('token-limited'));
        expect(await limitedUse).toEqual({ token: 'token-limited' });
        expect(
          JSON.parse(fetchSpy.mock.calls[3][1].body as string)['limited_use']
        ).toBe(true);
      });

      it('keeps the throttle of the provider when an exchange it gave up on succeeds late', async () => {
        vi.useFakeTimers({ now: 0 });
        vi.spyOn(logger, 'error').mockImplementation(() => {});
        vi.spyOn(logger, 'warn').mockImplementation(() => {});
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const providerSpy = vi.spyOn(provider, 'getToken');
        const appCheck = initializeAppCheck(app, { provider });
        stubGetRecaptchaToken();
        const { responses } = stubDeferredFetch();

        const first = getToken(appCheck as AppCheckService);
        await until(() => responses.length === 1);
        const firstProviderPromise = providerSpy.mock.results[0]
          .value as Promise<AppCheckTokenInternal>;
        const firstProviderCall = settledOf(firstProviderPromise);
        await vi.advanceTimersByTimeAsync(EXCHANGE_TOKEN_TIMEOUT);
        await first;

        const second = getToken(appCheck as AppCheckService);
        await until(() => responses.length === 2);
        responses[1].resolve(new Response('', { status: 403 }));
        expect(((await second).error as FirebaseError).code).toBe(
          'appCheck/initial-throttle'
        );

        // The exchange that was given up on succeeds late.
        responses[0].resolve(okResponse('token-a'));
        await firstProviderCall;
        expect((await firstProviderPromise).token).toBe('token-a');

        const third = await getToken(appCheck as AppCheckService, true);
        expect((third.error as FirebaseError).code).toBe('appCheck/throttled');
        expect(responses.length).toBe(2);
        expect(getStateReference(app).token).toBeUndefined();
      });

      it('leaves no timer behind once an exchange settles in time', async () => {
        vi.useFakeTimers({ now: 0 });
        const { provider, calls } = getControlledProvider();
        const appCheck = initializeAppCheck(app, {
          provider,
          isTokenAutoRefreshEnabled: false
        });
        const timersBefore = vi.getTimerCount();

        const resultPromise = getToken(appCheck as AppCheckService);
        await until(() => calls.length === 1);
        expect(vi.getTimerCount()).toBe(timersBefore + 1);

        calls[0].resolve(makeAppToken('token-a'));
        expect(await resultPromise).toEqual({ token: 'token-a' });
        expect(vi.getTimerCount()).toBe(timersBefore);
      });

      it('does not affect a limited use token', async () => {
        vi.useFakeTimers({ now: 0 });
        vi.spyOn(logger, 'error').mockImplementation(() => {});
        const appCheck = initializeAppCheck(app, {
          provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
        });
        // Only the first call, the ordinary exchange, never returns.
        const started = new Deferred<void>();
        let recaptchaCalls = 0;
        vi.spyOn(recaptcha, 'getToken').mockImplementation(() => {
          recaptchaCalls++;
          if (recaptchaCalls === 1) {
            started.resolve();
            return new Promise(() => {});
          }
          return Promise.resolve(fakeRecaptchaToken);
        });
        const exchangeSpy = vi
          .spyOn(client, 'exchangeToken')
          .mockResolvedValue(fakeRecaptchaAppCheckToken);

        const ordinary = getToken(appCheck as AppCheckService);
        await started.promise;

        // Not blocked by the ordinary exchange that is in flight.
        expect(await getLimitedUseToken(appCheck as AppCheckService)).toEqual({
          token: fakeRecaptchaAppCheckToken.token
        });
        expect(exchangeSpy).toHaveBeenCalledTimes(1);
        expect(exchangeSpy.mock.calls[0][0].body['limited_use']).toBe(true);
        expect(exchangeSpy.mock.calls[0][2]).toBeUndefined();

        // And the ordinary exchange timing out does not change that.
        await vi.advanceTimersByTimeAsync(EXCHANGE_TOKEN_TIMEOUT);
        expect(((await ordinary).error as FirebaseError).code).toBe(
          'appCheck/exchange-timeout'
        );
        expect(await getLimitedUseToken(appCheck as AppCheckService)).toEqual({
          token: fakeRecaptchaAppCheckToken.token
        });
      });

      it('joins the exchange in flight when the provider calls getToken() synchronously', async () => {
        vi.useFakeTimers({ now: 0 });
        let providerCalls = 0;
        let reentrant: Promise<AppCheckTokenResult> | undefined;
        const appCheck: AppCheckService = initializeAppCheck(app, {
          provider: new CustomProvider({
            getToken: () => {
              providerCalls++;
              if (providerCalls === 1) {
                reentrant = getToken(appCheck, true);
              }
              return Promise.resolve(makeAppToken('token-new'));
            }
          })
        }) as AppCheckService;
        setInitialState(app, {
          ...getStateReference(app),
          token: makeAppToken('token-in-memory') as AppCheckTokenInternal
        });

        const result = await getToken(appCheck, true);

        expect(result).toEqual({ token: 'token-new' });
        expect(await reentrant).toEqual({ token: 'token-new' });
        expect(providerCalls).toBe(1);
      });

      it('resolves with a dummy token and the error when the provider throws synchronously', async () => {
        vi.useFakeTimers({ now: 0 });
        const appCheck = initializeAppCheck(app, {
          provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
          isTokenAutoRefreshEnabled: false
        });
        const error = new Error('thrown synchronously');
        const timersBefore = vi.getTimerCount();
        let slotDuringCall: unknown;
        let timersDuringCall: number | undefined;
        vi.spyOn(
          getStateReference(app).provider!,
          'getToken'
        ).mockImplementation(() => {
          slotDuringCall = getStateReference(app).inFlightExchange?.promise;
          timersDuringCall = vi.getTimerCount();
          throw error;
        });

        const result = await getToken(appCheck as AppCheckService);

        // The slot was published and the deadline armed before provider code ran.
        expect(slotDuringCall).toBeInstanceOf(Promise);
        expect(timersDuringCall).toBe(timersBefore + 1);

        expect(result).toEqual({
          token: formatDummyToken(defaultTokenErrorData),
          error
        });
        expect(
          getStateReference(app).inFlightExchange?.promise
        ).toBeUndefined();
        expect(vi.getTimerCount()).toBe(timersBefore);
      });
    });

    it('ignores in-memory token if it is invalid and continues to exchange request', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      setInitialState(app, {
        ...getStateReference(app),
        token: {
          token: 'something',
          expireTimeMillis: Date.now() - 1000,
          issuedAtTimeMillis: 0
        }
      });

      stubGetRecaptchaToken();
      vi.spyOn(client, 'exchangeToken').mockResolvedValue({
        token: 'new-recaptcha-app-check-token',
        expireTimeMillis: Date.now() + 60000,
        issuedAtTimeMillis: 0
      });

      expect(await getToken(appCheck as AppCheckService)).toEqual({
        token: 'new-recaptcha-app-check-token'
      });
    });

    it('returns the valid token in storage without making a network request', async () => {
      vi.useFakeTimers({ now: 0 });

      storageReadStub.mockResolvedValue(fakeCachedAppCheckToken);
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });

      const clientStub = vi
        .spyOn(client, 'exchangeToken')
        .mockImplementation(vi.fn());
      expect(await getToken(appCheck as AppCheckService)).toEqual({
        token: fakeCachedAppCheckToken.token
      });
      expect(clientStub).not.toHaveBeenCalled();
    });

    it('ignores an expired cached token and continues to exchange request', async () => {
      storageReadStub.mockResolvedValue({
        token: 'something',
        expireTimeMillis: Date.now() - 1000,
        issuedAtTimeMillis: 0
      });
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });

      const freshToken = {
        token: 'new-recaptcha-app-check-token',
        expireTimeMillis: Date.now() + 60000,
        issuedAtTimeMillis: 0
      };

      stubGetRecaptchaToken();
      vi.spyOn(client, 'exchangeToken').mockResolvedValue(freshToken);

      expect(await getToken(appCheck as AppCheckService)).toEqual({
        token: 'new-recaptcha-app-check-token'
      });

      // The expired token is not wiped: another tab may be storing a newer one.
      expect(storageWriteStub).not.toHaveBeenCalledWith(app, undefined);

      // When it wrote the new token fetched from the exchange endpoint.
      expect(storageWriteStub).toHaveBeenCalledWith(app, freshToken);
    });

    it('returns the actual token and an internalError if a token is valid but the request fails', async () => {
      vi.spyOn(logger, 'error').mockImplementation(() => {});
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      setInitialState(app, {
        ...getStateReference(app),
        token: fakeRecaptchaAppCheckToken
      });

      stubGetRecaptchaToken();
      vi.spyOn(client, 'exchangeToken').mockRejectedValue(new Error('blah'));

      const tokenResult = await getToken(appCheck as AppCheckService, true);
      expect(tokenResult.internalError?.message).toBe('blah');
      expect(tokenResult.token).toBe('fake-recaptcha-app-check-token');
    });

    it('exchanges debug token if in debug mode and there is no cached token', async () => {
      const exchangeTokenStub = vi
        .spyOn(client, 'exchangeToken')
        .mockResolvedValue(fakeRecaptchaAppCheckToken);
      const debugState = getDebugState();
      debugState.enabled = true;
      debugState.token = new Deferred();
      debugState.token.resolve('my-debug-token');
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });

      const token = await getToken(appCheck as AppCheckService);
      expect(exchangeTokenStub.mock.calls[0][0].body['debug_token']).toBe(
        'my-debug-token'
      );
      expect(token).toEqual({ token: fakeRecaptchaAppCheckToken.token });
    });

    it('exchanges debug token only once if debug mode with no cached token', async () => {
      const exchangeTokenStub = vi
        .spyOn(client, 'exchangeToken')
        .mockResolvedValue(fakeRecaptchaAppCheckToken);
      const debugState = getDebugState();
      debugState.enabled = true;
      debugState.token = new Deferred();
      debugState.token.resolve('my-debug-token');
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      const appCheckService = appCheck as AppCheckService;
      const [token1, token2] = await Promise.all([
        getToken(appCheckService),
        getToken(appCheckService)
      ]);
      expect(exchangeTokenStub.mock.calls[0][0].body['debug_token']).toBe(
        'my-debug-token'
      );
      expect(token1).toEqual({ token: fakeRecaptchaAppCheckToken.token });
      expect(token2).toEqual({ token: fakeRecaptchaAppCheckToken.token });
      expect(exchangeTokenStub).toHaveBeenCalledTimes(1);
    });

    it('throttles for a period less than 1d on 503', async () => {
      // More detailed check of exponential backoff in providers.test.ts
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      stubGetRecaptchaToken();
      const warnStub = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      vi.spyOn(client, 'exchangeToken').mockRejectedValue(
        ERROR_FACTORY.create(AppCheckError.FETCH_STATUS_ERROR, {
          httpStatus: 503
        })
      );

      const token = await getToken(appCheck as AppCheckService);

      // ReCaptchaV3Provider's _throttleData is private so checking
      // the resulting error message to be sure it has roughly the
      // correct throttle time. This also tests the time formatter.
      // Check both the error itself and that it makes it through to
      // console.warn
      expect(token.error?.message).toContain('503');
      expect(token.error?.message).toContain('00m');
      expect(token.error?.message).not.toContain('1d');
      expect(
        warnStub.mock.calls.some(([message]) => String(message).includes('503'))
      ).toBe(true);
    });

    it('throttles 1d on 403', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      stubGetRecaptchaToken();
      const warnStub = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      vi.spyOn(client, 'exchangeToken').mockRejectedValue(
        ERROR_FACTORY.create(AppCheckError.FETCH_STATUS_ERROR, {
          httpStatus: 403
        })
      );

      const token = await getToken(appCheck as AppCheckService);

      // ReCaptchaV3Provider's _throttleData is private so checking
      // the resulting error message to be sure it has roughly the
      // correct throttle time. This also tests the time formatter.
      // Check both the error itself and that it makes it through to
      // console.warn
      expect(token.error?.message).toContain('403');
      expect(token.error?.message).toContain('1d');
      expect(warnStub.mock.calls[0][0]).toContain('403');
    });
  });

  describe('getLimitedUseToken()', () => {
    it('uses customTokenProvider to get an AppCheck token', async () => {
      const customTokenProvider = getFakeCustomTokenProvider();
      const customProviderSpy = vi.spyOn(customTokenProvider, 'getToken');

      const appCheck = initializeAppCheck(app, {
        provider: customTokenProvider
      });
      const token = await getLimitedUseToken(appCheck as AppCheckService);

      expect(customProviderSpy).toHaveBeenCalledWith(true);
      expect(token).toEqual({
        token: 'fake-custom-app-check-token'
      });
    });

    it('calls getLimitedUseToken option on CustomProvider when supplied', async () => {
      const getTokenOption = vi.fn().mockResolvedValue({
        token: 'standard-custom-token',
        expireTimeMillis: 1
      });
      const getLimitedUseTokenOption = vi.fn().mockResolvedValue({
        token: 'limited-use-custom-token',
        expireTimeMillis: 1
      });
      const customTokenProvider = new CustomProvider({
        getToken: getTokenOption,
        getLimitedUseToken: getLimitedUseTokenOption
      });

      const appCheck = initializeAppCheck(app, {
        provider: customTokenProvider
      });
      const token = await getLimitedUseToken(appCheck as AppCheckService);

      expect(getLimitedUseTokenOption).toHaveBeenCalledTimes(1);
      expect(getTokenOption).not.toHaveBeenCalled();
      expect(token).toEqual({
        token: 'limited-use-custom-token'
      });
    });

    it('does not interact with state', async () => {
      const customTokenProvider = getFakeCustomTokenProvider();
      vi.spyOn(customTokenProvider, 'getToken');

      const appCheck = initializeAppCheck(app, {
        provider: customTokenProvider
      });
      await getLimitedUseToken(appCheck as AppCheckService);

      expect(getStateReference(app).token).toBeUndefined();
      expect(getStateReference(app).isTokenAutoRefreshEnabled).toBe(false);
    });

    it('uses reCAPTCHA (V3) token to exchange for AppCheck token', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });

      const reCAPTCHASpy = stubGetRecaptchaToken();
      const exchangeTokenStub = vi
        .spyOn(client, 'exchangeToken')
        .mockResolvedValue(fakeRecaptchaAppCheckToken);

      const token = await getLimitedUseToken(appCheck as AppCheckService);

      expect(reCAPTCHASpy).toHaveBeenCalled();

      expect(
        exchangeTokenStub.mock.calls[0][0].body['recaptcha_v3_token']
      ).toBe(fakeRecaptchaToken);

      expect(exchangeTokenStub.mock.calls[0][0].body['limited_use']).toBe(true);

      expect(token).toEqual({ token: fakeRecaptchaAppCheckToken.token });
    });

    it('uses reCAPTCHA (Enterprise) token to exchange for AppCheck token', async () => {
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY)
      });

      const reCAPTCHASpy = stubGetRecaptchaToken();
      const exchangeTokenStub = vi
        .spyOn(client, 'exchangeToken')
        .mockResolvedValue(fakeRecaptchaAppCheckToken);

      const token = await getLimitedUseToken(appCheck as AppCheckService);

      expect(reCAPTCHASpy).toHaveBeenCalled();

      expect(
        exchangeTokenStub.mock.calls[0][0].body['recaptcha_enterprise_token']
      ).toBe(fakeRecaptchaToken);

      expect(exchangeTokenStub.mock.calls[0][0].body['limited_use']).toBe(true);
      expect(token).toEqual({ token: fakeRecaptchaAppCheckToken.token });
    });

    it('exchanges debug token if in debug mode', async () => {
      const exchangeTokenStub = vi
        .spyOn(client, 'exchangeToken')
        .mockResolvedValue(fakeRecaptchaAppCheckToken);
      const debugState = getDebugState();
      debugState.enabled = true;
      debugState.token = new Deferred();
      debugState.token.resolve('my-debug-token');
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });

      const token = await getLimitedUseToken(appCheck as AppCheckService);
      expect(exchangeTokenStub.mock.calls[0][0].body['debug_token']).toBe(
        'my-debug-token'
      );
      expect(exchangeTokenStub.mock.calls[0][0].body['limited_use']).toBe(true);
      expect(token).toEqual({ token: fakeRecaptchaAppCheckToken.token });
    });
  });

  describe('addTokenListener', () => {
    afterEach(async () => {
      clearState();
    });

    it('adds token listeners', async () => {
      vi.useFakeTimers({ now: 0 });
      const listener = (): void => {};
      setInitialState(app, {
        ...getStateReference(app),
        cachedTokenPromise: Promise.resolve(undefined)
      });

      addTokenListener(
        { app } as AppCheckService,
        ListenerType.INTERNAL,
        listener
      );

      expect(getStateReference(app).tokenObservers[0].next).toBe(listener);
      // resolve initTokenRefresher dangling promise
      await vi.advanceTimersByTimeAsync(1000);
    });

    it('starts proactively refreshing token after adding the first listener', async () => {
      vi.useFakeTimers({ now: 0 });
      const listener = (): void => {};
      setInitialState(app, {
        ...getStateReference(app),
        isTokenAutoRefreshEnabled: true,
        cachedTokenPromise: Promise.resolve(undefined)
      });
      expect(getStateReference(app).tokenObservers.length).toBe(0);
      expect(getStateReference(app).tokenRefresher).toBe(undefined);

      addTokenListener(
        { app } as AppCheckService,
        ListenerType.INTERNAL,
        listener
      );

      expect(
        getStateReference(app).tokenRefresher?.isRunning()
      ).toBeUndefined();

      // addTokenListener() waits for the result of cachedTokenPromise
      // before starting the refresher
      await getStateReference(app).cachedTokenPromise;

      expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(true);
    });

    it('notifies the listener with the valid token in memory immediately', async () => {
      vi.useFakeTimers({ now: 0 });

      const listener = vi.fn();

      setInitialState(app, {
        ...getStateReference(app),
        cachedTokenPromise: Promise.resolve(undefined),
        token: {
          token: `fake-memory-app-check-token`,
          expireTimeMillis: Date.now() + 60000,
          issuedAtTimeMillis: 0
        }
      });

      addTokenListener(
        { app } as AppCheckService,
        ListenerType.INTERNAL,
        listener
      );
      await vi.runAllTimersAsync();
      expect(listener).toHaveBeenCalledWith({
        token: 'fake-memory-app-check-token'
      });
    });

    it('notifies the listener with the valid token in storage', async () => {
      vi.useFakeTimers({ now: 0 });
      storageReadStub.mockResolvedValue({
        token: `fake-cached-app-check-token`,
        expireTimeMillis: Date.now() + 60000,
        issuedAtTimeMillis: 0
      });
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });

      const fakeListener = vi.fn();

      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.INTERNAL,
        fakeListener
      );

      await getStateReference(app).cachedTokenPromise;
      expect(fakeListener).toHaveBeenCalledWith({
        token: `fake-cached-app-check-token`
      });
    });

    it('does not make rapid requests within proactive refresh window', async () => {
      vi.useFakeTimers({ now: 0 });
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });
      setInitialState(app, {
        ...getStateReference(app),
        token: {
          token: `fake-cached-app-check-token`,
          // within refresh window
          expireTimeMillis: 10000,
          issuedAtTimeMillis: 0
        }
      });

      const fakeListener: AppCheckTokenListener = vi.fn();

      const fakeExchange = vi.spyOn(client, 'exchangeToken').mockResolvedValue({
        token: 'new-recaptcha-app-check-token',
        expireTimeMillis: 10 * 60 * 1000,
        issuedAtTimeMillis: 0
      });

      stubGetRecaptchaToken();

      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.INTERNAL,
        fakeListener
      );
      // Tick 10s, make sure nothing is called repeatedly in that time.
      await vi.advanceTimersByTimeAsync(10000);
      expect(fakeListener).toHaveBeenCalledWith({
        token: 'fake-cached-app-check-token'
      });
      expect(fakeListener).toHaveBeenCalledWith({
        token: 'new-recaptcha-app-check-token'
      });
      expect(fakeExchange).toHaveBeenCalledTimes(1);
    });

    it('proactive refresh window test - exchange request fails - wait 10s', async () => {
      vi.spyOn(logger, 'error').mockImplementation(() => {});
      vi.useFakeTimers({ now: 0 });
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });
      setInitialState(app, {
        ...getStateReference(app),
        token: {
          token: `fake-cached-app-check-token`,
          // not expired but within refresh window
          expireTimeMillis: 10000,
          issuedAtTimeMillis: 0
        }
      });

      stubGetRecaptchaToken();

      const fakeListener: AppCheckTokenListener = vi.fn();

      const fakeExchange = vi
        .spyOn(client, 'exchangeToken')
        .mockRejectedValue(new Error('fetch failed or something'));

      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.EXTERNAL,
        fakeListener
      );
      // Tick 10s, make sure nothing is called repeatedly in that time.
      await vi.advanceTimersByTimeAsync(10000);
      expect(fakeListener).toHaveBeenCalledWith({
        token: 'fake-cached-app-check-token'
      });
      // once on init and once invoked directly in this test
      expect(fakeListener).toHaveBeenCalledTimes(2);
      expect(fakeExchange).toHaveBeenCalledTimes(1);
    });

    it('proactive refresh window test - exchange request fails - wait 40s', async () => {
      vi.spyOn(logger, 'error').mockImplementation(() => {});
      vi.useFakeTimers({ now: 0 });
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });
      setInitialState(app, {
        ...getStateReference(app),
        token: {
          token: `fake-cached-app-check-token`,
          // not expired but within refresh window
          expireTimeMillis: 10000,
          issuedAtTimeMillis: 0
        }
      });

      stubGetRecaptchaToken();

      const fakeListener: AppCheckTokenListener = vi.fn();

      const fakeExchange = vi
        .spyOn(client, 'exchangeToken')
        .mockRejectedValue(new Error('fetch failed or something'));

      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.EXTERNAL,
        fakeListener
      );
      // Tick 40s, expect one initial exchange request and one retry.
      // (First backoff is 30s).
      await vi.advanceTimersByTimeAsync(40000);
      expect(fakeListener).toHaveBeenCalledTimes(2);
      expect(fakeExchange).toHaveBeenCalledTimes(2);
    });

    it('expired token - exchange request fails - wait 10s', async () => {
      vi.spyOn(logger, 'error').mockImplementation(() => {});
      vi.useFakeTimers({ now: 0 });
      await vi.advanceTimersByTimeAsync(1);
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });

      stubGetRecaptchaToken();
      setInitialState(app, {
        ...getStateReference(app),
        token: {
          token: `fake-cached-app-check-token`,
          // expired
          expireTimeMillis: 0,
          issuedAtTimeMillis: 0
        }
      });

      const fakeListener = vi.fn();
      const errorHandler = vi.fn();
      const fakeNetworkError = new Error('fetch failed or something');

      const fakeExchange = vi
        .spyOn(client, 'exchangeToken')
        .mockRejectedValue(fakeNetworkError);

      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.EXTERNAL,
        fakeListener,
        errorHandler
      );
      // Tick 10s, make sure nothing is called repeatedly in that time.
      await vi.advanceTimersByTimeAsync(10000);
      expect(fakeListener).not.toHaveBeenCalled();
      expect(fakeExchange).toHaveBeenCalledTimes(1);
      expect(errorHandler).toHaveBeenCalledWith(fakeNetworkError);
    });

    it('expired token - exchange request fails - wait 40s', async () => {
      vi.spyOn(logger, 'error').mockImplementation(() => {});
      vi.useFakeTimers({ now: 0 });
      await vi.advanceTimersByTimeAsync(1);
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });

      stubGetRecaptchaToken();
      setInitialState(app, {
        ...getStateReference(app),
        token: {
          token: `fake-cached-app-check-token`,
          // expired
          expireTimeMillis: 0,
          issuedAtTimeMillis: 0
        }
      });

      const fakeListener = vi.fn();
      const errorHandler = vi.fn();
      const fakeNetworkError = new Error('fetch failed or something');

      const fakeExchange = vi
        .spyOn(client, 'exchangeToken')
        .mockRejectedValue(fakeNetworkError);

      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.EXTERNAL,
        fakeListener,
        errorHandler
      );
      // Tick 40s, expect one initial exchange request and one retry.
      // (First backoff is 30s).
      await vi.advanceTimersByTimeAsync(40000);
      expect(fakeListener).not.toHaveBeenCalled();
      expect(fakeExchange).toHaveBeenCalledTimes(2);
      expect(errorHandler).toHaveBeenCalledTimes(2);
    });
  });

  describe('removeTokenListener', () => {
    it('should remove token listeners', () => {
      const listener = (): void => {};
      setInitialState(app, {
        ...getStateReference(app),
        cachedTokenPromise: Promise.resolve(undefined)
      });
      addTokenListener(
        { app } as AppCheckService,
        ListenerType.INTERNAL,
        listener
      );
      expect(getStateReference(app).tokenObservers.length).toBe(1);

      removeTokenListener(app, listener);
      expect(getStateReference(app).tokenObservers.length).toBe(0);
    });

    it('should stop proactively refreshing token after deleting the last listener', async () => {
      const listener = (): void => {};
      setInitialState(app, {
        ...getStateReference(app),
        isTokenAutoRefreshEnabled: true
      });
      setInitialState(app, {
        ...getStateReference(app),
        cachedTokenPromise: Promise.resolve(undefined)
      });

      addTokenListener(
        { app } as AppCheckService,
        ListenerType.INTERNAL,
        listener
      );

      // addTokenListener() waits for the result of cachedTokenPromise
      // before starting the refresher
      await getStateReference(app).cachedTokenPromise;

      expect(getStateReference(app).tokenObservers.length).toBe(1);
      expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(true);

      removeTokenListener(app, listener);
      expect(getStateReference(app).tokenObservers.length).toBe(0);
      expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(false);
    });
  });

  describe('event-driven refresh and cross-tab storage', () => {
    function setVisibility(state: DocumentVisibilityState): void {
      vi.spyOn(Document.prototype, 'visibilityState', 'get').mockReturnValue(
        state
      );
      document.dispatchEvent(new Event('visibilitychange'));
    }

    function setOnline(online: boolean): void {
      vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(online);
      window.dispatchEvent(new Event(online ? 'online' : 'offline'));
    }

    it('pauses proactive refresh while offline and refreshes right away on online if near/past expiry', async () => {
      vi.useFakeTimers({ now: 0 });
      vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(false);
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });
      stubGetRecaptchaToken();
      const exchangeStub = vi.spyOn(client, 'exchangeToken').mockResolvedValue({
        token: 'fresh-token',
        issuedAtTimeMillis: 0,
        expireTimeMillis: 60 * 60 * 1000
      });

      const listener = vi.fn();
      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.EXTERNAL,
        listener
      );
      await getStateReference(app).cachedTokenPromise;

      // Should not start while offline.
      expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(false);
      await vi.advanceTimersByTimeAsync(10000);
      expect(exchangeStub).not.toHaveBeenCalled();

      // Coming online starts refresher and fetches immediately (no token yet).
      setOnline(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(true);
      expect(exchangeStub).toHaveBeenCalledTimes(1);

      // Pause while offline and advance past the 35-minute refresh window.
      setOnline(false);
      expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(false);
      await vi.advanceTimersByTimeAsync(40 * 60 * 1000);
      expect(exchangeStub).toHaveBeenCalledTimes(1);

      // Coming back online when near expiry refreshes immediately.
      setOnline(true);
      await vi.advanceTimersByTimeAsync(0);
      expect(exchangeStub).toHaveBeenCalledTimes(2);
    });
    it('schedules rather than immediately refreshing on online when token is not near expiry', async () => {
      vi.useFakeTimers({ now: 0 });
      const oneHour = 60 * 60 * 1000;
      storageReadStub.mockResolvedValue({
        token: 'cached-token',
        issuedAtTimeMillis: 0,
        expireTimeMillis: oneHour
      });
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });
      stubGetRecaptchaToken();
      const exchangeStub = vi.spyOn(client, 'exchangeToken').mockResolvedValue({
        token: 'fresh-token',
        issuedAtTimeMillis: 35 * 60 * 1000,
        expireTimeMillis: 95 * 60 * 1000
      });

      await getStateReference(app).cachedTokenPromise;
      expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(true);

      setOnline(false);
      expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(false);
      await vi.advanceTimersByTimeAsync(10 * 60 * 1000);

      // Still 25 minutes left before the 35-minute refresh point.
      setOnline(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(exchangeStub).not.toHaveBeenCalled();

      // Refreshes once the remaining 25 minutes elapse.
      await vi.advanceTimersByTimeAsync(25 * 60 * 1000);
      expect(exchangeStub).toHaveBeenCalledTimes(1);
    });
    it('keeps refreshing in hidden tabs; only offline pauses the refresher', async () => {
      vi.useFakeTimers({ now: 0 });
      vi.spyOn(Document.prototype, 'visibilityState', 'get').mockReturnValue(
        'hidden'
      );
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });
      stubGetRecaptchaToken();
      const exchangeStub = vi.spyOn(client, 'exchangeToken').mockResolvedValue({
        token: 'fresh-token',
        issuedAtTimeMillis: 0,
        expireTimeMillis: 60 * 60 * 1000
      });

      await getStateReference(app).cachedTokenPromise;
      await vi.advanceTimersByTimeAsync(0);
      // Hidden but online: refresh runs.
      expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(true);
      expect(exchangeStub).toHaveBeenCalledTimes(1);

      // Offline (still hidden): paused.
      setOnline(false);
      expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(false);

      // Online again (still hidden): resumes.
      setOnline(true);
      expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(true);
    });

    it('respects pause in setTokenAutoRefreshEnabled() and removes listeners on deleteApp()', async () => {
      vi.useFakeTimers({ now: 0 });
      vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(false);
      const docRemoveSpy = vi.spyOn(document, 'removeEventListener');
      const winRemoveSpy = vi.spyOn(window, 'removeEventListener');

      const tempApp = getFullApp('pause-delete-test-app');
      const appCheck = initializeAppCheck(tempApp, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: false
      });
      const listener = vi.fn();
      addTokenListener(
        appCheck as AppCheckService,
        ListenerType.INTERNAL,
        listener
      );
      await getStateReference(tempApp).cachedTokenPromise;

      setTokenAutoRefreshEnabled(appCheck, true);
      expect(getStateReference(tempApp).tokenRefresher?.isRunning()).toBe(
        false
      );

      await deleteApp(tempApp);
      expect(docRemoveSpy).toHaveBeenCalledWith(
        'visibilitychange',
        expect.any(Function)
      );
      expect(winRemoveSpy).toHaveBeenCalledWith('online', expect.any(Function));
      expect(winRemoveSpy).toHaveBeenCalledWith(
        'offline',
        expect.any(Function)
      );

      // Coming online after deleteApp must not restart refresh.
      setOnline(true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(
        getStateReference(tempApp).tokenRefresher?.isRunning()
      ).toBeFalsy();
    });

    it('getToken() returns right away on a reCAPTCHA error if reCAPTCHA has never succeeded on this page', async () => {
      vi.useFakeTimers({ now: 0 });
      vi.spyOn(Document.prototype, 'visibilityState', 'get').mockReturnValue(
        'hidden'
      );
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY)
      });
      getStateReference(app).reCAPTCHAState!.successCount = 0;
      const recaptchaSpy = stubGetRecaptchaToken(fakeRecaptchaToken, false);

      const result = await getToken(appCheck as AppCheckService);
      expect(result.token).toBe(formatDummyToken(defaultTokenErrorData));
      expect((result.error as FirebaseError).code).toBe(
        'appCheck/recaptcha-error'
      );
      expect(recaptchaSpy).toHaveBeenCalledTimes(1);
    });

    it('getToken() returns right away on CustomProvider errors even when offline', async () => {
      vi.useFakeTimers({ now: 0 });
      vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(false);
      const customGetToken = vi
        .fn()
        .mockRejectedValue(new TypeError('Failed to fetch'));
      const appCheck = initializeAppCheck(app, {
        provider: new CustomProvider({ getToken: customGetToken })
      });

      const result = await getToken(appCheck as AppCheckService);
      expect(result.token).toBe(formatDummyToken(defaultTokenErrorData));
      expect(customGetToken).toHaveBeenCalledTimes(1);
    });

    it('getToken() restarts a paused refresher if an online event was missed', async () => {
      vi.useFakeTimers({ now: 0 });
      const onLineSpy = vi
        .spyOn(Navigator.prototype, 'onLine', 'get')
        .mockReturnValue(false);
      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
        isTokenAutoRefreshEnabled: true
      });
      stubGetRecaptchaToken();
      vi.spyOn(client, 'exchangeToken').mockResolvedValue({
        token: 'fresh-token',
        issuedAtTimeMillis: 0,
        expireTimeMillis: 60 * 60 * 1000
      });
      await getStateReference(app).cachedTokenPromise;
      expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(false);

      // Back online but no event is dispatched.
      onLineSpy.mockReturnValue(true);
      await getToken(appCheck as AppCheckService);
      expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(true);
    });
    it('getLimitedUseToken() rejects right away when offline', async () => {
      vi.useFakeTimers({ now: 0 });
      vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(false);

      const appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY)
      });
      stubGetRecaptchaToken();
      vi.spyOn(client, 'exchangeToken').mockRejectedValue(
        ERROR_FACTORY.create(AppCheckError.FETCH_NETWORK_ERROR, {
          originalErrorMessage: 'offline'
        })
      );

      await expect(
        getLimitedUseToken(appCheck as AppCheckService)
      ).rejects.toMatchObject({
        code: 'appCheck/fetch-network-error'
      });
    });

    const oneHour = 60 * 60 * 1000;

    function freshToken(token = 'fresh-token'): AppCheckTokenInternal {
      return {
        token,
        issuedAtTimeMillis: Date.now(),
        expireTimeMillis: Date.now() + oneHour
      };
    }

    function networkError(): FirebaseError {
      return ERROR_FACTORY.create(AppCheckError.FETCH_NETWORK_ERROR, {
        originalErrorMessage: 'Failed to fetch'
      });
    }

    async function setUpExpiredToken(): Promise<{
      appCheck: AppCheckService;
      providerGetToken: MockInstance;
    }> {
      storageReadStub.mockResolvedValue({
        token: 'expired-token',
        issuedAtTimeMillis: Date.now() - 2 * oneHour,
        expireTimeMillis: Date.now() - oneHour
      });
      const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
      const appCheck = initializeAppCheck(app, {
        provider
      }) as AppCheckService;
      const providerGetToken = vi.spyOn(provider, 'getToken');
      await getStateReference(app).cachedTokenPromise;
      return { appCheck, providerGetToken };
    }

    it('getToken() returns a placeholder right away on failure, with nothing left running', async () => {
      vi.useFakeTimers({ now: 0 });
      const { appCheck, providerGetToken } = await setUpExpiredToken();
      providerGetToken.mockRejectedValue(networkError());

      const result = await getToken(appCheck);
      expect(result.token).toBe(formatDummyToken(defaultTokenErrorData));
      expect(providerGetToken).toHaveBeenCalledTimes(1);
      expect(vi.getTimerCount()).toBe(0);
    });

    it('does not write undefined over the stored token when the token in memory expired', async () => {
      vi.useFakeTimers({ now: 0 });
      const { appCheck, providerGetToken } = await setUpExpiredToken();
      providerGetToken.mockRejectedValue(networkError());
      await getToken(appCheck);
      expect(storageWriteStub).not.toHaveBeenCalled();
    });

    it('cold startup reads IndexedDB only once before first exchange and does not double-notify listeners', async () => {
      vi.useFakeTimers({ now: 0 });
      const validCached = freshToken('startup-cached');
      const startupRead = new Deferred<AppCheckTokenInternal | undefined>();
      storageReadStub.mockReturnValueOnce(startupRead.promise);

      const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
      const appCheck = initializeAppCheck(app, {
        provider
      }) as AppCheckService;
      const providerGetToken = vi.spyOn(provider, 'getToken');
      const listener = vi.fn();
      addTokenListener(appCheck, ListenerType.INTERNAL, listener);

      const tokenPromise = getToken(appCheck);
      startupRead.resolve(validCached);
      const result = await tokenPromise;

      expect(result).toEqual({ token: 'startup-cached' });
      expect(storageReadStub).toHaveBeenCalledTimes(1);
      expect(providerGetToken).not.toHaveBeenCalled();
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith({ token: 'startup-cached' });
    });

    it('cold startup with empty cache reads IndexedDB only once before first exchange', async () => {
      vi.useFakeTimers({ now: 0 });
      storageReadStub.mockResolvedValue(undefined);
      const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
      const appCheck = initializeAppCheck(app, {
        provider
      }) as AppCheckService;
      vi.spyOn(provider, 'getToken').mockResolvedValue(freshToken('first'));

      const result = await getToken(appCheck);
      expect(result).toEqual({ token: 'first' });
      expect(storageReadStub).toHaveBeenCalledTimes(1);
    });

    it('stale startup IndexedDB read does not overwrite a fresher token from forceRefresh', async () => {
      vi.useFakeTimers({ now: 0 });
      const startupRead = new Deferred<AppCheckTokenInternal | undefined>();
      storageReadStub.mockReturnValueOnce(startupRead.promise);

      const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
      const appCheck = initializeAppCheck(app, {
        provider
      }) as AppCheckService;
      const fresher = {
        token: 'forced-fresh-token',
        issuedAtTimeMillis: 0,
        expireTimeMillis: 2 * oneHour
      };
      vi.spyOn(provider, 'getToken').mockResolvedValue(fresher);

      const listener = vi.fn();
      addTokenListener(appCheck, ListenerType.INTERNAL, listener);

      // forceRefresh succeeds before startup IDB finishes.
      const forced = await getToken(appCheck, true);
      expect(forced).toEqual({ token: 'forced-fresh-token' });
      expect(listener).toHaveBeenCalledTimes(1);

      // Now startup IDB resolves with a stale cached token (even with a longer TTL).
      startupRead.resolve({
        token: 'older-cached-token',
        issuedAtTimeMillis: 0,
        expireTimeMillis: 7 * 24 * oneHour
      });
      await getStateReference(app).cachedTokenPromise;

      expect(getStateReference(app).token?.token).toBe('forced-fresh-token');
      expect(listener).toHaveBeenCalledTimes(1);
    });

    it('returns startup cached token with internalError if forceRefresh fails after startup IndexedDB resolves', async () => {
      vi.useFakeTimers({ now: 0 });
      const startupRead = new Deferred<AppCheckTokenInternal | undefined>();
      storageReadStub.mockReturnValueOnce(startupRead.promise);

      const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
      const appCheck = initializeAppCheck(app, {
        provider
      }) as AppCheckService;
      const exchangeDeferred = new Deferred<AppCheckTokenInternal>();
      vi.spyOn(provider, 'getToken').mockReturnValueOnce(
        exchangeDeferred.promise
      );

      const forcedPromise = getToken(appCheck, true);
      startupRead.resolve(freshToken('startup-fallback'));
      await getStateReference(app).cachedTokenPromise;

      const err = networkError();
      exchangeDeferred.reject(err);
      const result = await forcedPromise;
      expect(result).toEqual({
        token: 'startup-fallback',
        internalError: err
      });
    });

    it('uses a valid token minted into memory while awaiting a post-startup IndexedDB read', async () => {
      vi.useFakeTimers({ now: 0 });
      const { appCheck, providerGetToken } = await setUpExpiredToken();
      const slowRead = new Deferred<AppCheckTokenInternal | undefined>();
      storageReadStub.mockReturnValueOnce(slowRead.promise);
      providerGetToken.mockImplementation(async () =>
        freshToken(`fresh-${providerGetToken.mock.calls.length}`)
      );

      // Caller A sees expired memory token and awaits a post-startup IDB read.
      const callerA = getToken(appCheck, false);
      // Meanwhile Caller B runs forceRefresh and mints a valid token into state.
      const callerB = await getToken(appCheck, true);
      expect(callerB).toEqual({ token: 'fresh-1' });
      expect(providerGetToken).toHaveBeenCalledTimes(1);

      // Caller A's IDB read comes back empty -> should reuse fresh-1 without
      // starting a second exchange.
      slowRead.resolve(undefined);
      expect(await callerA).toEqual({ token: 'fresh-1' });
      expect(providerGetToken).toHaveBeenCalledTimes(1);
    });

    it('adopts a newer valid token another tab stored after startup instead of exchanging', async () => {
      vi.useFakeTimers({ now: 0 });
      const { appCheck, providerGetToken } = await setUpExpiredToken();
      const listener = vi.fn();
      addTokenListener(appCheck, ListenerType.INTERNAL, listener);
      const otherTabToken = freshToken('other-tab-token');
      storageReadStub.mockResolvedValue(otherTabToken);

      const result = await getToken(appCheck);
      expect(result).toEqual({ token: 'other-tab-token' });
      expect(providerGetToken).not.toHaveBeenCalled();
      // Already stored by the other tab: not written again.
      expect(storageWriteStub).not.toHaveBeenCalled();
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith({ token: 'other-tab-token' });
    });

    it('proactive refresh adopts a newer valid token from IndexedDB, while explicit forceRefresh always exchanges', async () => {
      vi.useFakeTimers({ now: 0 });
      const initialToken = freshToken('tab-a-token');
      let storedToken: AppCheckTokenInternal | undefined = initialToken;
      storageReadStub.mockImplementation(async () => storedToken);

      const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
      const appCheck = initializeAppCheck(app, {
        provider,
        isTokenAutoRefreshEnabled: true
      }) as AppCheckService;
      const providerGetToken = vi
        .spyOn(provider, 'getToken')
        .mockImplementation(async () => freshToken('fresh-exchange'));
      const listener = vi.fn();
      addTokenListener(appCheck, ListenerType.INTERNAL, listener);

      await getStateReference(app).cachedTokenPromise;
      await vi.advanceTimersByTimeAsync(0);
      expect(providerGetToken).not.toHaveBeenCalled();

      // At 30 min, another tab writes a fresher 1-hour token to IndexedDB.
      await vi.advanceTimersByTimeAsync(30 * 60 * 1000);
      storedToken = freshToken('tab-b-token');

      // At 35 min, proactive refresh runs and adopts Tab B's token without exchanging.
      await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
      expect(providerGetToken).not.toHaveBeenCalled();
      expect(getStateReference(app).token?.token).toBe('tab-b-token');
      expect(listener).toHaveBeenCalledWith({ token: 'tab-b-token' });
      expect(storageWriteStub).not.toHaveBeenCalled();

      // Explicit forceRefresh: true (public and internal) skips IndexedDB and exchanges.
      storedToken = freshToken('tab-c-token');
      const publicForced = await publicGetToken(appCheck, true);
      expect(publicForced).toEqual({ token: 'fresh-exchange' });
      expect(providerGetToken).toHaveBeenCalledTimes(1);

      const internalForced = await getToken(appCheck, true);
      expect(internalForced).toEqual({ token: 'fresh-exchange' });
      expect(providerGetToken).toHaveBeenCalledTimes(2);
    });

    it('getToken() awaits writeTokenToStorage() before resolving and clears the timeout once exchange responds', async () => {
      vi.useFakeTimers({ now: 0 });
      const writeDeferred = new Deferred<void>();
      let writeDone = false;
      storageWriteStub.mockImplementation(() =>
        writeDeferred.promise.then(() => {
          writeDone = true;
        })
      );
      const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
      const appCheck = initializeAppCheck(app, {
        provider
      }) as AppCheckService;
      vi.spyOn(provider, 'getToken').mockResolvedValue(freshToken('saved'));

      const tokenPromise = getToken(appCheck);
      await vi.advanceTimersByTimeAsync(0);
      expect(writeDone).toBe(false);

      // Slow storage write lasting past EXCHANGE_TOKEN_TIMEOUT must not time out.
      await vi.advanceTimersByTimeAsync(EXCHANGE_TOKEN_TIMEOUT + 5000);
      expect(writeDone).toBe(false);

      writeDeferred.resolve();
      const result = await tokenPromise;
      expect(result).toEqual({ token: 'saved' });
      expect(writeDone).toBe(true);
    });

    it('on-demand getToken() success reschedules a sleeping refresher so a stale retry timer does not fire early', async () => {
      vi.useFakeTimers({ now: 0 });
      const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
      let calls = 0;
      vi.spyOn(provider, 'getToken').mockImplementation(async () => {
        calls++;
        if (calls === 1) {
          throw networkError();
        }
        return freshToken(`token-${calls}`);
      });

      const appCheck = initializeAppCheck(app, {
        provider,
        isTokenAutoRefreshEnabled: true
      }) as AppCheckService;
      await getStateReference(app).cachedTokenPromise;

      // Initial proactive refresh fails at t=0 -> 30 s retry timer scheduled.
      await vi.advanceTimersByTimeAsync(10);
      expect(calls).toBe(1);

      // At t=5 s, on-demand getToken() mints a fresh 1-hour token.
      await vi.advanceTimersByTimeAsync(5000);
      const result = await getToken(appCheck);
      expect(result).toEqual({ token: 'token-2' });
      expect(calls).toBe(2);

      // At t=30 s, the stale 30 s retry timer does NOT fire.
      await vi.advanceTimersByTimeAsync(25_000);
      expect(calls).toBe(2);

      // Next proactive refresh fires at 35 minutes from t=5 s.
      await vi.advanceTimersByTimeAsync(35 * 60 * 1000);
      expect(calls).toBe(3);
    });

    it('notifies internal listeners once per new token, never with a placeholder', async () => {
      vi.useFakeTimers({ now: 0 });
      const { appCheck, providerGetToken } = await setUpExpiredToken();
      const listener = vi.fn();
      addTokenListener(appCheck, ListenerType.INTERNAL, listener);
      providerGetToken.mockRejectedValueOnce(networkError());
      await getToken(appCheck);
      expect(listener).not.toHaveBeenCalled();

      providerGetToken.mockResolvedValueOnce(freshToken());
      await getToken(appCheck);
      expect(listener).toHaveBeenCalledTimes(1);
      expect(listener).toHaveBeenCalledWith({ token: 'fresh-token' });
      expect(storageWriteStub).toHaveBeenCalledTimes(1);
    });

    it('tells public error observers once per failed attempt, not once per caller', async () => {
      vi.useFakeTimers({ now: 0 });
      const { appCheck, providerGetToken } = await setUpExpiredToken();
      providerGetToken.mockRejectedValue(networkError());
      const onError = vi.fn();
      addTokenListener(appCheck, ListenerType.EXTERNAL, () => {}, onError);

      await Promise.all([
        getToken(appCheck),
        getToken(appCheck),
        getToken(appCheck)
      ]);
      expect(providerGetToken).toHaveBeenCalledTimes(1);
      expect(onError).toHaveBeenCalledTimes(1);
    });

    describe('event-driven refresh', () => {
      it('registers the visibility and network listeners once per app', async () => {
        vi.useFakeTimers({ now: 0 });
        stubGetRecaptchaToken();
        vi.spyOn(client, 'exchangeToken').mockResolvedValue(freshToken());
        const winAddSpy = vi.spyOn(window, 'addEventListener');
        const appCheck = initializeAppCheck(app, {
          provider: new ReCaptchaV3Provider(FAKE_SITE_KEY),
          isTokenAutoRefreshEnabled: true
        }) as AppCheckService;
        addTokenListener(appCheck, ListenerType.INTERNAL, () => {});
        setTokenAutoRefreshEnabled(appCheck, false);
        setTokenAutoRefreshEnabled(appCheck, true);
        expect(
          winAddSpy.mock.calls.filter(call => call[0] === 'online')
        ).toHaveLength(1);
      });

      it('does nothing on events with auto-refresh off', async () => {
        vi.useFakeTimers({ now: 0 });
        const { appCheck, providerGetToken } = await setUpExpiredToken();
        addTokenListener(appCheck, ListenerType.INTERNAL, () => {});
        setOnline(false);
        setOnline(true);
        setVisibility('hidden');
        setVisibility('visible');
        await vi.advanceTimersByTimeAsync(60 * 1000);
        expect(providerGetToken).not.toHaveBeenCalled();
        expect(getStateReference(app).tokenRefresher?.isRunning()).toBeFalsy();
      });

      it('403 lockout stays quiet across tab switches, offline->online, and getToken(), then auto-resumes at 24h', async () => {
        vi.useFakeTimers({ now: 0 });
        stubGetRecaptchaToken();
        let calls = 0;
        vi.spyOn(client, 'exchangeToken').mockImplementation(async () => {
          calls++;
          if (calls === 1) {
            throw ERROR_FACTORY.create(AppCheckError.FETCH_STATUS_ERROR, {
              httpStatus: 403
            });
          }
          return freshToken('recovered-after-24h');
        });

        const appCheck = initializeAppCheck(app, {
          provider: new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY),
          isTokenAutoRefreshEnabled: true
        }) as AppCheckService;
        await getStateReference(app).cachedTokenPromise;

        // Initial proactive refresh hits 403 -> sleeps for 24 h + 1 ms.
        await vi.advanceTimersByTimeAsync(0);
        expect(calls).toBe(1);

        // Tab switches do not trigger early retry.
        setVisibility('hidden');
        setVisibility('visible');
        await vi.advanceTimersByTimeAsync(oneHour);
        expect(calls).toBe(1);

        // Offline -> online stays quiet and keeps the refresher scheduled for 24 h.
        setOnline(false);
        await vi.advanceTimersByTimeAsync(oneHour);
        setOnline(true);
        await vi.advanceTimersByTimeAsync(oneHour);
        expect(calls).toBe(1);
        expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(true);

        // On-demand getToken() during lockout returns throttled without resetting the schedule.
        const throttled = await getToken(appCheck);
        expect((throttled.error as FirebaseError)?.code).toBe(
          'appCheck/throttled'
        );
        expect(calls).toBe(1);

        // Past the 24 h lockout, proactive refresh automatically resumes and recovers.
        await vi.advanceTimersByTimeAsync(21 * oneHour + 10);
        expect(calls).toBe(2);
        expect(getStateReference(app).token?.token).toBe('recovered-after-24h');
      });

      it('refreshes right away on return if the device slept through the scheduled refresh, and not on getToken() alone', async () => {
        vi.useFakeTimers({ now: 0 });
        // Issued at 0, expires at 60 min: refresh scheduled for 35 min.
        storageReadStub.mockResolvedValue({
          token: 'cached-token',
          issuedAtTimeMillis: 0,
          expireTimeMillis: oneHour
        });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockImplementation(async () => freshToken());
        const appCheck = initializeAppCheck(app, {
          provider,
          isTokenAutoRefreshEnabled: true
        }) as AppCheckService;
        await getStateReference(app).cachedTokenPromise;
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
        setVisibility('hidden');
        // Sleep for 40 min (token still valid, but 35 min refresh is overdue).
        vi.setSystemTime(Date.now() + 40 * 60 * 1000);

        // Calling getToken() returns the still-valid token without calling syncTimer().
        const res = await getToken(appCheck);
        expect(res).toEqual({ token: 'cached-token' });
        expect(providerGetToken).not.toHaveBeenCalled();

        // Returning to the tab runs the overdue refresh right away.
        setVisibility('visible');
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(1);
      });

      it('keeps the background backoff growing when a return runs an overdue retry', async () => {
        vi.useFakeTimers({ now: 0 });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockRejectedValue(networkError());
        storageReadStub.mockResolvedValue({
          token: 'expired-token',
          issuedAtTimeMillis: -2 * oneHour,
          expireTimeMillis: -oneHour
        });
        initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
        await getStateReference(app).cachedTokenPromise;
        // Visible and online: attempts at 0, 30 s and 90 s; next is 120 s later.
        await vi.advanceTimersByTimeAsync(90 * 1000);
        expect(providerGetToken).toHaveBeenCalledTimes(3);

        // Sleep past the pending retry, then come back.
        setVisibility('hidden');
        vi.setSystemTime(Date.now() + oneHour);
        setVisibility('visible');
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(4);

        // That failure doubles the wait to 240 s instead of starting over at 30 s.
        await vi.advanceTimersByTimeAsync(239 * 1000);
        expect(providerGetToken).toHaveBeenCalledTimes(4);
        await vi.advanceTimersByTimeAsync(1000);
        expect(providerGetToken).toHaveBeenCalledTimes(5);
      });

      it('does not refresh on return if the scheduled refresh is not due yet', async () => {
        vi.useFakeTimers({ now: 0 });
        storageReadStub.mockResolvedValue({
          token: 'cached-token',
          issuedAtTimeMillis: 0,
          expireTimeMillis: oneHour
        });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockImplementation(async () => freshToken());
        initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
        await getStateReference(app).cachedTokenPromise;
        setVisibility('hidden');
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
        setVisibility('visible');
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).not.toHaveBeenCalled();
      });

      it('skips the background backoff on return only if the last proactive failure happened while hidden', async () => {
        vi.useFakeTimers({ now: 0 });
        storageReadStub.mockResolvedValue({
          token: 'cached-token',
          issuedAtTimeMillis: 0,
          expireTimeMillis: 2 * 60 * 1000
        });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockRejectedValue(networkError());
        setVisibility('hidden');
        const appCheck = initializeAppCheck(app, {
          provider,
          isTokenAutoRefreshEnabled: true
        }) as AppCheckService;
        await getStateReference(app).cachedTokenPromise;
        await vi.advanceTimersByTimeAsync(0);
        // Refresh failed while hidden; the refresher is now in its 30 s backoff.
        expect(providerGetToken).toHaveBeenCalledTimes(1);

        setVisibility('visible');
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(2);

        // That failure happened while visible: a quick tab switch doesn't skip
        // the backoff, even if an on-demand getToken() fails while hidden.
        setVisibility('hidden');
        await getToken(appCheck, true);
        expect(providerGetToken).toHaveBeenCalledTimes(3);
        setVisibility('visible');
        await vi.advanceTimersByTimeAsync(1000);
        expect(providerGetToken).toHaveBeenCalledTimes(3);
      });

      it('re-arms a drifted refresh timer after partial sleep so it still fires before expiry', async () => {
        vi.useFakeTimers({ now: 0 });
        // Issued at 0, expires at 60 min: refresh scheduled for 35 min.
        storageReadStub.mockResolvedValue({
          token: 'cached-token',
          issuedAtTimeMillis: 0,
          expireTimeMillis: oneHour
        });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockImplementation(async () => freshToken());
        initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
        await getStateReference(app).cachedTokenPromise;
        await vi.advanceTimersByTimeAsync(60 * 1000); // t = 1 min; 34 min left

        // Laptop sleeps 30 min: wall clock is t = 31 min, timer would fire at 65 min.
        setVisibility('hidden');
        vi.setSystemTime(Date.now() + 30 * 60 * 1000);
        setVisibility('visible');

        // Re-armed for the remaining 4 min -> fires at t = 35 min, not t = 65 min.
        await vi.advanceTimersByTimeAsync(4 * 60 * 1000 - 1);
        expect(providerGetToken).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(providerGetToken).toHaveBeenCalledTimes(1);
      });

      it('allows re-entrant getToken() inside onTokenChanged onError and onNext without re-joining the finished exchange', async () => {
        vi.useFakeTimers({ now: 0 });
        const { appCheck, providerGetToken } = await setUpExpiredToken();
        const retryDeferred = new Deferred<AppCheckTokenInternal>();
        providerGetToken
          .mockRejectedValueOnce(networkError())
          .mockReturnValueOnce(retryDeferred.promise)
          .mockResolvedValueOnce(freshToken('after-next-force'));

        let retryPromise: Promise<AppCheckTokenResult> | undefined;
        let forcePromise: Promise<AppCheckTokenResult> | undefined;
        let forcedOnce = false;
        addTokenListener(
          appCheck,
          ListenerType.EXTERNAL,
          result => {
            if (!forcedOnce && result.token === 'after-error-retry') {
              forcedOnce = true;
              forcePromise = getToken(appCheck, true);
            }
          },
          () => {
            retryPromise = getToken(appCheck);
          }
        );

        const initial = await getToken(appCheck);
        expect(initial.error).toBeDefined();
        expect(retryPromise).toBeDefined();

        retryDeferred.resolve(freshToken('after-error-retry'));
        expect(await retryPromise).toEqual({ token: 'after-error-retry' });
        expect(forcePromise).toBeDefined();
        expect(await forcePromise).toEqual({ token: 'after-next-force' });
        expect(providerGetToken).toHaveBeenCalledTimes(3);
      });

      it('visible -> hidden -> visible during a failing exchange preserves backoff, while online retries (except 403 lockout)', async () => {
        vi.useFakeTimers({ now: 0 });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const pending1 = new Deferred<AppCheckTokenInternal>();
        const pending2 = new Deferred<AppCheckTokenInternal>();
        const pending3 = new Deferred<AppCheckTokenInternal>();
        const pending4 = new Deferred<AppCheckTokenInternal>();
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockReturnValueOnce(pending1.promise)
          .mockReturnValueOnce(pending2.promise)
          .mockReturnValueOnce(pending3.promise)
          .mockReturnValueOnce(pending4.promise)
          .mockResolvedValue(freshToken());

        initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
        await getStateReference(app).cachedTokenPromise;
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(1);

        // Tab switch (visible -> hidden -> visible) mid-exchange must NOT skip 30 s backoff.
        setVisibility('hidden');
        setVisibility('visible');
        pending1.reject(networkError());
        await vi.advanceTimersByTimeAsync(29_999);
        expect(providerGetToken).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(providerGetToken).toHaveBeenCalledTimes(2);

        // Browser fires `online` mid-exchange -> retries right away when unthrottled.
        setOnline(true);
        pending2.reject(networkError());
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(3);

        // `online` mid-exchange on a 5 s 401 throttle honors allowRequestsAfter.
        setOnline(true);
        pending3.reject(
          ERROR_FACTORY.create(AppCheckError.INITIAL_THROTTLE, {
            time: '5s',
            httpStatus: 401,
            allowRequestsAfter: Date.now() + 5000
          })
        );
        await vi.advanceTimersByTimeAsync(5000);
        expect(providerGetToken).toHaveBeenCalledTimes(3);
        await vi.advanceTimersByTimeAsync(1);
        expect(providerGetToken).toHaveBeenCalledTimes(4);

        // `online` mid-exchange on a 24 h 403 lockout does NOT call start() or fire early.
        setOnline(true);
        pending4.reject(
          ERROR_FACTORY.create(AppCheckError.INITIAL_THROTTLE, {
            time: '1d',
            httpStatus: 403,
            allowRequestsAfter: Date.now() + 24 * oneHour
          })
        );
        await vi.advanceTimersByTimeAsync(24 * oneHour);
        expect(providerGetToken).toHaveBeenCalledTimes(4);
        await vi.advanceTimersByTimeAsync(1);
        expect(providerGetToken).toHaveBeenCalledTimes(5);
        expect(getStateReference(app).token?.token).toBe('fresh-token');
      });

      it('online while hidden during a failing exchange does not corrupt wasLastFailureWhenHiddenOrOffline', async () => {
        vi.useFakeTimers({ now: 0 });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const pending1 = new Deferred<AppCheckTokenInternal>();
        const pending2 = new Deferred<AppCheckTokenInternal>();
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockReturnValueOnce(pending1.promise)
          .mockReturnValueOnce(pending2.promise);

        setVisibility('hidden');
        initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
        await getStateReference(app).cachedTokenPromise;
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(1);

        // `online` fires while tab stays hidden; stale gen-1 failure triggers
        // start() (gen-2) and must not overwrite wasLastFailureWhenHiddenOrOffline.
        setOnline(true);
        pending1.reject(networkError());
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(2);
        expect(getStateReference(app).wasLastFailureWhenHiddenOrOffline).toBe(
          false
        );

        pending2.resolve(freshToken());
        await vi.advanceTimersByTimeAsync(0);
      });

      it('adopting another tab token from IndexedDB while locally throttled does not wake refresher early', async () => {
        vi.useFakeTimers({ now: 0 });
        stubGetRecaptchaToken();
        let exchangeCalls = 0;
        vi.spyOn(client, 'exchangeToken').mockImplementation(async () => {
          exchangeCalls++;
          if (exchangeCalls === 1) {
            throw ERROR_FACTORY.create(AppCheckError.FETCH_STATUS_ERROR, {
              httpStatus: 403
            });
          }
          return freshToken('after-lockout');
        });
        const warnStub = vi.spyOn(logger, 'warn').mockImplementation(() => {});

        const appCheck = initializeAppCheck(app, {
          provider: new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY),
          isTokenAutoRefreshEnabled: true
        }) as AppCheckService;
        await getStateReference(app).cachedTokenPromise;
        await vi.advanceTimersByTimeAsync(0);
        expect(exchangeCalls).toBe(1);
        warnStub.mockClear();

        // Another tab stores a valid token with only 2 minutes left (already due).
        storageReadStub.mockResolvedValue({
          token: 'other-tab-due',
          issuedAtTimeMillis: Date.now() - 58 * 60 * 1000,
          expireTimeMillis: Date.now() + 2 * 60 * 1000
        });
        const adopted = await getToken(appCheck, false);
        expect(adopted).toEqual({ token: 'other-tab-due' });

        // Refresher must NOT wake at 0 ms or 35 min into local THROTTLED.
        await vi.advanceTimersByTimeAsync(60 * 60 * 1000);
        expect(exchangeCalls).toBe(1);
        expect(warnStub).not.toHaveBeenCalled();

        // Still recovers automatically after the 24 h lockout expires.
        storageReadStub.mockResolvedValue(undefined);
        await vi.advanceTimersByTimeAsync(23 * oneHour + 10);
        expect(exchangeCalls).toBe(2);
        expect(getStateReference(app).token?.token).toBe('after-lockout');
      });

      it('on-demand 403 throttle pushes out an already-sleeping refresher timer', async () => {
        vi.useFakeTimers({ now: 0 });
        stubGetRecaptchaToken();
        storageReadStub.mockResolvedValue(freshToken('initial-valid'));
        let exchangeCalls = 0;
        vi.spyOn(client, 'exchangeToken').mockImplementation(async () => {
          exchangeCalls++;
          if (exchangeCalls === 1) {
            throw ERROR_FACTORY.create(AppCheckError.FETCH_STATUS_ERROR, {
              httpStatus: 403
            });
          }
          return freshToken('recovered');
        });
        const warnStub = vi.spyOn(logger, 'warn').mockImplementation(() => {});

        const appCheck = initializeAppCheck(app, {
          provider: new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY),
          isTokenAutoRefreshEnabled: true
        }) as AppCheckService;
        await getStateReference(app).cachedTokenPromise;
        // Refresher is sleeping until t = 35 min.
        await vi.advanceTimersByTimeAsync(30 * 60 * 1000);

        // At t = 30 min, an on-demand forceRefresh hits a 24 h 403 lockout.
        const forced = await getToken(appCheck, true);
        expect(forced.internalError).toBeDefined();
        expect(exchangeCalls).toBe(1);
        warnStub.mockClear();

        // At t = 35 min (and past it), the sleeping refresher must NOT fire early.
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
        expect(exchangeCalls).toBe(1);
        expect(warnStub).not.toHaveBeenCalled();

        // Resumes once the 24 h lockout from t = 30 min elapses.
        storageReadStub.mockResolvedValue(undefined);
        await vi.advanceTimersByTimeAsync(24 * oneHour);
        expect(exchangeCalls).toBe(2);
      });

      it('does not call provider if auto-refresh is disabled or browser goes offline during pre-refresh IDB read', async () => {
        vi.useFakeTimers({ now: 0 });
        storageReadStub.mockResolvedValue({
          token: 'due-token',
          issuedAtTimeMillis: 0,
          expireTimeMillis: 2 * 60 * 1000
        });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockResolvedValue(freshToken());
        const appCheck = initializeAppCheck(app, {
          provider,
          isTokenAutoRefreshEnabled: true
        }) as AppCheckService;
        await getStateReference(app).cachedTokenPromise;

        // Hold the refresher's pre-refresh IDB read, then disable auto-refresh.
        const preRefreshRead1 = new Deferred<
          AppCheckTokenInternal | undefined
        >();
        storageReadStub.mockReturnValueOnce(preRefreshRead1.promise);
        await vi.advanceTimersByTimeAsync(0);
        setTokenAutoRefreshEnabled(appCheck, false);
        preRefreshRead1.resolve(undefined);
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).not.toHaveBeenCalled();

        // Re-enable auto-refresh, hold pre-refresh IDB read again, then go offline.
        const preRefreshRead2 = new Deferred<
          AppCheckTokenInternal | undefined
        >();
        storageReadStub.mockReturnValueOnce(preRefreshRead2.promise);
        setTokenAutoRefreshEnabled(appCheck, true);
        await vi.advanceTimersByTimeAsync(0);
        setOnline(false);
        preRefreshRead2.resolve(undefined);
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).not.toHaveBeenCalled();
      });

      it('stops the refresher instead of spinning if navigator.onLine turns false without an offline event', async () => {
        vi.useFakeTimers({ now: 0 });
        storageReadStub.mockResolvedValue({
          token: 'cached-1h',
          issuedAtTimeMillis: 0,
          expireTimeMillis: oneHour
        });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockImplementation(async () => freshToken('resumed-token'));
        initializeAppCheck(app, {
          provider,
          isTokenAutoRefreshEnabled: true
        });
        await getStateReference(app).cachedTokenPromise;
        storageReadStub.mockClear();

        // Case 1: navigator.onLine flips false without an offline event before
        // the 35 min refresh fires. Refresher stops with 0 IDB reads and 0 loops.
        const onLineSpy = vi
          .spyOn(Navigator.prototype, 'onLine', 'get')
          .mockReturnValue(false);
        await vi.advanceTimersByTimeAsync(35 * 60 * 1000 + 100);
        expect(storageReadStub).not.toHaveBeenCalled();
        expect(providerGetToken).not.toHaveBeenCalled();
        expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(false);

        // Case 2: navigator.onLine flips false without an offline event while
        // the pre-refresh IDB read is in flight. Refresher stops after that one
        // read instead of spinning in a 0 ms loop.
        onLineSpy.mockReturnValue(true);
        const midRead = new Deferred<AppCheckTokenInternal | undefined>();
        storageReadStub.mockReturnValueOnce(midRead.promise);
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(0);
        expect(storageReadStub).toHaveBeenCalledTimes(1);

        onLineSpy.mockReturnValue(false);
        midRead.resolve(undefined);
        await vi.advanceTimersByTimeAsync(100);
        expect(storageReadStub).toHaveBeenCalledTimes(1);
        expect(providerGetToken).not.toHaveBeenCalled();
        expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(false);

        // Returning online resumes proactive refresh and fetches a fresh token.
        setOnline(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(1);
        expect(getStateReference(app).token?.token).toBe('resumed-token');
      });

      it('deleteApp() during forceRefresh or slow storage write returns app-deleted even with a valid token in memory', async () => {
        vi.useFakeTimers({ now: 0 });
        const errorLogSpy = vi
          .spyOn(logger, 'error')
          .mockImplementation(() => {});

        // Case 1: deleteApp() during in-flight forceRefresh with valid token in memory.
        const tempApp1 = getFullApp('delete-mid-force');
        storageReadStub.mockResolvedValueOnce(freshToken('valid-1h'));
        const provider1 = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        vi.spyOn(provider1, 'getToken').mockReturnValue(
          new Deferred<AppCheckTokenInternal>().promise
        );
        const appCheck1 = initializeAppCheck(tempApp1, {
          provider: provider1
        }) as AppCheckService;
        await getStateReference(tempApp1).cachedTokenPromise;

        const forceCall = getToken(appCheck1, true, true);
        await vi.advanceTimersByTimeAsync(0);
        await deleteApp(tempApp1);
        const res1 = await forceCall;
        expect(res1.token).toBe(formatDummyToken(defaultTokenErrorData));
        expect((res1.error as FirebaseError)?.code).toBe(
          'appCheck/app-deleted'
        );
        expect(res1.internalError).toBeUndefined();
        expect(errorLogSpy).not.toHaveBeenCalled();

        // Case 2: deleteApp() during slow writeTokenToStorage unblocks caller immediately.
        const tempApp2 = getFullApp('delete-mid-write');
        const hungWrite = new Deferred<void>();
        storageReadStub.mockResolvedValueOnce(undefined);
        storageWriteStub.mockReturnValueOnce(hungWrite.promise);
        const provider2 = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        vi.spyOn(provider2, 'getToken').mockResolvedValue(
          freshToken('mid-write-tok')
        );
        const appCheck2 = initializeAppCheck(tempApp2, {
          provider: provider2
        }) as AppCheckService;
        await getStateReference(tempApp2).cachedTokenPromise;

        const writeCall = getToken(appCheck2);
        await vi.advanceTimersByTimeAsync(0);
        await deleteApp(tempApp2);
        const res2 = await writeCall;
        expect(res2.token).toBe(formatDummyToken(defaultTokenErrorData));
        expect((res2.error as FirebaseError)?.code).toBe(
          'appCheck/app-deleted'
        );
        expect(res2.internalError).toBeUndefined();

        // getLimitedUseToken() also rejects with app-deleted during/after teardown.
        await expect(getLimitedUseToken(appCheck2)).rejects.toMatchObject({
          code: 'appCheck/app-deleted'
        });
      });

      it('addTokenListener() does not fire its immediate microtask if removed or deleted in the same tick', async () => {
        vi.useFakeTimers({ now: 0 });
        storageReadStub.mockResolvedValue(freshToken('valid-now'));
        const tempApp = getFullApp('unsub-same-tick');
        const appCheck = initializeAppCheck(tempApp, {
          provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
        }) as AppCheckService;
        await getStateReference(tempApp).cachedTokenPromise;

        const listener1 = vi.fn();
        addTokenListener(appCheck, ListenerType.INTERNAL, listener1);
        removeTokenListener(tempApp, listener1);

        const listener2 = vi.fn();
        addTokenListener(appCheck, ListenerType.INTERNAL, listener2);
        await deleteApp(tempApp);

        await vi.advanceTimersByTimeAsync(0);
        expect(listener1).not.toHaveBeenCalled();
        expect(listener2).not.toHaveBeenCalled();
      });

      it('visibilitychange and setTokenAutoRefreshEnabled(true) during pending startup read do not start an exchange while offline', async () => {
        vi.useFakeTimers({ now: 0 });
        const startupRead = new Deferred<AppCheckTokenInternal | undefined>();
        storageReadStub.mockReturnValueOnce(startupRead.promise);

        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockResolvedValue(freshToken());
        const appCheck = initializeAppCheck(app, {
          provider,
          isTokenAutoRefreshEnabled: false
        }) as AppCheckService;
        addTokenListener(appCheck, ListenerType.INTERNAL, () => {});

        // Enable auto-refresh and fire visibilitychange while startup IDB is pending,
        // then go offline before startup IDB resolves.
        setTokenAutoRefreshEnabled(appCheck, true);
        setVisibility('hidden');
        setVisibility('visible');
        setOnline(false);

        startupRead.resolve(undefined);
        await vi.advanceTimersByTimeAsync(1000);
        expect(providerGetToken).not.toHaveBeenCalled();
        expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(false);
      });

      it('addTokenListener() during a slow storage write receives the new token only once', async () => {
        vi.useFakeTimers({ now: 0 });
        const slowWrite = new Deferred<void>();
        storageWriteStub.mockReturnValueOnce(slowWrite.promise);
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        vi.spyOn(provider, 'getToken').mockResolvedValue(freshToken('dup-tok'));
        const appCheck = initializeAppCheck(app, {
          provider
        }) as AppCheckService;
        await getStateReference(app).cachedTokenPromise;

        const call = getToken(appCheck);
        await vi.advanceTimersByTimeAsync(0);

        const lateListener = vi.fn();
        addTokenListener(appCheck, ListenerType.INTERNAL, lateListener);
        slowWrite.resolve();
        await call;
        await vi.advanceTimersByTimeAsync(0);

        expect(lateListener).toHaveBeenCalledTimes(1);
        expect(lateListener).toHaveBeenCalledWith({ token: 'dup-tok' });
      });

      it('forgets an event that arrived during an exchange once that exchange succeeds', async () => {
        vi.useFakeTimers({ now: 0 });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const pending = new Deferred<AppCheckTokenInternal>();
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockReturnValueOnce(pending.promise)
          .mockRejectedValue(networkError());

        setVisibility('hidden');
        initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
        await getStateReference(app).cachedTokenPromise;
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(1);

        // Browser fires online during the exchange, which then succeeds with a short TTL.
        setOnline(true);
        pending.resolve({
          token: 'short-token',
          issuedAtTimeMillis: Date.now(),
          expireTimeMillis: Date.now() + 10 * 60 * 1000
        });
        await vi.advanceTimersByTimeAsync(0);

        // When the next scheduled refresh fails at 5 min, it backs off 30 s
        // rather than retrying immediately.
        await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
        expect(providerGetToken).toHaveBeenCalledTimes(2);
        await vi.advanceTimersByTimeAsync(1000);
        expect(providerGetToken).toHaveBeenCalledTimes(2);
      });

      it('cleans up listeners, refresher, and in-flight exchanges during deleteApp() teardown', async () => {
        vi.useFakeTimers({ now: 0 });
        const winRemoveSpy = vi.spyOn(window, 'removeEventListener');
        const startupRead = new Deferred<AppCheckTokenInternal | undefined>();
        storageReadStub.mockReturnValueOnce(startupRead.promise);

        const tempApp = getFullApp('delete-teardown-test');
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const neverSettling = new Deferred<AppCheckTokenInternal>();
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockReturnValue(neverSettling.promise);
        const appCheck = initializeAppCheck(tempApp, {
          provider,
          isTokenAutoRefreshEnabled: true
        }) as AppCheckService;
        const listener = vi.fn();
        addTokenListener(appCheck, ListenerType.INTERNAL, listener);

        const inFlightCall = getToken(appCheck, true);
        await vi.advanceTimersByTimeAsync(0);
        expect(getStateReference(tempApp).inFlightExchange).toBeDefined();

        // Simulate AppCheckService._delete() before app.isDeleted flips.
        await appCheck._delete();
        const cancelled = await inFlightCall;
        expect((cancelled.error as FirebaseError)?.code).toBe(
          'appCheck/app-deleted'
        );
        expect(winRemoveSpy).toHaveBeenCalledWith(
          'online',
          expect.any(Function)
        );
        expect(getStateReference(tempApp).tokenRefresher).toBeUndefined();
        expect(getStateReference(tempApp).inFlightExchange).toBeUndefined();

        // getToken() during teardown does not start a new exchange or refresher.
        const duringDelete = await getToken(appCheck);
        expect((duringDelete.error as FirebaseError)?.code).toBe(
          'appCheck/app-deleted'
        );
        expect(providerGetToken).toHaveBeenCalledTimes(1);

        // Late exchange and late startup IDB results write nothing and notify nobody.
        neverSettling.resolve(freshToken('late-exchange'));
        startupRead.resolve(freshToken('late-startup'));
        await vi.advanceTimersByTimeAsync(0);
        expect(storageWriteStub).not.toHaveBeenCalled();
        expect(listener).not.toHaveBeenCalled();
        expect(vi.getTimerCount()).toBe(0);

        await deleteApp(tempApp);
      });

      it('retries immediately when returning visible mid-exchange after hidden backoff, but keeps backoff on hidden -> visible -> hidden', async () => {
        vi.useFakeTimers({ now: 0 });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const hiddenHanging = new Deferred<AppCheckTokenInternal>();
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          // 6 failures build hidden backoff to 16 min (30, 60, 120, 240, 480, 960 s).
          .mockRejectedValueOnce(networkError())
          .mockRejectedValueOnce(networkError())
          .mockRejectedValueOnce(networkError())
          .mockRejectedValueOnce(networkError())
          .mockRejectedValueOnce(networkError())
          .mockRejectedValueOnce(networkError())
          // 7th attempt starts while hidden, then hangs while user returns visible.
          .mockReturnValueOnce(hiddenHanging.promise)
          .mockResolvedValueOnce(freshToken('recovered-on-visible'));

        setVisibility('hidden');
        initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
        await getStateReference(app).cachedTokenPromise;

        // 0 + 30 + 60 + 120 + 240 + 480 + 960 = 1890 s triggers attempt 7.
        await vi.advanceTimersByTimeAsync(1890 * 1000);
        expect(providerGetToken).toHaveBeenCalledTimes(7);

        // User switches back to the tab while attempt 7 is still in flight.
        setVisibility('visible');
        hiddenHanging.reject(networkError());
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(8);
        expect(getStateReference(app).token?.token).toBe(
          'recovered-on-visible'
        );

        // Second app: hidden -> visible -> hidden mid-exchange must NOT reset
        // backoff while hidden, and still recovers once truly visible again.
        const tempApp = getFullApp('hidden-visible-hidden');
        const provider2 = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const midAttempt = new Deferred<AppCheckTokenInternal>();
        const provider2GetToken = vi
          .spyOn(provider2, 'getToken')
          .mockRejectedValueOnce(networkError())
          .mockReturnValueOnce(midAttempt.promise)
          .mockResolvedValueOnce(freshToken('recovered-later'));

        setVisibility('hidden');
        initializeAppCheck(tempApp, {
          provider: provider2,
          isTokenAutoRefreshEnabled: true
        });
        await getStateReference(tempApp).cachedTokenPromise;
        // Attempt 1 fails (30 s wait), attempt 2 starts at 30 s and hangs.
        await vi.advanceTimersByTimeAsync(30 * 1000);
        expect(provider2GetToken).toHaveBeenCalledTimes(2);

        // Brief switch to visible then back to hidden before attempt 2 fails.
        setVisibility('visible');
        setVisibility('hidden');
        midAttempt.reject(networkError());
        await vi.advanceTimersByTimeAsync(1000);
        expect(provider2GetToken).toHaveBeenCalledTimes(2);
        expect(
          getStateReference(tempApp).wasLastFailureWhenHiddenOrOffline
        ).toBe(true);

        // Returning visible for real retries right away.
        setVisibility('visible');
        await vi.advanceTimersByTimeAsync(0);
        expect(provider2GetToken).toHaveBeenCalledTimes(3);
        expect(getStateReference(tempApp).token?.token).toBe('recovered-later');
        await deleteApp(tempApp);
      });

      it('online event after a visible wake-up failure retries immediately while still honoring throttles and non-due tokens', async () => {
        vi.useFakeTimers({ now: 0 });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockRejectedValueOnce(networkError())
          .mockImplementationOnce(async () => freshToken('after-online'));

        // Visible + navigator.onLine true, but network fails on wake -> 30 s wait.
        initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
        await getStateReference(app).cachedTokenPromise;
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(1);
        expect(getStateReference(app).wasLastFailureWhenHiddenOrOffline).toBe(
          false
        );

        // 100 ms later, browser fires `online`: retries immediately instead of waiting 30 s.
        await vi.advanceTimersByTimeAsync(100);
        setOnline(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(2);
        expect(getStateReference(app).token?.token).toBe('after-online');

        // With a valid non-due token (due in 35 min), `online` at 10 min does not exchange early.
        await vi.advanceTimersByTimeAsync(10 * 60 * 1000);
        setOnline(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(2);

        // Active server throttle (401 5 s) is still honored when `online` fires.
        const tempApp = getFullApp('online-throttle-check');
        const provider2 = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const provider2GetToken = vi
          .spyOn(provider2, 'getToken')
          .mockRejectedValueOnce(
            ERROR_FACTORY.create(AppCheckError.INITIAL_THROTTLE, {
              time: '5s',
              httpStatus: 401,
              allowRequestsAfter: Date.now() + 5000
            })
          )
          .mockImplementationOnce(async () => freshToken('after-5s'));

        initializeAppCheck(tempApp, {
          provider: provider2,
          isTokenAutoRefreshEnabled: true
        });
        await getStateReference(tempApp).cachedTokenPromise;
        await vi.advanceTimersByTimeAsync(0);
        expect(provider2GetToken).toHaveBeenCalledTimes(1);

        setOnline(true);
        await vi.advanceTimersByTimeAsync(5000);
        expect(provider2GetToken).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(provider2GetToken).toHaveBeenCalledTimes(2);
        await deleteApp(tempApp);
      });

      it('proactive refresh with no token in memory respects disable, offline, and active throttle after pre-refresh IDB read', async () => {
        vi.useFakeTimers({ now: 0 });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockImplementation(async () => freshToken('should-not-fire-early'));
        const appCheck = initializeAppCheck(app, {
          provider,
          isTokenAutoRefreshEnabled: true
        }) as AppCheckService;
        await getStateReference(app).cachedTokenPromise;

        // 1. Auto-refresh disabled while pre-refresh IDB read is pending.
        const idb1 = new Deferred<AppCheckTokenInternal | undefined>();
        storageReadStub.mockReturnValueOnce(idb1.promise);
        await vi.advanceTimersByTimeAsync(0);
        setTokenAutoRefreshEnabled(appCheck, false);
        idb1.resolve(undefined);
        await vi.advanceTimersByTimeAsync(100);
        expect(providerGetToken).not.toHaveBeenCalled();

        // 2. navigator.onLine turns false (no offline event) mid-IDB read.
        const idb2 = new Deferred<AppCheckTokenInternal | undefined>();
        storageReadStub.mockReturnValueOnce(idb2.promise);
        setTokenAutoRefreshEnabled(appCheck, true);
        await vi.advanceTimersByTimeAsync(0);
        const onLineSpy = vi
          .spyOn(Navigator.prototype, 'onLine', 'get')
          .mockReturnValue(false);
        idb2.resolve(undefined);
        await vi.advanceTimersByTimeAsync(100);
        expect(providerGetToken).not.toHaveBeenCalled();
        expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(false);

        // 3. Throttle arriving while pre-refresh IDB read is pending: adopts a
        // valid-but-due IDB token without hitting the provider before
        // allowRequestsAfter elapses.
        onLineSpy.mockReturnValue(true);
        const listener = vi.fn();
        addTokenListener(appCheck, ListenerType.INTERNAL, listener);
        const idb3 = new Deferred<AppCheckTokenInternal | undefined>();
        storageReadStub.mockReturnValueOnce(idb3.promise);
        window.dispatchEvent(new Event('online'));
        await vi.advanceTimersByTimeAsync(0);
        getStateReference(app).allowRequestsAfter = Date.now() + 60 * 1000;
        idb3.resolve({
          token: 'adopted-due-token',
          issuedAtTimeMillis: Date.now() - 58 * 60 * 1000,
          expireTimeMillis: Date.now() + 2 * 60 * 1000
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(listener).toHaveBeenCalledWith({ token: 'adopted-due-token' });
        expect(providerGetToken).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(60 * 1000);
        expect(providerGetToken).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(providerGetToken).toHaveBeenCalledTimes(1);
      });

      it('ignores stale refresher generation when offline -> online restarts during pre-refresh IDB read', async () => {
        vi.useFakeTimers({ now: 0 });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockImplementation(async () => freshToken('gen2-token'));
        initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
        await getStateReference(app).cachedTokenPromise;

        const idbGen1 = new Deferred<AppCheckTokenInternal | undefined>();
        const idbGen2 = new Deferred<AppCheckTokenInternal | undefined>();
        storageReadStub
          .mockReturnValueOnce(idbGen1.promise)
          .mockReturnValueOnce(idbGen2.promise);

        await vi.advanceTimersByTimeAsync(0);
        expect(storageReadStub).toHaveBeenCalledTimes(2); // startup + gen 1

        // Restart refresher via offline -> online while gen 1 is mid-IDB read.
        setOnline(false);
        setOnline(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(storageReadStub).toHaveBeenCalledTimes(3); // + gen 2

        // Resolving stale gen 1 must not start an exchange.
        idbGen1.resolve(undefined);
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).not.toHaveBeenCalled();

        // Resolving current gen 2 runs one exchange.
        idbGen2.resolve(undefined);
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(1);
        expect(getStateReference(app).token?.token).toBe('gen2-token');
      });

      it('stops refresher via retryPolicy when navigator.onLine turns false mid-exchange without an offline event', async () => {
        vi.useFakeTimers({ now: 0 });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const pending = new Deferred<AppCheckTokenInternal>();
        const providerGetToken = vi
          .spyOn(provider, 'getToken')
          .mockReturnValueOnce(pending.promise)
          .mockImplementationOnce(async () => freshToken('back-online'));
        initializeAppCheck(app, { provider, isTokenAutoRefreshEnabled: true });
        await getStateReference(app).cachedTokenPromise;
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(1);

        // Flip navigator.onLine false without firing `offline`, then fail exchange.
        vi.spyOn(Navigator.prototype, 'onLine', 'get').mockReturnValue(false);
        pending.reject(networkError());
        await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
        expect(providerGetToken).toHaveBeenCalledTimes(1);
        expect(getStateReference(app).tokenRefresher?.isRunning()).toBe(false);
        expect(getStateReference(app).wasLastFailureWhenHiddenOrOffline).toBe(
          false
        );

        // Returning online resumes immediately.
        setOnline(true);
        await vi.advanceTimersByTimeAsync(0);
        expect(providerGetToken).toHaveBeenCalledTimes(2);
        expect(getStateReference(app).token?.token).toBe('back-online');
      });

      it('prefers newer valid state.token over an expired local token when forceRefresh fails', async () => {
        vi.useFakeTimers({ now: 0 });
        storageReadStub.mockResolvedValue({
          token: 'expiring-soon',
          issuedAtTimeMillis: 0,
          expireTimeMillis: 10 * 1000
        });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const pending = new Deferred<AppCheckTokenInternal>();
        vi.spyOn(provider, 'getToken').mockReturnValueOnce(pending.promise);
        const appCheck = initializeAppCheck(app, {
          provider
        }) as AppCheckService;
        await getStateReference(app).cachedTokenPromise;

        const forceCall = getToken(appCheck, true);
        await vi.advanceTimersByTimeAsync(20 * 1000);
        // Local `token` captured at entry is now expired, but state.token is updated.
        updateToken(app, freshToken('newer-valid-token'), {
          fromExchange: false
        });
        pending.reject(networkError());

        const res = await forceCall;
        expect(res.token).toBe('newer-valid-token');
        expect(res.error).toBeUndefined();
        expect(res.internalError).toBeDefined();
      });

      it('post-startup getToken(false) does not clobber a shorter-TTL concurrent forceRefresh, and deleted apps ignore addTokenListener/registerEventListeners', async () => {
        vi.useFakeTimers({ now: 0 });
        const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        vi.spyOn(provider, 'getToken').mockResolvedValueOnce({
          token: 'fresh-short-ttl',
          issuedAtTimeMillis: 0,
          expireTimeMillis: 10 * 60 * 1000
        });
        const appCheck = initializeAppCheck(app, {
          provider
        }) as AppCheckService;
        await getStateReference(app).cachedTokenPromise;

        // Start getToken(false) which awaits post-startup IDB read.
        const slowRead = new Deferred<AppCheckTokenInternal | undefined>();
        storageReadStub.mockReturnValueOnce(slowRead.promise);
        const normalCall = getToken(appCheck, false);

        // Meanwhile forceRefresh mints a fresh shorter-TTL token into state.token.
        const forced = await getToken(appCheck, true);
        expect(forced).toEqual({ token: 'fresh-short-ttl' });

        // Slow IDB read returns an older token with a later expiry; must not clobber.
        slowRead.resolve({
          token: 'stale-long-ttl',
          issuedAtTimeMillis: -oneHour,
          expireTimeMillis: 2 * oneHour
        });
        expect(await normalCall).toEqual({ token: 'fresh-short-ttl' });
        expect(getStateReference(app).token?.token).toBe('fresh-short-ttl');

        // Startup cachedTokenPromise must not resurrect a pre-forceRefresh token
        // after an explicit forceRefresh minted and expired a shorter token.
        const tempApp = getFullApp('no-resurrect-startup');
        const startupRead = new Deferred<AppCheckTokenInternal | undefined>();
        storageReadStub.mockReturnValueOnce(startupRead.promise);
        const provider2 = new ReCaptchaV3Provider(FAKE_SITE_KEY);
        const provider2GetToken = vi
          .spyOn(provider2, 'getToken')
          .mockResolvedValueOnce({
            token: 'forced-6m',
            issuedAtTimeMillis: 0,
            expireTimeMillis: 6 * 60 * 1000
          })
          .mockImplementationOnce(async () => freshToken('post-expiry-fresh'));
        const appCheck2 = initializeAppCheck(tempApp, {
          provider: provider2
        }) as AppCheckService;
        const waitingOnStartup = getToken(appCheck2, false);
        expect(await getToken(appCheck2, true)).toEqual({ token: 'forced-6m' });

        await vi.advanceTimersByTimeAsync(7 * 60 * 1000);
        startupRead.resolve({
          token: 'old-startup-2h',
          issuedAtTimeMillis: -oneHour,
          expireTimeMillis: 2 * oneHour
        });
        expect(await waitingOnStartup).toEqual({ token: 'post-expiry-fresh' });
        expect(provider2GetToken).toHaveBeenCalledTimes(2);

        // Deleted app ignores addTokenListener and registerEventListeners.
        await appCheck2._delete();
        const afterDeleteListener = vi.fn();
        addTokenListener(appCheck2, ListenerType.INTERNAL, afterDeleteListener);
        registerEventListeners(appCheck2);
        expect(getStateReference(tempApp).tokenObservers).not.toContainEqual(
          expect.objectContaining({ next: afterDeleteListener })
        );
        expect(
          getStateReference(tempApp).eventListenersCleanup
        ).toBeUndefined();
        await deleteApp(tempApp);
      });
    });
  });
});
