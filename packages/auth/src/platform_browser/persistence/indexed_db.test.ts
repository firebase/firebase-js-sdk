/**
 * @license
 * Copyright 2026 Google LLC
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

import { FakeServiceWorker } from '../../../test/helpers/fake_service_worker';
import {
  FAKE_APP_CHECK_CONTROLLER_PROVIDER,
  FAKE_HEARTBEAT_CONTROLLER_PROVIDER,
  TEST_AUTH_DOMAIN,
  TEST_HOST,
  TEST_KEY,
  TEST_SCHEME,
  TEST_TOKEN_HOST,
  testAuth,
  testUser
} from '../../../test/helpers/mock_auth';
import { mockEndpoint } from '../../../test/helpers/api/helper';
import * as mockFetch from '../../../test/helpers/mock_fetch';
import { FirebaseApp } from '@firebase/app';
import { Endpoint } from '../../api';
import { debugErrorMap } from '../../index';
import { AuthImpl } from '../../core/auth/auth_impl';
import { ClientPlatform } from '../../core/util/version';
import { PersistenceInternal, PersistenceType } from '../../core/persistence';
import {
  _persistenceKeyName,
  KeyName,
  PersistenceUserManager
} from '../../core/persistence/persistence_user_manager';
import { browserLocalPersistence } from './local_storage';
import { browserSessionPersistence } from './session_storage';
import {
  SingletonInstantiator,
  _getInstance
} from '../../core/util/instantiator';
import {
  _EventType,
  KeyChangedRequest,
  _TimeoutDuration
} from '../messagechannel/index';
import { Receiver } from '../messagechannel/receiver';
import { Sender } from '../messagechannel/sender';
import * as workerUtil from '../util/worker';
import {
  DB_NAME,
  _deleteObject,
  indexedDBLocalPersistence,
  _clearDatabase,
  _openDatabase,
  _POLLING_INTERVAL_MS,
  _TRANSACTION_RETRY_COUNT,
  _putObject
} from './indexed_db';
import { Mock, MockInstance } from 'vitest';

vi.mock('../util/worker', { spy: true });

interface TestPersistence extends PersistenceInternal {
  _workerInitializationPromise: Promise<void>;
}

describe('platform_browser/persistence/indexed_db', () => {
  const persistence: PersistenceInternal = _getInstance(
    indexedDBLocalPersistence
  );

  beforeEach(() => {
    (persistence as any).dbPromise = null;
    (persistence as any).listeners = {};
    (persistence as any).localCache = {};
    (persistence as any).pendingWrites = 0;
    (persistence as any).stopPolling();
  });

  afterEach(() => {
    (persistence as any).stopPolling();
    vi.restoreAllMocks();
  });

  async function waitUntilPoll(): Promise<void> {
    vi.advanceTimersByTime(_POLLING_INTERVAL_MS + 1);
    // Wait a little for the poll operation to complete
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  it('should work with persistence type', async () => {
    const key = 'my-super-special-persistence-type';
    const value = PersistenceType.LOCAL;
    expect(await persistence._get(key)).toBeNull();
    await persistence._set(key, value);
    expect(await persistence._get(key)).toBe(value);
    expect(await persistence._get('other-key')).toBeNull();
    await persistence._remove(key);
    expect(await persistence._get(key)).toBeNull();
  });

  it('should return blobified user value', async () => {
    const key = 'my-super-special-user';
    const auth = await testAuth();
    const value = testUser(auth, 'some-uid');

    expect(await persistence._get(key)).toBeNull();
    await persistence._set(key, value.toJSON());
    const out = await persistence._get(key);
    expect(out).toEqual(value.toJSON());
    await persistence._remove(key);
    expect(await persistence._get(key)).toBeNull();
  });

  describe('#isAvailable', () => {
    it('should return true if db is available', async () => {
      expect(await persistence._isAvailable()).toBe(true);
    });

    it('should return false if db creation errors repeatedly', async () => {
      (persistence as any).dbPromise = null;
      vi.spyOn(indexedDB, 'open').mockReturnValue({
        addEventListener(evt: string, cb: () => void) {
          if (evt === 'error') {
            cb();
          }
        },
        error: new DOMException('yes there was an error')
      } as any);

      expect(await persistence._isAvailable()).toBe(false);
      expect(vi.mocked(indexedDB.open).mock.calls.length).toBe(
        _TRANSACTION_RETRY_COUNT + 2
      );
    });

    it('should retry if db creation errors temporarily and then succeed', async () => {
      (persistence as any).dbPromise = null;
      const originalOpen = indexedDB.open.bind(indexedDB);
      let errorsToThrow = 2;

      vi.spyOn(indexedDB, 'open').mockImplementation(((
        name: string,
        version?: number
      ) => {
        if (errorsToThrow > 0) {
          errorsToThrow--;
          return {
            addEventListener(evt: string, cb: () => void) {
              if (evt === 'error') {
                cb();
              }
            },
            error: new DOMException('temporary error')
          } as any;
        }
        return originalOpen(name, version);
      }) as typeof indexedDB.open);

      expect(await persistence._isAvailable()).toBe(true);
      expect(vi.mocked(indexedDB.open).mock.calls.length).toBe(3);
    });

    it('should time out without retrying and close late connection if indexedDB.open hangs', async () => {
      (persistence as any).dbPromise = null;
      let successCallback: (() => void) | undefined;
      const fakeDbClose = vi.fn();
      const fakeRequest: any = {
        result: { close: fakeDbClose },
        addEventListener(evt: string, cb: () => void) {
          if (evt === 'success') {
            successCallback = cb;
          }
        }
      };
      vi.spyOn(indexedDB, 'open').mockReturnValue(fakeRequest);

      expect(await persistence._isAvailable()).toBe(false);
      // Should not retry on timeout
      expect(vi.mocked(indexedDB.open).mock.calls.length).toBe(1);

      // If the hung open request eventually succeeds after timeout, it must close the leaked connection
      expect(successCallback).toBeDefined();
      successCallback!();
      expect(fakeDbClose).toHaveBeenCalledTimes(1);
    });

    it('should time out, abort blocked transaction, and return false if readwrite transaction hangs due to a suspended tab', async () => {
      (persistence as any).dbPromise = null;
      const abortSpy = vi.fn();
      const fakeDb: any = {
        close: vi.fn(),
        transaction: () => ({
          objectStore: () => ({
            put: () => ({
              transaction: { abort: abortSpy },
              addEventListener: () => {}
            })
          })
        })
      };

      vi.spyOn(persistence as any, '_openDb').mockResolvedValue(fakeDb);

      expect(await persistence._isAvailable()).toBe(false);
      expect(abortSpy).toHaveBeenCalledTimes(1);
      expect(fakeDb.close).toHaveBeenCalledTimes(1);
    });

    it('should unblock PersistenceUserManager.create and preserve user when a suspended background tab blocks readwrite transactions (#10540)', async () => {
      const auth = await testAuth();
      const user = testUser(auth, 'tab-a-signed-in-uid');
      const userKey = _persistenceKeyName(
        KeyName.AUTH_USER,
        auth.config.apiKey,
        auth.name
      );
      const fallbackLocal = _getInstance<PersistenceInternal>(
        browserLocalPersistence
      );

      try {
        // 1. Tab A signs in and persists the user in real IndexedDB
        await persistence._set(userKey, user.toJSON());
        delete (persistence as any).localCache[userKey];

        // 2. Simulate Tab A suspended mid-poll (holding a frozen readonly transaction):
        //    - readonly transactions ('readonly') succeed BEFORE any 'readwrite' transaction is queued
        //    - once a 'readwrite' transaction is queued in the browser's FIFO lock manager, both
        //      'readwrite' AND subsequent 'readonly' transactions queue behind it and hang!
        const originalTransaction = IDBDatabase.prototype.transaction;
        const abortSpy = vi.fn();
        let readWriteQueuedInBrowser = false;

        vi.spyOn(IDBDatabase.prototype, 'transaction').mockImplementation(
          function (
            this: IDBDatabase,
            storeNames: string | Iterable<string>,
            mode?: IDBTransactionMode
          ) {
            if (mode === 'readwrite') {
              readWriteQueuedInBrowser = true;
            }
            if (mode === 'readwrite' || readWriteQueuedInBrowser) {
              const hungRequest = {
                transaction: { abort: abortSpy },
                addEventListener: () => {}
              };
              return {
                objectStore: () => ({
                  get: () => hungRequest,
                  getAll: () => hungRequest,
                  put: () => hungRequest,
                  delete: () => hungRequest,
                  clear: () => hungRequest
                })
              } as any;
            }
            return originalTransaction.call(
              this,
              typeof storeNames === 'string'
                ? storeNames
                : Array.from(storeNames),
              mode
            );
          }
        );

        // 3. Tab B initializes PersistenceUserManager with [indexedDBLocalPersistence] (single persistence)
        const singleManager = await PersistenceUserManager.create(auth, [
          persistence
        ]);
        expect(abortSpy).toHaveBeenCalledTimes(1);
        // Stop background polling before testing getCurrentUser() so in-flight 800ms _poll()
        // timers from step 3 don't fire during step 4's abortSpy assertions
        singleManager.delete();
        // Keeps indexedDBLocalPersistence and returns the user (cached in localCache during initial _get
        // before _isAvailable queued a readwrite lock) even when subsequent getCurrentUser() times out!
        expect(singleManager.persistence).toBe(persistence);
        expect((await singleManager.getCurrentUser())?.uid).toBe(
          'tab-a-signed-in-uid'
        );

        // 4. Reset simulated lock queue for fresh Tab B2 with [indexedDBLocalPersistence, browserLocalPersistence]
        abortSpy.mockClear();
        readWriteQueuedInBrowser = false;
        delete (persistence as any).localCache[userKey];
        const multiManager = await PersistenceUserManager.create(auth, [
          persistence,
          fallbackLocal
        ]);

        // Verify Tab B2 read the user via readonly _get before _isAvailable queued a readwrite lock,
        // migrated the user to browserLocalPersistence, skipped _remove on the unavailable
        // indexedDBLocalPersistence, and preserved the signed-in user!
        expect(abortSpy).toHaveBeenCalledTimes(1);
        expect(multiManager.persistence).toBe(fallbackLocal);
        expect((await multiManager.getCurrentUser())?.uid).toBe(
          'tab-a-signed-in-uid'
        );
        multiManager.delete();
      } finally {
        vi.restoreAllMocks();
        await persistence._remove(userKey);
        await fallbackLocal._remove(userKey);
      }
    });

    it('should retain indexedDBLocalPersistence and preserve user when cold indexedDB.open takes 1.2s (> _DB_PROBE_TIMEOUT_MS)', async () => {
      const auth = await testAuth();
      const user = testUser(auth, 'cold-device-uid');
      const userKey = _persistenceKeyName(
        KeyName.AUTH_USER,
        auth.config.apiKey,
        auth.name
      );
      const fallbackLocal = _getInstance<PersistenceInternal>(
        browserLocalPersistence
      );

      try {
        await persistence._set(userKey, user.toJSON());

        // Close cached connection to simulate a cold browser startup
        const existingDb = await (persistence as any)._openDb();
        existingDb.close();
        (persistence as any).dbPromise = null;

        const originalOpen = indexedDB.open.bind(indexedDB);
        let openCalls = 0;

        vi.spyOn(indexedDB, 'open').mockImplementation(((
          name: string,
          version?: number
        ) => {
          openCalls++;
          const realReq = originalOpen(name, version);
          if (openCalls <= 2) {
            // Delay the `success` event by 1.2s (> 800ms probe timeout, < 2.5s open timeout)
            const delayedReq: any = {
              get result() {
                return realReq.result;
              },
              get error() {
                return realReq.error;
              },
              addEventListener(type: string, listener: EventListener) {
                if (type === 'success') {
                  realReq.addEventListener('success', evt => {
                    setTimeout(() => listener(evt), 1200);
                  });
                } else {
                  realReq.addEventListener(type, listener);
                }
              }
            };
            return delayedReq;
          }
          return realReq;
        }) as typeof indexedDB.open);

        const manager = await PersistenceUserManager.create(auth, [
          persistence,
          fallbackLocal
        ]);

        // Cold open succeeds on the first attempt without timing out or deleting the user
        expect(openCalls).toBe(1);
        expect(manager.persistence).toBe(persistence);
        expect((await manager.getCurrentUser())?.uid).toBe('cold-device-uid');
        expect((await persistence._get<any>(userKey))?.uid).toBe(
          'cold-device-uid'
        );
      } finally {
        vi.restoreAllMocks();
        await persistence._remove(userKey);
        await fallbackLocal._remove(userKey);
      }
    });
  });

  describe('#addEventListener', () => {
    const key = 'my-key';
    const newValue = 'new-value';
    let callback: Mock;
    let db: IDBDatabase;

    beforeAll(async () => {
      db = await _openDatabase();
    });

    afterAll(async () => {
      db.close();
    });

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      callback = vi.fn();
      persistence._addListener(key, callback);
    });

    afterEach(async () => {
      persistence._removeListener(key, callback);
      await _clearDatabase(db);
      vi.useRealTimers();
    });

    it('should not trigger a listener when there are no changes', async () => {
      await waitUntilPoll();
      expect(callback).not.toHaveBeenCalled();
    });

    it('should trigger a listener when the key changes', async () => {
      await persistence._get(key); // Ensure cache is populated before change
      await _putObject(db, key, newValue);

      await waitUntilPoll();

      expect(callback).toHaveBeenCalledWith(newValue);
    });

    it('should trigger the listener when the key is removed', async () => {
      await _putObject(db, key, newValue);
      await waitUntilPoll();
      callback.mockClear();

      await _deleteObject(db, key);

      await waitUntilPoll();

      expect(callback).toHaveBeenCalledExactlyOnceWith(null);
    });

    it('should not trigger the listener when a different key changes', async () => {
      await persistence._get(key); // Ensure cache is populated
      await _putObject(db, 'other-key', newValue);

      await waitUntilPoll();

      expect(callback).not.toHaveBeenCalled();
    });

    it('should not trigger if a write is pending', async () => {
      await persistence._get(key); // Ensure cache is populated
      await _putObject(db, key, newValue);
      (persistence as any)['pendingWrites'] = 1;

      await waitUntilPoll();

      expect(callback).not.toHaveBeenCalled();
      (persistence as any)['pendingWrites'] = 0;
    });

    describe('with multiple listeners', () => {
      let otherCallback: Mock;

      beforeEach(() => {
        otherCallback = vi.fn();
        persistence._addListener(key, otherCallback);
      });

      afterEach(() => {
        persistence._removeListener(key, otherCallback);
      });

      it('should trigger both listeners if multiple listeners are registered', async () => {
        await persistence._get(key); // Ensure cache is populated
        await _putObject(db, key, newValue);

        await waitUntilPoll();

        expect(callback).toHaveBeenCalledWith(newValue);
        expect(otherCallback).toHaveBeenCalledWith(newValue);
      });
    });
  });

  describe('service worker integration', () => {
    let serviceWorker: ServiceWorker;
    let persistence: TestPersistence;

    beforeEach(() => {
      serviceWorker = new FakeServiceWorker() as unknown as ServiceWorker;
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    describe('as a service worker', () => {
      let sender: Sender;
      let db: IDBDatabase;

      beforeEach(async () => {
        sender = new Sender(serviceWorker);
        vi.spyOn(workerUtil, '_isWorker').mockReturnValue(true);
        vi.spyOn(workerUtil, '_getWorkerGlobalScope').mockReturnValue(
          serviceWorker
        );
        persistence = new (
          indexedDBLocalPersistence as unknown as SingletonInstantiator<TestPersistence>
        )();
        db = await _openDatabase();
      });

      it('should respond to pings', async () => {
        await persistence._workerInitializationPromise;
        const response = await sender._send(
          _EventType.PING,
          {},
          _TimeoutDuration.ACK
        );

        expect(response).toEqual([
          {
            fulfilled: true,
            value: [_EventType.KEY_CHANGED]
          }
        ]);
      });

      it('should let us know if the key didnt actually change on a key changed event', async () => {
        await persistence._workerInitializationPromise;
        const response = await sender._send(
          _EventType.KEY_CHANGED,
          {
            key: 'foo'
          },
          _TimeoutDuration.LONG_ACK
        );

        expect(response).toEqual([
          {
            fulfilled: true,
            value: {
              keyProcessed: false
            }
          }
        ]);
      });

      it('should refresh on key changed events when a key has changed', async () => {
        await persistence._workerInitializationPromise;
        await _putObject(db, 'foo', 'bar');
        const response = await sender._send(
          _EventType.KEY_CHANGED,
          {
            key: 'foo'
          },
          _TimeoutDuration.LONG_ACK
        );

        expect(response).toEqual([
          {
            fulfilled: true,
            value: {
              keyProcessed: true
            }
          }
        ]);
      });
    });

    describe('as a service worker controller', () => {
      let receiver: Receiver;

      beforeEach(() => {
        receiver = Receiver._getInstance(serviceWorker);
        vi.spyOn(workerUtil, '_isWorker').mockReturnValue(false);
        vi.spyOn(workerUtil, '_getActiveServiceWorker').mockResolvedValue(
          serviceWorker
        );
        vi.spyOn(workerUtil, '_getServiceWorkerController').mockReturnValue(
          serviceWorker
        );
        persistence = new (
          indexedDBLocalPersistence as unknown as SingletonInstantiator<TestPersistence>
        )();
      });

      it('should send a ping on init', async () => {
        return new Promise<void>(resolve => {
          receiver._subscribe(_EventType.PING, () => {
            resolve();
            return [_EventType.KEY_CHANGED];
          });
          persistence = new (
            indexedDBLocalPersistence as unknown as SingletonInstantiator<TestPersistence>
          )();
        });
      });

      it('should send a key changed event when a key is set', async () => {
        return new Promise<void>(async resolve => {
          await persistence._workerInitializationPromise;
          const handler = (
            _origin: string,
            data: KeyChangedRequest
          ): { keyProcessed: boolean } => {
            expect(data.key).toBe('foo');
            receiver._unsubscribe(_EventType.KEY_CHANGED, handler);
            resolve();
            return {
              keyProcessed: true
            };
          };
          receiver._subscribe(_EventType.KEY_CHANGED, handler);
          return persistence._set('foo', 'bar');
        });
      });

      it('should send a key changed event when a key is removed', async () => {
        return new Promise<void>(async resolve => {
          const handler = async (
            _origin: string,
            data: KeyChangedRequest
          ): Promise<{ keyProcessed: boolean }> => {
            expect(data.key).toBe('foo');
            const persistedValue = await persistence
              ._get('foo')
              .catch(() => null);
            if (!persistedValue) {
              receiver._unsubscribe(_EventType.KEY_CHANGED, handler);
              resolve();
            }
            return {
              keyProcessed: true
            };
          };
          receiver._subscribe(_EventType.KEY_CHANGED, handler);
          await persistence._workerInitializationPromise;
          await persistence._set('foo', 'bar');
          return persistence._remove('foo');
        });
      });
    });
  });

  describe('closed IndexedDB connection', () => {
    it('should retry by reopening the connection', async () => {
      const closeDb = async (): Promise<void> => {
        const db = await (
          persistence as unknown as {
            _openDb(): Promise<IDBDatabase>;
          }
        )._openDb();
        db.close();
      };
      const key = 'my-super-special-persistence-type';
      const value = PersistenceType.LOCAL;

      expect(await persistence._get(key)).toBeNull();

      await closeDb();
      await persistence._set(key, value);

      await closeDb();
      expect(await persistence._get(key)).toBe(value);

      await closeDb();
      await persistence._remove(key);
      expect(await persistence._get(key)).toBeNull();
    });

    it('should recover and complete operation when pagehide closes connection after _openDb resolves', async () => {
      const key = 'mid-operation-pagehide-key';
      const value = 'mid-operation-pagehide-val';
      const originalOpenDb = (persistence as any)._openDb.bind(persistence);
      let closedOnce = false;

      vi.spyOn(persistence as any, '_openDb').mockImplementation(async () => {
        const openedDb: IDBDatabase = await originalOpenDb();
        if (!closedOnce) {
          closedOnce = true;
          // Simulate pagehide closing the DB connection right after _openDb() resolves
          // before the transaction is created in op(db).
          openedDb.close();
        }
        return openedDb;
      });

      await persistence._set(key, value);
      expect(closedOnce).toBe(true);
      expect(await persistence._get(key)).toBe(value);

      await persistence._remove(key);
      expect(await persistence._get(key)).toBeNull();
    });

    it('should safely handle concurrent operations when the database connection closes mid-flight', async () => {
      const db = await (
        persistence as unknown as {
          _openDb(): Promise<IDBDatabase>;
        }
      )._openDb();
      db.close();

      await Promise.all([
        persistence._set('concurrent-key-1', 'val-1'),
        persistence._set('concurrent-key-2', 'val-2'),
        persistence._get('concurrent-key-1')
      ]);

      expect(await persistence._get('concurrent-key-1')).toBe('val-1');
      expect(await persistence._get('concurrent-key-2')).toBe('val-2');

      await persistence._remove('concurrent-key-1');
      await persistence._remove('concurrent-key-2');
    });

    it('should close db and clear dbPromise when non-timeout retries are exhausted so subsequent operations recover', async () => {
      const closeSpies: MockInstance[] = [];
      const originalOpenDb = (persistence as any)._openDb.bind(persistence);
      (persistence as any).dbPromise = null;

      let shouldFail = true;
      const openDbSpy = vi
        .spyOn(persistence as any, '_openDb')
        .mockImplementation(async () => {
          const openedDb: IDBDatabase = await originalOpenDb();
          closeSpies.push(vi.spyOn(openedDb, 'close'));
          return openedDb;
        });

      await expect(
        (persistence as any)._withRetries(async () => {
          if (shouldFail) {
            throw new DOMException(
              'The database connection is closing.',
              'InvalidStateError'
            );
          }
          return 'ok';
        })
      ).rejects.toThrow('The database connection is closing.');

      // numAttempts++ > _TRANSACTION_RETRY_COUNT (3) runs for numAttempts = 0, 1, 2, 3, 4 (5 attempts total)
      expect(closeSpies).toHaveLength(5);
      for (const spy of closeSpies) {
        expect(spy).toHaveBeenCalledTimes(1);
      }
      // Broken connection promise must be cleared even after final retry exhaustion
      expect((persistence as any).dbPromise).toBeNull();

      // Subsequent operation should open a fresh connection and succeed
      shouldFail = false;
      openDbSpy.mockRestore();
      await persistence._set('recover-after-exhaustion', 'recovered-val');
      expect(await persistence._get('recover-after-exhaustion')).toBe(
        'recovered-val'
      );
      await persistence._remove('recover-after-exhaustion');
    });
  });

  describe('page lifecycle events', () => {
    const key = 'my-key';
    const value = 'my-value';
    let callback: Mock;
    let db: IDBDatabase;

    beforeAll(async () => {
      db = await _openDatabase();
    });

    afterAll(async () => {
      db.close();
    });

    beforeEach(async () => {
      vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
      callback = vi.fn();
      // Ensure we start fresh
      (persistence as any).isClosing = false;
      (persistence as any).dbPromise = null;
    });

    afterEach(() => {
      persistence._removeListener(key, callback);
      (persistence as any).stopPolling();
      vi.useRealTimers();
      vi.restoreAllMocks();
    });

    it('should register event listeners when first listener is added and unregister when last is removed', () => {
      const addSpy = vi.spyOn(window, 'addEventListener');
      const removeSpy = vi.spyOn(window, 'removeEventListener');
      const docAddSpy = vi.spyOn(document, 'addEventListener');

      persistence._addListener(key, callback);
      expect(addSpy).toHaveBeenCalledWith('pagehide', expect.anything());
      expect(addSpy).toHaveBeenCalledWith('pageshow', expect.anything());
      expect(docAddSpy).not.toHaveBeenCalledWith(
        'visibilitychange',
        expect.anything()
      );

      persistence._removeListener(key, callback);
      expect(removeSpy).toHaveBeenCalledWith('pagehide', expect.anything());
      expect(removeSpy).toHaveBeenCalledWith('pageshow', expect.anything());
    });

    it('should pause polling and close DB on pagehide, and resume on pageshow', async () => {
      persistence._addListener(key, callback);
      await persistence._set(key, value);

      // Trigger pagehide
      window.dispatchEvent(new Event('pagehide'));
      expect((persistence as any).isClosing).toBe(true);
      expect((persistence as any).pollTimer).toBeNull();
      expect((persistence as any).dbPromise).toBeNull();

      // Ensure polling doesn't run even if clock ticks
      callback.mockClear();
      vi.advanceTimersByTime(_POLLING_INTERVAL_MS + 1);
      expect(callback).not.toHaveBeenCalled();

      // Trigger pageshow
      window.dispatchEvent(new Event('pageshow'));
      expect((persistence as any).isClosing).toBe(false);
      expect((persistence as any).pollTimer).not.toBeNull();

      // Modify DB in background, ensure polling picks it up after pageshow
      await _putObject(db, key, 'new-value');
      await waitUntilPoll();
      expect(callback).toHaveBeenCalledWith('new-value');
    });

    it('should not close DB or set isClosing on visibilitychange', async () => {
      persistence._addListener(key, callback);
      await persistence._set(key, value);

      // Mock document.visibilityState to 'hidden' and dispatch visibilitychange
      vi.spyOn(Document.prototype, 'visibilityState', 'get').mockReturnValue(
        'hidden'
      );
      document.dispatchEvent(new Event('visibilitychange'));

      expect((persistence as any).isClosing).toBe(false);
      expect((persistence as any).pollTimer).not.toBeNull();

      // Persistence writes should continue to succeed while document is hidden
      await persistence._set(key, 'another-value');
      expect(await persistence._get(key)).toBe('another-value');
    });

    it('should allow _openDb() to resolve and open database even when isClosing is true', async () => {
      (persistence as any).isClosing = true;
      const openedDb = await (
        persistence as unknown as {
          _openDb(): Promise<IDBDatabase>;
        }
      )._openDb();
      expect(openedDb).toBeTruthy();
      openedDb.close();
    });

    it('should allow persistence operations to succeed after pagehide', async () => {
      persistence._addListener(key, callback);
      await persistence._set(key, value);
      window.dispatchEvent(new Event('pagehide'));
      expect((persistence as any).isClosing).toBe(true);

      // Persistence operations should succeed by reopening connection
      await persistence._set(key, 'value-after-pagehide');
      expect(await persistence._get(key)).toBe('value-after-pagehide');
      await persistence._remove(key);
      expect(await persistence._get(key)).toBeNull();
    });

    it('should discard in-flight poll results if pagehide occurs before poll completes', async () => {
      // 1. Seed local cache and listener
      await persistence._set(key, value);
      persistence._addListener(key, callback);
      callback.mockClear();

      // 2. Intercept the _withRetries / getAll call to trigger pagehide before it resolves
      const originalWithRetries = (persistence as any)._withRetries.bind(
        persistence
      );
      vi.spyOn(persistence as any, '_withRetries').mockImplementation(
        async op => {
          // Dispatch pagehide before the operation completes
          window.dispatchEvent(new Event('pagehide'));
          return originalWithRetries(op);
        }
      );

      // 3. Trigger a manual poll (or wait for the timer)
      await (persistence as any)._poll();

      // 4. Assert that the listener was NOT notified with null (sign-out prevented)
      expect(callback).not.toHaveBeenCalledWith(null);
    });

    it('should complete in-flight writes and subsequent reads when visibilitychange or pagehide fires mid-write', async () => {
      persistence._addListener(key, callback);
      const originalOpenDb = (persistence as any)._openDb.bind(persistence);
      let triggeredLifecycle = false;

      vi.spyOn(persistence as any, '_openDb').mockImplementation(async () => {
        const opened = await originalOpenDb();
        if (!triggeredLifecycle && (persistence as any).pendingWrites > 0) {
          triggeredLifecycle = true;
          vi.spyOn(
            Document.prototype,
            'visibilityState',
            'get'
          ).mockReturnValue('hidden');
          document.dispatchEvent(new Event('visibilitychange'));
          window.dispatchEvent(new Event('pagehide'));
        }
        return opened;
      });

      await persistence._set(key, 'popup-auth-user');
      expect(triggeredLifecycle).toBe(true);
      expect((persistence as any).pendingWrites).toBe(0);
      expect(await persistence._get(key)).toBe('popup-auth-user');

      await persistence._remove(key);
      expect(await persistence._get(key)).toBeNull();
    });

    it('should not evict cached user if an in-flight poll returns empty or errors during pagehide', async () => {
      await persistence._set(key, value);
      persistence._addListener(key, callback);
      callback.mockClear();

      // Simulate getAll() returning empty array right as pagehide fires
      const withRetriesSpy = vi
        .spyOn(persistence as any, '_withRetries')
        .mockImplementationOnce(async () => {
          window.dispatchEvent(new Event('pagehide'));
          return [];
        });

      await (persistence as any)._poll();
      expect(withRetriesSpy).toHaveBeenCalledTimes(1);
      expect(callback).not.toHaveBeenCalled();
      expect((persistence as any).localCache[key]).toBe(value);

      // Reset isClosing via pageshow, then verify that if _withRetries rejects with AbortError
      // during pagehide, localCache is untouched
      window.dispatchEvent(new Event('pageshow'));
      withRetriesSpy.mockImplementationOnce(async () => {
        window.dispatchEvent(new Event('pagehide'));
        throw new DOMException('Transaction aborted', 'AbortError');
      });

      await (persistence as any)._poll();
      expect(withRetriesSpy).toHaveBeenCalledTimes(2);
      expect(callback).not.toHaveBeenCalled();
      expect((persistence as any).localCache[key]).toBe(value);
    });

    it('should continue polling while document.visibilityState is hidden so cross-tab sign-out is observed', async () => {
      persistence._addListener(key, callback);
      await persistence._set(key, value);
      callback.mockClear();

      vi.spyOn(Document.prototype, 'visibilityState', 'get').mockReturnValue(
        'hidden'
      );

      // Simulate another tab signing out (deleting the key from IndexedDB) while this tab is hidden
      await _deleteObject(db, key);

      await waitUntilPoll();
      expect(callback).toHaveBeenCalledWith(null);
      expect((persistence as any).localCache[key]).toBeNull();
    });
  });

  describe('signOut and account changes after startup fallback (#10691)', () => {
    const storeName = 'firebaseLocalStorage';
    const app: FirebaseApp = {
      name: 'test-10691',
      options: {},
      automaticDataCollectionEnabled: false
    };
    const fallbackLocal = _getInstance<PersistenceInternal>(
      browserLocalPersistence
    );
    const fallbackSession = _getInstance<PersistenceInternal>(
      browserSessionPersistence
    );
    const defaultHierarchy = [persistence, fallbackLocal, fallbackSession];
    const userKey = _persistenceKeyName(KeyName.AUTH_USER, TEST_KEY, app.name);
    const fallbackSyncKey = _persistenceKeyName(
      `${KeyName.AUTH_USER}FallbackSync`,
      TEST_KEY,
      app.name
    );

    function createAuth(): AuthImpl {
      const auth = new AuthImpl(
        app,
        FAKE_HEARTBEAT_CONTROLLER_PROVIDER,
        FAKE_APP_CHECK_CONTROLLER_PROVIDER,
        {
          apiKey: TEST_KEY,
          authDomain: TEST_AUTH_DOMAIN,
          apiHost: TEST_HOST,
          apiScheme: TEST_SCHEME,
          tokenApiHost: TEST_TOKEN_HOST,
          clientPlatform: ClientPlatform.BROWSER,
          sdkClientVersion: 'testSDK/0.0.0'
        }
      );
      auth._updateErrorMap(debugErrorMap);
      return auth;
    }

    async function unloadPage(auth: AuthImpl): Promise<void> {
      (auth as any).persistenceManager?.delete();
      const idbAny = persistence as any;
      idbAny.stopPolling();
      if (idbAny.dbPromise) {
        try {
          (await idbAny.dbPromise).close();
        } catch {}
      }
      idbAny.dbPromise = null;
      idbAny.localCache = {};
      idbAny.listeners = {};
      idbAny._lastProbeTimedOut = false;
    }

    function startReadonlyBlocker(): Promise<{ stop: () => Promise<void> }> {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction([storeName], 'readonly');
          const store = tx.objectStore(storeName);
          let stopped = false;
          const done = new Promise<void>(res => {
            tx.oncomplete = () => res();
            tx.onabort = () => res();
          });
          const keepAlive = (): void => {
            const getReq = store.get('__no_such_key__');
            getReq.onsuccess = () => {
              if (!stopped) {
                keepAlive();
              }
            };
          };
          keepAlive();
          resolve({
            stop: async () => {
              stopped = true;
              await done;
              db.close();
            }
          });
        };
      });
    }

    function rawIdbGetUser(): Promise<unknown> {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          const getReq = db
            .transaction([storeName], 'readonly')
            .objectStore(storeName)
            .get(userKey);
          getReq.onsuccess = () => {
            db.close();
            resolve(getReq.result ?? null);
          };
          getReq.onerror = () => {
            db.close();
            reject(getReq.error);
          };
        };
      });
    }

    beforeEach(async () => {
      mockFetch.setUp();
      mockEndpoint(Endpoint.GET_ACCOUNT_INFO, {
        users: [
          { localId: 'uid-10691', email: 'a@b.c' },
          { localId: 'uid-second', email: 'second@b.c' }
        ]
      });
      await persistence._remove(userKey).catch(() => {});
      await fallbackLocal._remove(userKey);
      await fallbackLocal._remove(fallbackSyncKey);
      await fallbackSession._remove(userKey);
    });

    afterEach(async () => {
      mockFetch.tearDown();
      (persistence as any).stopPolling();
      await persistence._remove(userKey).catch(() => {});
      await fallbackLocal._remove(userKey);
      await fallbackLocal._remove(fallbackSyncKey);
      await fallbackSession._remove(userKey);
    });

    it('keeps user signed out on reload when IndexedDB stays blocked across both startup and signOut (#10691)', async () => {
      // Page A: sign in and persist to IndexedDB
      const pageA = createAuth();
      await pageA._initializeWithPersistence(defaultHierarchy);
      await pageA._updateCurrentUser(
        testUser(pageA, 'uid-10691', 'a@b.c', true)
      );
      expect((pageA as any).persistenceManager.persistence).toBe(persistence);
      await unloadPage(pageA);

      // Page B: hold a readonly transaction open so readwrite probes/deletes time out
      const blocker = await startReadonlyBlocker();
      try {
        // Page C: load while blocked -> falls back to localStorage, then sign out while still blocked
        const pageC = createAuth();
        await pageC._initializeWithPersistence(defaultHierarchy);
        expect((pageC as any).persistenceManager.persistence).toBe(
          fallbackLocal
        );
        expect(pageC.currentUser?.uid).toBe('uid-10691');

        await pageC.signOut();
        expect(pageC.currentUser).toBeNull();
        expect(await fallbackLocal._get(userKey)).toBeNull();
        // Close Page C BEFORE the blocker releases, simulating immediate tab close
        await unloadPage(pageC);
      } finally {
        await blocker.stop();
      }

      // Page D: reload once IndexedDB is free -> stays signed out and cleans stale IndexedDB record
      const pageD = createAuth();
      await pageD._initializeWithPersistence(defaultHierarchy);
      expect(pageD.currentUser).toBeNull();
      expect((pageD as any).persistenceManager.persistence).toBe(persistence);
      expect(await rawIdbGetUser()).toBeNull();
      expect(await fallbackLocal._get(fallbackSyncKey)).toBeNull();
      await unloadPage(pageD);
    });

    it('clears IndexedDB immediately on signOut when blocker releases after startup fallback', async () => {
      const pageA = createAuth();
      await pageA._initializeWithPersistence(defaultHierarchy);
      await pageA._updateCurrentUser(
        testUser(pageA, 'uid-10691', 'a@b.c', true)
      );
      await unloadPage(pageA);

      const blocker = await startReadonlyBlocker();
      const pageC = createAuth();
      try {
        await pageC._initializeWithPersistence(defaultHierarchy);
        expect((pageC as any).persistenceManager.persistence).toBe(
          fallbackLocal
        );
      } finally {
        await blocker.stop();
      }

      await pageC.signOut();
      expect(pageC.currentUser).toBeNull();
      expect(await rawIdbGetUser()).toBeNull();
      expect(await fallbackLocal._get(fallbackSyncKey)).toBeNull();
      await unloadPage(pageC);

      const pageD = createAuth();
      await pageD._initializeWithPersistence(defaultHierarchy);
      expect(pageD.currentUser).toBeNull();
      await unloadPage(pageD);
    });

    it('preserves second account across reload when switching accounts while IndexedDB is blocked', async () => {
      const pageA = createAuth();
      await pageA._initializeWithPersistence(defaultHierarchy);
      await pageA._updateCurrentUser(
        testUser(pageA, 'uid-10691', 'a@b.c', true)
      );
      await unloadPage(pageA);

      const blocker = await startReadonlyBlocker();
      try {
        const pageC = createAuth();
        await pageC._initializeWithPersistence(defaultHierarchy);
        await pageC.signOut();
        await pageC._updateCurrentUser(
          testUser(pageC, 'uid-second', 'second@b.c', true)
        );
        expect(pageC.currentUser?.uid).toBe('uid-second');
        await unloadPage(pageC);
      } finally {
        await blocker.stop();
      }

      mockFetch.tearDown();
      mockFetch.setUp();
      mockEndpoint(Endpoint.GET_ACCOUNT_INFO, {
        users: [{ localId: 'uid-second', email: 'second@b.c' }]
      });

      const pageD = createAuth();
      await pageD._initializeWithPersistence(defaultHierarchy);
      expect(pageD.currentUser?.uid).toBe('uid-second');
      expect((pageD as any).persistenceManager.persistence).toBe(persistence);
      expect(await fallbackLocal._get(userKey)).toBeNull();
      expect(await fallbackLocal._get(fallbackSyncKey)).toBeNull();
      await unloadPage(pageD);
    });

    it('preserves IndexedDB session when startup _get throws transiently and user does not sign out', async () => {
      const pageA = createAuth();
      await pageA._initializeWithPersistence(defaultHierarchy);
      await pageA._updateCurrentUser(
        testUser(pageA, 'uid-10691', 'a@b.c', true)
      );
      await unloadPage(pageA);

      vi.spyOn(persistence, '_get').mockRejectedValueOnce(
        new Error('DB_TIMEOUT')
      );
      vi.spyOn(persistence, '_isAvailable').mockImplementationOnce(async () => {
        persistence._lastProbeTimedOut = true;
        return false;
      });

      const pageC = createAuth();
      await pageC._initializeWithPersistence(defaultHierarchy);
      expect(pageC.currentUser).toBeNull();
      expect(await fallbackLocal._get(fallbackSyncKey)).toBeNull();
      await unloadPage(pageC);
      vi.restoreAllMocks();

      const pageD = createAuth();
      await pageD._initializeWithPersistence(defaultHierarchy);
      expect(pageD.currentUser?.uid).toBe('uid-10691');
      await unloadPage(pageD);
    });
  });
});
