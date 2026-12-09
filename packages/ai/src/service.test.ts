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
import {
  Component,
  ComponentContainer,
  ComponentType,
  InstantiationMode
} from '@firebase/component';
import { FirebaseAppCheckInternal } from '@firebase/app-check-interop-types';
import { FirebaseAuthInternal } from '@firebase/auth-interop-types';
import { AgentPlatformBackend } from './backend';
import { DEFAULT_LOCATION } from './constants';
import { AIService } from './service';

const fakeApp = {
  name: 'DEFAULT',
  automaticDataCollectionEnabled: true,
  options: {
    apiKey: 'key',
    projectId: 'my-project'
  }
};

describe('AIService', () => {
  // TODO (dlarocque): move some of these tests to helpers.test.ts
  it('uses default location if not specified', () => {
    const ai = new AIService(fakeApp, new AgentPlatformBackend());
    expect((ai.backend as AgentPlatformBackend).location).to.equal(
      DEFAULT_LOCATION
    );
  });
  it('uses custom location if specified', () => {
    const ai = new AIService(
      fakeApp,
      new AgentPlatformBackend('somewhere'),
      /* authProvider */ undefined,
      /* appCheckProvider */ undefined
    );
    expect((ai.backend as AgentPlatformBackend).location).to.equal('somewhere');
  });

  it('returns null for auth and appCheck when providers are omitted', () => {
    const ai = new AIService(fakeApp, new AgentPlatformBackend());
    expect(ai.auth).toBeNull();
    expect(ai.appCheck).toBeNull();
  });

  it('lazily resolves appCheck after app-check-internal is added and initialized', () => {
    const container = new ComponentContainer('test');
    const appCheckProvider = container.getProvider('app-check-internal');
    const getImmediateSpy = vi.spyOn(appCheckProvider, 'getImmediate');
    const ai = new AIService(
      fakeApp,
      new AgentPlatformBackend(),
      undefined,
      appCheckProvider
    );

    expect(getImmediateSpy).not.toHaveBeenCalled();
    expect(ai.appCheck).toBeNull();
    expect(getImmediateSpy).toHaveBeenCalledTimes(1);

    const fakeAppCheck = {
      getToken: vi.fn()
    } as unknown as FirebaseAppCheckInternal;
    container.addComponent(
      new Component(
        'app-check-internal',
        () => fakeAppCheck,
        ComponentType.PUBLIC
      ).setInstantiationMode(InstantiationMode.EXPLICIT)
    );

    expect(ai.appCheck).toBeNull();
    expect(getImmediateSpy).toHaveBeenCalledTimes(2);

    appCheckProvider.initialize();
    expect(ai.appCheck).toBe(fakeAppCheck);
    expect(getImmediateSpy).toHaveBeenCalledTimes(3);
    // Subsequent reads use the cached instance without calling getImmediate again.
    expect(ai.appCheck).toBe(fakeAppCheck);
    expect(getImmediateSpy).toHaveBeenCalledTimes(3);
  });

  it('lazily resolves auth after auth-internal is added and initialized', () => {
    const container = new ComponentContainer('test');
    const authProvider = container.getProvider('auth-internal');
    const getImmediateSpy = vi.spyOn(authProvider, 'getImmediate');
    const ai = new AIService(
      fakeApp,
      new AgentPlatformBackend(),
      authProvider,
      undefined
    );

    expect(getImmediateSpy).not.toHaveBeenCalled();
    expect(ai.auth).toBeNull();
    expect(getImmediateSpy).toHaveBeenCalledTimes(1);

    const fakeAuth = {
      getToken: vi.fn()
    } as unknown as FirebaseAuthInternal;
    container.addComponent(
      new Component(
        'auth-internal',
        () => fakeAuth,
        ComponentType.PRIVATE
      ).setInstantiationMode(InstantiationMode.EXPLICIT)
    );

    expect(ai.auth).toBeNull();
    expect(getImmediateSpy).toHaveBeenCalledTimes(2);

    authProvider.initialize();
    expect(ai.auth).toBe(fakeAuth);
    expect(getImmediateSpy).toHaveBeenCalledTimes(3);
    // Subsequent reads use the cached instance without calling getImmediate again.
    expect(ai.auth).toBe(fakeAuth);
    expect(getImmediateSpy).toHaveBeenCalledTimes(3);
  });
});
