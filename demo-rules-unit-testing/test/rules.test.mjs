import { readFileSync } from 'node:fs';
import { expect } from 'chai';
import {
  initializeTestEnvironment,
  assertSucceeds,
  assertFails
} from '@firebase/rules-unit-testing';
import {
  arrayUnion,
  doc,
  getDoc,
  setDoc,
  updateDoc,
  serverTimestamp,
  Timestamp
} from 'firebase/firestore';
import {
  ref as rtdbRef,
  set as rtdbSet,
  get as rtdbGet
} from 'firebase/database';
import { ref as storageRef, uploadString } from 'firebase/storage';

describe('Demo: @firebase/rules-unit-testing with Modular Firebase SDK v13', () => {
  let testEnv;

  before(async () => {
    testEnv = await initializeTestEnvironment({
      projectId: 'demo-rules-unit-testing',
      firestore: {
        rules: readFileSync('firestore.rules', 'utf8')
      },
      database: {
        rules: readFileSync('database.rules.json', 'utf8')
      },
      storage: {
        rules: readFileSync('storage.rules', 'utf8')
      }
    });
  });

  after(async () => {
    if (testEnv) {
      await testEnv.cleanup();
    }
  });

  beforeEach(async () => {
    await testEnv.clearFirestore();
    await testEnv.clearDatabase();
    await testEnv.clearStorage();
  });

  describe('Firestore Security Rules (Issue #6077)', () => {
    it('passes request.resource.data.timestamp == request.time with modular serverTimestamp()', async () => {
      const alice = testEnv.authenticatedContext('alice');
      const db = alice.firestore();
      const docRef = doc(db, 'timestamped/alice');

      await assertSucceeds(
        setDoc(docRef, {
          name: 'Alice',
          timestamp: serverTimestamp(),
          clientNow: Timestamp.now(),
          tags: arrayUnion('modular', 'v13')
        })
      );

      const snap = await getDoc(docRef);
      expect(snap.exists()).to.be.true;
      expect(snap.data().timestamp).to.be.an.instanceOf(Timestamp);
      expect(snap.data().clientNow).to.be.an.instanceOf(Timestamp);
      expect(snap.data().tags).to.deep.equal(['modular', 'v13']);
    });

    it('rejects client Timestamp.now() when rule requires server request.time', async () => {
      const alice = testEnv.authenticatedContext('alice');
      const db = alice.firestore();
      const docRef = doc(db, 'timestamped/alice');

      await assertFails(
        setDoc(docRef, {
          name: 'Alice',
          timestamp: Timestamp.now()
        })
      );
    });

    it('supports modular updateDoc() with serverTimestamp()', async () => {
      const alice = testEnv.authenticatedContext('alice');
      const db = alice.firestore();
      const userRef = doc(db, 'users/alice');

      await setDoc(userRef, { name: 'Alice' });
      await assertSucceeds(
        updateDoc(userRef, { updatedAt: serverTimestamp() })
      );

      const snap = await getDoc(userRef);
      expect(snap.data().updatedAt).to.be.an.instanceOf(Timestamp);
    });

    it('enforces auth rules and supports withSecurityRulesDisabled()', async () => {
      await testEnv.withSecurityRulesDisabled(async adminCtx => {
        await setDoc(doc(adminCtx.firestore(), 'users/alice'), {
          seeded: true,
          seededAt: serverTimestamp()
        });
      });

      const alice = testEnv.authenticatedContext('alice');
      const bob = testEnv.authenticatedContext('bob');
      const unauth = testEnv.unauthenticatedContext();

      const snap = await assertSucceeds(
        getDoc(doc(alice.firestore(), 'users/alice'))
      );
      expect(snap.data().seeded).to.be.true;
      expect(snap.data().seededAt).to.be.an.instanceOf(Timestamp);

      await assertFails(
        setDoc(doc(bob.firestore(), 'users/alice'), { hacked: true })
      );
      await assertFails(
        setDoc(doc(unauth.firestore(), 'users/alice'), { anon: true })
      );
    });

    it('throws if custom Firestore settings are passed after initialization', () => {
      const alice = testEnv.authenticatedContext('alice');
      alice.firestore();
      expect(() =>
        alice.firestore({ ignoreUndefinedProperties: true })
      ).to.throw(/already been initialized/);
    });
  });

  describe('Realtime Database Security Rules', () => {
    it('enforces rules with modular ref/set/get', async () => {
      const alice = testEnv.authenticatedContext('alice');
      const bob = testEnv.authenticatedContext('bob');

      await assertSucceeds(
        rtdbSet(rtdbRef(alice.database(), 'users/alice'), { hello: 'world' })
      );

      const snap = await rtdbGet(rtdbRef(alice.database(), 'users/alice'));
      expect(snap.val()).to.deep.equal({ hello: 'world' });

      await assertFails(
        rtdbSet(rtdbRef(bob.database(), 'users/alice'), { hacked: true })
      );
    });
  });

  describe('Cloud Storage Security Rules', () => {
    it('enforces rules with modular ref/uploadString', async () => {
      const alice = testEnv.authenticatedContext('alice');
      const bob = testEnv.authenticatedContext('bob');

      await assertSucceeds(
        uploadString(
          storageRef(alice.storage(), 'users/alice/hello.txt'),
          'hello from alice'
        )
      );

      await assertFails(
        uploadString(
          storageRef(bob.storage(), 'users/alice/hacked.txt'),
          'unauthorized'
        )
      );
    });
  });
});
