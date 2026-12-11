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

import { FirebaseApp } from '@firebase/app-compat';
import * as exp from '@firebase/auth/internal';
import { Provider } from '@firebase/component';
import { Auth } from './auth';
import { CompatPopupRedirectResolver } from './popup_redirect';
import * as platform from './platform';
import {
  FAKE_APP_CHECK_CONTROLLER_PROVIDER,
  FAKE_HEARTBEAT_CONTROLLER_PROVIDER
} from '../test/helpers/fake_providers';

vi.mock('./platform', { spy: true });

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// For the most part, the auth methods just call straight through. Some parts
// of the auth compat layer are more complicated: these tests cover those
describe('auth compat', () => {
  describe('redirect persistence key storage', () => {
    let underlyingAuth: exp.AuthImpl;
    let app: FirebaseApp;
    let providerStub: Provider<'auth'>;

    beforeEach(() => {
      app = { options: { apiKey: 'api-key' } } as FirebaseApp;
      underlyingAuth = new exp.AuthImpl(
        app,
        FAKE_HEARTBEAT_CONTROLLER_PROVIDER,
        FAKE_APP_CHECK_CONTROLLER_PROVIDER,
        {
          apiKey: 'api-key'
        } as exp.ConfigInternal
      );
      vi.spyOn(
        underlyingAuth,
        '_initializeWithPersistence'
      ).mockResolvedValue();

      providerStub = {
        isInitialized: vi.fn(),
        initialize: vi.fn(),
        getImmediate: vi.fn(),
        get: vi.fn()
      } as unknown as Provider<'auth'>;
    });

    afterEach(() => {
      sessionStorage.clear();
    });

    it('saves the persistence into session storage if available', async () => {
      vi.spyOn(underlyingAuth, '_getPersistenceType').mockReturnValue('TEST');
      Object.defineProperty(underlyingAuth, '_initializationPromise', {
        value: Promise.resolve(),
        configurable: true
      });
      vi.spyOn(
        exp._getInstance<exp.PopupRedirectResolverInternal>(
          CompatPopupRedirectResolver
        ),
        '_openRedirect'
      ).mockResolvedValue();
      vi.mocked(providerStub.isInitialized).mockReturnValue(true);
      vi.mocked(providerStub.getImmediate).mockReturnValue(underlyingAuth);
      const authCompat = new Auth(app, providerStub);
      // eslint-disable-next-line @typescript-eslint/no-floating-promises
      await authCompat.signInWithRedirect(new exp.GoogleAuthProvider());
      expect(
        sessionStorage.getItem('firebase:persistence:api-key:undefined')
      ).toBe('TEST');
    });

    it('does not save persistence if property throws DOMException', async () => {
      vi.mocked(platform._getSelfWindow).mockReturnValue({
        get sessionStorage(): Storage {
          throw new DOMException('Nope!');
        }
      } as unknown as Window);
      const setItemSpy = vi.spyOn(sessionStorage, 'setItem');
      vi.spyOn(underlyingAuth, '_getPersistenceType').mockReturnValue('TEST');
      Object.defineProperty(underlyingAuth, '_initializationPromise', {
        value: Promise.resolve(),
        configurable: true
      });
      vi.spyOn(
        exp._getInstance<exp.PopupRedirectResolverInternal>(
          CompatPopupRedirectResolver
        ),
        '_openRedirect'
      ).mockResolvedValue();
      vi.mocked(providerStub.isInitialized).mockReturnValue(true);
      vi.mocked(providerStub.getImmediate).mockReturnValue(underlyingAuth);
      const authCompat = new Auth(app, providerStub);
      // eslint-disable-next-line @typescript-eslint/no-floating-promises
      await authCompat.signInWithRedirect(new exp.GoogleAuthProvider());
      await delay(50);
      expect(setItemSpy).not.toHaveBeenCalledWith(
        'firebase:persistence:api-key:undefined',
        'TEST'
      );
    });

    it('pulls the persistence and sets as the main persistence if set', () => {
      sessionStorage.setItem('firebase:persistence:api-key:undefined', 'none');
      vi.mocked(providerStub.isInitialized).mockReturnValue(false);
      vi.mocked(providerStub.initialize).mockReturnValue(underlyingAuth);
      new Auth(app, providerStub);
      // eslint-disable-next-line @typescript-eslint/no-floating-promises
      expect(providerStub.initialize).toHaveBeenCalledWith({
        options: {
          popupRedirectResolver: CompatPopupRedirectResolver,
          persistence: [
            exp.inMemoryPersistence,
            exp.indexedDBLocalPersistence,
            exp.browserLocalPersistence,
            exp.browserSessionPersistence
          ]
        }
      });
    });

    it('does not die if sessionStorage errors', async () => {
      vi.mocked(platform._getSelfWindow).mockReturnValue({
        get sessionStorage(): Storage {
          throw new DOMException('Nope!');
        }
      } as unknown as Window);
      sessionStorage.setItem('firebase:persistence:api-key:undefined', 'none');
      vi.mocked(providerStub.isInitialized).mockReturnValue(false);
      vi.mocked(providerStub.initialize).mockReturnValue(underlyingAuth);
      new Auth(app, providerStub);
      // eslint-disable-next-line @typescript-eslint/no-floating-promises
      await delay(50);
      expect(providerStub.initialize).toHaveBeenCalledWith({
        options: {
          popupRedirectResolver: CompatPopupRedirectResolver,
          persistence: [
            exp.indexedDBLocalPersistence,
            exp.browserLocalPersistence,
            exp.browserSessionPersistence,
            exp.inMemoryPersistence
          ]
        }
      });
    });
  });

  describe('setPersistence(LOCAL) with IndexedDB probe timeout', () => {
    let underlyingAuth: exp.AuthImpl;
    let app: FirebaseApp;
    let providerStub: Provider<'auth'>;

    beforeEach(() => {
      app = {
        name: 'compat-test-app',
        options: { apiKey: 'api-key' }
      } as FirebaseApp;
      underlyingAuth = new exp.AuthImpl(
        app,
        FAKE_HEARTBEAT_CONTROLLER_PROVIDER,
        FAKE_APP_CHECK_CONTROLLER_PROVIDER,
        {
          apiKey: 'api-key'
        } as exp.ConfigInternal
      );
      providerStub = {
        isInitialized: vi.fn().mockReturnValue(true),
        initialize: vi.fn(),
        getImmediate: vi.fn().mockReturnValue(underlyingAuth),
        get: vi.fn()
      } as unknown as Provider<'auth'>;
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it('keeps indexedDBLocalPersistence without switching to browserLocalPersistence when already on IndexedDB and probe times out', async () => {
      const idb = exp._getInstance<exp.PersistenceInternal>(
        exp.indexedDBLocalPersistence
      );
      vi.spyOn(idb, '_isAvailable').mockResolvedValue(false);
      if (idb._probeAvailability) {
        vi.spyOn(idb, '_probeAvailability').mockResolvedValue({
          available: false,
          timedOut: true
        });
      }
      // Simulate Auth already initialized on indexedDBLocalPersistence
      Object.defineProperty(underlyingAuth, '_initializationPromise', {
        value: Promise.resolve(),
        configurable: true
      });
      underlyingAuth._resolvePersistenceManagerAvailable?.();
      vi.spyOn(underlyingAuth, '_getPersistence').mockReturnValue(idb);
      const setPersistenceSpy = vi
        .spyOn(underlyingAuth, 'setPersistence')
        .mockResolvedValue();

      const authCompat = new Auth(app, providerStub);
      await authCompat.setPersistence(Auth.Persistence.LOCAL);

      expect(setPersistenceSpy).toHaveBeenCalledWith(
        exp.indexedDBLocalPersistence
      );
    });

    it('falls back to browserLocalPersistence when switching from SESSION to LOCAL while IndexedDB probe times out', async () => {
      const idb = exp._getInstance<exp.PersistenceInternal>(
        exp.indexedDBLocalPersistence
      );
      const session = exp._getInstance<exp.PersistenceInternal>(
        exp.browserSessionPersistence
      );
      vi.spyOn(idb, '_isAvailable').mockResolvedValue(false);
      if (idb._probeAvailability) {
        vi.spyOn(idb, '_probeAvailability').mockResolvedValue({
          available: false,
          timedOut: true
        });
      }
      Object.defineProperty(underlyingAuth, '_initializationPromise', {
        value: Promise.resolve(),
        configurable: true
      });
      underlyingAuth._resolvePersistenceManagerAvailable?.();
      vi.spyOn(underlyingAuth, '_getPersistence').mockReturnValue(session);
      const setPersistenceSpy = vi
        .spyOn(underlyingAuth, 'setPersistence')
        .mockResolvedValue();

      const authCompat = new Auth(app, providerStub);
      await authCompat.setPersistence(Auth.Persistence.LOCAL);

      expect(setPersistenceSpy).toHaveBeenCalledWith(
        exp.browserLocalPersistence
      );
    });

    it('does not hang when underlying auth is deleted before persistenceManager resolves', async () => {
      const idb = exp._getInstance<exp.PersistenceInternal>(
        exp.indexedDBLocalPersistence
      );
      vi.spyOn(idb, '_isAvailable').mockResolvedValue(false);
      Object.defineProperty(underlyingAuth, '_initializationPromise', {
        value: Promise.resolve(),
        configurable: true
      });
      await underlyingAuth._delete();
      const setPersistenceSpy = vi
        .spyOn(underlyingAuth, 'setPersistence')
        .mockResolvedValue();

      const authCompat = new Auth(app, providerStub);
      await authCompat.setPersistence(Auth.Persistence.LOCAL);

      expect(setPersistenceSpy).toHaveBeenCalledWith(
        exp.browserLocalPersistence
      );
    });
  });
});
