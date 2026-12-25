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
import { signInWithCustomToken } from '../../core/strategies/custom_token';
import { updateProfile } from '../../core/user/account_info';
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
  _BROADCAST_CHANNEL_NAME,
  DB_NAME,
  _DB_TIMEOUT_MS,
  _DB_TIMEOUTS,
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
    (persistence as any).isClosing = false;
    (persistence as any).activePollPromise = null;
    (persistence as any).stopSync();
    (persistence as any).unregisterLifecycleListeners();
  });

  afterEach(() => {
    (persistence as any).stopSync();
    (persistence as any).unregisterLifecycleListeners();
    vi.restoreAllMocks();
  });

  async function waitUntilPoll(): Promise<void> {
    vi.advanceTimersByTime(_POLLING_INTERVAL_MS + 1);
    // Wait a little for the poll operation to complete
    await new Promise(resolve => setTimeout(resolve, 100));
  }

  async function waitForScheduledPoll(
    target: PersistenceInternal = persistence
  ): Promise<void> {
    while ((target as any).activePollPromise) {
      await (target as any).activePollPromise;
    }
  }

  async function broadcastKeyChange(
    changedKey: string,
    target: PersistenceInternal = persistence
  ): Promise<void> {
    const fence = new BroadcastChannel(_BROADCAST_CHANNEL_NAME);
    const channel = new BroadcastChannel(_BROADCAST_CHANNEL_NAME);
    const delivered = new Promise<void>(resolve => {
      fence.onmessage = () => resolve();
    });
    try {
      channel.postMessage({ key: changedKey });
      await delivered;
      // Yield one macrotask so target's BroadcastChannel.onmessage runs before draining.
      await new Promise(resolve => setTimeout(resolve, 0));
      await waitForScheduledPoll(target);
    } finally {
      fence.onmessage = null;
      fence.close();
      channel.close();
    }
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

    it('returns distinct { available, timedOut } outcomes from _probeAvailability()', async () => {
      expect(await persistence._probeAvailability!()).toEqual({
        available: true,
        timedOut: false
      });

      // Non-timeout error -> timedOut: false
      (persistence as any).dbPromise = null;
      const openErrorSpy = vi.spyOn(indexedDB, 'open').mockReturnValue({
        addEventListener(evt: string, cb: () => void) {
          if (evt === 'error') {
            cb();
          }
        },
        error: new DOMException('blocked', 'SecurityError')
      } as any);
      expect(await persistence._probeAvailability!()).toEqual({
        available: false,
        timedOut: false
      });
      openErrorSpy.mockRestore();

      // Timeout error -> timedOut: true
      (persistence as any).dbPromise = null;
      const fakeDb: any = {
        close: vi.fn(),
        transaction: () => ({
          objectStore: () => ({
            put: () => ({
              transaction: { abort: vi.fn() },
              addEventListener: () => {}
            })
          })
        })
      };
      vi.spyOn(persistence as any, '_openDb').mockResolvedValue(fakeDb);
      expect(await persistence._probeAvailability!()).toEqual({
        available: false,
        timedOut: true
      });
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
        // Detach listeners from step 3 before resetting abortSpy for step 4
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
        // kept indexedDBLocalPersistence as the single source of truth instead of copying the user
        // into localStorage (preventing #10691 split-brain), and preserved the signed-in user!
        expect(abortSpy).toHaveBeenCalledTimes(1);
        expect(multiManager.persistence).toBe(persistence);
        expect(await fallbackLocal._get(userKey)).toBeNull();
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

    describe('with BroadcastChannel', () => {
      beforeEach(async () => {
        callback = vi.fn();
        persistence._addListener(key, callback);
      });

      afterEach(async () => {
        persistence._removeListener(key, callback);
        await _clearDatabase(db);
      });

      it('uses BroadcastChannel instead of background polling timer', () => {
        expect((persistence as any).broadcastChannel).not.toBeNull();
        expect((persistence as any).pollTimer).toBeNull();
      });

      it('should not trigger a listener when there are no changes', async () => {
        await broadcastKeyChange(key);
        expect(callback).not.toHaveBeenCalled();
      });

      it('should trigger a listener when another tab writes via IndexedDBLocalPersistence', async () => {
        await persistence._get(key); // Ensure cache is populated before change
        const otherTabPersistence = new (
          indexedDBLocalPersistence as unknown as SingletonInstantiator<PersistenceInternal>
        )();
        try {
          await otherTabPersistence._set(key, newValue);
          await vi.waitFor(() => {
            expect(callback).toHaveBeenCalledWith(newValue);
          });
        } finally {
          const otherDb = (otherTabPersistence as any).dbPromise;
          if (otherDb) {
            try {
              (await otherDb).close();
            } catch {}
          }
        }
      });

      it('should trigger the listener when another tab removes a key', async () => {
        await persistence._set(key, newValue);
        callback.mockClear();

        const otherTabPersistence = new (
          indexedDBLocalPersistence as unknown as SingletonInstantiator<PersistenceInternal>
        )();
        try {
          await otherTabPersistence._remove(key);
          await vi.waitFor(() => {
            expect(callback).toHaveBeenCalledExactlyOnceWith(null);
          });
        } finally {
          const otherDb = (otherTabPersistence as any).dbPromise;
          if (otherDb) {
            try {
              (await otherDb).close();
            } catch {}
          }
        }
      });

      it('should not trigger the listener or poll when a different key changes', async () => {
        await persistence._get(key); // Ensure cache is populated
        const pollSpy = vi.spyOn(persistence as any, '_poll');
        await _putObject(db, 'other-key', newValue);
        await broadcastKeyChange('other-key');

        expect(pollSpy).not.toHaveBeenCalled();
        expect(callback).not.toHaveBeenCalled();
      });

      it('should defer sync while a write is pending and catch up once the write finishes', async () => {
        await persistence._get(key); // Ensure cache is populated
        let resolveWrite!: () => void;
        const writeGate = new Promise<void>(res => {
          resolveWrite = res;
        });
        let signalBroadcastDone!: () => void;
        const broadcastDone = new Promise<void>(res => {
          signalBroadcastDone = res;
        });

        const pendingWrite = (persistence as any)._withPendingWrite(
          async () => {
            try {
              await _putObject(db, key, newValue);
              await broadcastKeyChange(key);
              await vi.waitFor(() => {
                expect((persistence as any).pollPendingAfterWrite).toBe(true);
              });
            } finally {
              signalBroadcastDone();
            }
            await writeGate;
          }
        );

        try {
          await broadcastDone;
          expect(callback).not.toHaveBeenCalled();
        } finally {
          resolveWrite();
        }
        await pendingWrite;
        await vi.waitFor(() => {
          expect(callback).toHaveBeenCalledExactlyOnceWith(newValue);
        });
      });

      it('should coalesce a BroadcastChannel message arriving mid-poll and catch up after the first poll finishes', async () => {
        await persistence._set(key, 'v1');
        callback.mockClear();

        let releaseFirstPoll: (() => void) | undefined;
        let firstPollStarted!: () => void;
        const firstPollStartedPromise = new Promise<void>(res => {
          firstPollStarted = res;
        });
        const originalWithRetries = (persistence as any)._withRetries.bind(
          persistence
        );
        const withRetriesSpy = vi
          .spyOn(persistence as any, '_withRetries')
          .mockImplementationOnce(async (op, shouldContinue) => {
            // Read the 'v1' snapshot first so Poll #1 cannot observe 'v2' directly;
            // only the queued follow-up poll can discover 'v2'.
            const snapshot = await originalWithRetries(op, shouldContinue);
            firstPollStarted();
            await new Promise<void>(res => {
              releaseFirstPoll = res;
            });
            return snapshot;
          });

        try {
          // Start Poll #1 before writing v2
          (persistence as any).schedulePoll();
          await firstPollStartedPromise;

          // While Poll #1 is in flight, write v2 and send a broadcast -> must queue a follow-up poll
          await _putObject(db, key, 'v2');
          const channel = new BroadcastChannel(_BROADCAST_CHANNEL_NAME);
          try {
            channel.postMessage({ key });
            await vi.waitFor(() => {
              expect((persistence as any).pollQueued).toBe(true);
            });
          } finally {
            channel.close();
          }

          releaseFirstPoll?.();
          releaseFirstPoll = undefined;
          await vi.waitFor(() => {
            expect(callback).toHaveBeenCalledExactlyOnceWith('v2');
          });
          expect(withRetriesSpy).toHaveBeenCalledTimes(2);
          expect((persistence as any).pollQueued).toBe(false);
        } finally {
          releaseFirstPoll?.();
        }
      });

      it('should reject _set and _remove on commit-time transaction abort without updating localCache or broadcasting', async () => {
        await persistence._set(key, 'initial');
        const postMessageSpy = vi.spyOn(
          (persistence as any).broadcastChannel,
          'postMessage'
        );

        // Intercept IDBDatabase.prototype.transaction to abort the transaction right after
        // put/delete request fires success (simulating commit-time QuotaExceededError / abort)
        const originalTransaction = IDBDatabase.prototype.transaction;
        const txSpy = vi
          .spyOn(IDBDatabase.prototype, 'transaction')
          .mockImplementation(function (this: IDBDatabase, storeNames, mode) {
            const tx = originalTransaction.call(this, storeNames, mode);
            if (mode === 'readwrite') {
              const origObjectStore = tx.objectStore.bind(tx);
              tx.objectStore = ((name: string) => {
                const store = origObjectStore(name);
                const origPut = store.put.bind(store);
                store.put = ((...args: Parameters<IDBObjectStore['put']>) => {
                  const req = origPut(...args);
                  req.addEventListener('success', () => {
                    tx.abort();
                  });
                  return req;
                }) as IDBObjectStore['put'];
                const origDelete = store.delete.bind(store);
                store.delete = ((
                  ...args: Parameters<IDBObjectStore['delete']>
                ) => {
                  const req = origDelete(...args);
                  req.addEventListener('success', () => {
                    tx.abort();
                  });
                  return req;
                }) as IDBObjectStore['delete'];
                return store;
              }) as IDBTransaction['objectStore'];
            }
            return tx;
          });

        try {
          await expect(persistence._set(key, 'uncommitted')).rejects.toThrow();
          expect((persistence as any).localCache[key]).toBe('initial');
          expect(postMessageSpy).not.toHaveBeenCalled();

          await expect(persistence._remove(key)).rejects.toThrow();
          expect((persistence as any).localCache[key]).toBe('initial');
          expect(postMessageSpy).not.toHaveBeenCalled();
        } finally {
          txSpy.mockRestore();
        }
        expect(await persistence._get(key)).toBe('initial');
      });

      it('should suppress echo BroadcastChannel posts when IndexedDB already matches, and broadcast when stale localCache diverges', async () => {
        const postMessageSpy = vi.spyOn(
          (persistence as any).broadcastChannel,
          'postMessage'
        );

        await persistence._set(key, newValue);
        expect(postMessageSpy).toHaveBeenCalledTimes(1);

        // Echo write of identical value (e.g. from _onStorageEvent) should not rebroadcast
        await persistence._set(key, newValue);
        expect(postMessageSpy).toHaveBeenCalledTimes(1);

        // Even if localCache is stale (null), removing a record that actually exists in IDB MUST broadcast
        (persistence as any).localCache[key] = null;
        await persistence._remove(key);
        expect(postMessageSpy).toHaveBeenCalledTimes(2);

        // Removing a key that is already absent from IDB should not rebroadcast
        await persistence._remove(key);
        expect(postMessageSpy).toHaveBeenCalledTimes(2);
      });

      it('atomically persists or skips in _setIf based on current IndexedDB value without broadcasting on skip', async () => {
        const postMessageSpy = vi.spyOn(
          (persistence as any).broadcastChannel,
          'postMessage'
        );
        await persistence._set(key, { uid: 'uid-a', v: 1 });
        postMessageSpy.mockClear();

        // Matching predicate -> persists and broadcasts
        const matchRes = await persistence._setIf!(
          key,
          { uid: 'uid-a', v: 2 },
          (existing: any) => existing?.uid === 'uid-a'
        );
        expect(matchRes).toEqual({ persisted: true });
        expect(await persistence._get(key)).toEqual({ uid: 'uid-a', v: 2 });
        expect(postMessageSpy).toHaveBeenCalledTimes(1);

        // Simulate external older-SDK tab deleting key without broadcast
        postMessageSpy.mockClear();
        await _deleteObject(db, key);
        const mismatchNull = await persistence._setIf!(
          key,
          { uid: 'uid-a', v: 3 },
          (existing: any) => existing?.uid === 'uid-a'
        );
        expect(mismatchNull).toEqual({
          persisted: false,
          existingValue: null
        });
        expect(await persistence._get(key)).toBeNull();
        expect((persistence as any).localCache[key]).toBeNull();
        expect(postMessageSpy).not.toHaveBeenCalled();

        // Simulate external older-SDK tab writing uid-b without broadcast
        await _putObject(db, key, { uid: 'uid-b', v: 1 });
        const mismatchOther = await persistence._setIf!(
          key,
          { uid: 'uid-a', v: 4 },
          (existing: any) => existing?.uid === 'uid-a'
        );
        expect(mismatchOther).toEqual({
          persisted: false,
          existingValue: { uid: 'uid-b', v: 1 }
        });
        expect(await persistence._get(key)).toEqual({ uid: 'uid-b', v: 1 });
        expect((persistence as any).localCache[key]).toEqual({
          uid: 'uid-b',
          v: 1
        });
        expect(postMessageSpy).not.toHaveBeenCalled();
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
          await broadcastKeyChange(key);

          expect(callback).toHaveBeenCalledWith(newValue);
          expect(otherCallback).toHaveBeenCalledWith(newValue);
        });
      });
    });

    describe('polling fallback when BroadcastChannel is unavailable', () => {
      beforeEach(async () => {
        vi.stubGlobal('BroadcastChannel', undefined);
        vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
        callback = vi.fn();
        persistence._addListener(key, callback);
      });

      afterEach(async () => {
        try {
          persistence._removeListener(key, callback);
          await _clearDatabase(db);
        } finally {
          vi.useRealTimers();
          vi.unstubAllGlobals();
        }
      });

      it('falls back to polling when BroadcastChannel constructor throws', async () => {
        persistence._removeListener(key, callback);
        vi.stubGlobal(
          'BroadcastChannel',
          class {
            constructor() {
              throw new DOMException('Blocked', 'SecurityError');
            }
          }
        );
        persistence._addListener(key, callback);
        expect((persistence as any).broadcastChannel).toBeNull();
        expect((persistence as any).pollTimer).not.toBeNull();

        // Writes and removals should still resolve cleanly even when BroadcastChannel throws
        await persistence._set(key, newValue);
        expect(await persistence._get(key)).toBe(newValue);
        await persistence._remove(key);
        expect(await persistence._get(key)).toBeNull();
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

      it('should skip overlapping polling ticks while a poll is already in flight', async () => {
        await persistence._set(key, 'v1');
        callback.mockClear();

        let releaseFirstPoll: (() => void) | undefined;
        let firstPollStarted!: () => void;
        const firstPollStartedPromise = new Promise<void>(res => {
          firstPollStarted = res;
        });
        const originalWithRetries = (persistence as any)._withRetries.bind(
          persistence
        );
        const withRetriesSpy = vi
          .spyOn(persistence as any, '_withRetries')
          .mockImplementationOnce(async (op, shouldContinue) => {
            const snapshot = await originalWithRetries(op, shouldContinue);
            firstPollStarted();
            await new Promise<void>(res => {
              releaseFirstPoll = res;
            });
            return snapshot;
          });

        try {
          // Tick 1 starts Poll #1 and holds it open across multiple interval ticks.
          vi.advanceTimersByTime(_POLLING_INTERVAL_MS);
          await firstPollStartedPromise;

          // Subsequent ticks while Poll #1 is in flight must not set pollQueued.
          vi.advanceTimersByTime(_POLLING_INTERVAL_MS * 2);
          expect((persistence as any).pollQueued).toBe(false);

          // Write v2 before releasing Poll #1; because no follow-up poll was queued,
          // completing Poll #1 must not immediately kick off a 0ms-gap Poll #2.
          await _putObject(db, key, 'v2');
          releaseFirstPoll?.();
          releaseFirstPoll = undefined;
          await waitForScheduledPoll();
          await Promise.resolve();

          expect(withRetriesSpy).toHaveBeenCalledTimes(1);
          expect(callback).not.toHaveBeenCalled();

          // The next regular interval tick resumes polling normally and picks up 'v2'.
          await waitUntilPoll();
          expect(withRetriesSpy).toHaveBeenCalledTimes(2);
          expect(callback).toHaveBeenCalledExactlyOnceWith('v2');
        } finally {
          releaseFirstPoll?.();
        }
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

    afterEach(async () => {
      try {
        persistence._removeListener(key, callback);
        (persistence as any).stopSync();
        await _clearDatabase(db);
      } finally {
        vi.useRealTimers();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
      }
    });

    it('should register event listeners when first listener is added and unregister when last is removed', () => {
      const addSpy = vi.spyOn(window, 'addEventListener');
      const removeSpy = vi.spyOn(window, 'removeEventListener');
      const docAddSpy = vi.spyOn(document, 'addEventListener');
      const docRemoveSpy = vi.spyOn(document, 'removeEventListener');

      persistence._addListener(key, callback);
      expect(addSpy).toHaveBeenCalledWith('pagehide', expect.anything());
      expect(addSpy).toHaveBeenCalledWith('pageshow', expect.anything());
      expect(addSpy).toHaveBeenCalledWith('focus', expect.anything());
      expect(docAddSpy).toHaveBeenCalledWith(
        'visibilitychange',
        expect.anything()
      );

      persistence._removeListener(key, callback);
      expect(removeSpy).toHaveBeenCalledWith('pagehide', expect.anything());
      expect(removeSpy).toHaveBeenCalledWith('pageshow', expect.anything());
      expect(removeSpy).toHaveBeenCalledWith('focus', expect.anything());
      expect(docRemoveSpy).toHaveBeenCalledWith(
        'visibilitychange',
        expect.anything()
      );
    });

    it('should close BroadcastChannel and DB on pagehide, and reopen and catch up on pageshow', async () => {
      persistence._addListener(key, callback);
      await persistence._set(key, value);

      // Trigger pagehide
      window.dispatchEvent(new Event('pagehide'));
      expect((persistence as any).isClosing).toBe(true);
      expect((persistence as any).broadcastChannel).toBeNull();
      expect((persistence as any).pollTimer).toBeNull();
      expect((persistence as any).dbPromise).toBeNull();

      // Modify DB while in bfcache and ensure broadcasts do not fire while closed
      callback.mockClear();
      await _putObject(db, key, 'new-value');
      await broadcastKeyChange(key);
      expect(callback).not.toHaveBeenCalled();

      // Trigger pageshow: reopens BroadcastChannel and catches up missed change
      window.dispatchEvent(new Event('pageshow'));
      expect((persistence as any).isClosing).toBe(false);
      expect((persistence as any).broadcastChannel).not.toBeNull();
      expect((persistence as any).pollTimer).toBeNull();

      await waitForScheduledPoll();
      expect(callback).toHaveBeenCalledWith('new-value');
    });

    it('should pause fallback polling and close DB on pagehide, and resume on pageshow when BroadcastChannel is unavailable', async () => {
      vi.stubGlobal('BroadcastChannel', undefined);
      persistence._addListener(key, callback);
      await persistence._set(key, value);

      window.dispatchEvent(new Event('pagehide'));
      expect((persistence as any).isClosing).toBe(true);
      expect((persistence as any).pollTimer).toBeNull();
      expect((persistence as any).dbPromise).toBeNull();

      callback.mockClear();
      vi.advanceTimersByTime(_POLLING_INTERVAL_MS + 1);
      expect(callback).not.toHaveBeenCalled();

      window.dispatchEvent(new Event('pageshow'));
      expect((persistence as any).isClosing).toBe(false);
      expect((persistence as any).pollTimer).not.toBeNull();
      await waitForScheduledPoll();
      expect(callback).not.toHaveBeenCalled();

      await _putObject(db, key, 'new-value');
      await waitUntilPoll();
      expect(callback).toHaveBeenCalledWith('new-value');
    });

    it('should not close DB, close BroadcastChannel, or set isClosing on visibilitychange to hidden', async () => {
      persistence._addListener(key, callback);
      await persistence._set(key, value);

      // Mock document.visibilityState to 'hidden' and dispatch visibilitychange
      vi.spyOn(Document.prototype, 'visibilityState', 'get').mockReturnValue(
        'hidden'
      );
      document.dispatchEvent(new Event('visibilitychange'));

      expect((persistence as any).isClosing).toBe(false);
      expect((persistence as any).broadcastChannel).not.toBeNull();
      expect((persistence as any).pollTimer).toBeNull();

      // Persistence writes should continue to succeed while document is hidden
      await persistence._set(key, 'another-value');
      expect(await persistence._get(key)).toBe('another-value');
    });

    it('should reset isClosing when a new listener is added after pagehide teardown', async () => {
      persistence._addListener(key, callback);
      await persistence._set(key, value);
      window.dispatchEvent(new Event('pagehide'));
      expect((persistence as any).isClosing).toBe(true);

      // Removing last listener while in pagehide unregisters pageshow
      persistence._removeListener(key, callback);

      // Later re-registering a listener should reset isClosing and resume sync
      callback.mockClear();
      persistence._addListener(key, callback);
      expect((persistence as any).isClosing).toBe(false);
      await _putObject(db, key, 'after-readd');
      await broadcastKeyChange(key);
      expect(callback).toHaveBeenCalledExactlyOnceWith('after-readd');
    });

    it('should catch up missed IndexedDB changes when document.visibilityState becomes visible', async () => {
      persistence._addListener(key, callback);
      await persistence._set(key, value);
      callback.mockClear();

      // Simulate DB change while tab was frozen (no BroadcastChannel message received)
      await _putObject(db, key, 'updated-while-frozen');

      vi.spyOn(Document.prototype, 'visibilityState', 'get').mockReturnValue(
        'visible'
      );
      document.dispatchEvent(new Event('visibilitychange'));

      await waitForScheduledPoll();
      expect(callback).toHaveBeenCalledExactlyOnceWith('updated-while-frozen');
    });

    it('should catch up missed IndexedDB changes when window gains focus without visibilitychange', async () => {
      persistence._addListener(key, callback);
      await persistence._set(key, value);
      callback.mockClear();

      // Simulate an older-SDK side-by-side window writing directly without BroadcastChannel
      await _putObject(db, key, 'updated-in-side-by-side-window');

      window.dispatchEvent(new Event('focus'));

      await waitForScheduledPoll();
      expect(callback).toHaveBeenCalledExactlyOnceWith(
        'updated-in-side-by-side-window'
      );
    });

    it('should not queue a duplicate poll when window focus fires right after visibilitychange starts a poll', async () => {
      persistence._addListener(key, callback);
      await persistence._set(key, value);
      callback.mockClear();

      let releaseFirstPoll: (() => void) | undefined;
      let firstPollStarted!: () => void;
      const firstPollStartedPromise = new Promise<void>(res => {
        firstPollStarted = res;
      });
      const originalWithRetries = (persistence as any)._withRetries.bind(
        persistence
      );
      const withRetriesSpy = vi
        .spyOn(persistence as any, '_withRetries')
        .mockImplementationOnce(async (op, shouldContinue) => {
          const snapshot = await originalWithRetries(op, shouldContinue);
          firstPollStarted();
          await new Promise<void>(res => {
            releaseFirstPoll = res;
          });
          return snapshot;
        });

      try {
        vi.spyOn(Document.prototype, 'visibilityState', 'get').mockReturnValue(
          'visible'
        );
        document.dispatchEvent(new Event('visibilitychange'));
        await firstPollStartedPromise;

        // Back-to-back window focus during the in-flight poll should NOT set pollQueued
        window.dispatchEvent(new Event('focus'));
        expect((persistence as any).pollQueued).toBe(false);

        releaseFirstPoll?.();
        releaseFirstPoll = undefined;
        await waitForScheduledPoll();
        expect(withRetriesSpy).toHaveBeenCalledTimes(1);
      } finally {
        releaseFirstPoll?.();
      }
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
        async (op, shouldContinue) => {
          // Dispatch pagehide before the operation completes
          window.dispatchEvent(new Event('pagehide'));
          return originalWithRetries(op, shouldContinue);
        }
      );

      // 3. Trigger a manual poll (or wait for the timer)
      await (persistence as any)._poll();

      // 4. Assert that the listener was NOT notified with null and DB stayed closed (no retry leak)
      expect(callback).not.toHaveBeenCalledWith(null);
      expect((persistence as any).dbPromise).toBeNull();
    });

    it('should not reopen IndexedDB via _withRetries if pagehide aborts an in-flight poll', async () => {
      await persistence._set(key, value);
      persistence._addListener(key, callback);
      callback.mockClear();

      // Intercept IDB transaction inside the real _withRetries loop to simulate pagehide
      // closing the DB right as _poll() attempts to read.
      let txThrew = false;
      const originalTransaction = IDBDatabase.prototype.transaction;
      const txSpy = vi
        .spyOn(IDBDatabase.prototype, 'transaction')
        .mockImplementationOnce(function (this: IDBDatabase, storeNames, mode) {
          window.dispatchEvent(new Event('pagehide'));
          // Synchronously close the connection because onPageHide() closes dbPromise
          // in a microtask; this forces an InvalidStateError into _withRetries's catch block.
          this.close();
          try {
            return originalTransaction.call(this, storeNames, mode);
          } catch (e) {
            txThrew = true;
            throw e;
          }
        });
      const openDbSpy = vi.spyOn(persistence as any, '_openDb');

      try {
        await (persistence as any)._poll();
      } finally {
        txSpy.mockRestore();
      }

      // _openDb should only have been called once (for the initial attempt), never retried after pagehide
      expect(txThrew).toBe(true);
      expect(openDbSpy).toHaveBeenCalledTimes(1);
      expect((persistence as any).isClosing).toBe(true);
      expect((persistence as any).dbPromise).toBeNull();
      expect(callback).not.toHaveBeenCalled();
    });

    it('should discard stale pre-pagehide poll results even after pageshow resets isClosing (pollGeneration guard)', async () => {
      await persistence._set(key, value);
      persistence._addListener(key, callback);
      callback.mockClear();

      let resolveStalePoll!: (rows: unknown[]) => void;
      vi.spyOn(persistence as any, '_withRetries').mockImplementationOnce(
        () =>
          new Promise(resolve => {
            resolveStalePoll = resolve;
          })
      );

      const stalePoll = (persistence as any)._poll();

      // pagehide followed by pageshow resets isClosing to false, but advances pollGeneration
      window.dispatchEvent(new Event('pagehide'));
      window.dispatchEvent(new Event('pageshow'));
      await waitForScheduledPoll();
      expect((persistence as any).isClosing).toBe(false);

      // Now the stale pre-pagehide poll resolves with an empty list -> must be ignored
      resolveStalePoll([]);
      await stalePoll;
      expect(callback).not.toHaveBeenCalled();
      expect((persistence as any).localCache[key]).toBe(value);
    });

    it('should recover from isClosing when visibilitychange becomes visible without a matching pageshow', async () => {
      persistence._addListener(key, callback);
      await persistence._set(key, value);
      callback.mockClear();

      window.dispatchEvent(new Event('pagehide'));
      expect((persistence as any).isClosing).toBe(true);
      expect((persistence as any).broadcastChannel).toBeNull();

      await _putObject(db, key, 'recovered-via-visibility');
      vi.spyOn(Document.prototype, 'visibilityState', 'get').mockReturnValue(
        'visible'
      );
      document.dispatchEvent(new Event('visibilitychange'));

      expect((persistence as any).isClosing).toBe(false);
      expect((persistence as any).broadcastChannel).not.toBeNull();
      await waitForScheduledPoll();
      expect(callback).toHaveBeenCalledExactlyOnceWith(
        'recovered-via-visibility'
      );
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

      // Reset isClosing via pageshow, wait for its catch-up poll, then verify that if _withRetries
      // rejects with AbortError during pagehide, localCache is untouched
      window.dispatchEvent(new Event('pageshow'));
      await waitForScheduledPoll();
      withRetriesSpy.mockClear();
      withRetriesSpy.mockImplementationOnce(async () => {
        window.dispatchEvent(new Event('pagehide'));
        throw new DOMException('Transaction aborted', 'AbortError');
      });

      await (persistence as any)._poll();
      expect(withRetriesSpy).toHaveBeenCalledTimes(1);
      expect(callback).not.toHaveBeenCalled();
      expect((persistence as any).localCache[key]).toBe(value);
    });

    it('should continue observing cross-tab sign-out while document.visibilityState is hidden', async () => {
      persistence._addListener(key, callback);
      await persistence._set(key, value);
      callback.mockClear();

      vi.spyOn(Document.prototype, 'visibilityState', 'get').mockReturnValue(
        'hidden'
      );
      document.dispatchEvent(new Event('visibilitychange'));

      // Simulate another tab signing out (deleting the key from IndexedDB) while this tab is hidden
      const otherTabPersistence = new (
        indexedDBLocalPersistence as unknown as SingletonInstantiator<PersistenceInternal>
      )();
      try {
        await otherTabPersistence._remove(key);
        await vi.waitFor(() => {
          expect(callback).toHaveBeenCalledWith(null);
        });
        expect((persistence as any).localCache[key]).toBeNull();
      } finally {
        const otherDb = (otherTabPersistence as any).dbPromise;
        if (otherDb) {
          try {
            (await otherDb).close();
          } catch {}
        }
      }
    });
  });

  describe('Auth state under IndexedDB write contention (#10691, #10826)', () => {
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
    let createdAuths: AuthImpl[] = [];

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
      createdAuths.push(auth);
      return auth;
    }

    async function unloadPage(auth: AuthImpl): Promise<void> {
      (auth as any).persistenceManager?.delete();
      await auth._delete();
      const idbAny = persistence as any;
      idbAny.stopSync();
      idbAny.unregisterLifecycleListeners();
      if (idbAny.dbPromise) {
        try {
          (await idbAny.dbPromise).close();
        } catch {}
      }
      idbAny.dbPromise = null;
      idbAny.localCache = {};
      idbAny.listeners = {};
      idbAny.isClosing = false;
      idbAny.activePollPromise = null;
    }

    function startReadonlyBlocker(): Promise<{ stop: () => Promise<void> }> {
      return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME);
        req.onerror = () => reject(req.error);
        req.onblocked = () => reject(new Error('indexedDB.open blocked'));
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction([storeName], 'readonly');
          const store = tx.objectStore(storeName);
          let stopped = false;
          const done = new Promise<void>(res => {
            tx.oncomplete = () => res();
            tx.onabort = () => res();
            tx.onerror = () => res();
          });
          const keepAlive = (): void => {
            const getReq = store.get('__no_such_key__');
            getReq.onsuccess = () => {
              if (!stopped) {
                keepAlive();
              }
            };
            getReq.onerror = () => {};
          };
          keepAlive();
          resolve({
            stop: async () => {
              stopped = true;
              try {
                tx.abort();
              } catch {}
              await done;
              db.close();
            }
          });
        };
      });
    }

    beforeEach(async () => {
      createdAuths = [];
      mockFetch.setUp();
      mockEndpoint(Endpoint.GET_ACCOUNT_INFO, {
        users: [{ localId: 'uid-10691', email: 'a@b.c' }]
      });
      await persistence._remove(userKey).catch(() => {});
      await fallbackLocal._remove(userKey);
      await fallbackSession._remove(userKey);
    });

    afterEach(async () => {
      try {
        for (const auth of createdAuths) {
          await unloadPage(auth);
        }
        createdAuths = [];
        await persistence._remove(userKey).catch(() => {});
        if ((persistence as any).dbPromise) {
          try {
            (await (persistence as any).dbPromise).close();
          } catch {}
          (persistence as any).dbPromise = null;
        }
        await fallbackLocal._remove(userKey);
        await fallbackSession._remove(userKey);
      } finally {
        mockFetch.tearDown();
      }
    });

    it('persists a successful sign-in when an IndexedDB write is temporarily blocked beyond the regular timeout (#10826)', async () => {
      const auth = createAuth();
      await auth._initializeWithPersistence(defaultHierarchy);
      const signInRoute = mockEndpoint(Endpoint.SIGN_IN_WITH_CUSTOM_TOKEN, {
        localId: 'uid-10691',
        idToken: 'id-token',
        refreshToken: 'refresh-token',
        expiresIn: '3600'
      });
      const blocker = await startReadonlyBlocker();
      const signIn = signInWithCustomToken(auth, 'custom-token');
      // Attach a handler immediately so a regression fails this test rather than
      // producing an unhandled rejection while we hold the database lock.
      void signIn.catch(() => {});
      try {
        await vi.waitFor(() => {
          expect((persistence as any).pendingWrites).toBe(1);
        });
        await new Promise(resolve => setTimeout(resolve, _DB_TIMEOUT_MS + 100));
        expect(auth.currentUser).toBeNull();
      } finally {
        await blocker.stop();
      }

      const { user } = await signIn;
      expect(signInRoute.calls).toHaveLength(1);
      expect(auth.currentUser).toBe(user);
      expect(await persistence._get(userKey)).toEqual(user.toJSON());
      expect(await fallbackLocal._get(userKey)).toBeNull();
    }, 15000);

    it('persists a profile update after a temporary IndexedDB write lock (#10826)', async () => {
      const auth = createAuth();
      await auth._initializeWithPersistence(defaultHierarchy);
      const user = testUser(auth, 'uid-10691', 'a@b.c', true);
      await auth._updateCurrentUser(user);
      mockEndpoint(Endpoint.SET_ACCOUNT_INFO, {
        displayName: 'Updated name'
      });
      const blocker = await startReadonlyBlocker();
      const update = updateProfile(user, { displayName: 'Updated name' });
      void update.catch(() => {});
      try {
        await vi.waitFor(() => {
          expect((persistence as any).pendingWrites).toBe(1);
        });
        await new Promise(resolve => setTimeout(resolve, _DB_TIMEOUT_MS + 100));
      } finally {
        await blocker.stop();
      }

      await update;
      expect(await persistence._get(userKey)).toEqual(user.toJSON());
      expect(user.displayName).toBe('Updated name');
      expect(await fallbackLocal._get(userKey)).toBeNull();
    }, 15000);

    it('still rejects a sign-in if the IndexedDB save cannot complete, without persisting a late user (#10826)', async () => {
      const auth = createAuth();
      await auth._initializeWithPersistence(defaultHierarchy);
      mockEndpoint(Endpoint.SIGN_IN_WITH_CUSTOM_TOKEN, {
        localId: 'uid-10691',
        idToken: 'id-token',
        refreshToken: 'refresh-token',
        expiresIn: '3600'
      });
      const blocker = await startReadonlyBlocker();
      const originalTimeout = _DB_TIMEOUTS.userSave;
      _DB_TIMEOUTS.userSave = 1000;
      try {
        await expect(
          signInWithCustomToken(auth, 'custom-token')
        ).rejects.toThrow('DB_TIMEOUT');
        expect(auth.currentUser).toBeNull();
        expect(await fallbackLocal._get(userKey)).toBeNull();
      } finally {
        _DB_TIMEOUTS.userSave = originalTimeout;
        await blocker.stop();
      }
      expect(await persistence._get(userKey)).toBeNull();
    }, 5000);

    it('keeps IndexedDB as single source of truth on probe timeout, rejects signOut while blocked, and stays signed out once unblocked', async () => {
      // Page A: sign in and persist to IndexedDB
      const pageA = createAuth();
      await pageA._initializeWithPersistence(defaultHierarchy);
      await pageA._updateCurrentUser(
        testUser(pageA, 'uid-10691', 'a@b.c', true)
      );
      expect((pageA as any).persistenceManager.persistence).toBe(persistence);
      await unloadPage(pageA);

      // Page B: simulate an external readonly lock on firebaseLocalStorage
      const blocker = await startReadonlyBlocker();
      const pageC = createAuth();
      try {
        // Page C starts while blocked: authStateReady() still resolves and keeps IndexedDB
        // without copying the session into localStorage.
        await pageC._initializeWithPersistence(defaultHierarchy);
        expect((pageC as any).persistenceManager.persistence).toBe(persistence);
        expect(pageC.currentUser?.uid).toBe('uid-10691');
        expect(await fallbackLocal._get(userKey)).toBeNull();

        const stateSpy = vi.fn();
        pageC.onAuthStateChanged(stateSpy);
        await pageC.authStateReady();
        stateSpy.mockClear();

        // While the blocker is still held, signOut rejects instead of silently resolving
        // against a fallback store while leaving IndexedDB intact, and keeps currentUser
        // consistent with storage until removal actually succeeds.
        await expect(pageC.signOut()).rejects.toThrow('DB_TIMEOUT');
        expect(pageC.currentUser?.uid).toBe('uid-10691');
        expect(stateSpy).not.toHaveBeenCalled();
      } finally {
        await blocker.stop();
      }

      // Once unblocked, signOut clears IndexedDB directly and reload stays signed out.
      const postUnblockSpy = vi.fn();
      pageC.onAuthStateChanged(postUnblockSpy);
      await pageC.authStateReady();
      postUnblockSpy.mockClear();
      await pageC.signOut();
      expect(pageC.currentUser).toBeNull();
      expect(postUnblockSpy).toHaveBeenCalledWith(null);
      await unloadPage(pageC);

      const pageD = createAuth();
      await pageD._initializeWithPersistence(defaultHierarchy);
      expect(pageD.currentUser).toBeNull();
      expect(await persistence._get(userKey)).toBeNull();
      expect(await fallbackLocal._get(userKey)).toBeNull();
    }, 20000);

    it('purges pre-existing stale localStorage duplicate during timeout startup so signOut stays signed out on reload (#10691 upgrade)', async () => {
      // Seed BOTH IndexedDB and localStorage with the user (simulating pre-existing #10553 split-brain)
      const pageA = createAuth();
      await pageA._initializeWithPersistence(defaultHierarchy);
      const user = testUser(pageA, 'uid-10691', 'a@b.c', true);
      await pageA._updateCurrentUser(user);
      await fallbackLocal._set(userKey, user.toJSON());
      expect(await fallbackLocal._get(userKey)).not.toBeNull();
      await unloadPage(pageA);

      // Page C starts while IndexedDB write probe times out -> keeps IndexedDB AND purges stale localStorage
      const blocker = await startReadonlyBlocker();
      const pageC = createAuth();
      try {
        await pageC._initializeWithPersistence(defaultHierarchy);
        expect((pageC as any).persistenceManager.persistence).toBe(persistence);
        expect(pageC.currentUser?.uid).toBe('uid-10691');
        expect(await fallbackLocal._get(userKey)).toBeNull();
      } finally {
        await blocker.stop();
      }

      // Clean signOut + reload must stay signed out (no zombie resurrection from stale localStorage)
      await pageC.signOut();
      expect(pageC.currentUser).toBeNull();
      await unloadPage(pageC);

      const pageD = createAuth();
      await pageD._initializeWithPersistence(defaultHierarchy);
      expect(pageD.currentUser).toBeNull();
      expect(await persistence._get(userKey)).toBeNull();
      expect(await fallbackLocal._get(userKey)).toBeNull();
    }, 20000);

    it('does not resurrect signed-out or switched user from an older-SDK tab on token refresh', async () => {
      const pageNew = createAuth();
      await pageNew._initializeWithPersistence(defaultHierarchy);
      pageNew._startProactiveRefresh();
      const userA = testUser(pageNew, 'uid-10691', 'a@b.c', true);
      await pageNew._updateCurrentUser(userA);

      const { apiKey, tokenApiHost, apiScheme } = pageNew.config;
      const tokenEndpoint = `${apiScheme}://${tokenApiHost}${Endpoint.TOKEN}?key=${apiKey}`;
      mockFetch.mock(tokenEndpoint, {
        'access_token': 'refreshed-token-user-a',
        'refresh_token': 'refresh-token-user-a',
        'expires_in': '3600'
      });

      const stateSpy = vi.fn();
      pageNew.onAuthStateChanged(stateSpy);
      await pageNew.authStateReady();
      stateSpy.mockClear();

      // 1. Simulate an older SDK tab signing out directly in IndexedDB (no BroadcastChannel)
      const rawDb = await _openDatabase();
      try {
        await _deleteObject(rawDb, userKey);

        // Token refresh in the new-SDK tab must NOT write userA back into IndexedDB
        await pageNew.currentUser!.getIdToken(true);

        expect(pageNew.currentUser).toBeNull();
        expect(stateSpy).toHaveBeenCalledWith(null);
        expect(await persistence._get(userKey)).toBeNull();

        // 2. Simulate an older SDK tab switching from userA to userB directly in IndexedDB
        const userA2 = testUser(pageNew, 'uid-10691', 'a@b.c', true);
        await pageNew._updateCurrentUser(userA2);
        stateSpy.mockClear();

        const userB = testUser(pageNew, 'uid-other', 'b@b.c', true);
        await _putObject(rawDb, userKey, userB.toJSON());

        await pageNew.currentUser!.getIdToken(true);

        expect(pageNew.currentUser?.uid).toBe('uid-other');
        expect(stateSpy).toHaveBeenCalledWith(
          expect.objectContaining({ uid: 'uid-other' })
        );
        expect((await persistence._get<any>(userKey))?.uid).toBe('uid-other');
      } finally {
        rawDb.close();
      }
    }, 20000);

    it('keeps blocked-IDB startup fast by reusing initial user and skipping unchanged _set, and resolves getIdToken(true) without killing listeners', async () => {
      // Page A: sign in and persist to IndexedDB
      const pageA = createAuth();
      await pageA._initializeWithPersistence(defaultHierarchy);
      const userA = testUser(pageA, 'uid-10691', 'a@b.c', true);
      await pageA._updateCurrentUser(userA);
      await unloadPage(pageA);

      // Start readonly blocker simulating a frozen older-SDK tab
      const blocker = await startReadonlyBlocker();
      const pageC = createAuth();
      try {
        const getSpy = vi.spyOn(persistence, '_get');
        const setSpy = vi.spyOn(persistence, '_set');
        const startMs = Date.now();

        await pageC._initializeWithPersistence(defaultHierarchy);
        const elapsedMs = Date.now() - startMs;

        // Reuses user read during PersistenceUserManager.create() and skips unchanged _set:
        // startup finishes right after the 800ms probe timeout instead of stalling for 5.8s.
        expect(getSpy).toHaveBeenCalledTimes(1);
        expect(setSpy).not.toHaveBeenCalled();
        expect(elapsedMs).toBeLessThan(2500);
        expect((pageC as any).persistenceManager.persistence).toBe(persistence);
        expect(pageC.currentUser?.uid).toBe('uid-10691');

        // While IndexedDB is still blocked, getIdToken(true) should still resolve the fresh
        // STS token and notify onIdTokenChanged (logging instead of rejecting).
        const { apiKey, tokenApiHost, apiScheme } = pageC.config;
        const tokenEndpoint = `${apiScheme}://${tokenApiHost}${Endpoint.TOKEN}?key=${apiKey}`;
        mockFetch.mock(tokenEndpoint, {
          'access_token': 'fresh-blocked-idb-token',
          'refresh_token': 'refresh-token',
          'expires_in': '3600'
        });

        const idTokenSpy = vi.fn();
        pageC.onIdTokenChanged(idTokenSpy);
        await pageC.authStateReady();
        idTokenSpy.mockClear();
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const freshToken = await pageC.currentUser!.getIdToken(true);
        expect(freshToken).toBe('fresh-blocked-idb-token');
        expect(idTokenSpy).toHaveBeenCalledWith(
          expect.objectContaining({ uid: 'uid-10691' })
        );
        expect(warnSpy).toHaveBeenCalled();
      } finally {
        await blocker.stop();
      }
    }, 20000);

    it('returns cached null on DB_TIMEOUT after _poll observes deletion so queued cross-tab sign-out does not wedge', async () => {
      const page = createAuth();
      await page._initializeWithPersistence(defaultHierarchy);
      const userA = testUser(page, 'uid-signout-timeout', 'a@b.c', true);
      await page._updateCurrentUser(userA);

      // Simulate an external tab deleting the record and _poll() advancing localCache[userKey] to null.
      const rawDb = await _openDatabase();
      try {
        await _deleteObject(rawDb, userKey);
      } finally {
        rawDb.close();
      }

      // Gate auth's queue so _onStorageEvent() runs its _get(userKey) after DB starts timing out.
      let releaseQueue!: () => void;
      const queuedTask = (page as any).queue(
        () =>
          new Promise<void>(resolve => {
            releaseQueue = resolve;
          })
      );

      await (persistence as any)._poll();
      expect((persistence as any).localCache[userKey]).toBeNull();

      const withRetriesSpy = vi
        .spyOn(persistence as any, '_withRetries')
        .mockRejectedValue(new Error('DB_TIMEOUT'));
      try {
        // Cold keys absent from localCache must still reject on DB_TIMEOUT.
        await expect(
          persistence._get('firebase:authUser:api-key:never-cached')
        ).rejects.toThrow('DB_TIMEOUT');

        // Releasing the queue lets the already-scheduled _onStorageEvent() read cached null.
        releaseQueue();
        await queuedTask;
        await (page as any).queue(async () => {});
        expect(page.currentUser).toBeNull();
      } finally {
        withRetriesSpy.mockRestore();
      }
    });
  });
});
