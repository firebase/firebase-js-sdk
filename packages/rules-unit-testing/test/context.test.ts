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

import { initializeTestEnvironment } from '../src/initialize';
import { RulesTestEnvironment, RulesTestContext } from '../src/public_types';
import { assertSucceeds, assertFails } from '../src/util';
import {
  arrayUnion,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  serverTimestamp,
  Timestamp
} from '@firebase/firestore';
import {
  ref as rtdbRef,
  set as rtdbSet,
  get as rtdbGet
} from '@firebase/database';

const FIRESTORE_RULES = `
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {
    match /users/{userId} {
      allow read, write: if request.auth != null && request.auth.uid == userId;
    }
    match /timestamped/{userId} {
      allow read: if request.auth != null && request.auth.uid == userId;
      allow create: if request.auth != null
        && request.auth.uid == userId
        && request.resource.data.created == request.time;
    }
  }
}
`;

const DATABASE_RULES = JSON.stringify({
  rules: {
    users: {
      $uid: {
        '.read': 'auth != null && auth.uid == $uid',
        '.write': 'auth != null && auth.uid == $uid'
      }
    }
  }
});

describe('RulesTestEnvironment & RulesTestContext (modular)', () => {
  let testEnv: RulesTestEnvironment;

  beforeAll(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: 'demo-rules-unit-testing-test',
      firestore: { rules: FIRESTORE_RULES },
      database: { rules: DATABASE_RULES }
    });
  });

  afterAll(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.clearDatabase();
  });

  describe('Firestore modular integration', () => {
    it('supports modular setDoc with serverTimestamp(), Timestamp.now(), and arrayUnion()', async () => {
      const alice = testEnv.authenticatedContext('alice');
      const db = alice.firestore();
      const userDoc = doc(db, 'timestamped/alice');

      await assertSucceeds(
        setDoc(userDoc, {
          name: 'Alice',
          created: serverTimestamp(),
          now: Timestamp.now(),
          tags: arrayUnion('alpha')
        })
      );

      const snap = await getDoc(userDoc);
      expect(snap.exists()).toBe(true);
      expect(snap.data()?.name).toBe('Alice');
      expect(snap.data()?.created).toBeInstanceOf(Timestamp);
      expect(snap.data()?.now).toBeInstanceOf(Timestamp);
      expect(snap.data()?.tags).toEqual(['alpha']);
    });

    it('supports modular updateDoc with serverTimestamp()', async () => {
      const alice = testEnv.authenticatedContext('alice');
      const db = alice.firestore();
      const userDoc = doc(db, 'users/alice');

      await setDoc(userDoc, { name: 'Alice' });
      await assertSucceeds(
        updateDoc(userDoc, { updatedAt: serverTimestamp() })
      );

      const snap = await getDoc(userDoc);
      expect(snap.data()?.updatedAt).toBeInstanceOf(Timestamp);
    });

    it('enforces security rules for authenticated vs unauthenticated contexts', async () => {
      const alice = testEnv.authenticatedContext('alice');
      const bob = testEnv.authenticatedContext('bob');
      const unauthed = testEnv.unauthenticatedContext();

      await assertSucceeds(
        setDoc(doc(alice.firestore(), 'users/alice'), { name: 'Alice' })
      );
      await assertFails(
        setDoc(doc(bob.firestore(), 'users/alice'), { name: 'Bob' })
      );
      await assertFails(
        setDoc(doc(unauthed.firestore(), 'users/alice'), { name: 'Anonymous' })
      );
    });

    it('bypasses security rules with withSecurityRulesDisabled', async () => {
      await testEnv.withSecurityRulesDisabled(
        async (context: RulesTestContext) => {
          await setDoc(doc(context.firestore(), 'users/alice'), {
            adminSeeded: true,
            seededAt: serverTimestamp()
          });
        }
      );

      const alice = testEnv.authenticatedContext('alice');
      const snap = await getDoc(doc(alice.firestore(), 'users/alice'));
      expect(snap.exists()).toBe(true);
      expect(snap.data()?.adminSeeded).toBe(true);
      expect(snap.data()?.seededAt).toBeInstanceOf(Timestamp);
    });

    it('clears firestore data with clearFirestore', async () => {
      const alice = testEnv.authenticatedContext('alice');
      const userDoc = doc(alice.firestore(), 'users/alice');
      await setDoc(userDoc, { name: 'Alice' });

      await testEnv.clearFirestore();

      const snap = await getDoc(userDoc);
      expect(snap.exists()).toBe(false);
    });

    it('caches the firestore instance per context on repeated calls', () => {
      const alice = testEnv.authenticatedContext('alice');
      const db1 = alice.firestore();
      const db2 = alice.firestore();
      expect(db1).toBe(db2);
    });

    it('initializes firestore with custom settings when provided', () => {
      const alice = testEnv.authenticatedContext('alice');
      const db = alice.firestore({ ignoreUndefinedProperties: true });
      expect(db).toBeTruthy();
    });

    it('throws when custom settings are passed after firestore is already initialized', () => {
      const alice = testEnv.authenticatedContext('alice');
      alice.firestore();
      expect(() =>
        alice.firestore({ ignoreUndefinedProperties: true })
      ).toThrow(/already been initialized/);
    });
  });

  describe('Database modular integration', () => {
    it('supports modular RTDB read, write, and rules enforcement', async () => {
      const alice = testEnv.authenticatedContext('alice');
      const bob = testEnv.authenticatedContext('bob');
      const db = alice.database();

      await assertSucceeds(
        rtdbSet(rtdbRef(db, 'users/alice'), { message: 'hello' })
      );

      const snap = await rtdbGet(rtdbRef(db, 'users/alice'));
      expect(snap.val()).toEqual({ message: 'hello' });

      await assertFails(
        rtdbSet(rtdbRef(bob.database(), 'users/alice'), { message: 'hacked' })
      );
    });

    it('clears database data with clearDatabase', async () => {
      const alice = testEnv.authenticatedContext('alice');
      await rtdbSet(rtdbRef(alice.database(), 'users/alice'), { data: 123 });

      await testEnv.clearDatabase();

      const snap = await rtdbGet(rtdbRef(alice.database(), 'users/alice'));
      expect(snap.val()).toBeNull();
    });
  });

  describe('Storage modular integration', () => {
    it('returns a modular FirebaseStorage instance connected to emulator', () => {
      const alice = testEnv.authenticatedContext('alice');
      const storage = alice.storage();
      expect(storage).toBeTruthy();
      expect(storage.app).toBeTruthy();
    });

    it('clears storage data with clearStorage', async () => {
      await assertSucceeds(testEnv.clearStorage());
    });
  });

  describe('Context & Environment lifecycle', () => {
    it('eagerly cleans up context after withSecurityRulesDisabled', async () => {
      let savedContext: RulesTestContext | undefined;
      await testEnv.withSecurityRulesDisabled(
        async (context: RulesTestContext) => {
          savedContext = context;
          const db = context.database();
          expect(db).toBeTruthy();
        }
      );

      expect(() => savedContext!.database()).toThrow(/no longer valid/);
    });

    it('throws error when performing operations on destroyed environment', async () => {
      const localEnv = await initializeTestEnvironment({
        projectId: 'demo-lifecycle-test',
        firestore: { host: '127.0.0.1', port: 8080 },
        database: { host: '127.0.0.1', port: 9000 }
      });
      await localEnv.cleanup();

      expect(() => localEnv.authenticatedContext('alice')).toThrow(
        /already been cleaned up/
      );
      expect(() => localEnv.unauthenticatedContext()).toThrow(
        /already been cleaned up/
      );
    });
  });
});
