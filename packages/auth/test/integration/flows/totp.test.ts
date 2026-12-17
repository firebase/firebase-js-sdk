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

// eslint-disable-next-line import/no-extraneous-dependencies
import {
  Auth,
  createUserWithEmailAndPassword,
  FactorId,
  getMultiFactorResolver,
  multiFactor,
  MultiFactorError,
  signInWithEmailAndPassword,
  TotpMultiFactorGenerator,
  TotpSecret
} from '@firebase/auth';
import { FirebaseError } from '@firebase/util';
import {
  cleanUpTestInstance,
  createVerifiedEmailPasswordUser,
  generateValidPassword,
  getTestInstance,
  getTotpCode,
  incorrectTotpCode,
  randomEmail
} from '../../helpers/integration/helpers';
import { getEmulatorUrl } from '../../helpers/integration/settings';

const TOTP_DISPLAY_NAME = 'totp-integration-test';

describe.runIf(!getEmulatorUrl())(
  'Integration tests: Mfa enrollment using totp',
  () => {
    let auth: Auth;

    beforeEach(() => {
      auth = getTestInstance();
    });

    afterEach(async () => {
      await cleanUpTestInstance(auth);
    });

    it('should not enroll if email is not verified', async () => {
      const email = randomEmail();
      const password = await generateValidPassword(auth);
      const { user } = await createUserWithEmailAndPassword(
        auth,
        email,
        password
      );
      const mfaUser = multiFactor(user);
      const session = await mfaUser.getSession();

      await expect(
        TotpMultiFactorGenerator.generateSecret(session)
      ).rejects.toThrow('auth/unverified-email');
    });

    it('should not enroll if incorrect totp supplied', async () => {
      const { user } = await createVerifiedEmailPasswordUser(auth);
      const mfaUser = multiFactor(user);
      const session = await mfaUser.getSession();
      const totpSecret = await TotpMultiFactorGenerator.generateSecret(session);

      const multiFactorAssertion =
        TotpMultiFactorGenerator.assertionForEnrollment(
          totpSecret,
          incorrectTotpCode
        );

      await expect(
        mfaUser.enroll(multiFactorAssertion, TOTP_DISPLAY_NAME)
      ).rejects.toThrow('auth/invalid-verification-code');
    });

    it('should enroll using correct otp', async () => {
      const { user } = await createVerifiedEmailPasswordUser(auth);
      const mfaUser = multiFactor(user);
      const session = await mfaUser.getSession();
      const totpSecret = await TotpMultiFactorGenerator.generateSecret(session);
      const totpVerificationCode = getTotpCode(
        totpSecret.secretKey,
        totpSecret.codeIntervalSeconds,
        totpSecret.codeLength,
        new Date()
      );

      const multiFactorAssertion =
        TotpMultiFactorGenerator.assertionForEnrollment(
          totpSecret,
          totpVerificationCode
        );

      await expect(
        mfaUser.enroll(multiFactorAssertion, TOTP_DISPLAY_NAME)
      ).resolves.toBeUndefined();
      expect(mfaUser.enrolledFactors).toHaveLength(1);
      expect(mfaUser.enrolledFactors[0].factorId).toBe(FactorId.TOTP);
      expect(mfaUser.enrolledFactors[0].displayName).toBe(TOTP_DISPLAY_NAME);
    });
  }
);

describe.runIf(!getEmulatorUrl())(
  'Integration tests: sign-in for mfa-enrolled users',
  () => {
    let auth: Auth;
    let email: string;
    let password: string;
    let enrolledUserUid: string;
    let totpSecret: TotpSecret;
    let totpTimestamp: Date;

    beforeEach(async () => {
      auth = getTestInstance();
      const created = await createVerifiedEmailPasswordUser(auth);
      email = created.email;
      password = created.password;
      enrolledUserUid = created.user.uid;

      const mfaUser = multiFactor(created.user);
      const session = await mfaUser.getSession();
      totpSecret = await TotpMultiFactorGenerator.generateSecret(session);
      totpTimestamp = new Date();
      const totpVerificationCode = getTotpCode(
        totpSecret.secretKey,
        totpSecret.codeIntervalSeconds,
        totpSecret.codeLength,
        totpTimestamp
      );

      const multiFactorAssertion =
        TotpMultiFactorGenerator.assertionForEnrollment(
          totpSecret,
          totpVerificationCode
        );

      await mfaUser.enroll(multiFactorAssertion, TOTP_DISPLAY_NAME);
      await auth.signOut();
    });

    afterEach(async () => {
      await cleanUpTestInstance(auth);
    });

    it('should not allow sign-in with incorrect totp', async () => {
      let mfaError: unknown;
      try {
        await signInWithEmailAndPassword(auth, email, password);
      } catch (error) {
        mfaError = error;
      }

      expect(mfaError).toBeInstanceOf(FirebaseError);
      expect((mfaError as FirebaseError).code).toEqual(
        'auth/multi-factor-auth-required'
      );

      const resolver = getMultiFactorResolver(
        auth,
        mfaError as MultiFactorError
      );
      expect(resolver.hints).toHaveLength(1);
      expect(resolver.hints[0].factorId).toBe(FactorId.TOTP);

      const assertion = TotpMultiFactorGenerator.assertionForSignIn(
        resolver.hints[0].uid,
        incorrectTotpCode
      );

      await expect(resolver.resolveSignIn(assertion)).rejects.toThrow(
        'auth/invalid-verification-code'
      );
    });

    it('should allow sign-in with correct totp and unenroll successfully', async () => {
      let mfaError: unknown;
      try {
        await signInWithEmailAndPassword(auth, email, password);
      } catch (error) {
        mfaError = error;
      }

      expect(mfaError).toBeInstanceOf(FirebaseError);
      expect((mfaError as FirebaseError).code).toEqual(
        'auth/multi-factor-auth-required'
      );

      const resolver = getMultiFactorResolver(
        auth,
        mfaError as MultiFactorError
      );
      expect(resolver.hints).toHaveLength(1);
      expect(resolver.hints[0].factorId).toBe(FactorId.TOTP);

      // Advance by one TOTP interval so the sign-in OTP differs from the
      // enrollment OTP (avoiding replay rejection) while staying within
      // server clock-skew tolerance.
      const signInTimestamp = new Date(
        totpTimestamp.getTime() + totpSecret.codeIntervalSeconds * 1000
      );
      const totpVerificationCode = getTotpCode(
        totpSecret.secretKey,
        totpSecret.codeIntervalSeconds,
        totpSecret.codeLength,
        signInTimestamp
      );

      const assertion = TotpMultiFactorGenerator.assertionForSignIn(
        resolver.hints[0].uid,
        totpVerificationCode
      );
      const userCredential = await resolver.resolveSignIn(assertion);
      expect(userCredential.user.uid).toBe(enrolledUserUid);

      const mfaUser = multiFactor(userCredential.user);
      await expect(
        mfaUser.unenroll(resolver.hints[0].uid)
      ).resolves.toBeUndefined();
      expect(mfaUser.enrolledFactors).toHaveLength(0);

      await auth.signOut();
      const postUnenrollCredential = await signInWithEmailAndPassword(
        auth,
        email,
        password
      );
      expect(postUnenrollCredential.user.uid).toBe(enrolledUserUid);
    });
  }
);
