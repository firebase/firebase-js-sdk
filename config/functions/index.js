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

const assert = require('assert');
const { getApps, initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { onRequest, onCall } = require('firebase-functions/v2/https');

/*
 * These backend test helpers are copied from the iOS and Android SDKs, but are
 * not all implemented as tests in the JS SDK yet.
 */

exports.dataTestv2 = onRequest({ cors: true }, (request, response) => {
  assert.deepEqual(request.body, {
    data: {
      bool: true,
      int: 2,
      // TODO(klimt): Should we add an API for encoding longs?
      /*long: {
          value: '3',
          '@type': 'type.googleapis.com/google.protobuf.Int64Value',
        },*/
      str: 'four',
      array: [5, 6],
      null: null
    }
  });
  response.send({
    data: {
      message: 'stub response',
      code: 42,
      long: {
        value: '420',
        '@type': 'type.googleapis.com/google.protobuf.Int64Value'
      }
    }
  });
});

exports.scalarTestv2 = onRequest({ cors: true }, (request, response) => {
  assert.deepEqual(request.body, { data: 17 });
  response.send({ data: 76 });
});

exports.tokenTestv2 = onRequest({ cors: true }, (request, response) => {
  assert.equal(request.get('Authorization'), 'Bearer token');
  assert.deepEqual(request.body, { data: {} });
  response.send({ data: {} });
});

exports.instanceIdTestv2 = onRequest({ cors: true }, (request, response) => {
  assert.equal(request.get('Firebase-Instance-ID-Token'), 'iid');
  assert.deepEqual(request.body, { data: {} });
  response.send({ data: {} });
});

exports.appCheckTestv2 = onRequest({ cors: true }, (request, response) => {
  const token = request.get('X-Firebase-AppCheck');
  assert.equal(token !== undefined, true);
  assert.deepEqual(request.body, { data: {} });
  response.send({ data: { token } });
});

exports.nullTestv2 = onRequest({ cors: true }, (request, response) => {
  assert.deepEqual(request.body, { data: null });
  response.send({ data: null });
});

exports.missingResultTestv2 = onRequest({ cors: true }, (request, response) => {
  assert.deepEqual(request.body, { data: null });
  response.send({});
});

exports.unhandledErrorTestv2 = onRequest(
  { cors: true },
  (request, response) => {
    // Fail in a way that the client shouldn't see.
    throw 'nope';
  }
);

exports.unknownErrorTestv2 = onRequest({ cors: true }, (request, response) => {
  // Send an http error with a body with an explicit code.
  response.status(400).send({
    error: {
      status: 'THIS_IS_NOT_VALID',
      message: 'this should be ignored'
    }
  });
});

exports.explicitErrorTestv2 = onRequest({ cors: true }, (request, response) => {
  // Send an http error with a body with an explicit code.
  response.status(400).send({
    error: {
      status: 'OUT_OF_RANGE',
      message: 'explicit nope',
      details: {
        start: 10,
        end: 20,
        long: {
          value: '30',
          '@type': 'type.googleapis.com/google.protobuf.Int64Value'
        }
      }
    }
  });
});

exports.httpErrorTestv2 = onRequest({ cors: true }, (request, response) => {
  // Send an http error with no body.
  response.status(400).send();
});

exports.timeoutTestv2 = onRequest({ cors: true }, (request, response) => {
  // Wait for longer than 500ms.
  setTimeout(() => response.send({ data: true }), 500);
});

// Used by E2E test.
exports.callTestv2 = onCall(request => {
  return { word: 'hellooo' };
});

const TEST_EMAIL_PATTERN = /^test\.email\.[^@]+@test\.com$/i;
const INVALID_TOKEN_ERROR_CODES = new Set([
  'auth/argument-error',
  'auth/id-token-expired',
  'auth/invalid-id-token',
  'auth/id-token-revoked',
  'auth/user-disabled',
  'auth/user-not-found'
]);
const KEY_FETCH_ERROR_PATTERN =
  /^Error (fetching public keys|while making request)/;

function isClientTokenError(err) {
  if (!err || !INVALID_TOKEN_ERROR_CODES.has(err.code)) {
    return false;
  }
  if (
    err.code === 'auth/argument-error' &&
    KEY_FETCH_ERROR_PATTERN.test(err.message || '')
  ) {
    return false;
  }
  return true;
}

function getAdminAuth() {
  if (!getApps().length) {
    initializeApp();
  }
  return getAuth();
}

// Marks an ephemeral Auth integration test account's email as verified.
// Scoped to the caller's own UID and to test.email.*@test.com addresses.
exports.verifyTestUserEmail = onRequest(
  {
    cors: true,
    maxInstances: 2,
    concurrency: 20,
    timeoutSeconds: 10,
    memory: '256MiB'
  },
  async (request, response) => {
    if (request.method !== 'POST') {
      response.status(405).json({ error: 'Method not allowed' });
      return;
    }

    const authHeader = request.get('Authorization') || '';
    const match = authHeader.match(/^Bearer\s+(\S+)$/i);
    if (!match) {
      response.status(401).json({ error: 'Missing Bearer ID token' });
      return;
    }

    const auth = getAdminAuth();
    let decodedToken;
    try {
      decodedToken = await auth.verifyIdToken(match[1]);
    } catch (err) {
      if (isClientTokenError(err)) {
        console.warn('Rejected ID token:', err.code, err.message);
        response.status(401).json({ error: 'Invalid ID token' });
        return;
      }
      console.error('Failed to verify ID token:', err);
      response.status(500).json({ error: 'Internal error' });
      return;
    }

    let userRecord;
    try {
      userRecord = await auth.getUser(decodedToken.uid);
    } catch (err) {
      if (err && err.code === 'auth/user-not-found') {
        response.status(404).json({ error: 'User not found' });
        return;
      }
      console.error('Failed to look up user:', err);
      response.status(500).json({ error: 'Internal error' });
      return;
    }

    if (
      !userRecord.email ||
      !decodedToken.email ||
      userRecord.email.toLowerCase() !== decodedToken.email.toLowerCase() ||
      !TEST_EMAIL_PATTERN.test(userRecord.email)
    ) {
      response
        .status(403)
        .json({ error: 'Email not eligible for test verification' });
      return;
    }

    try {
      if (!userRecord.emailVerified) {
        await auth.updateUser(userRecord.uid, {
          email: userRecord.email,
          emailVerified: true
        });
      }
    } catch (err) {
      console.error('Failed to verify user email:', err);
      response.status(500).json({ error: 'Internal error' });
      return;
    }

    response.status(200).json({ verified: true });
  }
);
