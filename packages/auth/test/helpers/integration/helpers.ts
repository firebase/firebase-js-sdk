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

import { FirebaseServerApp, deleteApp, initializeApp } from '@firebase/app';
// eslint-disable-next-line import/no-extraneous-dependencies
import { Auth, User } from '@firebase/auth';

import {
  getAuth,
  connectAuthEmulator,
  createUserWithEmailAndPassword
} from '../../../'; // Use browser OR node dist entrypoint depending on test env.
import { _generateEventId } from '../../../src/core/util/event_id';
import { getAppConfig, getEmulatorUrl, PROJECT_ID } from './settings';
import { resetEmulator } from './emulator_rest_helpers';
// @ts-ignore - ignore types since this is only used in tests.
import totp from 'totp-generator';
import { _castAuth } from '../../../internal';
import { MockInstance } from 'vitest';

interface IntegrationTestAuth extends Auth {
  cleanUp(): Promise<void>;
}

export function randomEmail(): string {
  return `${_generateEventId('test.email.')}@test.com`;
}

export function randomPassword(): string {
  return _generateEventId('aA0!');
}

export function getTestInstance(requireEmulator = false): Auth {
  const app = initializeApp(getAppConfig());

  const createdUsers: User[] = [];
  const auth = getAuth(app) as IntegrationTestAuth;
  auth.settings.appVerificationDisabledForTesting = true;
  const emulatorUrl = getEmulatorUrl();

  if (emulatorUrl) {
    const stub = stubConsoleToSilenceEmulatorWarnings();
    connectAuthEmulator(auth, emulatorUrl, { disableWarnings: true });
    stub.mockRestore();
  } else if (requireEmulator) {
    /* Emulator wasn't configured but test must use emulator */
    throw new Error('Test may only be run using the Auth Emulator!');
  }

  auth.onAuthStateChanged(user => {
    if (user) {
      createdUsers.push(user);
    }
  });

  auth.cleanUp = async () => {
    try {
      // If we're in an emulated environment, the emulator will clean up for us
      if (emulatorUrl) {
        try {
          await resetEmulator();
        } catch (e) {
          console.error('resetEmulator failed', e);
        }
      } else {
        // Clear out any new users that were created in the course of the test
        for (const user of createdUsers) {
          try {
            await user.delete();
          } catch {
            // Best effort. Maybe the test already deleted the user ¯\_(ツ)_/¯
          }
        }
      }
    } finally {
      try {
        await deleteApp(app);
      } catch (e) {
        console.error('deleteApp failed', e);
      }
    }
  };

  return auth;
}

export function getTestInstanceForServerApp(
  serverApp: FirebaseServerApp
): Auth {
  const auth = getAuth(serverApp) as IntegrationTestAuth;
  auth.settings.appVerificationDisabledForTesting = true;
  const emulatorUrl = getEmulatorUrl();

  if (emulatorUrl) {
    connectAuthEmulator(auth, emulatorUrl, { disableWarnings: true });
  }

  // Don't track created users on the created Auth instance like we do for  Auth objects created in
  // getTestInstance(...) above. FirebaseServerApp testing re-uses users created by the Auth
  // instances returned by getTestInstance, so those Auth cleanup routines will suffice.
  auth.cleanUp = async () => {
    // If we're in an emulated environment, the emulator will clean up for us.
    //if (emulatorUrl) {
    //  await resetEmulator();
    //}
  };
  return auth;
}

export async function cleanUpTestInstance(auth: Auth): Promise<void> {
  await auth.signOut();
  await (auth as IntegrationTestAuth).cleanUp();
}

function stubConsoleToSilenceEmulatorWarnings(): MockInstance {
  const originalConsoleInfo = console.info.bind(console);
  return vi.spyOn(console, 'info').mockImplementation((...args: unknown[]) => {
    if (
      !JSON.stringify(args[0]).includes(
        'WARNING: You are using the Auth Emulator'
      )
    ) {
      originalConsoleInfo(...args);
    }
  });
}

export function getTotpCode(
  sharedSecretKey: string,
  periodSec: number,
  verificationCodeLength: number,
  timestamp: Date
): string {
  const token = totp(sharedSecretKey, {
    period: periodSec,
    digits: verificationCodeLength,
    algorithm: 'SHA-1',
    timestamp
  });

  return token;
}
// 1000000 is always incorrect since it has 7 digits and we expect 6.
export const incorrectTotpCode = '1000000';

/**
 * Marks an ephemeral `test.email.*@test.com` user's email as verified via the
 * project's `verifyTestUserEmail` Cloud Function.
 */
export async function verifyUserEmail(user: User): Promise<void> {
  if (getEmulatorUrl()) {
    throw new Error(
      'verifyUserEmail is only supported against the production backend.'
    );
  }

  const idToken = await user.getIdToken();
  const response = await fetch(
    `https://us-central1-${PROJECT_ID}.cloudfunctions.net/verifyTestUserEmail`,
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${idToken}`
      }
    }
  );
  if (!response.ok) {
    const body = await response.text().catch(() => '');
    throw new Error(
      `verifyTestUserEmail failed with status ${response.status}: ${body}`
    );
  }

  await user.getIdToken(true);
  await user.reload();
}

/**
 * Creates an ephemeral email/password user on the production backend and marks
 * its email address as verified.
 */
export async function createVerifiedEmailPasswordUser(
  auth: Auth,
  userPassword = randomPassword()
): Promise<{ user: User; email: string; password: string }> {
  const userEmail = randomEmail();
  const { user } = await createUserWithEmailAndPassword(
    auth,
    userEmail,
    userPassword
  );
  await verifyUserEmail(user);
  return { user, email: userEmail, password: userPassword };
}

/**
 * Generates a valid password for the project or tenant password policy in the Auth instance.
 * @param auth The {@link Auth} instance.
 * @returns A valid password according to the password policy.
 */
export async function generateValidPassword(auth: Auth): Promise<string> {
  if (getEmulatorUrl()) {
    return 'password';
  }

  // Fetch the policy using the Auth instance if one is not cached.
  const authInternal = _castAuth(auth);
  if (!authInternal._getPasswordPolicyInternal()) {
    await authInternal._updatePasswordPolicy();
  }

  const passwordPolicy = authInternal._getPasswordPolicyInternal()!;
  const options = passwordPolicy.customStrengthOptions;

  // Create a string that satisfies all possible options (uppercase, lowercase, numeric, and special characters).
  const nonAlphaNumericCharacter =
    passwordPolicy.allowedNonAlphanumericCharacters.charAt(0);
  const stringWithAllOptions = 'aA0' + nonAlphaNumericCharacter;

  // Repeat the string enough times to fill up the minimum password length.
  const minPasswordLength = options.minPasswordLength ?? 6;
  const password = stringWithAllOptions.repeat(
    Math.round(minPasswordLength / stringWithAllOptions.length)
  );

  // Return a string that is only as long as the minimum length required by the policy.
  return password.substring(0, minPasswordLength);
}
