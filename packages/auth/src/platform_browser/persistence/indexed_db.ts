/**
 * @license
 * Copyright 2019 Google LLC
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

import { Persistence } from '../../model/public_types';
import {
  ConditionalSetResult,
  DB_TIMEOUT_ERROR,
  PersistedBlob,
  PersistenceInternal as InternalPersistence,
  PersistenceType,
  PersistenceValue,
  StorageEventListener,
  STORAGE_AVAILABLE_KEY
} from '../../core/persistence/';
import {
  _EventType,
  _PingResponse,
  KeyChangedResponse,
  KeyChangedRequest,
  PingRequest,
  _TimeoutDuration
} from '../messagechannel/index';
import { Receiver } from '../messagechannel/receiver';
import { Sender } from '../messagechannel/sender';
import {
  _isWorker,
  _getActiveServiceWorker,
  _getServiceWorkerController,
  _getWorkerGlobalScope
} from '../util/worker';
import { _logWarn } from '../../core/util/log';

export const DB_NAME = 'firebaseLocalStorageDb';
const DB_VERSION = 1;
const DB_OBJECTSTORE_NAME = 'firebaseLocalStorage';
const DB_DATA_KEYPATH = 'fbase_key';
export const _BROADCAST_CHANNEL_NAME = 'firebase:auth:idb';

export const _POLLING_INTERVAL_MS = 800;
export const _TRANSACTION_RETRY_COUNT = 3;
/**
 * Short timeout scoped to the `readwrite` availability probe in `_isAvailable()`.
 * Matches `_POLLING_INTERVAL_MS` so that if a background tab is suspended while
 * holding a `readonly` poll transaction that blocks `readwrite` transactions
 * (#10540), the startup probe fails fast and aborts its queued transaction in
 * under a second without blocking fallback or user loading.
 */
export const _DB_PROBE_TIMEOUT_MS = 800;
/**
 * Timeout for opening the database and regular IndexedDB read/write requests.
 * Kept at multiple seconds to accommodate cold `indexedDB.open()` or slow disk
 * I/O on low-end devices without premature timeouts.
 */
export const _DB_TIMEOUT_MS = 2500;

interface DBObject {
  [DB_DATA_KEYPATH]: string;
  value: PersistedBlob;
}

/**
 * Promise wrapper for IDBRequest
 *
 * Unfortunately we can't cleanly extend Promise<T> since promises are not callable in ES6
 *
 */
class DBPromise<T> {
  constructor(private readonly request: IDBRequest) {}

  toPromise(timeoutMs: number | null = _DB_TIMEOUT_MS): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false;
      const timer =
        timeoutMs === null
          ? undefined
          : setTimeout(() => {
              if (!settled) {
                settled = true;
                try {
                  this.request.transaction?.abort();
                } catch {}
                reject(new Error(DB_TIMEOUT_ERROR));
              }
            }, timeoutMs);

      this.request.addEventListener('success', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(this.request.result);
        }
      });
      this.request.addEventListener('error', () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(this.request.error);
        }
      });
    });
  }
}

function getObjectStore(db: IDBDatabase, isReadWrite: boolean): IDBObjectStore {
  return db
    .transaction([DB_OBJECTSTORE_NAME], isReadWrite ? 'readwrite' : 'readonly')
    .objectStore(DB_OBJECTSTORE_NAME);
}

export async function _clearDatabase(db: IDBDatabase): Promise<void> {
  const objectStore = getObjectStore(db, true);
  return new DBPromise<void>(objectStore.clear()).toPromise();
}

export function _deleteDatabase(): Promise<void> {
  const request = indexedDB.deleteDatabase(DB_NAME);
  return new DBPromise<void>(request).toPromise();
}

export function _openDatabase(
  timeoutMs: number | null = _DB_TIMEOUT_MS
): Promise<IDBDatabase> {
  const request = indexedDB.open(DB_NAME, DB_VERSION);
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer =
      timeoutMs === null
        ? undefined
        : setTimeout(() => {
            if (!settled) {
              settled = true;
              reject(new Error(DB_TIMEOUT_ERROR));
            }
          }, timeoutMs);

    request.addEventListener('error', () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(request.error);
      }
    });

    request.addEventListener('upgradeneeded', () => {
      const db = request.result;

      try {
        db.createObjectStore(DB_OBJECTSTORE_NAME, { keyPath: DB_DATA_KEYPATH });
      } catch (e) {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(e);
        }
      }
    });

    request.addEventListener('success', async () => {
      const db: IDBDatabase = request.result;
      if (settled) {
        db.close();
        return;
      }
      clearTimeout(timer);
      // Strange bug that occurs in Firefox when multiple tabs are opened at the
      // same time. The only way to recover seems to be deleting the database
      // and re-initializing it.
      // https://github.com/firebase/firebase-js-sdk/issues/634

      if (!db.objectStoreNames.contains(DB_OBJECTSTORE_NAME)) {
        // Need to close the database or else you get a `blocked` event
        db.close();
        try {
          // Note: if `deleteDatabase` is `blocked` by another tab's open connection and
          // times out (`DB_TIMEOUT_ERROR`), `request.transaction` is null so the browser
          // keeps the delete request queued until all blocking connections close.
          await _deleteDatabase();
          const reopenedDb = await _openDatabase(timeoutMs);
          settled = true;
          resolve(reopenedDb);
        } catch (e) {
          if (!settled) {
            settled = true;
            reject(e);
          }
        }
      } else {
        settled = true;
        resolve(db);
      }
    });
  });
}

export async function _putObject(
  db: IDBDatabase,
  key: string,
  value: PersistenceValue,
  timeoutMs = _DB_TIMEOUT_MS
): Promise<void> {
  const request = getObjectStore(db, true).put({
    [DB_DATA_KEYPATH]: key,
    value
  });
  return new DBPromise<void>(request).toPromise(timeoutMs);
}

async function getObject(
  db: IDBDatabase,
  key: string,
  timeoutMs: number | null = _DB_TIMEOUT_MS
): Promise<PersistedBlob | null> {
  const request = getObjectStore(db, false).get(key);
  const data = await new DBPromise<DBObject | undefined>(request).toPromise(
    timeoutMs
  );
  return data === undefined ? null : data.value;
}

export function _deleteObject(
  db: IDBDatabase,
  key: string,
  timeoutMs = _DB_TIMEOUT_MS
): Promise<void> {
  const request = getObjectStore(db, true).delete(key);
  return new DBPromise<void>(request).toPromise(timeoutMs);
}

function createTransactionAbortError(tx: IDBTransaction): Error {
  if (tx.error) {
    return tx.error;
  }
  return typeof DOMException === 'function'
    ? new DOMException('Transaction aborted', 'AbortError')
    : new Error('Transaction aborted');
}

interface MutationOutcome {
  changed: boolean;
  skipped: boolean;
  existingValue: PersistenceValue | null;
}

function hasValueChanged(
  existing: DBObject | undefined,
  value: PersistenceValue
): boolean {
  if (existing === undefined) {
    return true;
  }
  try {
    return JSON.stringify(existing.value) !== JSON.stringify(value);
  } catch {
    return true;
  }
}

function mutateObjectAndDetectChange(
  db: IDBDatabase,
  key: string,
  mutate: (
    store: IDBObjectStore,
    existing: DBObject | undefined
  ) => { request: IDBRequest | null; changed: boolean },
  timeoutMs = _DB_TIMEOUT_MS
): Promise<MutationOutcome> {
  const tx = db.transaction([DB_OBJECTSTORE_NAME], 'readwrite');
  const store = tx.objectStore(DB_OBJECTSTORE_NAME);
  return new Promise<MutationOutcome>((resolve, reject) => {
    let settled = false;
    let writeSucceeded = false;
    let outcome: MutationOutcome = {
      changed: true,
      skipped: false,
      existingValue: null
    };
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          tx.abort();
        } catch {}
        reject(new Error(DB_TIMEOUT_ERROR));
      }
    }, timeoutMs);

    const finish = (result: MutationOutcome): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(result);
      }
    };

    const fail = (err: unknown): void => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    };

    try {
      tx.addEventListener('complete', () => {
        if (writeSucceeded) {
          finish(outcome);
        }
      });
      tx.addEventListener('error', () =>
        fail(tx.error ?? new Error('IndexedDB transaction error'))
      );
      tx.addEventListener('abort', () => fail(createTransactionAbortError(tx)));

      const getRequest = store.get(key);
      getRequest.addEventListener('error', () => fail(getRequest.error));
      getRequest.addEventListener('success', () => {
        if (settled) {
          return;
        }
        try {
          const existing = getRequest.result as DBObject | undefined;
          const existingValue = existing?.value ?? null;
          const { request, changed } = mutate(store, existing);
          if (!request) {
            outcome = { changed: false, skipped: true, existingValue };
            writeSucceeded = true;
            return;
          }
          outcome = { changed, skipped: false, existingValue };
          request.addEventListener('error', () => fail(request.error));
          request.addEventListener('success', () => {
            writeSucceeded = true;
          });
        } catch (e) {
          try {
            tx.abort();
          } catch {}
          fail(e);
        }
      });
    } catch (e) {
      fail(e);
    }
  });
}

class IndexedDBLocalPersistence implements InternalPersistence {
  static type: 'LOCAL' = 'LOCAL';

  type = PersistenceType.LOCAL;
  private dbPromise: Promise<IDBDatabase> | null = null;
  readonly _shouldAllowMigration = true;

  private readonly listeners: Record<string, Set<StorageEventListener>> = {};
  private readonly localCache: Record<string, PersistenceValue | null> = {};
  // setTimeout return value is platform specific
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private pollTimer: any | null = null;
  private broadcastChannel: BroadcastChannel | null = null;
  private activePollPromise: Promise<void> | null = null;
  private pollQueued = false;
  private pollPendingAfterWrite = false;
  private pollGeneration = 0;
  private isClosing = false;
  private pendingWrites = 0;

  private receiver: Receiver | null = null;
  private sender: Sender | null = null;
  private serviceWorkerReceiverAvailable = false;
  private activeServiceWorker: ServiceWorker | null = null;
  // Visible for testing only
  readonly _workerInitializationPromise: Promise<void>;

  private readonly onPageHide = (): void => {
    this.isClosing = true;
    this.stopSync();
    if (this.dbPromise) {
      this.dbPromise.then(db => db.close()).catch(() => {});
      this.dbPromise = null;
    }
  };

  private resumeSync(): void {
    this.isClosing = false;
    if (Object.keys(this.listeners).length > 0) {
      this.startSync();
      // Catch up on any IndexedDB updates that occurred while cached in bfcache.
      this.schedulePoll();
    }
  }

  private readonly onPageShow = (): void => {
    if (this.isClosing) {
      this.resumeSync();
    }
  };

  private readonly onVisibilityChange = (): void => {
    if (
      typeof document !== 'undefined' &&
      document.visibilityState === 'visible' &&
      Object.keys(this.listeners).length > 0
    ) {
      if (this.isClosing) {
        this.resumeSync();
      } else if (this.broadcastChannel) {
        // Catch up on any BroadcastChannel messages missed while a background tab
        // was frozen, or writes from tabs running older SDK versions.
        this.schedulePoll();
      }
    }
  };

  private readonly onFocus = (): void => {
    if (
      !this.isClosing &&
      this.broadcastChannel &&
      !this.activePollPromise &&
      Object.keys(this.listeners).length > 0
    ) {
      // Catch up on writes from side-by-side windows running older SDK versions
      // that do not emit BroadcastChannel notifications.
      this.schedulePoll();
    }
  };

  private registerLifecycleListeners(): void {
    if (
      typeof window !== 'undefined' &&
      typeof window.addEventListener === 'function'
    ) {
      window.addEventListener('pagehide', this.onPageHide);
      window.addEventListener('pageshow', this.onPageShow);
      window.addEventListener('focus', this.onFocus);
    }
    if (
      typeof document !== 'undefined' &&
      typeof document.addEventListener === 'function'
    ) {
      document.addEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  private unregisterLifecycleListeners(): void {
    if (
      typeof window !== 'undefined' &&
      typeof window.removeEventListener === 'function'
    ) {
      window.removeEventListener('pagehide', this.onPageHide);
      window.removeEventListener('pageshow', this.onPageShow);
      window.removeEventListener('focus', this.onFocus);
    }
    if (
      typeof document !== 'undefined' &&
      typeof document.removeEventListener === 'function'
    ) {
      document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }
  }

  constructor() {
    // Fire & forget the service worker registration as it may never resolve
    this._workerInitializationPromise =
      this.initializeServiceWorkerMessaging().then(
        () => {},
        () => {}
      );
  }

  async _openDb(): Promise<IDBDatabase> {
    if (this.dbPromise) {
      return this.dbPromise;
    }
    const dbPromise = _openDatabase();
    this.dbPromise = dbPromise;
    dbPromise.catch(() => {
      if (this.dbPromise === dbPromise) {
        this.dbPromise = null;
      }
    });
    return dbPromise;
  }

  async _withRetries<T>(
    op: (db: IDBDatabase) => Promise<T>,
    shouldContinue: () => boolean = () => true
  ): Promise<T> {
    let numAttempts = 0;

    while (true) {
      if (!shouldContinue()) {
        return undefined as unknown as T;
      }
      let db: IDBDatabase | undefined;
      let dbPromiseBeforeOp: Promise<IDBDatabase> | null = null;
      try {
        const openPromise = this._openDb();
        dbPromiseBeforeOp = this.dbPromise;
        db = await openPromise;
        if (!shouldContinue()) {
          return undefined as unknown as T;
        }
        return await op(db);
      } catch (e) {
        if (db) {
          db.close();
          if (dbPromiseBeforeOp && this.dbPromise === dbPromiseBeforeOp) {
            this.dbPromise = null;
          }
        } else if (this.dbPromise && this.dbPromise === dbPromiseBeforeOp) {
          const currentDbPromise = this.dbPromise;
          this.dbPromise = null;
          try {
            const openedDb = await currentDbPromise;
            openedDb.close();
          } catch {}
        }
        const isTimeout = e instanceof Error && e.message === DB_TIMEOUT_ERROR;
        if (
          isTimeout ||
          !shouldContinue() ||
          numAttempts++ > _TRANSACTION_RETRY_COUNT
        ) {
          throw e;
        }
        // TODO: consider adding exponential backoff
      }
    }
  }

  /**
   * IndexedDB events do not propagate from the main window to the worker context.  We rely on a
   * postMessage interface to send these events to the worker ourselves.
   */
  private async initializeServiceWorkerMessaging(): Promise<void> {
    return _isWorker() ? this.initializeReceiver() : this.initializeSender();
  }

  /**
   * As the worker we should listen to events from the main window.
   */
  private async initializeReceiver(): Promise<void> {
    this.receiver = Receiver._getInstance(_getWorkerGlobalScope()!);
    // Refresh from persistence if we receive a KeyChanged message.
    this.receiver._subscribe(
      _EventType.KEY_CHANGED,
      async (_origin: string, data: KeyChangedRequest) => {
        const keys = await this._poll();
        return {
          keyProcessed: keys.includes(data.key)
        };
      }
    );
    // Let the sender know that we are listening so they give us more timeout.
    this.receiver._subscribe(
      _EventType.PING,
      async (_origin: string, _data: PingRequest) => {
        return [_EventType.KEY_CHANGED];
      }
    );
  }

  /**
   * As the main window, we should let the worker know when keys change (set and remove).
   *
   * @remarks
   * {@link https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerContainer/ready | ServiceWorkerContainer.ready}
   * may not resolve.
   */
  private async initializeSender(): Promise<void> {
    // Check to see if there's an active service worker.
    this.activeServiceWorker = await _getActiveServiceWorker();
    if (!this.activeServiceWorker) {
      return;
    }
    this.sender = new Sender(this.activeServiceWorker);
    // Ping the service worker to check what events they can handle.
    const results = await this.sender._send<_PingResponse, PingRequest>(
      _EventType.PING,
      {},
      _TimeoutDuration.LONG_ACK
    );
    if (!results) {
      return;
    }
    if (
      results[0]?.fulfilled &&
      results[0]?.value.includes(_EventType.KEY_CHANGED)
    ) {
      this.serviceWorkerReceiverAvailable = true;
    }
  }

  /**
   * Let the worker know about a changed key, the exact key doesn't technically matter since the
   * worker will just trigger a full sync anyway.
   *
   * @remarks
   * For now, we only support one service worker per page.
   *
   * @param key - Storage key which changed.
   */
  private async notifyServiceWorker(key: string): Promise<void> {
    if (
      !this.sender ||
      !this.activeServiceWorker ||
      _getServiceWorkerController() !== this.activeServiceWorker
    ) {
      return;
    }
    try {
      await this.sender._send<KeyChangedResponse, KeyChangedRequest>(
        _EventType.KEY_CHANGED,
        { key },
        // Use long timeout if receiver has previously responded to a ping from us.
        this.serviceWorkerReceiverAvailable
          ? _TimeoutDuration.LONG_ACK
          : _TimeoutDuration.ACK
      );
    } catch {
      // This is a best effort approach. Ignore errors.
    }
  }

  async _probeAvailability(): Promise<{
    available: boolean;
    timedOut: boolean;
  }> {
    try {
      if (typeof indexedDB === 'undefined' || !indexedDB) {
        return { available: false, timedOut: false };
      }
      await this._withRetries(async (db: IDBDatabase) => {
        await _putObject(db, STORAGE_AVAILABLE_KEY, '1', _DB_PROBE_TIMEOUT_MS);
        await _deleteObject(db, STORAGE_AVAILABLE_KEY, _DB_PROBE_TIMEOUT_MS);
      });
      return { available: true, timedOut: false };
    } catch (e) {
      return {
        available: false,
        timedOut: e instanceof Error && e.message === DB_TIMEOUT_ERROR
      };
    }
  }

  async _isAvailable(): Promise<boolean> {
    const { available } = await this._probeAvailability();
    return available;
  }

  private async _withPendingWrite<T>(write: () => Promise<T>): Promise<T> {
    this.pendingWrites++;
    try {
      return await write();
    } finally {
      this.pendingWrites--;
      if (this.pendingWrites === 0 && this.pollPendingAfterWrite) {
        this.pollPendingAfterWrite = false;
        if (!this.isClosing && Object.keys(this.listeners).length > 0) {
          this.schedulePoll();
        }
      }
    }
  }

  async _set(key: string, value: PersistenceValue): Promise<void> {
    const outcome = await this._withPendingWrite(async () => {
      const res = await this._withRetries((db: IDBDatabase) =>
        mutateObjectAndDetectChange(db, key, (store, existing) => ({
          changed: hasValueChanged(existing, value),
          request: store.put({
            [DB_DATA_KEYPATH]: key,
            value
          })
        }))
      );
      this.localCache[key] = value;
      return res;
    });
    if (outcome.changed) {
      this.notifyBroadcastChannel(key);
    }
    return this.notifyServiceWorker(key);
  }

  async _setIf(
    key: string,
    value: PersistenceValue,
    condition: (existing: PersistenceValue | null) => boolean
  ): Promise<ConditionalSetResult> {
    const outcome = await this._withPendingWrite(async () => {
      const res = await this._withRetries((db: IDBDatabase) =>
        mutateObjectAndDetectChange(db, key, (store, existing) => {
          const existingValue = existing?.value ?? null;
          if (!condition(existingValue)) {
            return { request: null, changed: false };
          }
          return {
            changed: hasValueChanged(existing, value),
            request: store.put({
              [DB_DATA_KEYPATH]: key,
              value
            })
          };
        })
      );
      this.localCache[key] = res.skipped ? res.existingValue : value;
      return res;
    });
    if (outcome.skipped) {
      return { persisted: false, existingValue: outcome.existingValue };
    }
    if (outcome.changed) {
      this.notifyBroadcastChannel(key);
    }
    await this.notifyServiceWorker(key);
    return { persisted: true };
  }

  async _get<T extends PersistenceValue>(key: string): Promise<T | null> {
    try {
      const obj = (await this._withRetries((db: IDBDatabase) =>
        getObject(db, key)
      )) as T;
      this.localCache[key] = obj;
      return obj;
    } catch (e) {
      if (
        e instanceof Error &&
        e.message === DB_TIMEOUT_ERROR &&
        Object.prototype.hasOwnProperty.call(this.localCache, key)
      ) {
        return this.localCache[key] as T | null;
      }
      throw e;
    }
  }

  async _getForInitialization<T extends PersistenceValue>(
    key: string
  ): Promise<T | null> {
    // A cold read timing out does not establish that the user signed out.
    // Use a separate read-only connection so the recovery does not change the
    // timeout of normal operations or prevent their timed-out connections closing.
    const db = await _openDatabase(null);
    try {
      const value = (await getObject(db, key, null)) as T | null;
      this.localCache[key] = value;
      return value;
    } finally {
      db.close();
    }
  }

  async _remove(key: string): Promise<void> {
    const outcome = await this._withPendingWrite(async () => {
      const res = await this._withRetries((db: IDBDatabase) =>
        mutateObjectAndDetectChange(db, key, (store, existing) => ({
          changed: existing !== undefined,
          request: store.delete(key)
        }))
      );
      delete this.localCache[key];
      return res;
    });
    if (outcome.changed) {
      this.notifyBroadcastChannel(key);
    }
    return this.notifyServiceWorker(key);
  }

  private async _poll(): Promise<string[]> {
    if (this.isClosing) {
      return [];
    }
    if (this.pendingWrites !== 0) {
      this.pollPendingAfterWrite = true;
      return [];
    }
    const generation = this.pollGeneration;
    try {
      // TODO: check if we need to fallback if getAll is not supported
      const result = await this._withRetries(
        (db: IDBDatabase) => {
          const getAllRequest = getObjectStore(db, false).getAll();
          return new DBPromise<DBObject[] | null>(getAllRequest).toPromise();
        },
        () => !this.isClosing && generation === this.pollGeneration
      );

      if (this.isClosing || generation !== this.pollGeneration) {
        return [];
      }

      if (!result) {
        return [];
      }

      // If we have pending writes in progress, defer so we re-sync once the local write finishes.
      if (this.pendingWrites !== 0) {
        this.pollPendingAfterWrite = true;
        return [];
      }

      const keys = [];
      const keysInResult = new Set();
      if (result.length !== 0) {
        for (const { fbase_key: key, value } of result) {
          keysInResult.add(key);
          if (JSON.stringify(this.localCache[key]) !== JSON.stringify(value)) {
            this.notifyListeners(key, value as PersistenceValue);
            keys.push(key);
          }
        }
      }

      for (const localKey of Object.keys(this.localCache)) {
        if (this.localCache[localKey] && !keysInResult.has(localKey)) {
          // Deleted
          this.notifyListeners(localKey, null);
          keys.push(localKey);
        }
      }
      return keys;
    } catch (e) {
      if (!this.isClosing && generation === this.pollGeneration) {
        _logWarn(`Firebase Auth cross-tab polling failed with error: ${e}`);
      }
      return [];
    }
  }

  private notifyListeners(
    key: string,
    newValue: PersistenceValue | null
  ): void {
    this.localCache[key] = newValue;
    const listeners = this.listeners[key];
    if (listeners) {
      for (const listener of Array.from(listeners)) {
        listener(newValue);
      }
    }
  }

  private schedulePoll(): void {
    if (this.isClosing || Object.keys(this.listeners).length === 0) {
      return;
    }
    if (this.activePollPromise) {
      this.pollQueued = true;
      return;
    }
    this.activePollPromise = this._poll()
      .then(() => {})
      .finally(() => {
        this.activePollPromise = null;
        if (
          this.pollQueued &&
          !this.isClosing &&
          Object.keys(this.listeners).length > 0
        ) {
          this.pollQueued = false;
          this.schedulePoll();
        }
      });
  }

  private startBroadcastChannel(): boolean {
    if (typeof BroadcastChannel !== 'function') {
      return false;
    }
    try {
      const channel = new BroadcastChannel(_BROADCAST_CHANNEL_NAME);
      channel.onmessage = (event: MessageEvent) => {
        const changedKey = event.data?.key;
        if (
          typeof changedKey === 'string' &&
          !Object.prototype.hasOwnProperty.call(this.listeners, changedKey)
        ) {
          return;
        }
        this.schedulePoll();
      };
      this.broadcastChannel = channel;
      return true;
    } catch {
      return false;
    }
  }

  private stopBroadcastChannel(): void {
    if (this.broadcastChannel) {
      this.broadcastChannel.onmessage = null;
      this.broadcastChannel.close();
      this.broadcastChannel = null;
    }
  }

  private notifyBroadcastChannel(key: string): void {
    if (typeof BroadcastChannel !== 'function') {
      return;
    }
    try {
      if (this.broadcastChannel) {
        this.broadcastChannel.postMessage({ key });
      } else {
        const channel = new BroadcastChannel(_BROADCAST_CHANNEL_NAME);
        try {
          channel.postMessage({ key });
        } finally {
          channel.close();
        }
      }
    } catch {
      // Best effort; ignore errors if BroadcastChannel is unavailable.
    }
  }

  private startSync(): void {
    this.stopSync();
    if (this.startBroadcastChannel()) {
      return;
    }
    this.startPolling();
  }

  private stopSync(): void {
    this.pollGeneration++;
    this.stopBroadcastChannel();
    this.stopPolling();
    this.pollQueued = false;
    this.pollPendingAfterWrite = false;
  }

  private startPolling(): void {
    this.stopPolling();

    this.pollTimer = setInterval(() => {
      if (!this.activePollPromise) {
        this.schedulePoll();
      }
    }, _POLLING_INTERVAL_MS);
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  _addListener(key: string, listener: StorageEventListener): void {
    if (Object.keys(this.listeners).length === 0) {
      this.isClosing = false;
      this.startSync();
      this.registerLifecycleListeners();
    }
    if (!this.listeners[key]) {
      this.listeners[key] = new Set();
      if (!(key in this.localCache)) {
        // Populate the cache to avoid spuriously triggering on first poll.
        void this._get(key).catch(() => {}); // This can happen in the background async and we can return immediately.
      }
    }
    this.listeners[key].add(listener);
  }

  _removeListener(key: string, listener: StorageEventListener): void {
    if (this.listeners[key]) {
      this.listeners[key].delete(listener);

      if (this.listeners[key].size === 0) {
        delete this.listeners[key];
      }
    }

    if (Object.keys(this.listeners).length === 0) {
      this.stopSync();
      this.unregisterLifecycleListeners();
    }
  }
}

/**
 * An implementation of {@link Persistence} of type `LOCAL` using `indexedDB`
 * for the underlying storage.
 *
 * @public
 */
export const indexedDBLocalPersistence: Persistence = IndexedDBLocalPersistence;
