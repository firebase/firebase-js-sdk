/**
 * @license
 * Copyright 2020 Google LLC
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
export const BASE_ENDPOINT =
  'https://content-firebaseappcheck.googleapis.com/v1';

export const EXCHANGE_RECAPTCHA_TOKEN_METHOD = 'exchangeRecaptchaV3Token';
export const EXCHANGE_RECAPTCHA_ENTERPRISE_TOKEN_METHOD =
  'exchangeRecaptchaEnterpriseToken';
export const EXCHANGE_DEBUG_TOKEN_METHOD = 'exchangeDebugToken';

export const TOKEN_REFRESH_TIME = {
  /**
   * The offset time before token natural expiration to run the refresh.
   * This is currently 5 minutes.
   */
  OFFSET_DURATION: 5 * 60 * 1000,
  /**
   * This is the first retrial wait after an error. This is currently
   * 30 seconds.
   */
  RETRIAL_MIN_WAIT: 30 * 1000,
  /**
   * This is the maximum retrial wait, currently 16 minutes.
   */
  RETRIAL_MAX_WAIT: 16 * 60 * 1000
};

/**
 * How long one token exchange (attestation plus the call to the exchange
 * endpoint) may take before App Check gives up on it. This is currently
 * 60 seconds.
 */
export const EXCHANGE_TOKEN_TIMEOUT = 60 * 1000;

/**
 * How long reCAPTCHA script loading and client initialization may take before
 * failing and allowing a later retry. Kept at 45 seconds (just under the 60 s
 * EXCHANGE_TOKEN_TIMEOUT) so slow-but-healthy cold loads still succeed while
 * silently hung loads still mark init as failed before the exchange deadline.
 * Actual network/CSP/SRI failures on the second-stage script fail immediately
 * via its error event without waiting for this timeout.
 */
export const RECAPTCHA_INIT_TIMEOUT = 45 * 1000;

/**
 * One day in millis, for certain error code backoffs.
 */
export const ONE_DAY = 24 * 60 * 60 * 1000;
