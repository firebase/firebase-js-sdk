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
  ActionCodeOperation,
  FactorId,
  OperationType,
  ProviderId,
  SignInMethod,
  TotpMultiFactorGenerator,
  TotpSecret,
  getAuth,
  indexedDBLocalPersistence
} from '../../index.web-extension';

describe('auth web-extension entry point', () => {
  it('exports the runtime enum maps', () => {
    expect(FactorId.TOTP).toBe('totp');
    expect(ProviderId.GOOGLE).toBe('google.com');
    expect(OperationType.SIGN_IN).toBe('signIn');
    expect(SignInMethod.EMAIL_PASSWORD).toBe('password');
    expect(ActionCodeOperation.PASSWORD_RESET).toBe('PASSWORD_RESET');
  });

  it('exports web-extension platform pieces', () => {
    expect(getAuth).toBeDefined();
    expect(indexedDBLocalPersistence).toBeDefined();
    expect(TotpMultiFactorGenerator).toBeDefined();
    expect(TotpSecret).toBeDefined();
  });
});
