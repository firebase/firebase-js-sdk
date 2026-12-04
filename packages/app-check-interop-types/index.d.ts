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

/**
 * The App Check surface other Firebase products use to attach tokens to their
 * requests.
 *
 * How to use it:
 * - `getToken()` never rejects. When the result has `error` set, `token` is a
 *   placeholder, not a credential. Send it in the App Check header or omit the
 *   header, whichever the backend expects (Functions and Crashlytics omit it).
 *   Either way an App Check-enforced backend rejects the request.
 * - Listeners added with `addTokenListener()` are only called with new valid
 *   tokens, never with placeholders or errors.
 */
export interface FirebaseAppCheckInternal {
  /**
   * Gets the current App Check token, or a new one if it is missing or expired
   * (or `forceRefresh` is set). Joins an exchange already in flight. Never
   * rejects: on failure the result has `error` set and `token` is a
   * placeholder.
   */
  getToken(forceRefresh?: boolean): Promise<AppCheckTokenResult>;

  /**
   * Always returns a fresh limited-use token suitable for Replay Protection.
   * The returned token must be used and consumed as soon as possible.
   */
  getLimitedUseToken(): Promise<AppCheckTokenResult>;

  /**
   * Registers a listener that is called with each new valid token. Listeners
   * added here are never called with a placeholder or an error.
   */
  addTokenListener(listener: AppCheckTokenListener): void;

  /** Unregisters a listener added with `addTokenListener()`. */
  removeTokenListener(listener: AppCheckTokenListener): void;
}

type AppCheckTokenListener = (token: AppCheckTokenResult) => void;

/**
 * If `error` is set, `token` is a placeholder, not a credential.
 */
interface AppCheckTokenResult {
  readonly token: string;
  readonly error?: Error;
}

export type AppCheckInternalComponentName = 'app-check-internal';

declare module '@firebase/component' {
  interface NameServiceMapping {
    'app-check-internal': FirebaseAppCheckInternal;
  }
}
