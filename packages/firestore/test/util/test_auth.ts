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
  FirebaseApp,
  _addOrOverwriteComponent,
  _getProvider
} from '@firebase/app';
import { FirebaseAuthInternal } from '@firebase/auth-interop-types';
import { Component, ComponentType } from '@firebase/component';

/**
 * Attaches a test-only `auth-internal` component backed by
 * `process.env.FIRESTORE_ACCESS_TOKEN` when configured (e.g., nightly CI
 * against protected sandbox endpoints). No-op when unset.
 */
export function attachTestAuthIfConfigured(app: FirebaseApp): void {
  const accessToken = process.env.FIRESTORE_ACCESS_TOKEN;
  if (!accessToken) {
    return;
  }
  const testAuth: FirebaseAuthInternal = {
    getUid: () => 'nightly-ci',
    getToken: () => Promise.resolve({ accessToken }),
    addAuthTokenListener: fn => {
      void Promise.resolve().then(() => fn(accessToken));
    },
    removeAuthTokenListener: () => {}
  };
  _addOrOverwriteComponent(
    app,
    new Component(
      'auth-internal',
      () => testAuth,
      'PRIVATE' as ComponentType.PRIVATE
    ) as unknown as Component
  );
  _getProvider(app, 'auth-internal').getImmediate();
}
