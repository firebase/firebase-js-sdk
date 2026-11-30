/**
 * @license
 * Copyright 2024 Google LLC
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

import { FirebaseApp, _FirebaseService } from '@firebase/app';
import {
  AI,
  AIOptions,
  ChromeAdapter,
  InferenceMode,
  OnDeviceParams
} from './public-types';
import {
  AppCheckInternalComponentName,
  FirebaseAppCheckInternal
} from '@firebase/app-check-interop-types';
import { Provider } from '@firebase/component';
import {
  FirebaseAuthInternal,
  FirebaseAuthInternalName
} from '@firebase/auth-interop-types';
import { Backend } from './backend';

export class AIService implements AI, _FirebaseService {
  private _auth: FirebaseAuthInternal | null = null;
  private _appCheck: FirebaseAppCheckInternal | null = null;
  _options?: Omit<AIOptions, 'backend'>;

  constructor(
    public app: FirebaseApp,
    public backend: Backend,
    private _authProvider?: Provider<FirebaseAuthInternalName>,
    private _appCheckProvider?: Provider<AppCheckInternalComponentName>,
    public chromeAdapterFactory?: (
      mode: InferenceMode,
      window?: Window,
      params?: OnDeviceParams
    ) => ChromeAdapter | undefined
  ) {
    this._auth = this._authProvider?.getImmediate({ optional: true }) || null;
    this._appCheck =
      this._appCheckProvider?.getImmediate({ optional: true }) || null;
  }

  get auth(): FirebaseAuthInternal | null {
    if (!this._auth && this._authProvider) {
      this._auth = this._authProvider.getImmediate({ optional: true });
    }
    return this._auth;
  }

  get appCheck(): FirebaseAppCheckInternal | null {
    if (!this._appCheck && this._appCheckProvider) {
      this._appCheck = this._appCheckProvider.getImmediate({ optional: true });
    }
    return this._appCheck;
  }

  _delete(): Promise<void> {
    return Promise.resolve();
  }

  set options(optionsToSet: AIOptions) {
    this._options = optionsToSet;
  }

  get options(): AIOptions | undefined {
    return this._options;
  }
}
