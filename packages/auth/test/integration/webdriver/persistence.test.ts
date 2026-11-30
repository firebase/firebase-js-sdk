/**
 * @license
 * Copyright 2021 Google LLC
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

// eslint-disable-next-line import/no-extraneous-dependencies
import type { UserCredential } from '@firebase/auth';
import { createAnonAccount } from '../../helpers/integration/emulator_rest_helpers';
import { API_KEY } from '../../helpers/integration/settings';
import { START_FUNCTION } from './util/auth_driver';
import {
  AnonFunction,
  CoreFunction,
  MiddlewareFunction,
  PersistenceFunction
} from './util/functions';
import { browserDescribe } from './util/test_runner';

// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
async function testPersistedUser() {
  const account = await createAnonAccount();
  return {
    uid: account.localId,
    emailVerified: false,
    isAnonymous: true,
    providerData: [],
    stsTokenManager: {
      refreshToken: account.refreshToken,
      accessToken: account.idToken,
      expirationTime: Date.now() + 3600 * 1000
    },
    createdAt: Date.now().toString(),
    lastLoginAt: Date.now().toString()
  };
}

browserDescribe('WebDriver persistence test', (driver, browser) => {
  const fullPersistenceKey = `firebase:authUser:${API_KEY}:[DEFAULT]`;
  describe('default persistence hierarchy (indexedDB > localStorage)', () => {
    it('stores user in indexedDB by default', async () => {
      const cred: UserCredential = await driver.call(
        AnonFunction.SIGN_IN_ANONYMOUSLY
      );
      const uid = cred.user.uid;

      expect(await driver.getUserSnapshot()).toEqual(cred.user);
      expect(await driver.call(PersistenceFunction.LOCAL_STORAGE_SNAP)).toEqual(
        {}
      );
      expect(
        await driver.call(PersistenceFunction.SESSION_STORAGE_SNAP)
      ).toEqual({});

      const snap = await driver.call<Record<string, unknown>>(
        PersistenceFunction.INDEXED_DB_SNAP
      );
      expect(snap[fullPersistenceKey]).toMatchObject({ uid });

      // Persistence should survive a refresh:
      await driver.page.reload();
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();
      expect(await driver.getUserSnapshot()).toMatchObject({ uid });
    });

    it('should work fine if indexedDB is available while localStorage is not', async () => {
      await driver.page.reload();
      // Simulate browsers that do not support localStorage.
      await driver.page.evaluate(() => {
        delete (window as unknown as Record<string, unknown>).localStorage;
      });
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();

      const cred: UserCredential = await driver.call(
        AnonFunction.SIGN_IN_ANONYMOUSLY
      );
      const uid = cred.user.uid;

      expect(await driver.getUserSnapshot()).toEqual(cred.user);
      expect(await driver.call(PersistenceFunction.LOCAL_STORAGE_SNAP)).toEqual(
        {}
      );
      expect(
        await driver.call(PersistenceFunction.SESSION_STORAGE_SNAP)
      ).toEqual({});

      const snap = await driver.call<Record<string, unknown>>(
        PersistenceFunction.INDEXED_DB_SNAP
      );
      expect(snap[fullPersistenceKey]).toMatchObject({ uid });

      // Persistence should survive a refresh:
      await driver.page.reload();
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();
      expect(await driver.getUserSnapshot()).toMatchObject({ uid });
    });

    it('stores user in localStorage if indexedDB is not available', async () => {
      await driver.page.reload();
      // Simulate browsers that do not support indexedDB.
      await driver.page.evaluate(() => {
        delete (window as unknown as Record<string, unknown>).indexedDB;
      });
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();

      const cred: UserCredential = await driver.call(
        AnonFunction.SIGN_IN_ANONYMOUSLY
      );
      const uid = cred.user.uid;

      expect(await driver.getUserSnapshot()).toEqual(cred.user);
      expect(
        await driver.call(PersistenceFunction.SESSION_STORAGE_SNAP)
      ).toEqual({});

      const snap = await driver.call<Record<string, unknown>>(
        PersistenceFunction.LOCAL_STORAGE_SNAP
      );
      expect(snap[fullPersistenceKey]).toMatchObject({ uid });

      // Persistence should survive a refresh:
      await driver.page.reload();
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();
      expect(await driver.getUserSnapshot()).toMatchObject({ uid });
    });

    it('fall back to in-memory if neither indexedDB or browser storage is present', async () => {
      await driver.page.reload();
      // Simulate browsers that do not support indexedDB or localStorage.
      await driver.page.evaluate(() => {
        delete (window as unknown as Record<string, unknown>).indexedDB;
        delete (window as unknown as Record<string, unknown>).localStorage;
        delete (window as unknown as Record<string, unknown>).sessionStorage;
      });
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();
      const cred: UserCredential = await driver.call(
        AnonFunction.SIGN_IN_ANONYMOUSLY
      );

      expect(await driver.getUserSnapshot()).toEqual(cred.user);
      expect(
        await driver.call(PersistenceFunction.SESSION_STORAGE_SNAP)
      ).toEqual({});
      expect(await driver.call(PersistenceFunction.LOCAL_STORAGE_SNAP)).toEqual(
        {}
      );
      expect(await driver.call(PersistenceFunction.INDEXED_DB_SNAP)).toEqual(
        {}
      );

      // User will be gone (a.k.a. logged out) after refresh.
      await driver.page.reload();
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();
      expect(await driver.getUserSnapshot()).toBeNull();
    });

    it('migrate stored user from localStorage if indexedDB is available', async () => {
      const persistedUser = await testPersistedUser();
      await driver.page.reload();
      await driver.call(PersistenceFunction.LOCAL_STORAGE_SET, {
        [fullPersistenceKey]: persistedUser
      });
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();

      // User from localStorage should be picked up.
      const user = await driver.getUserSnapshot();
      expect(user.uid).toEqual(persistedUser.uid);

      // User should be migrated to indexedDB, and the key in localStorage should be deleted.
      const snap = await driver.call<Record<string, unknown>>(
        PersistenceFunction.INDEXED_DB_SNAP
      );
      expect(snap[fullPersistenceKey]).toMatchObject({
        uid: persistedUser.uid
      });
      expect(await driver.call(PersistenceFunction.LOCAL_STORAGE_SNAP)).toEqual(
        {}
      );
    });

    it('migrate stored user to localStorage if indexedDB is readonly', async () => {
      // Sign in first, which gets persisted in indexedDB.
      const cred: UserCredential = await driver.call(
        AnonFunction.SIGN_IN_ANONYMOUSLY
      );
      const uid = cred.user.uid;

      await driver.page.reload();
      await driver.call(PersistenceFunction.MAKE_INDEXED_DB_READONLY);
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();

      // User from indexedDB should be picked up.
      const user = await driver.getUserSnapshot();
      expect(user.uid).toEqual(uid);

      // User should be migrated to localStorage, and the key in indexedDB should be deleted.
      const snap = await driver.call<Record<string, unknown>>(
        PersistenceFunction.LOCAL_STORAGE_SNAP
      );
      expect(snap[fullPersistenceKey]).toMatchObject({ uid });
      expect(await driver.call(PersistenceFunction.INDEXED_DB_SNAP)).toEqual(
        {}
      );
    });

    it('use in-memory and clear all persistences if indexedDB and localStorage are both broken', async () => {
      await driver.page.reload();
      // Simulate browsers that do not support indexedDB.
      await driver.page.evaluate(() => {
        delete (window as unknown as Record<string, unknown>).indexedDB;
      });
      // Simulate browsers denying writes to localStorage (e.g. Safari private browsing).
      await driver.page.evaluate(() => {
        Storage.prototype.setItem = () => {
          throw new Error('setItem disabled for testing');
        };
      });
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();

      // User should exist in memory storage only
      await driver.call(AnonFunction.SIGN_IN_ANONYMOUSLY);
      const user = await driver.getUserSnapshot();
      expect(typeof user.uid).toBe('string');

      // Both storage should be cleared.
      expect(await driver.call(PersistenceFunction.LOCAL_STORAGE_SNAP)).toEqual(
        {}
      );
      expect(await driver.call(PersistenceFunction.INDEXED_DB_SNAP)).toEqual(
        {}
      );

      // User will be gone (a.k.a. logged out) after refresh.
      await driver.page.reload();
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();
      expect(await driver.getUserSnapshot()).toBeNull();
    });

    it('keeps signed-out user logged out after reload when another tab blocked IndexedDB at startup (#10691)', async () => {
      const cred: UserCredential = await driver.call(
        AnonFunction.SIGN_IN_ANONYMOUSLY
      );
      const uid = cred.user.uid;

      // Open a second same-origin page that holds a live readonly transaction
      // on firebaseLocalStorage without loading the Auth SDK.
      const blockerPage = await driver.page.context().newPage();
      try {
        await blockerPage.goto(driver.page.url());
        await blockerPage.evaluate(
          () =>
            new Promise<void>((resolve, reject) => {
              const req = indexedDB.open('firebaseLocalStorageDb');
              req.onerror = () => reject(req.error);
              req.onsuccess = () => {
                const db = req.result;
                const tx = db.transaction(['firebaseLocalStorage'], 'readonly');
                const store = tx.objectStore('firebaseLocalStorage');
                const keepAlive = (): void => {
                  const r = store.get('__no_such_key__');
                  r.onsuccess = () => keepAlive();
                };
                keepAlive();
                resolve();
              };
            })
        );

        // Reload main page while IndexedDB writes are blocked by the other tab.
        await driver.page.reload();
        await driver.injectConfigAndInitAuth();
        await driver.waitForAuthInit();
        expect((await driver.getUserSnapshot()).uid).toEqual(uid);

        const localSnap = await driver.call<Record<string, unknown>>(
          PersistenceFunction.LOCAL_STORAGE_SNAP
        );
        expect(localSnap[fullPersistenceKey]).toMatchObject({ uid });

        // Sign out while the other tab is still blocking IndexedDB writes.
        await driver.call(CoreFunction.SIGN_OUT);
        expect(await driver.getUserSnapshot()).toBeNull();
      } finally {
        await blockerPage.close();
      }

      // Reload once IndexedDB is free: user stays signed out and both stores are clean.
      await driver.page.reload();
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();
      expect(await driver.getUserSnapshot()).toBeNull();
      expect(await driver.call(PersistenceFunction.INDEXED_DB_SNAP)).toEqual(
        {}
      );
      expect(await driver.call(PersistenceFunction.LOCAL_STORAGE_SNAP)).toEqual(
        {}
      );
    });
  });

  describe('setPersistence(...)', () => {
    it('clears storage when switching to in-memory', async () => {
      await driver.call(AnonFunction.SIGN_IN_ANONYMOUSLY);
      const user = await driver.getUserSnapshot();

      await driver.call(PersistenceFunction.SET_PERSISTENCE_MEMORY);

      const snapshotAfter = await driver.getUserSnapshot();
      expect(snapshotAfter.uid).toEqual(user.uid);
      expect(await driver.call(PersistenceFunction.LOCAL_STORAGE_SNAP)).toEqual(
        {}
      );
      expect(await driver.call(PersistenceFunction.INDEXED_DB_SNAP)).toEqual(
        {}
      );

      // User will be gone (a.k.a. logged out) after refresh.
      await driver.page.reload();
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();
      expect(await driver.getUserSnapshot()).toBeNull();
    });

    it('migrates user when switching to session', async () => {
      await driver.call(AnonFunction.SIGN_IN_ANONYMOUSLY);
      const user = await driver.getUserSnapshot();

      await driver.call(PersistenceFunction.SET_PERSISTENCE_SESSION);

      const snapshotAfter = await driver.getUserSnapshot();
      expect(snapshotAfter.uid).toEqual(user.uid);
      expect(await driver.call(PersistenceFunction.INDEXED_DB_SNAP)).toEqual(
        {}
      );
      let snap = await driver.call<Record<string, unknown>>(
        PersistenceFunction.SESSION_STORAGE_SNAP
      );
      expect(snap[fullPersistenceKey]).toMatchObject({ uid: user.uid });

      // User will be in session storage after refresh
      await driver.page.reload();
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();
      expect(await driver.getUserSnapshot()).toEqual(snapshotAfter);
      snap = await driver.call<Record<string, unknown>>(
        PersistenceFunction.SESSION_STORAGE_SNAP
      );
      expect(snap[fullPersistenceKey]).toMatchObject({ uid: user.uid });
    });

    // This test only works in the modular SDK: the compat package does not
    // make the distinction between indexedDB and local storage (both are just
    // 'local').
    it.skipIf(driver.isCompatLayer())(
      'migrates user when switching from indexedDB to localStorage',
      async () => {
        await driver.call(AnonFunction.SIGN_IN_ANONYMOUSLY);
        const user = await driver.getUserSnapshot();

        await driver.call(PersistenceFunction.SET_PERSISTENCE_LOCAL_STORAGE);

        expect((await driver.getUserSnapshot()).uid).toEqual(user.uid);
        expect(await driver.call(PersistenceFunction.INDEXED_DB_SNAP)).toEqual(
          {}
        );
        const snap = await driver.call<Record<string, unknown>>(
          PersistenceFunction.LOCAL_STORAGE_SNAP
        );
        expect(snap[fullPersistenceKey]).toMatchObject({ uid: user.uid });

        await driver.page.reload();
        await driver.injectConfigAndInitAuth();
        await driver.waitForAuthInit();
        // User should be picked up from localStorage after refresh.
        expect((await driver.getUserSnapshot()).uid).toEqual(user.uid);
      }
    );

    it('migrates user when switching from in-memory to indexedDB', async () => {
      await driver.call(PersistenceFunction.SET_PERSISTENCE_MEMORY);
      await driver.call(AnonFunction.SIGN_IN_ANONYMOUSLY);
      const user = await driver.getUserSnapshot();

      await driver.call(PersistenceFunction.SET_PERSISTENCE_INDEXED_DB);

      expect((await driver.getUserSnapshot()).uid).toEqual(user.uid);
      const snap = await driver.call<Record<string, unknown>>(
        PersistenceFunction.INDEXED_DB_SNAP
      );
      expect(snap[fullPersistenceKey]).toMatchObject({ uid: user.uid });

      await driver.page.reload();
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();
      // User should be picked up from indexedDB after refresh.
      expect((await driver.getUserSnapshot()).uid).toEqual(user.uid);
    });
  });

  describe('persistence compatibility with legacy SDK', () => {
    it('stays logged in when switching to legacy SDK and then back', async () => {
      const cred: UserCredential = await driver.call(
        AnonFunction.SIGN_IN_ANONYMOUSLY
      );
      const uid = cred.user.uid;

      await driver.page.reload();
      await driver.injectConfigAndInitLegacySDK();
      await driver.waitForLegacyAuthInit();
      const user = await driver.call(CoreFunction.LEGACY_USER_SNAPSHOT);
      expect(user).toMatchObject({ uid });

      await driver.page.reload();
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();
      // User should be picked up from indexedDB after refresh.
      expect((await driver.getUserSnapshot()).uid).toEqual(uid);
    });

    it('stays logged in when switching from legacy SDK and then back', async () => {
      await driver.page.reload();
      await driver.injectConfigAndInitLegacySDK();
      await driver.waitForLegacyAuthInit();

      const result = await driver.call<{ user: { uid: string } }>(
        'legacyAuth.signInAnonymously'
      );
      const uid = result.user.uid;
      const persisted1 = await driver.call(PersistenceFunction.INDEXED_DB_SNAP);

      await driver.page.reload();
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();
      // User should be picked up from indexedDB after refresh.
      expect((await driver.getUserSnapshot()).uid).toEqual(uid);
      const persisted2 = await driver.call(PersistenceFunction.INDEXED_DB_SNAP);

      await driver.page.reload();
      await driver.injectConfigAndInitLegacySDK();
      await driver.waitForLegacyAuthInit();
      const user = await driver.call(CoreFunction.LEGACY_USER_SNAPSHOT);
      if (!user) {
        expect(
          persisted2,
          'user is not recognized by legacy SDK, possibly due to fields being different'
        ).toEqual(persisted1);
      } else {
        expect(user).toMatchObject({ uid }); // and again in legacy SDK
      }
    });

    // Skip this test if running in Firefox. The Legacy SDK incorrectly
    // implements the db delete + reopen workaround for Firefox.
    it.skipIf(browser === 'firefox')(
      'stays logged in when switching from legacy SDK and then back (no indexedDB support)',
      async () => {
        await driver.page.reload();
        // Simulate browsers that do not support indexedDB.
        await driver.page.evaluate(() => {
          delete (window as unknown as Record<string, unknown>).indexedDB;
        });
        await driver.injectConfigAndInitLegacySDK();
        await driver.waitForLegacyAuthInit();

        const result = await driver.call<{ user: { uid: string } }>(
          'legacyAuth.signInAnonymously'
        );
        const uid = result.user.uid;
        const persisted1 = await driver.call(
          PersistenceFunction.LOCAL_STORAGE_SNAP
        );

        await driver.page.reload();
        await driver.page.evaluate(() => {
          delete (window as unknown as Record<string, unknown>).indexedDB;
        });
        await driver.injectConfigAndInitAuth();
        await driver.waitForAuthInit();
        // User should be picked up from localStorage after refresh.
        expect((await driver.getUserSnapshot()).uid).toEqual(uid);
        const persisted2 = await driver.call(
          PersistenceFunction.LOCAL_STORAGE_SNAP
        );

        await driver.page.reload();
        await driver.injectConfigAndInitLegacySDK();
        await driver.waitForLegacyAuthInit();
        const user = await driver.call(CoreFunction.LEGACY_USER_SNAPSHOT);
        if (!user) {
          expect(
            persisted2,
            'user is not recognized by legacy SDK, possibly due to fields being different'
          ).toEqual(persisted1);
        } else {
          expect(user).toMatchObject({ uid }); // and again in legacy SDK
        }
      }
    );
  });

  describe('persistence sync across windows and tabs', () => {
    it('sync current user across windows with indexedDB', async () => {
      const cred: UserCredential = await driver.call(
        AnonFunction.SIGN_IN_ANONYMOUSLY
      );
      const uid = cred.user.uid;
      await driver.page.evaluate(() => {
        window.open('.');
      });
      await driver.selectPopupWindow();
      await driver.waitForGlobal(START_FUNCTION);
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();
      const userInPopup = await driver.getUserSnapshot();
      expect(userInPopup).not.toBeNull();
      expect(userInPopup.uid).toBe(uid);

      await driver.call(CoreFunction.SIGN_OUT);
      expect(await driver.getUserSnapshot()).toBeNull();
      await driver.selectMainWindow({ noWait: true });
      await driver.wait(
        async () => (await driver.getUserSnapshot()) === null,
        5000
      );
      expect(await driver.getUserSnapshot()).toBeNull();

      const cred2: UserCredential = await driver.call(
        AnonFunction.SIGN_IN_ANONYMOUSLY
      );
      const uid2 = cred2.user.uid;

      await driver.selectPopupWindow();
      await driver.wait(
        async () => (await driver.getUserSnapshot())?.uid === uid2,
        5000
      );
      expect(await driver.getUserSnapshot()).toMatchObject({ uid: uid2 });
    });

    // Compat layer is skipped because it doesn't support middleware
    it.skipIf(driver.isCompatLayer())(
      'middleware does not block tab sync',
      async () => {
        // Blocking middleware in main page
        await driver.call(MiddlewareFunction.ATTACH_BLOCKING_MIDDLEWARE);

        // Check that it blocks basic sign in
        await expect(
          driver.call(AnonFunction.SIGN_IN_ANONYMOUSLY)
        ).rejects.toThrow('auth/login-blocked');
        const userInPopup = await driver.getUserSnapshot();
        expect(userInPopup).toBeNull();

        // Now sign in in new page
        await driver.page.evaluate(() => {
          window.open('.');
        });
        await driver.selectPopupWindow();
        await driver.waitForGlobal(START_FUNCTION);
        await driver.injectConfigAndInitAuth();
        await driver.waitForAuthInit();
        const cred: UserCredential = await driver.call(
          AnonFunction.SIGN_IN_ANONYMOUSLY
        );

        // And make sure it was updated in main window
        await driver.selectMainWindow({ noWait: true });
        await driver.wait(
          async () => (await driver.getUserSnapshot())?.uid === cred.user.uid,
          5000
        );
        expect((await driver.getUserSnapshot()).uid).toBe(cred.user.uid);
      }
    );

    it('sync current user across windows with localStorage', async () => {
      await driver.page.reload();
      // Simulate browsers that do not support indexedDB.
      await driver.page.evaluate(() => {
        delete (window as unknown as Record<string, unknown>).indexedDB;
      });
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();
      const cred: UserCredential = await driver.call(
        AnonFunction.SIGN_IN_ANONYMOUSLY
      );
      const uid = cred.user.uid;
      await driver.page.evaluate(() => {
        window.open('.');
      });
      await driver.selectPopupWindow();
      await driver.waitForGlobal(START_FUNCTION);
      // Simulate browsers that do not support indexedDB.
      await driver.page.evaluate(() => {
        delete (window as unknown as Record<string, unknown>).indexedDB;
      });
      await driver.injectConfigAndInitAuth();
      await driver.waitForAuthInit();
      const userInPopup = await driver.getUserSnapshot();
      expect(userInPopup).not.toBeNull();
      expect(userInPopup.uid).toBe(uid);

      await driver.call(CoreFunction.SIGN_OUT);
      expect(await driver.getUserSnapshot()).toBeNull();
      await driver.selectMainWindow({ noWait: true });
      await driver.pause(500);
      expect(await driver.getUserSnapshot()).toBeNull();

      const cred2: UserCredential = await driver.call(
        AnonFunction.SIGN_IN_ANONYMOUSLY
      );
      const uid2 = cred2.user.uid;

      await driver.selectPopupWindow();
      await driver.pause(500);
      expect(await driver.getUserSnapshot()).toMatchObject({ uid: uid2 });
    });
  });
});
