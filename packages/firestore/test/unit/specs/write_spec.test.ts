/**
 * @license
 * Copyright 2017 Google LLC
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

import { Decimal128Value } from '../../../src/lite-api/decimal128_value';
import { increment } from '../../../src/lite-api/field_value_impl';
import { MutableDocument } from '../../../src/model/document';
import { TimerId } from '../../../src/util/async_queue';
import { Code } from '../../../src/util/error';
import { doc, query, wrap } from '../../util/helpers';

import { describeSpec, specTest } from './describe_spec';
import { client, spec } from './spec_builder';
import { RpcError } from './spec_rpc_error';

describeSpec('Writes:', [], () => {
  for (const code of [Code.PERMISSION_DENIED, Code.UNAVAILABLE]) {
    specTest(
      'An idle write stream closed with ' + code + ' allows later writes',
      ['no-android', 'no-ios'],
      () => {
        return spec()
          .userSets('collection/first', { value: 1 })
          .writeAcks('collection/first', 1000)
          .expectNumOutstandingWrites(0)
          .writeStreamCloses(code)
          .expectNumOutstandingWrites(0)
          .userSets('collection/second', { value: 2 })
          .writeAcks('collection/second', 2000)
          .expectNumOutstandingWrites(0);
      }
    );
  }

  specTest(
    'Two sequential writes to different documents smoke test.',
    [],
    () => {
      const query1 = query('collection');
      const docAv1 = doc('collection/a', 1000, { v: 1 });
      const docBv1 = doc('collection/b', 500, { v: 1 });
      const docAv2Local = doc('collection/a', 1000, {
        v: 2
      }).setHasLocalMutations();
      const docBv2Local = doc('collection/b', 500, {
        v: 2
      }).setHasLocalMutations();
      const docAv2 = doc('collection/a', 2000, { v: 2 });
      const docBv2 = doc('collection/b', 2500, { v: 2 });

      return spec()
        .userListens(query1)
        .watchAcksFull(query1, 1000, docAv1, docBv1)
        .expectEvents(query1, { added: [docAv1, docBv1] })
        .userSets('collection/a', { v: 2 })
        .expectEvents(query1, {
          hasPendingWrites: true,
          modified: [docAv2Local]
        })
        .watchSends({ affects: [query1] }, docAv2)
        .watchSnapshots(2000)
        .writeAcks('collection/a', 2000)
        .expectEvents(query1, {
          metadata: [docAv2]
        })
        .userSets('collection/b', { v: 2 })
        .expectEvents(query1, {
          hasPendingWrites: true,
          modified: [docBv2Local]
        })
        .watchSends({ affects: [query1] }, docBv2)
        .watchSnapshots(3000)
        .writeAcks('collection/b', 2500)
        .expectEvents(query1, {
          metadata: [docBv2]
        });
    }
  );

  specTest(
    'Event is raised for a local set before and after the write ack',
    [],
    () => {
      const query1 = query('collection/key');
      const doc1a = doc('collection/key', 1000, { v: 1 });
      const doc1b = doc('collection/key', 1000, {
        v: 2
      }).setHasLocalMutations();
      const doc1c = doc('collection/key', 2000, { v: 2 });
      return spec()
        .userListens(query1)
        .watchAcksFull(query1, 1000, doc1a)
        .expectEvents(query1, {
          added: [doc1a]
        })
        .userSets('collection/key', { v: 2 })
        .expectEvents(query1, {
          hasPendingWrites: true,
          modified: [doc1b]
        })
        .watchSends({ affects: [query1] }, doc1c)
        .watchSnapshots(2000)
        .writeAcks('collection/key', 2000)
        .expectEvents(query1, {
          metadata: [doc1c]
        });
    }
  );

  specTest(
    "Raises snapshot with 'hasPendingWrites' for unacknowledged write",
    [],
    () => {
      const query1 = query('collection');
      const pendingDoc = doc('collection/doc', /* remoteVersion= */ 0, {
        v: 1
      }).setHasLocalMutations();
      return spec()
        .ensureManualLruGC()
        .userSets('collection/doc', { v: 1 })
        .userListens(query1)
        .expectEvents(query1, {
          added: [pendingDoc],
          fromCache: true,
          hasPendingWrites: true
        });
    }
  );

  specTest(
    "Doesn't raise 'hasPendingWrites' for committed write and new listen",
    [],
    () => {
      const query1 = query('collection');
      const modifiedDoc = doc('collection/doc', 1000, {
        v: 1
      }).setHasCommittedMutations();
      return spec()
        .ensureManualLruGC()
        .userSets('collection/doc', { v: 1 })
        .writeAcks('collection/doc', 1000)
        .userListens(query1)
        .expectEvents(query1, {
          added: [modifiedDoc],
          fromCache: true
        });
    }
  );

  specTest("Doesn't raise event for document with pending patch", [], () => {
    const query1 = query('collection');
    const docV1 = doc('collection/doc', /* remoteVersion= */ 500, { v: 1 });
    const docV2 = doc('collection/doc', /* remoteVersion= */ 1000, { v: 2 });
    return (
      spec()
        .ensureManualLruGC()
        .userListens(query1)
        .watchAcksFull(query1, 250)
        .expectEvents(query1, {})
        .userPatches('collection/doc', { v: 2 })
        .writeAcks('collection/doc', 1000)
        // The patch was applied by the backend, but we don't have a base
        // version for the document.
        .watchSends({ affects: [query1] }, docV1)
        .watchSnapshots(500)
        // We should not raise a snapshot, since the remote version is behind
        .watchSends({ affects: [query1] }, docV2)
        .watchSnapshots(1000)
        // Watch has caught up and we raise a snapshot
        .expectEvents(query1, {
          added: [docV2]
        })
    );
  });

  specTest('Cache will not keep data for an outdated write ack', [], () => {
    // NOTE: Versions chosen to reproduce a bug that previously existed where
    // web incorrectly compared versions via toString().
    const initialVersion = 1000;
    const ackedVersion = 2000;
    const watchVersion = 10000;

    const query1 = query('collection/key');
    const doc1a = doc('collection/key', initialVersion, { v: 1 });
    const doc1b = doc('collection/key', 1000, { v: 2 }).setHasLocalMutations();
    const doc1c = doc('collection/key', watchVersion, { v: 3 });

    return spec()
      .userListens(query1)
      .watchAcksFull(query1, initialVersion, doc1a)
      .expectEvents(query1, { added: [doc1a] })
      .userSets('collection/key', { v: 2 })
      .expectEvents(query1, {
        hasPendingWrites: true,
        modified: [doc1b]
      })
      .watchSends({ affects: [query1] }, doc1c)
      .watchSnapshots(watchVersion)
      .writeAcks('collection/key', ackedVersion) // The ack is already outdated by the newer doc1c
      .expectEvents(query1, {
        modified: [doc1c]
      });
  });

  specTest(
    'Cache raises correct event if write is acked before watch delivers it',
    [],
    () => {
      const query1 = query('collection/key');
      const docV1 = doc('collection/key', 1000, { v: 1 });
      const docV2Local = doc('collection/key', 1000, {
        v: 2
      }).setHasLocalMutations();
      const docV2 = doc('collection/key', 2000, { v: 2 });

      return (
        spec()
          .userListens(query1)
          .watchAcksFull(query1, 1000, docV1)
          .expectEvents(query1, { added: [docV1] })
          .userSets('collection/key', { v: 2 })
          .expectEvents(query1, {
            hasPendingWrites: true,
            modified: [docV2Local]
          })
          // The ack arrives before the watch snapshot; no events yet
          .writeAcks('collection/key', 2000)
          .watchSends({ affects: [query1] }, docV2)
          .watchSnapshots(2000)
          .expectEvents(query1, {
            metadata: [docV2]
          })
      );
    }
  );

  specTest('Cache will hold local write until watch catches up', [], () => {
    const query1 = query('collection');
    const docV1 = doc('collection/key', 1000, { v: 1 });
    const docV2 = doc('collection/key', 2000, { v: 2 });
    const docV3Local = doc('collection/key', 1000, {
      v: 3
    }).setHasLocalMutations();
    const docV3 = doc('collection/key', 3000, { v: 3 });
    const docB = doc('collection/b', 3000, { doc: 'b' });
    return (
      spec()
        .userListens(query1)
        .watchAcksFull(query1, 1000, docV1)
        .expectEvents(query1, { added: [docV1] })
        .userSets('collection/key', { v: 3 })
        .expectEvents(query1, {
          hasPendingWrites: true,
          modified: [docV3Local]
        })
        // The ack arrives before the watch snapshot; no events yet
        .writeAcks('collection/key', 3000)
        // watch sends some stale data; no events
        .watchSends({ affects: [query1] }, docV2)
        .watchSnapshots(2000)
        // watch catches up; should get both the new doc ('b') and the released
        // write ('key')
        .watchSends({ affects: [query1] }, docB, docV3)
        .watchSnapshots(3000)
        .expectEvents(query1, {
          added: [docB],
          metadata: [docV3]
        })
    );
  });

  specTest('Local patch is applied to query until watch catches up', [], () => {
    const query1 = query('collection');

    const docV1 = doc('collection/doc', /* remoteVersion= */ 0, {
      local: 1
    }).setHasLocalMutations();
    const docV2 = doc('collection/doc', /* remoteVersion= */ 2000, {
      local: 1,
      remote: 2
    });
    const docV2Local = doc('collection/doc', /* remoteVersion= */ 2000, {
      local: 5,
      remote: 2
    }).setHasLocalMutations();
    const docV3 = doc('collection/doc', 3000, {
      local: 1,
      remote: 3
    }).setHasCommittedMutations();
    const docV4 = doc('collection/doc', 4000, {
      local: 1,
      remote: 4
    }).setHasCommittedMutations();
    const docV5Acknowledged = doc('collection/doc', /* remoteVersion= */ 5000, {
      local: 5,
      remote: 5
    });

    return (
      spec()
        .ensureManualLruGC()
        .userSets('collection/doc', { local: 1 })
        .userListens(query1)
        .expectEvents(query1, {
          added: [docV1],
          fromCache: true,
          hasPendingWrites: true
        })
        .writeAcks('collection/doc', 1000)
        .watchAcksFull(query1, 2000, docV2)
        .expectEvents(query1, {
          modified: [docV2]
        })
        .userPatches('collection/doc', { local: 5 })
        .expectEvents(query1, {
          hasPendingWrites: true,
          modified: [docV2Local]
        })
        // The ack arrives before the watch snapshot; no events yet
        .writeAcks('collection/doc', 5000)
        // Watch sends some stale data; no events
        .watchSends({ affects: [query1] }, docV3)
        .watchSnapshots(3000)
        .watchSends({ affects: [query1] }, docV4)
        .watchSnapshots(4000)
        // Watch catches up
        .watchSends({ affects: [query1] }, docV5Acknowledged)
        .watchSnapshots(5000)
        .expectEvents(query1, {
          modified: [docV5Acknowledged]
        })
    );
  });

  specTest('Writes are pipelined', [], () => {
    const query1 = query('collection');
    const docs: MutableDocument[] = [];
    const localDocs: MutableDocument[] = [];
    const numWrites = 15;
    for (let i = 0; i < numWrites; i++) {
      const d = doc('collection/a' + i, (i + 1) * 1000, { v: 1 });
      const dLocal = doc('collection/a' + i, 0, {
        v: 1
      }).setHasLocalMutations();
      docs.push(d);
      localDocs.push(dLocal);
    }

    const specification = spec()
      .userListens(query1)
      .watchAcks(query1)
      .watchCurrents(query1, 'resume-token');
    for (let i = 0; i < numWrites; i++) {
      specification
        .userSets('collection/a' + i, { v: 1 })
        .expectEvents(query1, {
          fromCache: true,
          hasPendingWrites: true,
          added: [localDocs[i]]
        });
    }

    // We don't expect all the writes to be sent out immediately.  Some
    // should be queued up locally.  For now it's a constant in datastore.ts,
    // but in the future it should be negotiated with backend through the
    // the stream.
    specification.expectNumOutstandingWrites(Math.min(numWrites, 10));
    for (let i = 0; i < numWrites; i++) {
      specification
        .writeAcks('collection/a' + i, (i + 1) * 1000)
        .watchSends({ affects: [query1] }, docs[i])
        .watchSnapshots((i + 1) * 1000)
        .expectEvents(query1, {
          hasPendingWrites: i < numWrites - 1,
          metadata: [docs[i]]
        });
    }
    return specification;
  });

  specTest('Pipelined writes can fail', [], () => {
    const query1 = query('collection');
    const docs: MutableDocument[] = [];
    // Chose a number that is higher than the number of pipelined writes
    const numWrites = 15;
    for (let i = 0; i < numWrites; i++) {
      docs.push(doc('collection/a' + i, 0, { v: 1 }).setHasLocalMutations());
    }

    // Only listen, no watch events because all writes are local
    const specification = spec().userListens(query1);
    for (let i = 0; i < numWrites; i++) {
      specification
        .userSets('collection/a' + i, { v: 1 })
        .expectEvents(query1, {
          fromCache: true,
          hasPendingWrites: true,
          added: [docs[i]]
        });
    }

    // We don't expect all the writes to be sent out immediately.  Some
    // should be queued up locally.  For now it's a constant in datastore.ts,
    // but in the future it should be negotiated with backend through the
    // the stream.
    specification.expectNumOutstandingWrites(10);
    for (let i = 0; i < numWrites; i++) {
      specification
        .failWrite(
          'collection/a' + i,
          new RpcError(Code.PERMISSION_DENIED, 'permission denied')
        )
        .expectEvents(query1, {
          fromCache: true,
          hasPendingWrites: i < numWrites - 1,
          removed: [docs[i]]
        });
    }

    // Write queue is now empty
    specification.expectNumOutstandingWrites(0);

    return specification;
  });

  specTest('Failed writes are released immediately.', [], () => {
    const query1 = query('collection');
    const docAv1 = doc('collection/a', 1000, { v: 1 });
    const docAv2Local = doc('collection/a', 1000, {
      v: 2
    }).setHasLocalMutations();

    const docBLocal = doc('collection/b', 0, { v: 1 }).setHasLocalMutations();
    const docB = doc('collection/b', 2000, { v: 1 });

    return (
      spec()
        .userListens(query1)
        .watchAcksFull(query1, 1000, docAv1)
        .expectEvents(query1, { added: [docAv1] })
        .userSets('collection/b', { v: 1 })
        .expectEvents(query1, { hasPendingWrites: true, added: [docBLocal] })
        // ack write but no watch snapshot so it'll be held.
        .writeAcks('collection/b', 2000)
        .userSets('collection/a', { v: 2 })
        .expectEvents(query1, {
          hasPendingWrites: true,
          modified: [docAv2Local]
        })
        // reject write, should be released immediately.
        .failWrite(
          'collection/a',
          new RpcError(Code.PERMISSION_DENIED, 'failure')
        )
        .expectEvents(query1, { hasPendingWrites: true, modified: [docAv1] })
        // watch updates, B should be visible
        .watchSends({ affects: [query1] }, docB)
        .watchSnapshots(2000)
        .expectEvents(query1, { metadata: [docB] })
    );
  });

  specTest('Writes are not re-sent.', [], () => {
    const query1 = query('collection');
    const docALocal = doc('collection/a', 0, { v: 1 }).setHasLocalMutations();
    const docA = doc('collection/a', 1000, { v: 1 });

    const docBLocal = doc('collection/b', 0, { v: 1 }).setHasLocalMutations();
    const docB = doc('collection/b', 2000, { v: 1 });

    return (
      spec()
        .userListens(query1)
        .watchAcksFull(query1, 500)
        .expectEvents(query1, {})
        .userSets('collection/a', { v: 1 })
        .expectEvents(query1, {
          hasPendingWrites: true,
          added: [docALocal]
        })
        // ack write but without a watch event.
        .writeAcks('collection/a', 1000)
        // Do another write.
        .userSets('collection/b', { v: 1 })
        .expectEvents(query1, {
          hasPendingWrites: true,
          added: [docBLocal]
        })
        // ack second write
        .writeAcks('collection/b', 2000)
        // Finally watcher catches up.
        .watchSends({ affects: [query1] }, docA, docB)
        .watchSnapshots(2000)
        .expectEvents(query1, {
          metadata: [docA, docB]
        })
    );
  });

  specTest('Writes are not re-sent after disable/enable network.', [], () => {
    const query1 = query('collection');
    const docALocal = doc('collection/a', 0, { v: 1 }).setHasLocalMutations();
    const docA = doc('collection/a', 1000, { v: 1 });

    return (
      spec()
        .userListens(query1)
        .watchAcksFull(query1, 500)
        .expectEvents(query1, {})
        .userSets('collection/a', { v: 1 })
        .expectEvents(query1, {
          hasPendingWrites: true,
          added: [docALocal]
        })
        // ack write but without a watch event.
        .writeAcks('collection/a', 1000)

        // handshake + write = 2 requests
        .expectWriteStreamRequestCount(2)

        .disableNetwork()
        .expectEvents(query1, {
          hasPendingWrites: true,
          fromCache: true
        })

        // handshake + write + close = 3 requests
        .expectWriteStreamRequestCount(3)

        .enableNetwork()
        .expectActiveTargets({ query: query1, resumeToken: 'resume-token-500' })

        // acked write should /not/ have been resent, so count should still be 3
        .expectWriteStreamRequestCount(3)

        // Finally watch catches up.
        .watchAcksFull(query1, 2000, docA)
        .expectEvents(query1, {
          metadata: [docA]
        })
    );
  });

  specTest(
    'Writes are released when there are no queries left',
    ['eager-gc'],
    'This test verifies that committed mutations are eligible for ' +
      'garbage collection on target removal',
    () => {
      const query1 = query('collection');
      const docALocal = doc('collection/a', 0, { v: 1 }).setHasLocalMutations();

      return (
        spec()
          .userListens(query1)
          .watchAcksFull(query1, 500)
          .expectEvents(query1, {})
          .userSets('collection/a', { v: 1 })
          .expectEvents(query1, {
            hasPendingWrites: true,
            added: [docALocal]
          })
          // ack write but without a watch event.
          .writeAcks('collection/a', 1000)
          // Unlisten before the write is released.
          .userUnlistens(query1)
          // Re-add listen and make sure we don't get any events.
          .userListens(query1)
      );
    }
  );

  for (const code of [
    Code.INVALID_ARGUMENT,
    Code.NOT_FOUND,
    Code.ALREADY_EXISTS,
    Code.PERMISSION_DENIED,
    Code.FAILED_PRECONDITION,
    Code.OUT_OF_RANGE,
    Code.UNIMPLEMENTED,
    Code.DATA_LOSS
  ]) {
    specTest('Writes that fail with code ' + code + ' are rejected', [], () => {
      const query1 = query('collection/key');

      const doc1a = doc('collection/key', 0, {
        foo: 'bar'
      }).setHasLocalMutations();
      return spec()
        .userListens(query1)
        .userSets('collection/key', { foo: 'bar' })
        .expectEvents(query1, {
          fromCache: true,
          hasPendingWrites: true,
          added: [doc1a]
        })
        .failWrite('collection/key', new RpcError(code, 'failure'))
        .expectEvents(query1, {
          fromCache: true,
          removed: [doc1a]
        });
    });
  }

  // NOTE: RESOURCE_EXHAUSTED should not be rejected, but we also can't
  // rely on it being retried immediately because we will delay the retry
  // significantly.
  specTest(
    'Writes that fail with code resource_exhausted are not rejected',
    [],
    () => {
      const query1 = query('collection/key');
      const doc1a = doc('collection/key', 0, {
        foo: 'bar'
      }).setHasLocalMutations();

      return spec()
        .userListens(query1)
        .userSets('collection/key', { foo: 'bar' })
        .expectEvents(query1, {
          fromCache: true,
          hasPendingWrites: true,
          added: [doc1a]
        })
        .failWrite(
          'collection/key',
          new RpcError(Code.RESOURCE_EXHAUSTED, 'transient error'),
          {
            expectUserCallback: false
          }
        );
    }
  );

  for (const code of [
    Code.ABORTED,
    Code.CANCELLED,
    Code.UNKNOWN,
    Code.DEADLINE_EXCEEDED,
    Code.INTERNAL,
    Code.UNAVAILABLE,
    Code.UNAUTHENTICATED
  ]) {
    specTest('Writes that fail with code ' + code + ' are retried', [], () => {
      const query1 = query('collection/key');
      const doc1a = doc('collection/key', 0, {
        foo: 'bar'
      }).setHasLocalMutations();
      const doc1b = doc('collection/key', 1000, { foo: 'bar' });

      return spec()
        .userListens(query1)
        .userSets('collection/key', { foo: 'bar' })
        .expectEvents(query1, {
          fromCache: true,
          hasPendingWrites: true,
          added: [doc1a]
        })
        .failWrite('collection/key', new RpcError(code, 'transient error'), {
          expectUserCallback: false
        })
        .writeAcks('collection/key', 1000)
        .watchAcks(query1)
        .watchSends({ affects: [query1] }, doc1b)
        .watchCurrents(query1, 'resume-token-1000')
        .watchSnapshots(1000)
        .expectEvents(query1, {
          metadata: [doc1b]
        });
    });
  }

  specTest(
    'Ensure correct events after patching a doc (including a delete) and' +
      ' getting watcher events.',
    [],
    () => {
      const query1 = query('collection/doc');
      const docV1 = doc('collection/doc', 1000, { v: 1, a: { b: 2 } });
      const docV2Local = doc('collection/doc', 1000, {
        v: 2,
        a: { b: 2 }
      }).setHasLocalMutations();
      const docV2 = doc('collection/doc', 2000, { v: 2, a: { b: 2 } });

      return (
        spec()
          .userListens(query1)
          .watchAcksFull(query1, 500, docV1)
          .expectEvents(query1, { added: [docV1] })
          // <DELETE> is the sentinel for FieldValue.delete().
          .userPatches('collection/doc', { v: 2, 'a.c': '<DELETE>' })
          .expectEvents(query1, {
            hasPendingWrites: true,
            modified: [docV2Local]
          })
          .watchSends({ affects: [query1] }, docV2)
          .watchSnapshots(2000)
          .writeAcks('collection/doc', 2000)
          .expectEvents(query1, { metadata: [docV2] })
      );
    }
  );

  specTest('Writes are resent after network disconnect', [], () => {
    const expectRequestCount = (requestCounts: {
      [type: string]: number;
    }): number =>
      requestCounts.handshakes + requestCounts.writes + requestCounts.closes;

    return spec()
      .userSets('collection/key', { foo: 'bar' })
      .expectNumOutstandingWrites(1)
      .disableNetwork()
      .expectWriteStreamRequestCount(
        expectRequestCount({ handshakes: 1, writes: 1, closes: 1 })
      )
      .enableNetwork()
      .expectWriteStreamRequestCount(
        expectRequestCount({ handshakes: 2, writes: 2, closes: 1 })
      )
      .expectNumOutstandingWrites(1)
      .writeAcks('collection/key', 1)
      .expectNumOutstandingWrites(0);
  });

  specTest('New writes are sent after write failure', [], () => {
    return spec()
      .userSets('collection/a', { v: 1 })
      .failWrite(
        'collection/a',
        new RpcError(Code.FAILED_PRECONDITION, 'failure')
      )
      .userSets('collection/b', { v: 1 })
      .writeAcks('collection/b', 2000);
  });

  specTest('Primary client acknowledges write', ['multi-client'], () => {
    return client(0)
      .becomeVisible()
      .client(1)
      .userSets('collection/a', { v: 1 })
      .client(0)
      .writeAcks('collection/a', 1000, { expectUserCallback: false })
      .client(1)
      .expectUserCallbacks({
        acknowledged: ['collection/a']
      });
  });

  specTest('Primary client rejects write', ['multi-client'], () => {
    return client(0)
      .becomeVisible()
      .client(1)
      .userSets('collection/a', { v: 1 })
      .client(0)
      .failWrite(
        'collection/a',
        new RpcError(Code.FAILED_PRECONDITION, 'failure'),
        {
          expectUserCallback: false
        }
      )
      .client(1)
      .expectUserCallbacks({
        rejected: ['collection/a']
      });
  });

  specTest(
    'Pending writes are shared between clients',
    ['multi-client'],
    () => {
      const query1 = query('collection');
      const docV1 = doc('collection/a', 0, { v: 1 }).setHasLocalMutations();
      const docV2 = doc('collection/a', 0, { v: 2 }).setHasLocalMutations();
      const docV3 = doc('collection/a', 0, { v: 3 }).setHasLocalMutations();

      return client(0)
        .userListens(query1)
        .watchAcksFull(query1, 500)
        .expectEvents(query1, {})
        .userSets('collection/a', { v: 1 })
        .expectEvents(query1, {
          hasPendingWrites: true,
          added: [docV1]
        })
        .client(1)
        .userListens(query1)
        .expectEvents(query1, {
          hasPendingWrites: true,
          added: [docV1]
        })
        .client(0)
        .userSets('collection/a', { v: 2 })
        .expectEvents(query1, {
          hasPendingWrites: true,
          modified: [docV2]
        })
        .client(1)
        .expectEvents(query1, {
          hasPendingWrites: true,
          modified: [docV2]
        })
        .userSets('collection/a', { v: 3 })
        .expectEvents(query1, {
          hasPendingWrites: true,
          modified: [docV3]
        })
        .client(0)
        .expectEvents(query1, {
          hasPendingWrites: true,
          modified: [docV3]
        });
    }
  );

  specTest(
    'Pending write is acknowledged by primary client',
    ['multi-client'],
    () => {
      const query1 = query('collection');
      const localDoc = doc('collection/a', 0, { v: 1 }).setHasLocalMutations();
      const remoteDoc = doc('collection/a', 1000, { v: 1 });
      return client(0)
        .becomeVisible()
        .userListens(query1)
        .watchAcksFull(query1, 500)
        .expectEvents(query1, {})
        .client(1)
        .userListens(query1)
        .expectEvents(query1, {})
        .userSets('collection/a', { v: 1 })
        .expectEvents(query1, {
          hasPendingWrites: true,
          added: [localDoc]
        })
        .client(0)
        .expectEvents(query1, {
          hasPendingWrites: true,
          added: [localDoc]
        })
        .writeAcks('collection/a', 1000, { expectUserCallback: false })
        .watchSends({ affects: [query1] }, remoteDoc)
        .watchSnapshots(1000)
        .expectEvents(query1, {
          metadata: [remoteDoc]
        })
        .client(1)
        .expectUserCallbacks({
          acknowledged: ['collection/a']
        })
        .expectEvents(query1, {
          metadata: [remoteDoc]
        });
    }
  );

  specTest(
    'Pending write is rejected by primary client',
    ['multi-client'],
    () => {
      const query1 = query('collection');
      const localDoc = doc('collection/a', 0, { v: 1 }).setHasLocalMutations();

      return client(0)
        .userListens(query1)
        .watchAcksFull(query1, 500)
        .expectEvents(query1, {})
        .client(1)
        .userListens(query1)
        .expectEvents(query1, {})
        .userSets('collection/a', { v: 1 })
        .expectEvents(query1, {
          hasPendingWrites: true,
          added: [localDoc]
        })
        .client(0)
        .expectEvents(query1, {
          hasPendingWrites: true,
          added: [localDoc]
        })
        .failWrite(
          'collection/a',
          new RpcError(Code.FAILED_PRECONDITION, 'failure'),
          {
            expectUserCallback: false
          }
        )
        .expectEvents(query1, {
          removed: [localDoc]
        })
        .client(1)
        .expectUserCallbacks({
          rejected: ['collection/a']
        })
        .expectEvents(query1, {
          removed: [localDoc]
        });
    }
  );

  specTest('Writes are released by primary client', ['multi-client'], () => {
    const query1 = query('collection');
    const docALocal = doc('collection/a', 0, { v: 1 }).setHasLocalMutations();
    const docA = doc('collection/a', 1000, { v: 1 });

    return (
      client(0)
        .userListens(query1)
        .watchAcksFull(query1, 500)
        .expectEvents(query1, {})
        .client(1)
        .userSets('collection/a', { v: 1 })
        .client(0)
        .expectEvents(query1, {
          hasPendingWrites: true,
          added: [docALocal]
        })
        // Ack write but without a watch event.
        .writeAcks('collection/a', 1000, { expectUserCallback: false })
        .client(1)
        .expectUserCallbacks({
          acknowledged: ['collection/a']
        })
        .client(0)
        // Watcher catches up.
        .watchSends({ affects: [query1] }, docA)
        .watchSnapshots(2000)
        .expectEvents(query1, {
          metadata: [docA]
        })
    );
  });

  specTest('Writes are held during primary failover', ['multi-client'], () => {
    const query1 = query('collection');
    const query2 = query('collection/doc');
    const docV1 = doc('collection/doc', 0, { v: 1 }).setHasLocalMutations();
    const docV1Committed = doc('collection/doc', 2000, {
      v: 1
    }).setHasCommittedMutations();
    const docV1Acknowledged = doc('collection/doc', 2000, { v: 1 });
    return (
      client(0)
        .userListens(query1)
        .userSets('collection/doc', { v: 1 })
        .expectEvents(query1, {
          hasPendingWrites: true,
          added: [docV1],
          fromCache: true
        })
        .watchAcksFull(query1, 1000)
        .expectEvents(query1, {
          hasPendingWrites: true
        })
        .writeAcks('collection/doc', 2000)
        // Start a new client. DocV1 still has pending writes.
        .client(1)
        .stealPrimaryLease()
        .expectListen(query1, { resumeToken: 'resume-token-1000' })
        .userListens(query2)
        .expectEvents(query2, {
          added: [docV1Committed],
          fromCache: true
        })
        .watchAcks(query1)
        .watchAcks(query2)
        // Watch catches up.
        .watchSends({ affects: [query1, query2] }, docV1Acknowledged)
        .watchCurrents(query1, 'resume-token-2000')
        .watchCurrents(query2, 'resume-token-2000')
        .watchSnapshots(2000)
        .expectEvents(query2, {})
        .client(0)
        // The old primary doesn't yet know that client 1 has stolen the
        // primary lease.
        .expectListen(query2)
        .runTimer(TimerId.ClientMetadataRefresh)
        .expectPrimaryState(false)
        // Raise the metadata event from LocalStorage.
        .expectEvents(query1, {
          metadata: [docV1Acknowledged]
        })
    );
  });

  specTest('Write are sequenced by multiple clients', ['multi-client'], () => {
    return client(0)
      .userSets('collection/a', { v: 1 })
      .client(1)
      .userSets('collection/b', { v: 1 })
      .client(2)
      .userSets('collection/c', { v: 1 })
      .client(3)
      .userSets('collection/d', { v: 1 })
      .client(0)
      .writeAcks('collection/a', 1000)
      .writeAcks('collection/b', 2000, { expectUserCallback: false })
      .writeAcks('collection/c', 3000, { expectUserCallback: false })
      .failWrite(
        'collection/d',
        new RpcError(Code.FAILED_PRECONDITION, 'failure'),
        {
          expectUserCallback: false
        }
      )
      .client(1)
      .expectUserCallbacks({
        acknowledged: ['collection/b']
      })
      .client(2)
      .expectUserCallbacks({
        acknowledged: ['collection/c']
      })
      .client(3)
      .expectUserCallbacks({
        rejected: ['collection/d']
      })
      .client(0)
      .userSets('collection/f', { v: 1 })
      .client(1)
      .userSets('collection/g', { v: 1 })
      .client(2)
      .userSets('collection/h', { v: 1 })
      .client(3)
      .userSets('collection/i', { v: 1 })
      .client(0)
      .writeAcks('collection/f', 4000)
      .writeAcks('collection/g', 5000, { expectUserCallback: false })
      .writeAcks('collection/h', 6000, { expectUserCallback: false })
      .failWrite(
        'collection/i',
        new RpcError(Code.FAILED_PRECONDITION, 'failure'),
        {
          expectUserCallback: false
        }
      )
      .client(1)
      .expectUserCallbacks({
        acknowledged: ['collection/g']
      })
      .client(2)
      .expectUserCallbacks({
        acknowledged: ['collection/h']
      })
      .client(3)
      .expectUserCallbacks({
        rejected: ['collection/i']
      })
      .client(3)
      .userSets('collection/j', { v: 1 })
      .userSets('collection/k', { v: 1 })
      .userSets('collection/l', { v: 1 })
      .client(0)
      .writeAcks('collection/j', 7000, { expectUserCallback: false })
      .failWrite(
        'collection/k',
        new RpcError(Code.FAILED_PRECONDITION, 'failure'),
        {
          expectUserCallback: false
        }
      )
      .writeAcks('collection/k', 8000, { expectUserCallback: false })
      .client(3)
      .expectUserCallbacks({
        acknowledged: ['collection/j', 'collection/l'],
        rejected: ['collection/k']
      });
  });

  specTest(
    'Write is executed after primary tab failover',
    ['multi-client'],
    () => {
      return client(0)
        .becomeVisible()
        .expectPrimaryState(true)
        .client(1)
        .expectPrimaryState(false)
        .userSets('collection/a', { v: 1 })
        .userSets('collection/b', { v: 1 })
        .client(0)
        .writeAcks('collection/a', 1000, { expectUserCallback: false })
        .shutdown()
        .client(1)
        .expectUserCallbacks({
          acknowledged: ['collection/a']
        })
        .runTimer(TimerId.ClientMetadataRefresh)
        .expectPrimaryState(true)
        .writeAcks('collection/b', 2000);
    }
  );

  specTest('Secondary tabs handle user change', ['multi-client'], () => {
    const query1 = query('collection');
    const docALocal = doc('collection/a', 0, { v: 1 }).setHasLocalMutations();
    const docBLocal = doc('collection/b', 0, { v: 1 }).setHasLocalMutations();
    const docCLocal = doc('collection/c', 0, { v: 1 }).setHasLocalMutations();

    // Firebase Auth attempts to rapidly synchronize user changes across tabs.
    // We emulate this behavior in this spec tests by calling `changeUser`
    // manually for all clients.
    return (
      client(0)
        .userListens(query1)
        .changeUser('user1')
        // User 1 writes `docA`
        .userSets('collection/a', { v: 1 })
        .expectEvents(query1, {
          added: [docALocal],
          fromCache: true,
          hasPendingWrites: true
        })
        .client(1)
        .changeUser('user1')
        .userListens(query1)
        .expectEvents(query1, {
          added: [docALocal],
          fromCache: true,
          hasPendingWrites: true
        })
        // User 1 sets `docB` from a different tab
        .userSets('collection/b', { v: 1 })
        .expectEvents(query1, {
          added: [docBLocal],
          fromCache: true,
          hasPendingWrites: true
        })
        .client(0)
        .expectEvents(query1, {
          added: [docBLocal],
          fromCache: true,
          hasPendingWrites: true
        })
        .changeUser('user2')
        .expectEvents(query1, {
          removed: [docALocal, docBLocal],
          fromCache: true
        })
        // User 2 adds `docC`
        .userSets('collection/c', { v: 1 })
        .expectEvents(query1, {
          added: [docCLocal],
          fromCache: true,
          hasPendingWrites: true
        })
        .client(1)
        .changeUser('user2')
        .expectEvents(query1, {
          removed: [docALocal, docBLocal],
          added: [docCLocal],
          fromCache: true,
          hasPendingWrites: true
        })
        .changeUser('user1')
        .expectEvents(query1, {
          added: [docALocal, docBLocal],
          removed: [docCLocal],
          fromCache: true,
          hasPendingWrites: true
        })
        .client(0)
        .changeUser('user1')
        .expectEvents(query1, {
          added: [docALocal, docBLocal],
          removed: [docCLocal],
          fromCache: true,
          hasPendingWrites: true
        })
    );
  });

  specTest('Mutations are scoped by user', ['multi-client'], () => {
    const query1 = query('collection');
    const docALocal = doc('collection/a', 0, { v: 1 }).setHasLocalMutations();
    const docBLocal = doc('collection/b', 0, { v: 1 }).setHasLocalMutations();

    return client(0)
      .changeUser('user1')
      .userSets('collection/a', { v: 1 })
      .client(1)
      .changeUser('user2')
      .userSets('collection/b', { v: 1 })
      .client(0)
      .userListens(query1)
      .expectEvents(query1, {
        added: [docALocal],
        fromCache: true,
        hasPendingWrites: true
      })
      .client(1)
      .userListens(query1)
      .expectEvents(query1, {
        added: [docBLocal],
        fromCache: true,
        hasPendingWrites: true
      });
  });

  specTest('Mutation recovers after primary takeover', ['multi-client'], () => {
    const query1 = query('collection');
    const docALocal = doc('collection/a', 0, { k: 'a' }).setHasLocalMutations();
    const docA = doc('collection/a', 1000, { k: 'a' });
    return client(0)
      .expectPrimaryState(true)
      .userSets('collection/a', { k: 'a' })
      .client(1)
      .userListens(query1)
      .expectEvents(query1, {
        added: [docALocal],
        hasPendingWrites: true,
        fromCache: true
      })
      .client(0)
      .expectListen(query1)
      .client(1)
      .stealPrimaryLease()
      .writeAcks('collection/a', 1000, { expectUserCallback: false })
      .watchAcksFull(query1, 1000, docA)
      .expectEvents(query1, { metadata: [docA] })
      .client(0)
      .expectUserCallbacks({
        acknowledged: ['collection/a']
      });
  });

  specTest('Write is sent by newly started primary', ['multi-client'], () => {
    return client(0)
      .expectPrimaryState(true)
      .client(1)
      .expectPrimaryState(false)
      .userSets('collection/a', { v: 1 })
      .client(0)
      .shutdown()
      .client(2)
      .expectPrimaryState(true)
      .expectNumOutstandingWrites(1)
      .writeAcks('collection/a', 1000, { expectUserCallback: false })
      .client(1)
      .expectUserCallbacks({
        acknowledged: ['collection/a']
      });
  });

  specTest(
    'Unresponsive primary ignores acknowledged write',
    ['multi-client'],
    () => {
      return (
        client(0)
          .expectPrimaryState(true)
          // Send initial write to open the write stream
          .userSets('collection/a', { k: 'a' })
          .writeAcks('collection/a', 1000)
          .client(1)
          .userSets('collection/b', { k: 'b' })
          .client(2)
          .stealPrimaryLease()
          .client(0)
          // Client 2 is now the primary client, and client 0 ignores the write
          // acknowledgement.
          .writeAcks('collection/b', 2000, {
            expectUserCallback: false,
            keepInQueue: true
          })
          .client(2)
          .writeAcks('collection/b', 2000, { expectUserCallback: false })
          .client(1)
          .expectUserCallbacks({
            acknowledged: ['collection/b']
          })
      );
    }
  );

  specTest(
    'Unresponsive primary ignores rejected write',
    ['multi-client'],
    () => {
      return (
        client(0)
          .expectPrimaryState(true)
          // Send initial write to open the write stream
          .userSets('collection/a', { k: 'a' })
          .writeAcks('collection/a', 1000)
          .client(1)
          .userSets('collection/b', { k: 'b' })
          .client(2)
          .stealPrimaryLease()
          .client(0)
          // Client 2 is now the primary client, and client 0 ignores the rejected
          // write.
          .failWrite(
            'collection/b',
            new RpcError(Code.FAILED_PRECONDITION, 'Write error'),
            {
              expectUserCallback: false,
              keepInQueue: true
            }
          )
          .client(2)
          .failWrite(
            'collection/b',
            new RpcError(Code.FAILED_PRECONDITION, 'Write error'),
            { expectUserCallback: false }
          )
          .client(1)
          .expectUserCallbacks({
            rejected: ['collection/b']
          })
      );
    }
  );

  specTest(
    'Mutation are not sent twice after primary failover',
    ['multi-client'],
    () => {
      const query1 = query('collection');
      const docA = doc('collection/a', 1000, {
        k: 'a'
      }).setHasCommittedMutations();
      const docB = doc('collection/b', 2000, {
        k: 'b'
      }).setHasCommittedMutations();

      return client(0)
        .expectPrimaryState(true)
        .userSets('collection/a', { k: 'a' })
        .userSets('collection/b', { k: 'b' })
        .client(1)
        .stealPrimaryLease()
        .writeAcks('collection/a', 1000, { expectUserCallback: false })
        .client(0)
        .expectUserCallbacks({
          acknowledged: ['collection/a']
        })
        .stealPrimaryLease()
        .expectPrimaryState(true)
        .writeAcks('collection/b', 2000)
        .userListens(query1)
        .expectEvents(query1, { added: [docA, docB], fromCache: true });
    }
  );

  specTest(
    'Wait for pending writes resolves after write acknowledgment',
    [],
    () => {
      return spec()
        .userSets('collection/a', { k: 'a' })
        .userSets('collection/b', { k: 'b' })
        .waitForPendingWrites()
        .writeAcks('collection/a', 1001)
        .failWrite(
          'collection/b',
          new RpcError(Code.FAILED_PRECONDITION, 'Write error')
        )
        .expectWaitForPendingWritesEvent();
    }
  );

  specTest('Wait for pending writes resolves with no writes', [], () => {
    return spec().waitForPendingWrites().expectWaitForPendingWritesEvent();
  });

  specTest('Wait for pending writes resolves multiple times', [], () => {
    return spec()
      .userSets('collection/a', { k: 'a' })
      .waitForPendingWrites()
      .waitForPendingWrites()
      .writeAcks('collection/a', 1001)
      .expectWaitForPendingWritesEvent(2);
  });

  specTest(
    'Wait for pending writes resolves if another write is issued',
    [],
    () => {
      return spec()
        .userSets('collection/a', { k: 'a' })
        .waitForPendingWrites()
        .userSets('collection/b', { k: 'b' })
        .writeAcks('collection/a', 1001)
        .expectWaitForPendingWritesEvent()
        .writeAcks('collection/b', 1002);
    }
  );

  specTest(
    'Wait for pending writes waits after restart',
    ['durable-persistence'],
    () => {
      return spec()
        .userSets('collection/a', { k: 'a' })
        .restart()
        .waitForPendingWrites()
        .writeAcks('collection/a', 1001, { expectUserCallback: false })
        .expectWaitForPendingWritesEvent();
    }
  );

  specTest(
    'Wait for pending writes resolves for write in secondary tab',
    ['multi-client'],
    () => {
      return client(0)
        .expectPrimaryState(true)
        .client(1)
        .userSets('collection/a', { k: 'a' })
        .waitForPendingWrites()
        .client(0)
        .writeAcks('collection/a', 1001, { expectUserCallback: false })
        .client(1)
        .expectUserCallbacks({ acknowledged: ['collection/a'] })
        .expectWaitForPendingWritesEvent();
    }
  );

  specTest(
    'Wait for pending writes resolves independently for different tabs',
    ['multi-client'],
    () => {
      return client(0)
        .userSets('collection/a', { k: 'a' })
        .waitForPendingWrites()
        .client(1)
        .userSets('collection/b', { k: 'b' })
        .waitForPendingWrites()
        .client(2)
        .userSets('collection/c', { k: 'c' })
        .waitForPendingWrites()
        .client(0)
        .writeAcks('collection/a', 1001)
        .expectWaitForPendingWritesEvent(/* count= */ 1)
        .client(1)
        .expectWaitForPendingWritesEvent(/* count= */ 0)
        .client(2)
        .expectWaitForPendingWritesEvent(/* count= */ 0)
        .client(0)
        .writeAcks('collection/b', 1002, { expectUserCallback: false })
        .expectWaitForPendingWritesEvent(/* count= */ 0)
        .client(1)
        .expectUserCallbacks({ acknowledged: ['collection/b'] })
        .expectWaitForPendingWritesEvent(/* count= */ 1)
        .client(2)
        .expectWaitForPendingWritesEvent(/* count= */ 0)
        .client(0)
        .writeAcks('collection/c', 1003, { expectUserCallback: false })
        .expectWaitForPendingWritesEvent(/* count= */ 0)
        .client(1)
        .expectWaitForPendingWritesEvent(/* count= */ 0)
        .client(2)
        .expectUserCallbacks({ acknowledged: ['collection/c'] })
        .expectWaitForPendingWritesEvent(/* count= */ 1);
    }
  );

  specTest(
    'Wait for pending writes ignores unacknowledged writes from another user',
    [],
    () => {
      return spec()
        .changeUser('userA')
        .userSets('collection/a', { k: 'a' })
        .changeUser('userB')
        .waitForPendingWrites()
        .expectWaitForPendingWritesEvent()
        .changeUser('userA')
        .waitForPendingWrites()
        .writeAcks('collection/a', 1001)
        .expectWaitForPendingWritesEvent();
    }
  );

  specTest(
    'Decimal128 increment loses precision locally and recovers on server ack',
    [],
    () => {
      const query1 = query('collection/doc');

      const docInitial = doc('collection/doc', 1000, {
        sum: new Decimal128Value('1.000000000000000000000000000000001')
      });

      const docLocal = doc('collection/doc', 1000, {
        sum: new Decimal128Value('2')
      }).setHasLocalMutations();

      const docRemote = doc('collection/doc', 2000, {
        sum: new Decimal128Value('2.000000000000000000000000000000001')
      });

      return (
        spec()
          // Listen to receive initial document
          .userListens(query1)
          .watchAcksFull(query1, 1000, docInitial)
          .expectEvents(query1, { added: [docInitial] })

          // User writes increment
          .userPatches('collection/doc', { sum: increment(1) })

          // Local cache writes increment
          .expectEvents(query1, {
            hasPendingWrites: true,
            modified: [docLocal]
          })

          // Server acknowledges write on write stream with transform result
          .writeAcks('collection/doc', 2000, {
            transformResults: [
              wrap(new Decimal128Value('2.000000000000000000000000000000001'))
            ]
          })

          // Watch stream delivers updated document and snapshot
          .watchSends({ affects: [query1] }, docRemote)
          .watchSnapshots(2000)

          // Local cache updates document with correct increment result
          .expectEvents(query1, {
            hasPendingWrites: false,
            modified: [docRemote]
          })
      );
    }
  );

  specTest(
    'Decimal128 increment loses precision locally and recovers when watch arrives before server ack',
    [],
    () => {
      const query1 = query('collection/doc');

      const docInitial = doc('collection/doc', 1000, {
        sum: new Decimal128Value('1.000000000000000000000000000000001')
      });

      const docLocal = doc('collection/doc', 1000, {
        sum: new Decimal128Value('2')
      }).setHasLocalMutations();

      const docRemote = doc('collection/doc', 2000, {
        sum: new Decimal128Value('2.000000000000000000000000000000001')
      });

      return (
        spec()
          // Listen to receive initial document
          .userListens(query1)
          .watchAcksFull(query1, 1000, docInitial)
          .expectEvents(query1, { added: [docInitial] })

          // User writes increment
          .userPatches('collection/doc', { sum: increment(1) })

          // Local cache writes increment
          .expectEvents(query1, {
            hasPendingWrites: true,
            modified: [docLocal]
          })

          // Watch stream delivers updated document and snapshot
          .watchSends({ affects: [query1] }, docRemote)
          .watchSnapshots(2000)

          // Server acknowledges write on write stream with transform result
          .writeAcks('collection/doc', 2000, {
            transformResults: [
              wrap(new Decimal128Value('2.000000000000000000000000000000001'))
            ]
          })

          // Local cache updates document with correct increment result
          .expectEvents(query1, {
            hasPendingWrites: false,
            modified: [docRemote]
          })
      );
    }
  );
});
