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
  getFullApp,
  getFakeGreCAPTCHA,
  removegreCAPTCHAScriptsOnPage,
  FAKE_SITE_KEY
} from '../test/util';
import { Deferred } from '@firebase/util';
import * as utils from './util';
import {
  initializeV3,
  initializeEnterprise,
  getToken,
  GreCAPTCHARenderOption,
  GreCAPTCHATopLevel,
  RECAPTCHA_URL,
  RECAPTCHA_ENTERPRISE_URL
} from './recaptcha';
import {
  clearState,
  DEFAULT_STATE,
  getStateReference,
  setInitialState
} from './state';
import { initializeAppCheck } from './api';
import { logger } from './logger';
import { ReCaptchaEnterpriseProvider, ReCaptchaV3Provider } from './providers';

vi.mock('./util', { spy: true });

describe('recaptcha', () => {
  let app: FirebaseApp;

  beforeEach(() => {
    app = getFullApp();
    setInitialState(app, { ...DEFAULT_STATE });
  });

  afterEach(() => {
    clearState();
    removegreCAPTCHAScriptsOnPage();
    return deleteApp(app);
  });

  describe('initialize() - V3', () => {
    it('sets reCAPTCHAState', async () => {
      self.grecaptcha = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
      expect(getStateReference(app).reCAPTCHAState).toBe(undefined);
      await initializeV3(app, FAKE_SITE_KEY);
      expect(getStateReference(app).reCAPTCHAState?.initialized).toBeInstanceOf(
        Deferred
      );
    });

    it('loads reCAPTCHA script if it was not loaded already', async () => {
      const fakeRecaptcha = getFakeGreCAPTCHA();
      let count = 0;
      vi.spyOn(utils, 'getRecaptcha').mockImplementation(() => {
        count++;
        if (count === 1) {
          return undefined;
        }
        return fakeRecaptcha;
      });

      const srcSetter = vi.spyOn(HTMLScriptElement.prototype, 'src', 'set');
      const appendedScripts: HTMLScriptElement[] = [];
      const originalAppendChild = document.head.appendChild.bind(document.head);
      vi.spyOn(document.head, 'appendChild').mockImplementation(
        <T extends Node>(node: T): T => {
          if (node instanceof HTMLScriptElement) {
            appendedScripts.push(node);
            queueMicrotask(() => {
              node.onload?.(new Event('load'));
            });
            return node;
          }
          return originalAppendChild(node);
        }
      );

      expect(appendedScripts.length).toBe(0);
      await initializeV3(app, FAKE_SITE_KEY);
      expect(appendedScripts.length).toBe(1);
      expect(appendedScripts[0].src).toBe(RECAPTCHA_URL);
      if (typeof window.TrustedScriptURL !== 'undefined') {
        expect(srcSetter).toHaveBeenCalledWith(
          expect.any(window.TrustedScriptURL)
        );
      }
    });

    it('creates invisible widget', async () => {
      const grecaptchaFake = getFakeGreCAPTCHA();
      const renderStub = vi.spyOn(grecaptchaFake, 'render');
      self.grecaptcha = grecaptchaFake as GreCAPTCHATopLevel;

      await initializeV3(app, FAKE_SITE_KEY);

      expect(renderStub).toHaveBeenCalledWith(`fire_app_check_${app.name}`, {
        sitekey: FAKE_SITE_KEY,
        size: 'invisible',
        callback: expect.anything(),
        'error-callback': expect.anything()
      });

      expect(getStateReference(app).reCAPTCHAState?.widgetId).toBe(
        'fake_widget_1'
      );
    });

    it('falls back to documentElement when document.body is null', async () => {
      const divId = `fire_app_check_${app.name}`;
      document.getElementById(divId)?.remove();
      const bodySpy = vi
        .spyOn(document, 'body', 'get')
        .mockReturnValue(null as unknown as HTMLElement);
      self.grecaptcha = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;

      try {
        await initializeV3(app, FAKE_SITE_KEY);
      } finally {
        bodySpy.mockRestore();
      }

      const createdDiv = document.getElementById(divId);
      expect(createdDiv?.parentElement).toBe(document.documentElement);
      createdDiv?.remove();
    });
  });

  describe('initialize() - Enterprise', () => {
    it('sets reCAPTCHAState', async () => {
      self.grecaptcha = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
      expect(getStateReference(app).reCAPTCHAState).toBe(undefined);
      await initializeEnterprise(app, FAKE_SITE_KEY);
      expect(getStateReference(app).reCAPTCHAState?.initialized).toBeInstanceOf(
        Deferred
      );
    });

    it('loads reCAPTCHA script if it was not loaded already', async () => {
      const fakeRecaptcha = getFakeGreCAPTCHA();
      let count = 0;
      vi.spyOn(utils, 'getRecaptcha').mockImplementation(() => {
        count++;
        if (count === 1) {
          return undefined;
        }

        return fakeRecaptcha;
      });

      const srcSetter = vi.spyOn(HTMLScriptElement.prototype, 'src', 'set');
      const appendedScripts: HTMLScriptElement[] = [];
      const originalAppendChild = document.head.appendChild.bind(document.head);
      vi.spyOn(document.head, 'appendChild').mockImplementation(
        <T extends Node>(node: T): T => {
          if (node instanceof HTMLScriptElement) {
            appendedScripts.push(node);
            queueMicrotask(() => {
              node.onload?.(new Event('load'));
            });
            return node;
          }
          return originalAppendChild(node);
        }
      );

      expect(appendedScripts.length).toBe(0);
      await initializeEnterprise(app, FAKE_SITE_KEY);
      expect(appendedScripts.length).toBe(1);
      expect(appendedScripts[0].src).toBe(
        `${RECAPTCHA_ENTERPRISE_URL}?render=explicit`
      );
      if (typeof window.TrustedScriptURL !== 'undefined') {
        expect(srcSetter).toHaveBeenCalledWith(
          expect.any(window.TrustedScriptURL)
        );
      }
    });

    it('creates invisible widget', async () => {
      const grecaptchaFake = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
      const renderStub = vi.spyOn(grecaptchaFake.enterprise, 'render');
      self.grecaptcha = grecaptchaFake;

      await initializeEnterprise(app, FAKE_SITE_KEY);

      expect(renderStub).toHaveBeenCalledWith(`fire_app_check_${app.name}`, {
        sitekey: FAKE_SITE_KEY,
        size: 'invisible',
        callback: expect.anything(),
        'error-callback': expect.anything()
      });

      expect(getStateReference(app).reCAPTCHAState?.widgetId).toBe(
        'fake_widget_1'
      );
    });

    it('falls back to documentElement when document.body is null', async () => {
      const divId = `fire_app_check_${app.name}`;
      document.getElementById(divId)?.remove();
      const bodySpy = vi
        .spyOn(document, 'body', 'get')
        .mockReturnValue(null as unknown as HTMLElement);
      self.grecaptcha = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;

      try {
        await initializeEnterprise(app, FAKE_SITE_KEY);
      } finally {
        bodySpy.mockRestore();
      }

      const createdDiv = document.getElementById(divId);
      expect(createdDiv?.parentElement).toBe(document.documentElement);
      createdDiv?.remove();
    });
  });

  describe('getToken() - V3', () => {
    it('throws if AppCheck has not been activated yet', async () => {
      await expect(getToken(app)).rejects.toThrow(
        /appCheck\/use-before-activation/
      );
    });

    it('calls recaptcha.execute with correct widgetId', async () => {
      const grecaptchaFake = getFakeGreCAPTCHA();
      const executeStub = vi.spyOn(grecaptchaFake, 'execute');
      self.grecaptcha = grecaptchaFake as GreCAPTCHATopLevel;
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      await getToken(app);

      expect(executeStub).toHaveBeenCalledWith('fake_widget_1', {
        action: 'fire_app_check'
      });
    });

    it('resolves with token returned by recaptcha.execute', async () => {
      const grecaptchaFake = getFakeGreCAPTCHA();
      self.grecaptcha = grecaptchaFake as GreCAPTCHATopLevel;
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      const token = await getToken(app);

      expect(token).toBe('fake_recaptcha_token');
    });
  });

  describe('getToken() - Enterprise', () => {
    it('calls recaptcha.execute with correct widgetId', async () => {
      const grecaptchaFake = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
      const executeStub = vi.spyOn(grecaptchaFake.enterprise, 'execute');
      self.grecaptcha = grecaptchaFake;
      initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY)
      });
      await getToken(app);

      expect(executeStub).toHaveBeenCalledWith('fake_widget_1', {
        action: 'fire_app_check'
      });
    });

    it('resolves with token returned by recaptcha.execute', async () => {
      const grecaptchaFake = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
      self.grecaptcha = grecaptchaFake;
      initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY)
      });
      const token = await getToken(app);

      expect(token).toBe('fake_recaptcha_token');
    });
  });

  describe('getToken() - attempts given up on and stale callbacks', () => {
    // A grecaptcha whose execute() calls are settled by the test and whose
    // ready() callbacks can be held back, to stand in for a script that
    // loads late.
    function getControlledGreCAPTCHA(holdReady: boolean): {
      fake: GreCAPTCHATopLevel;
      executions: Array<Deferred<string>>;
      executeSpy: MockInstance;
      pendingReady: Array<() => void>;
      setHoldReady: (hold: boolean) => void;
      getRenderParams: () => GreCAPTCHARenderOption;
    } {
      const fake = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
      const pendingReady: Array<() => void> = [];
      let hold = holdReady;
      fake.ready = callback => {
        if (hold) {
          pendingReady.push(callback);
        } else {
          callback();
        }
      };
      let renderParams: GreCAPTCHARenderOption | undefined;
      vi.spyOn(fake, 'render').mockImplementation((_container, params) => {
        renderParams = params;
        return 'fake_widget_1';
      });
      const executions: Array<Deferred<string>> = [];
      const executeSpy = vi.spyOn(fake, 'execute').mockImplementation(() => {
        const execution = new Deferred<string>();
        executions.push(execution);
        return execution.promise;
      });
      return {
        fake,
        executions,
        executeSpy,
        pendingReady,
        setHoldReady: value => {
          hold = value;
          if (!hold) {
            pendingReady.splice(0).forEach(callback => callback());
          }
        },
        getRenderParams: () => renderParams!
      };
    }

    async function until(condition: () => boolean): Promise<void> {
      for (let i = 0; i < 100 && !condition(); i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      expect(condition()).toBe(true);
    }

    it('does not call execute for attempts given up on before the script initialised', async () => {
      const { fake, executeSpy, setHoldReady } = getControlledGreCAPTCHA(true);
      const readySpy = vi.spyOn(fake, 'ready');
      self.grecaptcha = fake;
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      const controllers = [
        new AbortController(),
        new AbortController(),
        new AbortController()
      ];
      const attempts = controllers.map(controller =>
        getToken(app, controller.signal)
      );
      controllers.forEach(controller => controller.abort());

      // The script finally loads.
      setHoldReady(false);
      const results = await Promise.allSettled(attempts);

      for (const result of results) {
        expect(result.status).toBe('rejected');
        expect((result as PromiseRejectedResult).reason.code).toBe(
          'appCheck/exchange-timeout'
        );
      }
      expect(executeSpy).not.toHaveBeenCalled();
      // Only the initialisation call: the abort check after the `initialized`
      // await stops the three attempts from calling ready().
      expect(readySpy).toHaveBeenCalledTimes(1);
    });

    it('does not call execute if the signal is aborted before ready fires', async () => {
      const { fake, executeSpy, pendingReady, setHoldReady } =
        getControlledGreCAPTCHA(false);
      self.grecaptcha = fake;
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      await getStateReference(app).reCAPTCHAState!.initialized.promise;
      setHoldReady(true);
      const controller = new AbortController();

      const attempt = getToken(app, controller.signal);
      await until(() => pendingReady.length === 1);
      controller.abort();
      setHoldReady(false);

      await expect(attempt).rejects.toMatchObject({
        code: 'appCheck/exchange-timeout'
      });
      expect(executeSpy).not.toHaveBeenCalled();
    });

    it('rejects immediately on abort during execute() and ignores a late no-callback resolution', async () => {
      const { fake, executions } = getControlledGreCAPTCHA(false);
      self.grecaptcha = fake;
      initializeAppCheck(app, {
        provider: new ReCaptchaV3Provider(FAKE_SITE_KEY)
      });
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});

      const controller = new AbortController();
      const attempt = getToken(app, controller.signal);
      await until(() => executions.length === 1);

      controller.abort();
      await expect(attempt).rejects.toMatchObject({
        code: 'appCheck/exchange-timeout'
      });

      // A late execute() resolution with no callback must not log a warning or
      // flip hasWarnedOnRejectedToken after the attempt was already aborted.
      executions[0].resolve('late-error-token');
      await Promise.resolve();
      expect(warnSpy).not.toHaveBeenCalled();
      expect(
        getStateReference(app).reCAPTCHAState?.hasWarnedOnRejectedToken
      ).toBeFalsy();
    });

    // B's execution starts while A's is still running. B fails, A's stale
    // success callback lands, and the provider must still reject B's
    // attestation without calling the exchange endpoint or throttling.
    async function runStaleSuccessScenario(
      settleB: (resolveB: () => void, fireCallbacks: () => void) => void
    ): Promise<void> {
      const { fake, executions, getRenderParams } =
        getControlledGreCAPTCHA(false);
      self.grecaptcha = fake;
      const provider = new ReCaptchaV3Provider(FAKE_SITE_KEY);
      initializeAppCheck(app, { provider });
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
      const exchangeBody = { token: 'app-check-token-c', ttl: '3600s' };
      const fetchSpy = vi
        .spyOn(window, 'fetch')
        .mockResolvedValue(
          new Response(JSON.stringify(exchangeBody), { status: 200 })
        );

      const first = provider.getToken();
      await until(() => executions.length === 1);
      const second = provider.getToken();
      await until(() => executions.length === 2);
      settleB(
        () => executions[1].resolve('attestation-b'),
        () => {
          getRenderParams()['error-callback']();
          getRenderParams().callback();
        }
      );

      await expect(second).rejects.toMatchObject({
        code: 'appCheck/recaptcha-error'
      });
      executions[0].resolve('attestation-a');
      await first.catch(() => {});
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(warnSpy).toHaveBeenCalledTimes(1);

      // Not throttled: the next attempt reaches the exchange endpoint.
      const third = provider.getToken();
      await until(() => executions.length === 3);
      getRenderParams().callback();
      executions[2].resolve('attestation-c');
      expect((await third).token).toBe('app-check-token-c');
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    }

    it('rejects the attestation when B errors, A succeeds late, then B resolves', async () => {
      await runStaleSuccessScenario((resolveB, fireCallbacks) => {
        fireCallbacks();
        resolveB();
      });
    });

    it('rejects the attestation when the callbacks land right after B resolves, before the provider checks', async () => {
      await runStaleSuccessScenario((resolveB, fireCallbacks) => {
        resolveB();
        // Queued without awaiting in between, so it runs before the
        // provider's continuation after the attestation.
        queueMicrotask(fireCallbacks);
      });
    });
  });

  describe('script loading errors and successCount tracking', () => {
    function getControlledProviderSetup(isEnterprise: boolean): {
      fake: GreCAPTCHATopLevel;
      executions: Array<Deferred<string>>;
      getRenderParams: () => GreCAPTCHARenderOption;
      provider: ReCaptchaV3Provider | ReCaptchaEnterpriseProvider;
    } {
      const fake = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
      const target = isEnterprise ? fake.enterprise : fake;
      let renderParams: GreCAPTCHARenderOption | undefined;
      vi.spyOn(target, 'render').mockImplementation((_container, params) => {
        renderParams = params;
        return 'fake_widget_1';
      });
      const executions: Array<Deferred<string>> = [];
      vi.spyOn(target, 'execute').mockImplementation(() => {
        const execution = new Deferred<string>();
        executions.push(execution);
        return execution.promise;
      });
      const provider = isEnterprise
        ? new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY)
        : new ReCaptchaV3Provider(FAKE_SITE_KEY);
      return {
        fake,
        executions,
        getRenderParams: () => renderParams!,
        provider
      };
    }

    async function until(condition: () => boolean): Promise<void> {
      for (let i = 0; i < 100 && !condition(); i++) {
        await new Promise(resolve => setTimeout(resolve, 0));
      }
      expect(condition()).toBe(true);
    }

    it.each([
      { name: 'V3', init: initializeV3, isEnterprise: false },
      { name: 'Enterprise', init: initializeEnterprise, isEnterprise: true }
    ])(
      'rejects on script.onerror and retries loading on a later getToken() ($name)',
      async ({ init, isEnterprise }) => {
        const fakeRecaptcha = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
        let recaptchaLoaded = false;
        vi.spyOn(utils, 'getRecaptcha').mockImplementation(() =>
          recaptchaLoaded
            ? isEnterprise
              ? fakeRecaptcha.enterprise
              : fakeRecaptcha
            : undefined
        );

        const appendedScripts: HTMLScriptElement[] = [];
        const removeSpies: MockInstance[] = [];
        const originalAppendChild = document.head.appendChild.bind(
          document.head
        );
        vi.spyOn(document.head, 'appendChild').mockImplementation(
          <T extends Node>(node: T): T => {
            if (node instanceof HTMLScriptElement) {
              appendedScripts.push(node);
              removeSpies.push(vi.spyOn(node, 'remove'));
              queueMicrotask(() => {
                if (appendedScripts.length === 1) {
                  node.onerror?.(new Event('error'));
                } else {
                  recaptchaLoaded = true;
                  node.onload?.(new Event('load'));
                }
              });
              return node;
            }
            return originalAppendChild(node);
          }
        );

        await expect(init(app, FAKE_SITE_KEY)).rejects.toMatchObject({
          code: 'appCheck/recaptcha-error'
        });
        expect(appendedScripts.length).toBe(1);
        expect(removeSpies[0]).toHaveBeenCalledTimes(1);

        // Concurrent getToken() calls after a failed load share a single retry.
        setInitialState(app, { ...getStateReference(app), activated: true });
        const [token1, token2] = await Promise.all([
          getToken(app),
          getToken(app)
        ]);
        expect(token1).toBe('fake_recaptcha_token');
        expect(token2).toBe('fake_recaptcha_token');
        expect(appendedScripts.length).toBe(2);
      }
    );

    it.each([{ isEnterprise: false }, { isEnterprise: true }])(
      'rejects a second execute() that returns a token without calling either callback (isEnterprise=$isEnterprise)',
      async ({ isEnterprise }) => {
        const { fake, executions, getRenderParams, provider } =
          getControlledProviderSetup(isEnterprise);
        self.grecaptcha = fake;
        initializeAppCheck(app, { provider });
        const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});
        const fetchSpy = vi
          .spyOn(window, 'fetch')
          .mockImplementation(() =>
            Promise.resolve(
              new Response(
                JSON.stringify({ token: 'app-check-token', ttl: '3600s' }),
                { status: 200 }
              )
            )
          );

        // First call invokes `callback` and succeeds.
        const first = provider.getToken();
        await until(() => executions.length === 1);
        getRenderParams().callback();
        executions[0].resolve('attestation-1');
        expect((await first).token).toBe('app-check-token');
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy).not.toHaveBeenCalled();

        // Second call returns a token without calling `callback` or `error-callback`.
        const second = provider.getToken();
        await until(() => executions.length === 2);
        executions[1].resolve('error-token-no-callbacks');
        await expect(second).rejects.toMatchObject({
          code: 'appCheck/recaptcha-error'
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy.mock.calls[0][0]).toContain(
          'did not report a successful attestation'
        );

        // Another consecutive silent rejection does not repeat the warning.
        const secondRepeat = provider.getToken();
        await until(() => executions.length === 3);
        executions[2].resolve('error-token-no-callbacks-2');
        await expect(secondRepeat).rejects.toMatchObject({
          code: 'appCheck/recaptcha-error'
        });
        expect(fetchSpy).toHaveBeenCalledTimes(1);
        expect(warnSpy).toHaveBeenCalledTimes(1);

        // Next call invokes `callback`, is not throttled, and resets the warning
        // streak so a future episode warns again.
        const third = provider.getToken();
        await until(() => executions.length === 4);
        getRenderParams().callback();
        executions[3].resolve('attestation-3');
        expect((await third).token).toBe('app-check-token');
        expect(fetchSpy).toHaveBeenCalledTimes(2);

        const fourth = provider.getToken();
        await until(() => executions.length === 5);
        executions[4].resolve('error-token-new-episode');
        await expect(fourth).rejects.toMatchObject({
          code: 'appCheck/recaptcha-error'
        });
        expect(fetchSpy).toHaveBeenCalledTimes(2);
        expect(warnSpy).toHaveBeenCalledTimes(2);
      }
    );

    it.each([{ isEnterprise: false }, { isEnterprise: true }])(
      'allows concurrent getToken() and limited-use getToken(true) calls when both succeed (isEnterprise=$isEnterprise)',
      async ({ isEnterprise }) => {
        const { fake, executions, getRenderParams, provider } =
          getControlledProviderSetup(isEnterprise);
        self.grecaptcha = fake;
        initializeAppCheck(app, { provider });
        const fetchSpy = vi
          .spyOn(window, 'fetch')
          .mockImplementation(() =>
            Promise.resolve(
              new Response(
                JSON.stringify({ token: 'app-check-token', ttl: '3600s' }),
                { status: 200 }
              )
            )
          );

        const standard = provider.getToken(false);
        await until(() => executions.length === 1);
        const limitedUse = provider.getToken(true);
        await until(() => executions.length === 2);

        // Both executions invoke `callback` and resolve.
        getRenderParams().callback();
        executions[1].resolve('attestation-limited');
        getRenderParams().callback();
        executions[0].resolve('attestation-standard');

        const [standardToken, limitedToken] = await Promise.all([
          standard,
          limitedUse
        ]);
        expect(standardToken.token).toBe('app-check-token');
        expect(limitedToken.token).toBe('app-check-token');
        expect(fetchSpy).toHaveBeenCalledTimes(2);
      }
    );

    it.each([
      { isEnterprise: false, asyncReady: false },
      { isEnterprise: false, asyncReady: true },
      { isEnterprise: true, asyncReady: false },
      { isEnterprise: true, asyncReady: true }
    ])(
      'wraps synchronous execute() throws in recaptcha-error (isEnterprise=$isEnterprise, asyncReady=$asyncReady)',
      async ({ isEnterprise, asyncReady }) => {
        const fake = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
        const target = isEnterprise ? fake.enterprise : fake;
        vi.spyOn(target, 'ready').mockImplementation((cb: () => void) => {
          if (asyncReady) {
            setTimeout(cb, 0);
          } else {
            cb();
          }
        });
        vi.spyOn(target, 'execute').mockImplementation(() => {
          throw new Error('Invalid reCAPTCHA client id');
        });
        self.grecaptcha = fake;

        const provider = isEnterprise
          ? new ReCaptchaEnterpriseProvider(FAKE_SITE_KEY)
          : new ReCaptchaV3Provider(FAKE_SITE_KEY);
        initializeAppCheck(app, { provider });

        await expect(provider.getToken()).rejects.toMatchObject({
          code: 'appCheck/recaptcha-error'
        });
      }
    );
  });

  describe('two-stage loader and init recovery', () => {
    function installStubGrecaptcha(
      isEnterprise: boolean,
      queued: Array<() => void>
    ): void {
      const stub = {
        ready: (cb: () => void) => {
          queued.push(cb);
        }
      };
      if (isEnterprise) {
        const current = (self.grecaptcha ?? {}) as Record<string, unknown>;
        self.grecaptcha = {
          ...current,
          enterprise: current.enterprise ?? stub
        } as unknown as GreCAPTCHATopLevel;
      } else if (
        typeof (self.grecaptcha as { ready?: unknown } | undefined)?.ready !==
        'function'
      ) {
        self.grecaptcha = {
          ...(self.grecaptcha as Record<string, unknown> | undefined),
          ...stub
        } as unknown as GreCAPTCHATopLevel;
      }
    }

    function installFullClientFromStub(
      isEnterprise: boolean,
      queued: Array<() => void>,
      fullClient: GreCAPTCHATopLevel,
      mutateInPlace: boolean
    ): void {
      if (mutateInPlace) {
        const stubTarget = (isEnterprise
          ? self.grecaptcha!.enterprise
          : self.grecaptcha!) as unknown as Record<string, unknown>;
        const fullTarget = isEnterprise ? fullClient.enterprise : fullClient;
        stubTarget.ready = (cb: () => void) => fullTarget.ready(cb);
        stubTarget.render = fullTarget.render.bind(fullTarget);
        stubTarget.execute = fullTarget.execute.bind(fullTarget);
      } else {
        self.grecaptcha = fullClient;
      }
      queued.splice(0).forEach(cb => cb());
    }

    afterEach(() => {
      vi.useRealTimers();
      document
        .querySelectorAll('script[src^="https://www.gstatic.com/recaptcha/"]')
        .forEach(s => s.remove());
    });

    it.each([
      { name: 'V3', init: initializeV3, isEnterprise: false },
      { name: 'Enterprise', init: initializeEnterprise, isEnterprise: true }
    ])(
      'marks initFailed on exchange-deadline abort when hop 2 stalls, reloads on retry, and ignores stale ready() callbacks ($name)',
      async ({ init, isEnterprise }) => {
        const queued: Array<() => void> = [];
        const fullClient = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
        const target = isEnterprise ? fullClient.enterprise : fullClient;
        const renderSpy = vi.spyOn(target, 'render');

        let appended = 0;
        const removeSpies: MockInstance[] = [];
        const originalAppendChild = document.head.appendChild.bind(
          document.head
        );
        vi.spyOn(document.head, 'appendChild').mockImplementation(
          <T extends Node>(node: T): T => {
            if (node instanceof HTMLScriptElement) {
              appended++;
              const attempt = appended;
              removeSpies.push(vi.spyOn(node, 'remove'));
              queueMicrotask(() => {
                // Hop 1 (api.js / enterprise.js) loads, installs only the
                // { ready } stub, and injects the gstatic client script; hop 2
                // only finishes on attempt 2.
                installStubGrecaptcha(isEnterprise, queued);
                const secondHop = document.createElement('script');
                vi.spyOn(secondHop, 'src', 'get').mockReturnValue(
                  'https://www.gstatic.com/recaptcha/releases/test/recaptcha__en.js'
                );
                originalAppendChild(secondHop);
                node.onload?.(new Event('load'));
                if (attempt === 2) {
                  queueMicrotask(() => {
                    installFullClientFromStub(
                      isEnterprise,
                      queued,
                      fullClient,
                      /* mutateInPlace= */ true
                    );
                  });
                }
              });
              return node;
            }
            return originalAppendChild(node);
          }
        );

        const initPromise = init(app, FAKE_SITE_KEY);
        const initOutcome = initPromise.then(
          () => 'ok',
          (err: { code?: string }) => err.code
        );
        setInitialState(app, { ...getStateReference(app), activated: true });

        const controller = new AbortController();
        const firstTokenPromise = getToken(app, controller.signal);
        // Let hop 1's microtask install the stub and queue ready().
        await Promise.resolve();
        expect(getStateReference(app).reCAPTCHAState?.initFailed).toBe(false);
        expect(queued.length).toBe(1);

        // Simulate startExchange()'s 60 s exchange deadline firing while hop 2
        // is still stalled.
        controller.abort();
        await expect(firstTokenPromise).rejects.toMatchObject({
          code: 'appCheck/exchange-timeout'
        });
        expect(await initOutcome).toBe('appCheck/recaptcha-error');
        expect(getStateReference(app).reCAPTCHAState?.initFailed).toBe(true);
        expect(removeSpies[0]).toHaveBeenCalledTimes(1);
        expect(
          document.querySelectorAll(
            'script[src^="https://www.gstatic.com/recaptcha/"]'
          ).length
        ).toBe(0);

        // Retry from getToken() must re-inject the loader script despite the
        // existing { ready } stub, and must not render twice when both queued
        // callbacks drain.
        expect(await getToken(app)).toBe('fake_recaptcha_token');
        expect(appended).toBe(2);
        expect(queued.length).toBe(0);
        expect(renderSpy).toHaveBeenCalledTimes(1);
        expect(getStateReference(app).reCAPTCHAState?.initFailed).toBe(false);
      }
    );

    it.each([
      { name: 'V3', init: initializeV3, isEnterprise: false },
      { name: 'Enterprise', init: initializeEnterprise, isEnterprise: true }
    ])(
      'reloads on retry when a pre-existing host-page stub stalls and the exchange deadline aborts ($name)',
      async ({ init, isEnterprise }) => {
        const queued: Array<() => void> = [];
        // Simulate a host-page <script> that ran api.js / enterprise.js before
        // App Check initialized, leaving only the { ready } stub.
        installStubGrecaptcha(isEnterprise, queued);

        const fullClient = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
        const target = isEnterprise ? fullClient.enterprise : fullClient;
        const renderSpy = vi.spyOn(target, 'render');

        let appended = 0;
        const originalAppendChild = document.head.appendChild.bind(
          document.head
        );
        vi.spyOn(document.head, 'appendChild').mockImplementation(
          <T extends Node>(node: T): T => {
            if (node instanceof HTMLScriptElement) {
              appended++;
              queueMicrotask(() => {
                installStubGrecaptcha(isEnterprise, queued);
                node.onload?.(new Event('load'));
                queueMicrotask(() => {
                  // Also exercise replacing self.grecaptcha rather than mutating
                  // the stub in place.
                  installFullClientFromStub(
                    isEnterprise,
                    queued,
                    fullClient,
                    /* mutateInPlace= */ false
                  );
                });
              });
              return node;
            }
            return originalAppendChild(node);
          }
        );

        const initOutcome = init(app, FAKE_SITE_KEY).then(
          () => 'ok',
          (err: { code?: string }) => err.code
        );
        // No duplicate script is injected on the initial attempt.
        expect(appended).toBe(0);

        setInitialState(app, { ...getStateReference(app), activated: true });
        const controller = new AbortController();
        const firstTokenPromise = getToken(app, controller.signal);

        controller.abort();
        await expect(firstTokenPromise).rejects.toMatchObject({
          code: 'appCheck/exchange-timeout'
        });
        expect(await initOutcome).toBe('appCheck/recaptcha-error');
        expect(getStateReference(app).reCAPTCHAState?.initFailed).toBe(true);

        expect(await getToken(app)).toBe('fake_recaptcha_token');
        expect(appended).toBe(1);
        expect(renderSpy).toHaveBeenCalledTimes(1);
      }
    );

    it('reuses a slow hop-2 client that arrives after an exchange-deadline abort without reloading', async () => {
      const queued: Array<() => void> = [];
      const fullClient = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
      const renderSpy = vi.spyOn(fullClient, 'render');

      let appended = 0;
      const originalAppendChild = document.head.appendChild.bind(document.head);
      vi.spyOn(document.head, 'appendChild').mockImplementation(
        <T extends Node>(node: T): T => {
          if (node instanceof HTMLScriptElement) {
            appended++;
            queueMicrotask(() => {
              installStubGrecaptcha(false, queued);
              node.onload?.(new Event('load'));
            });
            return node;
          }
          return originalAppendChild(node);
        }
      );

      const initOutcome = initializeV3(app, FAKE_SITE_KEY).then(
        () => 'ok',
        (err: { code?: string }) => err.code
      );
      setInitialState(app, { ...getStateReference(app), activated: true });
      const controller = new AbortController();
      const firstTokenPromise = getToken(app, controller.signal);
      await Promise.resolve();

      controller.abort();
      await expect(firstTokenPromise).rejects.toMatchObject({
        code: 'appCheck/exchange-timeout'
      });
      expect(await initOutcome).toBe('appCheck/recaptcha-error');

      // Slow hop 2 finally lands before the next getToken() call. The failed
      // attempt's callback must be a no-op so render() isn't called early.
      installFullClientFromStub(
        false,
        queued,
        fullClient,
        /* mutateInPlace= */ true
      );
      expect(renderSpy).not.toHaveBeenCalled();

      const token = await getToken(app);
      expect(token).toBe('fake_recaptcha_token');
      expect(appended).toBe(1);
      expect(renderSpy).toHaveBeenCalledTimes(1);
    });

    it('succeeds on a slow but healthy first hop-2 load (50 s)', async () => {
      vi.useFakeTimers();
      const queued: Array<() => void> = [];
      const fullClient = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
      const renderSpy = vi.spyOn(fullClient.enterprise, 'render');

      let appended = 0;
      const originalAppendChild = document.head.appendChild.bind(document.head);
      vi.spyOn(document.head, 'appendChild').mockImplementation(
        <T extends Node>(node: T): T => {
          if (node instanceof HTMLScriptElement) {
            appended++;
            queueMicrotask(() => {
              installStubGrecaptcha(true, queued);
              node.onload?.(new Event('load'));
            });
            setTimeout(() => {
              installFullClientFromStub(
                true,
                queued,
                fullClient,
                /* mutateInPlace= */ true
              );
            }, 50 * 1000);
            return node;
          }
          return originalAppendChild(node);
        }
      );

      void initializeEnterprise(app, FAKE_SITE_KEY);
      setInitialState(app, { ...getStateReference(app), activated: true });
      const tokenPromise = getToken(app);

      await vi.advanceTimersByTimeAsync(50 * 1000);
      expect(await tokenPromise).toBe('fake_recaptcha_token');
      expect(appended).toBe(1);
      expect(renderSpy).toHaveBeenCalledTimes(1);
      expect(getStateReference(app).reCAPTCHAState?.initFailed).toBe(false);
    });

    it('fails fast when the injected gstatic client script emits an error event', async () => {
      const queued: Array<() => void> = [];
      const fullClient = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
      let appended = 0;
      const originalAppendChild = document.head.appendChild.bind(document.head);
      vi.spyOn(document.head, 'appendChild').mockImplementation(
        <T extends Node>(node: T): T => {
          if (node instanceof HTMLScriptElement) {
            appended++;
            const attempt = appended;
            queueMicrotask(() => {
              installStubGrecaptcha(false, queued);
              const secondHop = document.createElement('script');
              vi.spyOn(secondHop, 'src', 'get').mockReturnValue(
                'https://www.gstatic.com/recaptcha/releases/test/recaptcha__en.js'
              );
              originalAppendChild(secondHop);
              node.onload?.(new Event('load'));

              queueMicrotask(() => {
                if (attempt === 1) {
                  secondHop.dispatchEvent(new Event('error'));
                } else {
                  installFullClientFromStub(
                    false,
                    queued,
                    fullClient,
                    /* mutateInPlace= */ true
                  );
                }
              });
            });
            return node;
          }
          return originalAppendChild(node);
        }
      );

      // Rejects immediately on hop-2 error without waiting for the 60 s
      // exchange deadline.
      await expect(initializeV3(app, FAKE_SITE_KEY)).rejects.toMatchObject({
        code: 'appCheck/recaptcha-error'
      });
      expect(getStateReference(app).reCAPTCHAState?.initFailed).toBe(true);
      expect(
        document.querySelectorAll(
          'script[src^="https://www.gstatic.com/recaptcha/"]'
        ).length
      ).toBe(0);

      setInitialState(app, { ...getStateReference(app), activated: true });
      expect(await getToken(app)).toBe('fake_recaptcha_token');
      expect(appended).toBe(2);
    });

    it('releases concurrent callers without a signal when an exchange-deadline abort fails pending init', async () => {
      const queued: Array<() => void> = [];
      installStubGrecaptcha(false, queued);
      const fullClient = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
      const renderSpy = vi.spyOn(fullClient, 'render');
      setInitialState(app, { ...getStateReference(app), activated: true });
      void initializeV3(app, FAKE_SITE_KEY);

      const controller = new AbortController();
      const timedOutCaller = getToken(app, controller.signal);
      // Simulates a concurrent getLimitedUseToken() call, which passes no signal.
      const noSignalCaller = getToken(app);

      controller.abort();
      await expect(timedOutCaller).rejects.toMatchObject({
        code: 'appCheck/exchange-timeout'
      });
      await expect(noSignalCaller).rejects.toMatchObject({
        code: 'appCheck/recaptcha-error'
      });
      expect(getStateReference(app).reCAPTCHAState?.initFailed).toBe(true);

      // If hop 2 later lands, the stale callback is ignored and the next call
      // reuses the loaded client cleanly.
      installFullClientFromStub(
        false,
        queued,
        fullClient,
        /* mutateInPlace= */ true
      );
      expect(renderSpy).not.toHaveBeenCalled();
      expect(await getToken(app)).toBe('fake_recaptcha_token');
      expect(renderSpy).toHaveBeenCalledTimes(1);
    });

    it('does not mark initFailed for an already-aborted signal or an abort after init completes', async () => {
      const queued: Array<() => void> = [];
      installStubGrecaptcha(false, queued);
      const fullClient = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
      setInitialState(app, { ...getStateReference(app), activated: true });
      const initPromise = initializeV3(app, FAKE_SITE_KEY);

      const alreadyAborted = new AbortController();
      alreadyAborted.abort();
      await expect(getToken(app, alreadyAborted.signal)).rejects.toMatchObject({
        code: 'appCheck/exchange-timeout'
      });
      expect(getStateReference(app).reCAPTCHAState?.initFailed).toBe(false);

      // Finish initialization, then abort while awaiting execute's ready().
      installFullClientFromStub(
        false,
        queued,
        fullClient,
        /* mutateInPlace= */ true
      );
      await initPromise;
      const heldReady: Array<() => void> = [];
      vi.spyOn(self.grecaptcha!, 'ready').mockImplementation(cb => {
        heldReady.push(cb);
      });

      const postInitController = new AbortController();
      const tokenPromise = getToken(app, postInitController.signal);
      await Promise.resolve();
      postInitController.abort();
      heldReady.splice(0).forEach(cb => cb());

      await expect(tokenPromise).rejects.toMatchObject({
        code: 'appCheck/exchange-timeout'
      });
      expect(getStateReference(app).reCAPTCHAState?.initFailed).toBe(false);
    });

    it('getRecaptcha(false) ignores an enterprise-only stub object on self.grecaptcha', () => {
      self.grecaptcha = {
        enterprise: { ready: () => {} }
      } as unknown as GreCAPTCHATopLevel;
      expect(utils.getRecaptcha(false)).toBeUndefined();
      expect(utils.getRecaptcha(true)).toBe(self.grecaptcha.enterprise);
    });

    it('logs a warning and marks initFailed when grecaptcha.render() throws, then retries on getToken()', async () => {
      const fullClient = getFakeGreCAPTCHA() as GreCAPTCHATopLevel;
      const originalRender = fullClient.render.bind(fullClient);
      const renderSpy = vi
        .spyOn(fullClient, 'render')
        .mockImplementationOnce(() => {
          throw new Error('Missing required parameters: sitekey');
        })
        .mockImplementation(originalRender);
      self.grecaptcha = fullClient;
      const warnSpy = vi.spyOn(logger, 'warn').mockImplementation(() => {});

      await expect(initializeV3(app, FAKE_SITE_KEY)).rejects.toMatchObject({
        code: 'appCheck/recaptcha-error'
      });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(warnSpy.mock.calls[0][0]).toBe(
        'Failed to render reCAPTCHA widget: Missing required parameters: sitekey'
      );
      expect(getStateReference(app).reCAPTCHAState?.initFailed).toBe(true);

      setInitialState(app, { ...getStateReference(app), activated: true });
      expect(await getToken(app)).toBe('fake_recaptcha_token');
      expect(renderSpy).toHaveBeenCalledTimes(2);
      expect(getStateReference(app).reCAPTCHAState?.initFailed).toBe(false);
    });
  });
});
