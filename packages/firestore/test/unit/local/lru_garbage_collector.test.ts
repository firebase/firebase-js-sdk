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

import {
  CACHE_SIZE_UNLIMITED,
  doc as docRef,
  ensureFirestoreConfigured,
  Firestore,
  getDocFromCache,
  loadBundle,
  memoryEagerGarbageCollector,
  memoryLocalCache,
  memoryLruGarbageCollector
} from '../../../src';
import { Timestamp } from '../../../src/api/timestamp';
import { User } from '../../../src/auth/user';
import { LruGcMemoryOfflineComponentProvider } from '../../../src/core/component_provider';
import { getLocalStore } from '../../../src/core/firestore_client';
import { ListenSequence } from '../../../src/core/listen_sequence';
import { queryToTarget } from '../../../src/core/query';
import { ListenSequenceNumber, TargetId } from '../../../src/core/types';
import { IndexedDbPersistence } from '../../../src/local/indexeddb_persistence';
import {
  localStoreAllocateTarget,
  localStoreApplyRemoteEventToLocalCache,
  localStoreNotifyLocalViewChanges,
  localStoreReleaseTarget
} from '../../../src/local/local_store_impl';
import { LocalViewChanges } from '../../../src/local/local_view_changes';
import {
  ActiveTargets,
  LruDelegate,
  LruGarbageCollector,
  LruParams
} from '../../../src/local/lru_garbage_collector';
import { MutationQueue } from '../../../src/local/mutation_queue';
import { Persistence } from '../../../src/local/persistence';
import { PersistencePromise } from '../../../src/local/persistence_promise';
import { PersistenceTransaction } from '../../../src/local/persistence_transaction';
import { RemoteDocumentCache } from '../../../src/local/remote_document_cache';
import { TargetCache } from '../../../src/local/target_cache';
import { TargetData, TargetPurpose } from '../../../src/local/target_data';
import {
  documentKeySet,
  mutableDocumentMap
} from '../../../src/model/collections';
import { MutableDocument } from '../../../src/model/document';
import { DocumentKey } from '../../../src/model/document_key';
import {
  Mutation,
  Precondition,
  SetMutation
} from '../../../src/model/mutation';
import { RemoteEvent, TargetChange } from '../../../src/remote/remote_event';
import { AsyncQueue, TimerId } from '../../../src/util/async_queue';
import {
  AsyncQueueImpl,
  newAsyncQueue
} from '../../../src/util/async_queue_impl';
import { ByteString } from '../../../src/util/byte_string';
import { primitiveComparator } from '../../../src/util/misc';
import { SortedMap } from '../../../src/util/sorted_map';
import { newTestFirestore } from '../../util/api_helpers';
import {
  deletedDoc,
  doc,
  key,
  query,
  version,
  wrapObject
} from '../../util/helpers';
import { TestBundleBuilder } from '../util/bundle_data';

import * as PersistenceTestHelpers from './persistence_test_helpers';

describe.skipIf(!IndexedDbPersistence.isAvailable())(
  'IndexedDbLruDelegate',
  () => {
    genericLruGarbageCollectorTests((params, queue) =>
      PersistenceTestHelpers.testIndexedDbPersistence({ queue }, params)
    );
  }
);

describe('MemoryLruDelegate', () => {
  genericLruGarbageCollectorTests(params =>
    PersistenceTestHelpers.testMemoryLruPersistence(params)
  );

  it('retains orphaned sequence number for mutation-pinned non-existent doc', async () => {
    const persistence = await PersistenceTestHelpers.testMemoryLruPersistence(
      LruParams.DEFAULT
    );
    try {
      const user = new User('user');
      const indexManager = persistence.getIndexManager(user);
      const mutationQueue = persistence.getMutationQueue(user, indexManager);
      const gc = (persistence.referenceDelegate as unknown as LruDelegate)
        .garbageCollector;
      const pinnedKey = key('docs/pinned_missing');

      const upperBound = await persistence.runTransaction(
        'mark and pin non-existent doc',
        'readwrite-primary',
        txn =>
          persistence.referenceDelegate
            .markPotentiallyOrphaned(txn, pinnedKey)
            .next(() =>
              mutationQueue.addMutationBatch(
                txn,
                Timestamp.fromMillis(2000),
                /* baseMutations= */ [],
                [
                  new SetMutation(
                    pinnedKey,
                    wrapObject({ v: 1 }),
                    Precondition.none()
                  )
                ]
              )
            )
            .next(() => txn.currentSequenceNumber)
      );

      // Sweep at upperBound: pinnedKey must NOT be removed from orphanedSequenceNumbers.
      await persistence.runTransaction(
        'remove orphaned docs while pinned',
        'readwrite-primary',
        txn => gc.removeOrphanedDocuments(txn, upperBound)
      );

      // Verify the sequence number entry was preserved while mutation-pinned.
      const orphanedMap = (
        persistence.referenceDelegate as unknown as {
          orphanedSequenceNumbers: {
            get: (k: DocumentKey) => ListenSequenceNumber | undefined;
          };
        }
      ).orphanedSequenceNumbers;
      expect(orphanedMap.get(pinnedKey)).toBe(upperBound);

      // Release the mutation and sweep up to the new sequence number.
      const afterUnpinUpperBound = await persistence.runTransaction(
        'release mutation batch',
        'readwrite-primary',
        txn =>
          mutationQueue
            .getAllMutationBatches(txn)
            .next(batches =>
              PersistencePromise.waitFor(
                batches.map(batch =>
                  mutationQueue.removeMutationBatch(txn, batch)
                )
              )
            )
            .next(() => txn.currentSequenceNumber)
      );
      const countAfterUnpin = await persistence.runTransaction(
        'count after unpin',
        'readonly',
        txn => gc.calculateTargetCount(txn, 100)
      );
      expect(countAfterUnpin).toBe(1);

      await persistence.runTransaction(
        'remove orphaned docs after unpin',
        'readwrite-primary',
        txn => gc.removeOrphanedDocuments(txn, afterUnpinUpperBound)
      );
      const countAfterSweep = await persistence.runTransaction(
        'count after sweep',
        'readonly',
        txn => gc.calculateTargetCount(txn, 100)
      );
      expect(countAfterSweep).toBe(0);
    } finally {
      await persistence.shutdown();
    }
  });
});

function genericLruGarbageCollectorTests(
  newPersistence: (params: LruParams, queue: AsyncQueue) => Promise<Persistence>
): void {
  const queue = newAsyncQueue();

  // We need to initialize a few counters so that we can use them when we
  // auto-generate things like targets and documents. Pick arbitrary values
  // such that sequences are unlikely to overlap as we increment them.
  let previousTargetId: TargetId;
  let previousDocNum: number;

  beforeEach(async () => {
    previousTargetId = 500;
    previousDocNum = 10;
    await initializeTestResources(LruParams.DEFAULT);
  });

  afterEach(async () => {
    await queue.enqueue(async () => {
      await persistence.shutdown();
      await PersistenceTestHelpers.clearTestPersistence();
    });
  });

  let persistence: Persistence;
  let targetCache: TargetCache;
  let garbageCollector: LruGarbageCollector;
  let initialSequenceNumber: ListenSequenceNumber;
  let mutationQueue: MutationQueue;
  let documentCache: RemoteDocumentCache;
  let lruParams: LruParams;

  async function initializeTestResources(
    params: LruParams = LruParams.DEFAULT
  ): Promise<void> {
    await queue.enqueue(async () => {
      if (persistence && persistence.started) {
        await persistence.shutdown();
        await PersistenceTestHelpers.clearTestPersistence();
      }
    });
    lruParams = params;
    persistence = await newPersistence(params, queue);
    const indexManager = persistence.getIndexManager(new User('user'));
    targetCache = persistence.getTargetCache();
    mutationQueue = persistence.getMutationQueue(
      new User('user'),
      indexManager
    );
    documentCache = persistence.getRemoteDocumentCache();
    documentCache.setIndexManager(indexManager);
    initialSequenceNumber = await persistence.runTransaction(
      'highest sequence number',
      'readwrite',
      txn => PersistencePromise.resolve(txn.currentSequenceNumber)
    );
    const referenceDelegate = persistence.referenceDelegate;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    garbageCollector = (referenceDelegate as any as LruDelegate)
      .garbageCollector;
  }

  function nextTargetData(sequenceNumber: ListenSequenceNumber): TargetData {
    const targetId = ++previousTargetId;
    return new TargetData(
      queryToTarget(query('path' + targetId)),
      targetId,
      TargetPurpose.Listen,
      sequenceNumber
    );
  }

  function nextTestDocumentKey(): DocumentKey {
    return key('docs/doc_' + ++previousDocNum);
  }

  function emptyTargetDataMap(): SortedMap<TargetId, TargetData> {
    return new SortedMap<TargetId, TargetData>(primitiveComparator);
  }

  function addNextTargetInTransaction(
    txn: PersistenceTransaction
  ): PersistencePromise<TargetData> {
    const targetData = nextTargetData(txn.currentSequenceNumber);
    return targetCache.addTargetData(txn, targetData).next(() => targetData);
  }

  function addNextTarget(): Promise<TargetData> {
    return persistence.runTransaction('add target', 'readwrite', txn => {
      return addNextTargetInTransaction(txn);
    });
  }

  function updateTargetInTransaction(
    txn: PersistenceTransaction,
    targetData: TargetData
  ): PersistencePromise<void> {
    const updated = targetData.withSequenceNumber(txn.currentSequenceNumber);
    return targetCache
      .updateTargetData(txn, updated)
      .next(() =>
        targetCache.setTargetsMetadata(txn, txn.currentSequenceNumber)
      );
  }

  function markDocumentEligibleForGCInTransaction(
    txn: PersistenceTransaction,
    key: DocumentKey
  ): PersistencePromise<void> {
    return persistence.referenceDelegate.markPotentiallyOrphaned(txn, key);
  }

  function markDocumentEligibleForGC(key: DocumentKey): Promise<void> {
    return persistence.runTransaction(
      'mark document eligible for GC',
      'readwrite',
      txn => {
        return markDocumentEligibleForGCInTransaction(txn, key);
      }
    );
  }

  function markADocumentEligibleForGCInTransaction(
    txn: PersistenceTransaction
  ): PersistencePromise<void> {
    const key = nextTestDocumentKey();
    return markDocumentEligibleForGCInTransaction(txn, key);
  }

  function markADocumentEligibleForGC(): Promise<void> {
    const key = nextTestDocumentKey();
    return markDocumentEligibleForGC(key);
  }

  function calculateTargetCount(percentile: number): Promise<number> {
    return persistence.runTransaction(
      'calculate target count',
      'readwrite',
      txn => {
        return garbageCollector.calculateTargetCount(txn, percentile);
      }
    );
  }

  function nthSequenceNumber(n: number): Promise<ListenSequenceNumber> {
    return persistence.runTransaction(
      'nth sequence number',
      'readwrite',
      txn => {
        return garbageCollector.nthSequenceNumber(txn, n);
      }
    );
  }

  function removeTargets(
    upperBound: ListenSequenceNumber,
    activeTargetIds: ActiveTargets
  ): Promise<number> {
    return persistence.runTransaction('remove targets', 'readwrite', txn => {
      return garbageCollector.removeTargets(txn, upperBound, activeTargetIds);
    });
  }

  function removeOrphanedDocuments(
    upperBound: ListenSequenceNumber
  ): Promise<number> {
    return persistence.runTransaction(
      'remove orphaned documents',
      'readwrite',
      txn => {
        return garbageCollector.removeOrphanedDocuments(txn, upperBound);
      }
    );
  }

  function nextTestDocument(): MutableDocument {
    const key = nextTestDocumentKey();
    return doc(key.toString(), 1000, {
      foo: 3,
      bar: false
    });
  }

  function saveDocument(
    txn: PersistenceTransaction,
    doc: MutableDocument
  ): PersistencePromise<void> {
    const changeBuffer = documentCache.newChangeBuffer();
    return changeBuffer.getEntry(txn, doc.key).next(() => {
      changeBuffer.addEntry(doc);
      return changeBuffer.apply(txn);
    });
  }

  function cacheADocumentInTransaction(
    txn: PersistenceTransaction
  ): PersistencePromise<DocumentKey> {
    const doc = nextTestDocument();
    return saveDocument(txn, doc).next(() => doc.key);
  }

  function mutation(key: DocumentKey): Mutation {
    return new SetMutation(
      key,
      wrapObject({ baz: 'hello', world: 2 }),
      Precondition.none()
    );
  }

  it('picks sequence number percentile', async () => {
    const testCases: Array<{ targets: number; expected: number }> = [
      //{ targets: 0, expected: 0 },
      { targets: 10, expected: 1 },
      { targets: 9, expected: 0 },
      { targets: 50, expected: 5 },
      { targets: 49, expected: 4 }
    ];

    for (const { targets, expected } of testCases) {
      await initializeTestResources();
      for (let i = 0; i < targets; i++) {
        await addNextTarget();
      }
      const tenth = await calculateTargetCount(10);
      expect(tenth, 'Expected 10% of ' + targets + ' to be ' + expected).toBe(
        expected
      );
    }
  });

  describe('nthSequenceNumber()', () => {
    it('sequence number for no targets', async () => {
      expect(await nthSequenceNumber(0)).toBe(ListenSequence.INVALID);
    });

    it('with 50 targets', async () => {
      // Add 50 queries sequentially, aim to collect 10 of them.
      // The sequence number to collect should be 10 past the initial sequence number.
      for (let i = 0; i < 50; i++) {
        await addNextTarget();
      }
      const expected = initialSequenceNumber + 10;
      expect(await nthSequenceNumber(10)).toBe(expected);
    });

    it('with multiple targets in a transaction', async () => {
      // 50 queries, 9 with one transaction, incrementing from there. Should get second sequence
      // number.
      await persistence.runTransaction(
        '9 targets in a batch',
        'readwrite',
        txn => {
          let p = PersistencePromise.resolve();
          for (let i = 0; i < 9; i++) {
            p = p.next(() => addNextTargetInTransaction(txn)).next();
          }
          return p;
        }
      );
      for (let i = 9; i < 50; i++) {
        await addNextTarget();
      }
      const expected = initialSequenceNumber + 2;
      expect(await nthSequenceNumber(10)).toBe(expected);
    });

    it('with all collected targets in a single transaction', async () => {
      await persistence.runTransaction(
        '11 targets in a batch',
        'readwrite',
        txn => {
          let p = PersistencePromise.resolve();
          for (let i = 0; i < 11; i++) {
            p = p.next(() => addNextTargetInTransaction(txn)).next();
          }
          return p;
        }
      );
      for (let i = 11; i < 50; i++) {
        await addNextTarget();
      }
      const expected = initialSequenceNumber + 1;
      expect(await nthSequenceNumber(10)).toBe(expected);
    });

    it('with mutation and sequential targets', async () => {
      // Remove a mutated doc reference, marking it as eligible for GC.
      // Then add 50 queries. Should get 10 past initial (9 queries).
      await markADocumentEligibleForGC();
      for (let i = 0; i < 50; i++) {
        await addNextTarget();
      }

      const expected = initialSequenceNumber + 10;
      expect(await nthSequenceNumber(10)).toBe(expected);
    });

    it('with mutations in targets', async () => {
      // Add mutated docs, then add one of them to a query target so it doesn't get GC'd.
      // Expect 3 past the initial value: the mutations not part of a target, and two targets.
      const docInTarget = nextTestDocumentKey();
      await persistence.runTransaction('mark mutations', 'readwrite', txn => {
        // Adding 9 doc keys in a transaction. If we remove one of them, we'll have room for two
        // actual targets.
        let p = markDocumentEligibleForGCInTransaction(txn, docInTarget);
        for (let i = 0; i < 8; i++) {
          p = p.next(() => markADocumentEligibleForGCInTransaction(txn));
        }
        return p;
      });

      for (let i = 0; i < 49; i++) {
        await addNextTarget();
      }
      await persistence.runTransaction(
        'target with a mutation',
        'readwrite',
        txn => {
          return addNextTargetInTransaction(txn).next(targetData => {
            const keySet = documentKeySet().add(docInTarget);
            return targetCache.addMatchingKeys(
              txn,
              keySet,
              targetData.targetId
            );
          });
        }
      );
      const expected = initialSequenceNumber + 3;
      expect(await nthSequenceNumber(10)).toBe(expected);
    });
  });

  it('removes targets up through sequence number', async () => {
    let activeTargetIds: ActiveTargets = emptyTargetDataMap();
    for (let i = 0; i < 100; i++) {
      const targetData = await addNextTarget();
      // Mark odd queries as live so we can test filtering out live queries.
      const targetId = targetData.targetId;
      if (targetId % 2 === 1) {
        activeTargetIds = activeTargetIds.insert(targetId, targetData);
      }
    }

    // GC up through 20th target, which is 20%.
    // Expect to have GC'd 10 targets, since every other target is live
    const upperBound = 20 + initialSequenceNumber;
    const removed = await removeTargets(upperBound, activeTargetIds);
    expect(removed).toBe(10);
    const remainingCount = await persistence.runTransaction(
      'verify targetCount decremented',
      'readonly',
      txn => targetCache.getTargetCount(txn)
    );
    expect(remainingCount).toBe(90);
    // Make sure we removed the even targets with targetID <= 20.
    await persistence.runTransaction(
      'verify remaining targets > 20 or odd',
      'readwrite',
      txn => {
        return targetCache.forEachTarget(txn, targetData => {
          const targetId = targetData.targetId;
          expect(targetId > 20 || targetId % 2 === 1).toBe(true);
        });
      }
    );
  });

  it('removes orphaned documents', async () => {
    // Track documents we expect to be retained so we can verify post-GC.
    // This will contain documents associated with targets that survive GC, as well
    // as any documents with pending mutations.
    const expectedRetained = new Set<DocumentKey>();
    // we add two mutations later, for now track them in an array.
    const mutations: Mutation[] = [];

    // Add two documents to first target, queue a mutation on the second document
    await persistence.runTransaction(
      'add a target and add two documents to it',
      'readwrite',
      txn => {
        return addNextTargetInTransaction(txn).next(targetData => {
          let keySet = documentKeySet();
          return cacheADocumentInTransaction(txn)
            .next(docKey1 => {
              expectedRetained.add(docKey1);
              keySet = keySet.add(docKey1);
            })
            .next(() => cacheADocumentInTransaction(txn))
            .next(docKey2 => {
              expectedRetained.add(docKey2);
              keySet = keySet.add(docKey2);
              mutations.push(mutation(docKey2));
            })
            .next(() =>
              targetCache.addMatchingKeys(txn, keySet, targetData.targetId)
            );
        });
      }
    );

    // Add a second target and register a third document on it
    await persistence.runTransaction('second target', 'readwrite', txn => {
      return addNextTargetInTransaction(txn).next(targetData => {
        return cacheADocumentInTransaction(txn).next(docKey3 => {
          expectedRetained.add(docKey3);
          const keySet = documentKeySet().add(docKey3);
          return targetCache.addMatchingKeys(txn, keySet, targetData.targetId);
        });
      });
    });

    // cache another document and prepare a mutation on it.
    await persistence.runTransaction('queue a mutation', 'readwrite', txn => {
      return cacheADocumentInTransaction(txn).next(docKey4 => {
        mutations.push(mutation(docKey4));
        expectedRetained.add(docKey4);
      });
    });

    // Insert the mutations. These operations don't have a sequence number, they just
    // serve to keep the mutated documents from being GC'd while the mutations are outstanding.
    await persistence.runTransaction(
      'actually register the mutations',
      'readwrite',
      txn => {
        return mutationQueue.addMutationBatch(
          txn,
          Timestamp.fromMillis(2000),
          /* baseMutations= */ [],
          mutations
        );
      }
    );

    // Mark 5 documents eligible for GC. This simulates documents that were mutated then ack'd.
    // Since they were ack'd, they are no longer in a mutation queue, and there is nothing keeping
    // them alive.
    const toBeRemoved = new Set<DocumentKey>();
    await persistence.runTransaction(
      "add orphaned docs (previously mutated, then ack'd",
      'readwrite',
      txn => {
        let p = PersistencePromise.resolve();
        for (let i = 0; i < 5; i++) {
          p = p.next(() => {
            return cacheADocumentInTransaction(txn).next(docKey => {
              toBeRemoved.add(docKey);
              return markDocumentEligibleForGCInTransaction(txn, docKey);
            });
          });
        }
        return p;
      }
    );

    // We expect only the orphaned documents, those not in a mutation or a target, to be removed.
    // use a large sequence number to remove as much as possible
    const removed = await removeOrphanedDocuments(1000);
    expect(removed).toBe(toBeRemoved.size);
    await persistence.runTransaction('verify', 'readwrite', txn => {
      let p = PersistencePromise.resolve();
      toBeRemoved.forEach(docKey => {
        p = p.next(() => {
          return documentCache.getEntry(txn, docKey).next(maybeDoc => {
            expect(maybeDoc.isValidDocument()).toBe(false);
          });
        });
      });
      expectedRetained.forEach(docKey => {
        p = p.next(() => {
          return documentCache.getEntry(txn, docKey).next(maybeDoc => {
            expect(maybeDoc).not.toBeNull();
          });
        });
      });
      return p;
    });
  });

  it('removes targets then GCs', async () => {
    // Create 3 targets, add docs to all of them
    // Leave oldest target alone, it is still live
    // Remove newest target
    // Blind write 2 documents
    // Add one of the blind write docs to oldest target (preserves it)
    // Remove some documents from middle target (bumps sequence number)
    // Add some documents from newest target to oldest target (preserves them)
    // Update a doc from middle target
    // Remove middle target
    // Do a blind write
    // GC up to but not including the removal of the middle target
    //
    // Expect:
    // All docs in oldest target are still around
    // One blind write is gone, the first one not added to oldest target
    // Documents removed from middle target are gone, except ones added to the
    //    oldest target
    // Documents from newest target are gone, except those added to the oldest
    //    target

    // Through the various steps, track which documents we expect to be removed
    // vs documents we expect to be retained.
    const expectedRetained = new Set<DocumentKey>();
    const expectedRemoved = new Set<DocumentKey>();

    // Verify that the size of the remote document cache behaves rationally. We don't
    // verify exact numbers since the sizing algorithm is subject to change. But, we
    // can verify that it starts at 0, goes up to some number, and then goes down when
    // we remove documents.
    const initialSize = await persistence.runTransaction(
      'get size',
      'readonly',
      txn => persistence.getRemoteDocumentCache().getSize(txn)
    );
    expect(initialSize).toBe(0);

    // Add oldest target, 5 documents, and add those documents to the target.
    // This target will not be removed, so all documents that are part of it
    // will be retained.
    const oldestTarget = await persistence.runTransaction(
      'Add oldest target and docs',
      'readwrite',
      txn => {
        return addNextTargetInTransaction(txn).next(targetData => {
          let p = PersistencePromise.resolve();
          let keySet = documentKeySet();
          for (let i = 0; i < 5; i++) {
            p = p.next(() => {
              return cacheADocumentInTransaction(txn).next(docKey => {
                expectedRetained.add(docKey);
                keySet = keySet.add(docKey);
              });
            });
          }
          return p
            .next(() =>
              targetCache.addMatchingKeys(txn, keySet, targetData.targetId)
            )
            .next(() => targetData);
        });
      }
    );

    // Add middle target and docs. Some docs will be removed from this target
    // later, which we track here.
    let middleDocsToRemove = documentKeySet();
    let middleDocToUpdate: DocumentKey;
    // This will be the document in this target that gets an update later.
    const middleTarget = await persistence.runTransaction(
      'Add middle target and docs',
      'readwrite',
      txn => {
        return addNextTargetInTransaction(txn).next(targetData => {
          let p = PersistencePromise.resolve();
          let keySet = documentKeySet();

          // these docs will be removed from this target later, triggering a bump
          // to their sequence numbers. Since they will not be a part of the target, we
          // expect them to be removed.
          for (let i = 0; i < 2; i++) {
            p = p.next(() => {
              return cacheADocumentInTransaction(txn).next(docKey => {
                expectedRemoved.add(docKey);
                keySet = keySet.add(docKey);
                middleDocsToRemove = middleDocsToRemove.add(docKey);
              });
            });
          }

          // these docs stay in this target and only this target. There presence in this
          // target prevents them from being GC'd, so they are also expected to be retained.
          for (let i = 2; i < 4; i++) {
            p = p.next(() => {
              return cacheADocumentInTransaction(txn).next(docKey => {
                expectedRetained.add(docKey);
                keySet = keySet.add(docKey);
              });
            });
          }

          // This doc stays in this target, but gets updated.
          {
            p = p.next(() => {
              return cacheADocumentInTransaction(txn).next(docKey => {
                expectedRetained.add(docKey);
                keySet = keySet.add(docKey);
                middleDocToUpdate = docKey;
              });
            });
          }

          return p
            .next(() =>
              targetCache.addMatchingKeys(txn, keySet, targetData.targetId)
            )
            .next(() => targetData);
        });
      }
    );

    // Add the newest target and add 5 documents to it. Some of those documents will
    // additionally be added to the oldest target, which will cause those documents to
    // be retained. The remaining documents are expected to be removed, since this target
    // will be removed.
    let newestDocsToAddToOldest = documentKeySet();
    await persistence.runTransaction(
      'Add newest target and docs',
      'readwrite',
      txn => {
        return addNextTargetInTransaction(txn).next(targetData => {
          let p = PersistencePromise.resolve();
          let keySet = documentKeySet();
          // These documents are only in this target. They are expected to be removed
          // because this target will also be removed.
          for (let i = 0; i < 3; i++) {
            p = p.next(() => {
              return cacheADocumentInTransaction(txn).next(docKey => {
                expectedRemoved.add(docKey);
                keySet = keySet.add(docKey);
              });
            });
          }

          // docs to add to the oldest target in addition to this target. They will be retained
          for (let i = 3; i < 5; i++) {
            p = p.next(() => {
              return cacheADocumentInTransaction(txn).next(docKey => {
                expectedRetained.add(docKey);
                keySet = keySet.add(docKey);
                newestDocsToAddToOldest = newestDocsToAddToOldest.add(docKey);
              });
            });
          }

          return p
            .next(() =>
              targetCache.addMatchingKeys(txn, keySet, targetData.targetId)
            )
            .next(() => targetData);
        });
      }
    );

    // 2 doc writes, add one of them to the oldest target.
    await persistence.runTransaction(
      '2 doc writes, add one of them to the oldest target',
      'readwrite',
      txn => {
        let keySet = documentKeySet();
        return cacheADocumentInTransaction(txn)
          .next(docKey1 => {
            keySet = keySet.add(docKey1);
            expectedRetained.add(docKey1);
            return markDocumentEligibleForGCInTransaction(txn, docKey1);
          })
          .next(() => {
            return targetCache.addMatchingKeys(
              txn,
              keySet,
              oldestTarget.targetId
            );
          })
          .next(() => {
            return updateTargetInTransaction(txn, oldestTarget);
          })
          .next(() => {
            return cacheADocumentInTransaction(txn);
          })
          .next(docKey2 => {
            expectedRemoved.add(docKey2);
            return markDocumentEligibleForGCInTransaction(txn, docKey2);
          });
      }
    );

    // Remove some documents from the middle target.
    await persistence.runTransaction(
      'Remove some documents from the middle target',
      'readwrite',
      txn => {
        return updateTargetInTransaction(txn, middleTarget).next(() =>
          targetCache.removeMatchingKeys(
            txn,
            middleDocsToRemove,
            middleTarget.targetId
          )
        );
      }
    );

    // Add a couple docs from the newest target to the oldest (preserves them past the point where
    // newest was removed)
    // upperBound is the sequence number right before middleTarget is updated, then removed.
    const upperBound = await persistence.runTransaction(
      'Add a couple docs from the newest target to the oldest',
      'readwrite',
      txn => {
        return updateTargetInTransaction(txn, oldestTarget)
          .next(() => {
            return targetCache.addMatchingKeys(
              txn,
              newestDocsToAddToOldest,
              oldestTarget.targetId
            );
          })
          .next(() => txn.currentSequenceNumber);
      }
    );

    // Update a doc in the middle target
    await persistence.runTransaction(
      'Update a doc in the middle target',
      'readwrite',
      txn => {
        const docA = doc(middleDocToUpdate.toString(), 2000, {
          foo: 4,
          bar: true
        });
        return saveDocument(txn, docA).next(() => {
          return updateTargetInTransaction(txn, middleTarget);
        });
      }
    );

    // Remove the middle target
    await persistence.runTransaction(
      'remove middle target',
      'readwrite',
      txn => {
        return persistence.referenceDelegate.removeTarget(txn, middleTarget);
      }
    );

    // Write a doc and get an ack, not part of a target
    await persistence.runTransaction(
      'Write a doc and get an ack, not part of a target',
      'readwrite',
      txn => {
        return cacheADocumentInTransaction(txn).next(docKey => {
          // This should be retained, it's too new to get removed.
          expectedRetained.add(docKey);
          // Mark it as eligible for GC, but this is after our upper bound for what we will collect.
          return markDocumentEligibleForGCInTransaction(txn, docKey);
        });
      }
    );

    // Finally, do the garbage collection, up to but not including the removal of middleTarget
    let activeTargetIds: ActiveTargets = emptyTargetDataMap();
    activeTargetIds = activeTargetIds.insert(oldestTarget.targetId, {});

    const preCollectSize = await persistence.runTransaction(
      'get size',
      'readonly',
      txn => persistence.getRemoteDocumentCache().getSize(txn)
    );
    expect(preCollectSize).toBeGreaterThan(initialSize);

    // Expect to remove newest target
    const removed = await removeTargets(upperBound, activeTargetIds);
    expect(removed).toBe(1);
    const docsRemoved = await removeOrphanedDocuments(upperBound);
    expect(docsRemoved).toBe(expectedRemoved.size);
    await persistence.runTransaction('verify results', 'readwrite', txn => {
      let p = PersistencePromise.resolve();
      expectedRemoved.forEach(key => {
        p = p
          .next(() => documentCache.getEntry(txn, key))
          .next(maybeDoc => {
            expect(maybeDoc.isValidDocument()).toBe(false);
          });
      });
      expectedRetained.forEach(key => {
        p = p
          .next(() => documentCache.getEntry(txn, key))
          .next(maybeDoc => {
            expect(maybeDoc).not.toBeNull();
          });
      });
      return p;
    });

    const postCollectSize = await persistence.runTransaction(
      'get size',
      'readonly',
      txn => persistence.getRemoteDocumentCache().getSize(txn)
    );
    expect(postCollectSize).toBeLessThan(preCollectSize);
  });

  it('gets cache size', async () => {
    const initialSize = await persistence.runTransaction(
      'getCacheSize',
      'readonly',
      txn => garbageCollector.getCacheSize(txn)
    );

    await persistence.runTransaction('fill cache', 'readwrite-primary', txn => {
      // Simulate a bunch of ack'd mutations
      const promises: Array<PersistencePromise<void>> = [];
      for (let i = 0; i < 50; i++) {
        promises.push(
          cacheADocumentInTransaction(txn).next(docKey =>
            markDocumentEligibleForGCInTransaction(txn, docKey)
          )
        );
      }
      return PersistencePromise.waitFor(promises);
    });

    const finalSize = await persistence.runTransaction(
      'getCacheSize',
      'readonly',
      txn => garbageCollector.getCacheSize(txn)
    );
    // Document sizes are approximate, so we don't test an exact value here. Instead, just confirm
    // that the size is larger than the initial size.
    expect(finalSize).toBeGreaterThan(initialSize);
  });

  it('can be disabled', async () => {
    // Switch out the test resources for ones with a disabled GC.
    await persistence.shutdown();
    await initializeTestResources(LruParams.DISABLED);

    await persistence.runTransaction('fill cache', 'readwrite-primary', txn => {
      // Simulate a bunch of ack'd mutations
      const promises: Array<PersistencePromise<void>> = [];
      for (let i = 0; i < 50; i++) {
        promises.push(
          cacheADocumentInTransaction(txn).next(docKey =>
            markDocumentEligibleForGCInTransaction(txn, docKey)
          )
        );
      }
      return PersistencePromise.waitFor(promises);
    });

    const results = await persistence.runTransaction(
      'collect garbage',
      'readwrite-primary',
      txn => garbageCollector.collect(txn, emptyTargetDataMap())
    );
    expect(results.didRun).toBe(false);
  });

  it('skips a cache that is too small', async () => {
    // Default LRU params are ok for this test.

    await persistence.runTransaction('fill cache', 'readwrite-primary', txn => {
      // Simulate a bunch of ack'd mutations
      const promises: Array<PersistencePromise<void>> = [];
      for (let i = 0; i < 50; i++) {
        promises.push(
          cacheADocumentInTransaction(txn).next(docKey =>
            markDocumentEligibleForGCInTransaction(txn, docKey)
          )
        );
      }
      return PersistencePromise.waitFor(promises);
    });

    // Make sure we're under the target size.
    const cacheSize = await persistence.runTransaction(
      'getCacheSize',
      'readonly',
      txn => garbageCollector.getCacheSize(txn)
    );
    expect(cacheSize).toBeLessThan(lruParams.cacheSizeCollectionThreshold);

    const results = await persistence.runTransaction(
      'collect garbage',
      'readwrite-primary',
      txn => garbageCollector.collect(txn, emptyTargetDataMap())
    );
    expect(results.didRun).toBe(false);
  });

  it('runs when the cache is large enough', async () => {
    // Set a low byte threshold so we can guarantee that GC will run
    await initializeTestResources(LruParams.withCacheSize(100));
    expect(persistence.started).toBe(true);

    // Add 20 targets and 5 documents to each.
    for (let i = 0; i < 20; i++) {
      // Use separate transactions so that each target and associated documents get their own
      // sequence number.
      await persistence.runTransaction(
        'Add a target and some documents',
        'readwrite-primary',
        txn => {
          return addNextTargetInTransaction(txn).next(targetData => {
            const targetId = targetData.targetId;
            const promises: Array<PersistencePromise<void>> = [];
            for (let j = 0; j < 5; j++) {
              promises.push(
                cacheADocumentInTransaction(txn).next(docKey =>
                  targetCache.addMatchingKeys(
                    txn,
                    documentKeySet(docKey),
                    targetId
                  )
                )
              );
            }
            return PersistencePromise.waitFor(promises).next(() =>
              updateTargetInTransaction(txn, targetData)
            );
          });
        }
      );
    }

    // Make sure we're over the target size.
    const cacheSize = await persistence.runTransaction(
      'getCacheSize',
      'readonly',
      txn => garbageCollector.getCacheSize(txn)
    );
    expect(cacheSize).toBeGreaterThan(lruParams.cacheSizeCollectionThreshold);

    const results = await persistence.runTransaction(
      'collect garbage',
      'readwrite-primary',
      txn => garbageCollector.collect(txn, emptyTargetDataMap())
    );
    expect(results.didRun).toBe(true);
    expect(results.targetsRemoved).toBe(2);
    expect(results.documentsRemoved).toBe(10);

    // Verify that we updated the cache size by checking that it's smaller now.
    const finalCacheSize = await persistence.runTransaction(
      'getCacheSize',
      'readonly',
      txn => garbageCollector.getCacheSize(txn)
    );
    expect(finalCacheSize).toBeLessThan(cacheSize);
  });

  it('caps sequence numbers to collect', async () => {
    // Set a low byte threshold and plan to GC all of it. Should be capped by low max number of
    // sequence numbers.
    const params = new LruParams(100, 100, 5);
    await initializeTestResources(params);

    // Add 25 targets and 5 documents to each.
    for (let i = 0; i < 25; i++) {
      // Use separate transactions so that each target and associated documents get their own
      // sequence number.
      await persistence.runTransaction(
        'Add a target and some documents',
        'readwrite-primary',
        txn => {
          return addNextTargetInTransaction(txn).next(targetData => {
            const targetId = targetData.targetId;
            const promises: Array<PersistencePromise<void>> = [];
            for (let j = 0; j < 5; j++) {
              promises.push(
                cacheADocumentInTransaction(txn).next(docKey =>
                  targetCache.addMatchingKeys(
                    txn,
                    documentKeySet(docKey),
                    targetId
                  )
                )
              );
            }
            return PersistencePromise.waitFor(promises).next(() =>
              updateTargetInTransaction(txn, targetData)
            );
          });
        }
      );
    }

    // Nothing is marked live, so everything should be eligible for collection.
    const results = await persistence.runTransaction(
      'collect garbage',
      'readwrite-primary',
      txn => garbageCollector.collect(txn, emptyTargetDataMap())
    );
    expect(results.sequenceNumbersCollected).toBe(5);
  });

  it('evicts progressively across consecutive GC cycles until below threshold', async () => {
    const threshold = 3200;
    await initializeTestResources(LruParams.withCacheSize(threshold));

    const largeValue = 'x'.repeat(80);
    for (let i = 0; i < 30; i++) {
      await persistence.runTransaction(
        'add target and orphaned document',
        'readwrite-primary',
        txn => {
          return addNextTargetInTransaction(txn).next(targetData => {
            const docKey = nextTestDocumentKey();
            const mdoc = doc(docKey.toString(), 1000 + i, {
              payload: largeValue
            });
            return saveDocument(txn, mdoc)
              .next(() =>
                targetCache.addMatchingKeys(
                  txn,
                  documentKeySet(docKey),
                  targetData.targetId
                )
              )
              .next(() =>
                persistence.referenceDelegate.addReference(
                  txn,
                  targetData.targetId,
                  docKey
                )
              )
              .next(() =>
                persistence.referenceDelegate.removeReference(
                  txn,
                  targetData.targetId,
                  docKey
                )
              )
              .next(() => updateTargetInTransaction(txn, targetData));
          });
        }
      );
    }

    const initialCacheSize = await persistence.runTransaction(
      'getCacheSize',
      'readonly',
      txn => garbageCollector.getCacheSize(txn)
    );
    expect(initialCacheSize).toBeGreaterThan(threshold);

    const firstPass = await persistence.runTransaction(
      'collect pass 1',
      'readwrite-primary',
      txn => garbageCollector.collect(txn, emptyTargetDataMap())
    );
    expect(firstPass.didRun).toBe(true);
    expect(firstPass.documentsRemoved).toBeGreaterThan(0);

    const secondPass = await persistence.runTransaction(
      'collect pass 2',
      'readwrite-primary',
      txn => garbageCollector.collect(txn, emptyTargetDataMap())
    );
    expect(secondPass.didRun).toBe(true);
    expect(secondPass.documentsRemoved).toBeGreaterThan(0);

    for (let cycle = 0; cycle < 20; cycle++) {
      const size = await persistence.runTransaction(
        'getCacheSize',
        'readonly',
        txn => garbageCollector.getCacheSize(txn)
      );
      if (size < threshold) {
        break;
      }
      await persistence.runTransaction(
        `collect pass ${cycle + 3}`,
        'readwrite-primary',
        txn => garbageCollector.collect(txn, emptyTargetDataMap())
      );
    }

    const drainedSize = await persistence.runTransaction(
      'getCacheSize',
      'readonly',
      txn => garbageCollector.getCacheSize(txn)
    );
    expect(drainedSize).toBeLessThan(threshold);

    const skippedPass = await persistence.runTransaction(
      'collect after below threshold',
      'readwrite-primary',
      txn => garbageCollector.collect(txn, emptyTargetDataMap())
    );
    expect(skippedPass.didRun).toBe(false);
  });

  it('cleans up sequence numbers for non-existent documents respecting upperBound and pins', async () => {
    // 5 older unpinned non-existent documents (should be cleaned up).
    for (let i = 0; i < 5; i++) {
      await markADocumentEligibleForGC();
    }

    // 1 older non-existent document pinned by a target (must be kept).
    const pinnedMissingKey = nextTestDocumentKey();
    const pinningTarget = await persistence.runTransaction(
      'pin non-existent doc via target',
      'readwrite-primary',
      txn =>
        markDocumentEligibleForGCInTransaction(txn, pinnedMissingKey).next(() =>
          addNextTargetInTransaction(txn).next(td =>
            targetCache
              .addMatchingKeys(
                txn,
                documentKeySet(pinnedMissingKey),
                td.targetId
              )
              .next(() => td)
          )
        )
    );

    const midpointUpperBound = await persistence.runTransaction(
      'read midpoint sequence number',
      'readwrite',
      txn => PersistencePromise.resolve(txn.currentSequenceNumber)
    );

    // 5 newer non-existent documents with seq > midpointUpperBound (must be kept).
    for (let i = 0; i < 5; i++) {
      await markADocumentEligibleForGC();
    }

    // 1 newer existing unpinned document with seq > midpointUpperBound (must be kept).
    let newerExistingKey!: DocumentKey;
    await persistence.runTransaction(
      'add newer existing unpinned doc',
      'readwrite-primary',
      txn =>
        cacheADocumentInTransaction(txn).next(docKey => {
          newerExistingKey = docKey;
          return markDocumentEligibleForGCInTransaction(txn, docKey);
        })
    );

    // 5 older unpinned + 1 pinning target + 5 newer non-existent + 1 newer existing = 12.
    expect(await calculateTargetCount(100)).toBe(12);
    await removeOrphanedDocuments(midpointUpperBound);

    // Exactly the 5 older unpinned non-existent entries are removed.
    expect(await calculateTargetCount(100)).toBe(7);

    // Running again with the same midpoint upperBound must NOT evict the newer
    // existing doc (which would happen if Loop 2 wiped its sequence number).
    expect(await removeOrphanedDocuments(midpointUpperBound)).toBe(0);
    await persistence.runTransaction(
      'verify newer existing doc retained',
      'readonly',
      txn =>
        documentCache.getEntry(txn, newerExistingKey).next(entry => {
          expect(entry.isValidDocument()).toBe(true);
        })
    );

    // Detach the pinning target without removing its sentinel; the pinned
    // non-existent key's sequence number survived the earlier sweep and is now
    // counted in place of the removed target (total stays 7).
    await persistence.runTransaction(
      'remove pinning target',
      'readwrite-primary',
      txn => targetCache.removeTargetData(txn, pinningTarget)
    );
    expect(await calculateTargetCount(100)).toBe(7);

    const finalUpperBound = await persistence.runTransaction(
      'read final sequence number',
      'readwrite',
      txn => PersistencePromise.resolve(txn.currentSequenceNumber)
    );
    await removeOrphanedDocuments(finalUpperBound);
    expect(await calculateTargetCount(100)).toBe(0);
  });

  it('does not evict unreferenced documents when sequenceNumbersToCollect is 0 or upperBound is INVALID', async () => {
    await initializeTestResources(LruParams.withCacheSize(100));

    // Add 1 target with a large doc (> 100 bytes) so total sequence numbers < 10
    // and calculateTargetCount(10) === 0.
    const targetData = await persistence.runTransaction(
      'add target with large doc',
      'readwrite-primary',
      txn =>
        addNextTargetInTransaction(txn).next(td => {
          const docKey = nextTestDocumentKey();
          const largeDoc = doc(docKey.toString(), 1000, {
            payload: 'x'.repeat(200)
          });
          return saveDocument(txn, largeDoc)
            .next(() =>
              targetCache.addMatchingKeys(
                txn,
                documentKeySet(docKey),
                td.targetId
              )
            )
            .next(() => td);
        })
    );

    // Cache a NoDocument with no target pin or orphanedSequenceNumbers entry.
    const missingKey = nextTestDocumentKey();
    const detachedKey = nextTestDocumentKey();
    await persistence.runTransaction(
      'cache unreferenced NoDocument and detached FoundDocument',
      'readwrite-primary',
      txn => {
        const missingDoc = deletedDoc(missingKey.toString(), 1000);
        const detachedDoc = doc(detachedKey.toString(), 1000, { v: 'ok' });
        return saveDocument(txn, missingDoc)
          .next(() => saveDocument(txn, detachedDoc))
          .next(() =>
            targetCache.addMatchingKeys(
              txn,
              documentKeySet(detachedKey),
              targetData.targetId
            )
          )
          .next(() =>
            targetCache.removeMatchingKeysForTargetId(txn, targetData.targetId)
          );
      }
    );

    // Direct delegate call with INVALID upperBound must be a no-op.
    expect(await removeOrphanedDocuments(ListenSequence.INVALID)).toBe(0);

    // collect() with < 10 sequence numbers must short-circuit and evict 0 docs.
    const results = await persistence.runTransaction(
      'collect with 0 sequence numbers to collect',
      'readwrite-primary',
      txn => garbageCollector.collect(txn, emptyTargetDataMap())
    );
    expect(results.didRun).toBe(true);
    expect(results.sequenceNumbersCollected).toBe(0);
    expect(results.targetsRemoved).toBe(0);
    expect(results.documentsRemoved).toBe(0);

    await persistence.runTransaction(
      'verify cached documents retained',
      'readonly',
      txn =>
        documentCache
          .getEntry(txn, missingKey)
          .next(entry => {
            expect(entry.isNoDocument()).toBe(true);
          })
          .next(() => documentCache.getEntry(txn, detachedKey))
          .next(entry => {
            expect(entry.isFoundDocument()).toBe(true);
          })
    );
  });

  it('handles GC safely when targets are evicted and remaining cache is pinned by mutations', async () => {
    await initializeTestResources(LruParams.withCacheSize(100));

    let pinnedKey!: DocumentKey;
    await persistence.runTransaction(
      'cache and pin document via mutation',
      'readwrite-primary',
      txn => {
        pinnedKey = nextTestDocumentKey();
        const mdoc = doc(pinnedKey.toString(), 1000, {
          payload: 'p'.repeat(200)
        });
        return saveDocument(txn, mdoc).next(() =>
          mutationQueue.addMutationBatch(
            txn,
            Timestamp.fromMillis(2000),
            /* baseMutations= */ [],
            [mutation(pinnedKey)]
          )
        );
      }
    );

    for (let i = 0; i < 10; i++) {
      await addNextTarget();
    }

    // With 10% default percentile, pass 1 evicts 1 target, decrementing targetCount to 9.
    const pass1 = await persistence.runTransaction(
      'collect cycle 1',
      'readwrite-primary',
      txn => garbageCollector.collect(txn, emptyTargetDataMap())
    );
    expect(pass1.targetsRemoved).toBe(1);

    const afterPass1Targets = await persistence.runTransaction(
      'getTargetCount after pass 1',
      'readonly',
      txn => targetCache.getTargetCount(txn)
    );
    expect(afterPass1Targets).toBe(9);

    // Subsequent passes compute floor(10% * 9) === 0 and short-circuit cleanly.
    const pass2 = await persistence.runTransaction(
      'collect cycle 2',
      'readwrite-primary',
      txn => garbageCollector.collect(txn, emptyTargetDataMap())
    );
    expect(pass2.didRun).toBe(true);
    expect(pass2.sequenceNumbersCollected).toBe(0);
    expect(pass2.targetsRemoved).toBe(0);
    expect(pass2.documentsRemoved).toBe(0);

    // Evict all remaining inactive targets and verify nthSequenceNumber(1) returns INVALID
    // defensively when zero collectable sequence numbers exist.
    const finalSeq = await persistence.runTransaction(
      'read final sequence number',
      'readwrite',
      txn => PersistencePromise.resolve(txn.currentSequenceNumber)
    );
    await removeTargets(finalSeq, emptyTargetDataMap());
    const remainingTargets = await persistence.runTransaction(
      'getTargetCount after full eviction',
      'readonly',
      txn => targetCache.getTargetCount(txn)
    );
    expect(remainingTargets).toBe(0);
    expect(await nthSequenceNumber(1)).toBe(ListenSequence.INVALID);

    await persistence.runTransaction('verify pinned doc', 'readonly', txn =>
      documentCache.getEntry(txn, pinnedKey).next(entry => {
        expect(entry.isValidDocument()).toBe(true);
      })
    );
  });
}

describe('LruGcMemoryOfflineComponentProvider', () => {
  const activeDbs: Firestore[] = [];

  function trackDb(db: Firestore): Firestore {
    activeDbs.push(db);
    return db;
  }

  afterEach(async () => {
    while (activeDbs.length > 0) {
      const db = activeDbs.pop()!;
      if (!db._terminated) {
        await db._delete();
      }
    }
  });

  it('starts LruScheduler by default and stops it on _delete()', async () => {
    const dbDefault = trackDb(newTestFirestore('lru-default-proj'));
    const dbMemDefault = trackDb(newTestFirestore('lru-mem-default-proj'));
    dbMemDefault._setSettings({ localCache: memoryLocalCache() });
    const dbMemLru = trackDb(newTestFirestore('lru-mem-explicit-proj'));
    dbMemLru._setSettings({
      localCache: memoryLocalCache({
        garbageCollector: memoryLruGarbageCollector({
          cacheSizeBytes: 1024 * 1024
        })
      })
    });

    for (const db of [dbDefault, dbMemDefault, dbMemLru]) {
      const client = ensureFirestoreConfigured(db);
      const queue = client.asyncQueue as AsyncQueueImpl;
      await queue.enqueue(async () => {
        await getLocalStore(client);
      });

      expect(client._offlineComponents).toBeInstanceOf(
        LruGcMemoryOfflineComponentProvider
      );
      expect(client._offlineComponents!.gcScheduler).not.toBeNull();
      expect(client._offlineComponents!.gcScheduler!.started).toBe(true);
      expect(queue.containsDelayedOperation(TimerId.LruGarbageCollection)).toBe(
        true
      );
      expectLruGcTimerUnrefd(queue);

      // Rescheduled timer after a GC pass should also be unref'd.
      await queue.runAllDelayedOperationsUntil(TimerId.LruGarbageCollection);
      expect(queue.containsDelayedOperation(TimerId.LruGarbageCollection)).toBe(
        true
      );
      expectLruGcTimerUnrefd(queue);

      await db._delete();
      expect(client._offlineComponents!.gcScheduler!.started).toBe(false);
      expect(queue.containsDelayedOperation(TimerId.LruGarbageCollection)).toBe(
        false
      );
    }
  });

  it('does not schedule GC when CACHE_SIZE_UNLIMITED or memoryEagerGarbageCollector() is used', async () => {
    const dbUnlimited = trackDb(newTestFirestore('lru-unlimited-proj'));
    dbUnlimited._setSettings({
      localCache: memoryLocalCache({
        garbageCollector: memoryLruGarbageCollector({
          cacheSizeBytes: CACHE_SIZE_UNLIMITED
        })
      })
    });

    const clientUnlimited = ensureFirestoreConfigured(dbUnlimited);
    const queueUnlimited = clientUnlimited.asyncQueue as AsyncQueueImpl;
    await queueUnlimited.enqueue(async () => {
      await getLocalStore(clientUnlimited);
    });
    expect(clientUnlimited._offlineComponents!.gcScheduler!.started).toBe(
      false
    );
    expect(
      queueUnlimited.containsDelayedOperation(TimerId.LruGarbageCollection)
    ).toBe(false);

    const dbEager = trackDb(newTestFirestore('mem-eager-proj'));
    dbEager._setSettings({
      localCache: memoryLocalCache({
        garbageCollector: memoryEagerGarbageCollector()
      })
    });
    const clientEager = ensureFirestoreConfigured(dbEager);
    const queueEager = clientEager.asyncQueue as AsyncQueueImpl;
    await queueEager.enqueue(async () => {
      await getLocalStore(clientEager);
    });
    expect(clientEager._offlineComponents!.gcScheduler).toBeNull();
    expect(
      queueEager.containsDelayedOperation(TimerId.LruGarbageCollection)
    ).toBe(false);
  });

  it('evicts unpinned documents in LRU order while keeping active targets pinned', async () => {
    const thresholdBytes = 1024 * 1024;
    const db = trackDb(newTestFirestore('lru-scheduled-eviction-proj'));
    db._setSettings({
      localCache: memoryLocalCache({
        garbageCollector: memoryLruGarbageCollector({
          cacheSizeBytes: thresholdBytes
        })
      })
    });

    const client = ensureFirestoreConfigured(db);
    const queue = client.asyncQueue as AsyncQueueImpl;
    let localStore!: Awaited<ReturnType<typeof getLocalStore>>;
    await queue.enqueue(async () => {
      localStore = await getLocalStore(client);
    });

    await queue.enqueue(async () => {
      const payload = 'a'.repeat(18_000);
      for (let qIdx = 0; qIdx < 35; qIdx++) {
        const col = `col_${qIdx}`;
        const targetData = await localStoreAllocateTarget(
          localStore,
          queryToTarget(query(col))
        );
        const docPath = `${col}/doc_0`;
        const docKey = key(docPath);
        const mdoc = doc(docPath, 1000 + qIdx, { payload, qIdx });
        mdoc.setReadTime(version(1000 + qIdx));
        const addedKeys = documentKeySet(docKey);
        const docUpdates = mutableDocumentMap().insert(docKey, mdoc);
        const targetChanges = new Map<number, TargetChange>();
        targetChanges.set(
          targetData.targetId,
          new TargetChange(
            ByteString.fromUint8Array(new Uint8Array([1])),
            true,
            addedKeys,
            documentKeySet(),
            documentKeySet()
          )
        );
        await localStoreApplyRemoteEventToLocalCache(
          localStore,
          new RemoteEvent(
            version(1000 + qIdx),
            targetChanges,
            new SortedMap<number, TargetPurpose>(primitiveComparator),
            docUpdates,
            mutableDocumentMap(),
            documentKeySet()
          )
        );
        await localStoreNotifyLocalViewChanges(localStore, [
          new LocalViewChanges(
            targetData.targetId,
            false,
            addedKeys,
            documentKeySet()
          )
        ]);
        // Keep col_0 active to verify active-target pinning; release col_1..col_34.
        if (qIdx > 0) {
          await localStoreNotifyLocalViewChanges(localStore, [
            new LocalViewChanges(
              targetData.targetId,
              false,
              documentKeySet(),
              addedKeys
            )
          ]);
          await localStoreReleaseTarget(localStore, targetData.targetId, false);
        }
      }
    });

    const persistence = client._offlineComponents!.persistence;
    const preGcSize = await persistence.runTransaction(
      'pre-GC size',
      'readonly',
      txn => persistence.getRemoteDocumentCache().getSize(txn)
    );
    expect(preGcSize).toBeGreaterThan(thresholdBytes);

    for (let cycle = 0; cycle < 10; cycle++) {
      await queue.runAllDelayedOperationsUntil(TimerId.LruGarbageCollection);
    }

    await persistence.runTransaction(
      'verify post-GC size, LRU eviction order, and active-target pin',
      'readonly',
      txn => {
        const remoteCache = persistence.getRemoteDocumentCache();
        return remoteCache
          .getSize(txn)
          .next(postGcSize => {
            expect(postGcSize).toBeLessThan(thresholdBytes);
          })
          .next(() => remoteCache.getEntry(txn, key('col_0/doc_0')))
          .next(activeDoc => {
            expect(activeDoc.isValidDocument()).toBe(true);
          })
          .next(() => remoteCache.getEntry(txn, key('col_1/doc_0')))
          .next(oldestReleasedDoc => {
            expect(oldestReleasedDoc.isValidDocument()).toBe(false);
          })
          .next(() => remoteCache.getEntry(txn, key('col_34/doc_0')))
          .next(newestReleasedDoc => {
            expect(newestReleasedDoc.isValidDocument()).toBe(true);
          });
      }
    );
    expect(queue.failure).toBeNull();
  });

  it('does not evict bundled documents when scheduled GC runs with fewer than 10 sequence numbers', async () => {
    const thresholdBytes = 1024 * 1024;
    const db = trackDb(newTestFirestore('lru-bundle-no-evict-proj'));
    db._setSettings({
      localCache: memoryLocalCache({
        garbageCollector: memoryLruGarbageCollector({
          cacheSizeBytes: thresholdBytes
        })
      })
    });

    const readTime = '2026-01-01T00:00:00.000000Z';
    const largeKey = key('bundle_col/large');
    const missingKey = key('bundle_col/missing');
    const bundle = new TestBundleBuilder(db._databaseId)
      .addDocumentMetadata(largeKey, readTime, /* exists= */ true)
      .addDocument(largeKey, readTime, readTime, {
        payload: { stringValue: 'b'.repeat(600_000) }
      })
      .addDocumentMetadata(missingKey, readTime, /* exists= */ false)
      .build('bundle-1', readTime);

    await loadBundle(db, bundle);

    const largeBefore = await getDocFromCache(docRef(db, 'bundle_col/large'));
    expect(largeBefore.exists()).toBe(true);
    const missingBefore = await getDocFromCache(
      docRef(db, 'bundle_col/missing')
    );
    expect(missingBefore.exists()).toBe(false);

    const client = ensureFirestoreConfigured(db);
    const queue = client.asyncQueue as AsyncQueueImpl;
    await queue.runAllDelayedOperationsUntil(TimerId.LruGarbageCollection);

    const largeAfter = await getDocFromCache(docRef(db, 'bundle_col/large'));
    expect(largeAfter.exists()).toBe(true);
    const missingAfter = await getDocFromCache(
      docRef(db, 'bundle_col/missing')
    );
    expect(missingAfter.exists()).toBe(false);
    expect(queue.failure).toBeNull();
  });
});

function expectLruGcTimerUnrefd(queue: AsyncQueueImpl): void {
  const ops = (
    queue as unknown as {
      delayedOperations: Array<{
        timerId: TimerId;
        timerHandle: { hasRef?: () => boolean } | number | null;
      }>;
    }
  ).delayedOperations;
  const gcOp = ops.find(op => op.timerId === TimerId.LruGarbageCollection);
  expect(gcOp).toBeDefined();
  if (
    typeof gcOp!.timerHandle === 'object' &&
    typeof gcOp!.timerHandle?.hasRef === 'function'
  ) {
    expect(gcOp!.timerHandle.hasRef()).toBe(false);
  }
}
