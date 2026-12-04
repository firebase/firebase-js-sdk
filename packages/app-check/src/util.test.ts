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
  isOffline,
  isPausedEnvironment,
  isTabHidden,
  subscribeVisibilityAndNetworkChanges,
  VisibilityNetworkEnv
} from './util';

describe('environment visibility and network guards', () => {
  it('treats missing document and undefined navigator.onLine as visible and online (Node / React Native)', () => {
    const nodeEnv: VisibilityNetworkEnv = { navigator: {} };
    expect(isTabHidden(nodeEnv)).toBe(false);
    expect(isOffline(nodeEnv)).toBe(false);
    expect(isPausedEnvironment(nodeEnv)).toBe(false);
    expect(() =>
      subscribeVisibilityAndNetworkChanges(() => {}, nodeEnv)()
    ).not.toThrow();

    const rnEnv: VisibilityNetworkEnv = {
      navigator: {},
      window: {} as unknown as EventTarget
    };
    expect(isPausedEnvironment(rnEnv)).toBe(false);
    expect(() =>
      subscribeVisibilityAndNetworkChanges(() => {}, rnEnv)()
    ).not.toThrow();
  });

  it('supports worker environments with self but no document or window', () => {
    const workerListeners: Record<string, Set<EventListener>> = {};
    const fakeSelf = {
      addEventListener: vi.fn((type: string, fn: EventListener) => {
        (workerListeners[type] ??= new Set()).add(fn);
      }),
      removeEventListener: vi.fn((type: string, fn: EventListener) => {
        workerListeners[type]?.delete(fn);
      })
    };
    const workerEnv: VisibilityNetworkEnv = {
      self: fakeSelf,
      navigator: { onLine: false },
      location: { protocol: 'https:' }
    };

    expect(isTabHidden(workerEnv)).toBe(false);
    expect(isOffline(workerEnv)).toBe(true);
    expect(isPausedEnvironment(workerEnv)).toBe(true);

    const onChange = vi.fn();
    const unsubscribe = subscribeVisibilityAndNetworkChanges(
      onChange,
      workerEnv
    );
    expect(fakeSelf.addEventListener).toHaveBeenCalledWith(
      'online',
      expect.any(Function)
    );
    expect(fakeSelf.addEventListener).toHaveBeenCalledWith(
      'offline',
      expect.any(Function)
    );

    workerListeners['online']?.forEach(fn => fn(new Event('online')));
    expect(onChange).toHaveBeenCalledTimes(1);

    unsubscribe();
    expect(fakeSelf.removeEventListener).toHaveBeenCalledWith(
      'online',
      expect.any(Function)
    );
    expect(fakeSelf.removeEventListener).toHaveBeenCalledWith(
      'offline',
      expect.any(Function)
    );
  });

  it('only trusts navigator.onLine where Auth does (http(s), extensions, or navigator.connection)', () => {
    const offline = { onLine: false };
    expect(
      isOffline({ navigator: offline, location: { protocol: 'https:' } })
    ).toBe(true);
    expect(
      isOffline({ navigator: offline, location: { protocol: 'http:' } })
    ).toBe(true);
    expect(
      isOffline({
        navigator: offline,
        location: { protocol: 'chrome-extension:' },
        isBrowserExtension: true
      })
    ).toBe(true);
    // Cordova/Capacitor-style schemes: `online` may never fire, so ignore it.
    expect(
      isOffline({ navigator: offline, location: { protocol: 'capacitor:' } })
    ).toBe(false);
    expect(
      isOffline({ navigator: offline, location: { protocol: 'file:' } })
    ).toBe(false);
    // ...unless cordova-plugin-network-information provides navigator.connection.
    expect(
      isOffline({
        navigator: { onLine: false, connection: {} } as Partial<
          Pick<Navigator, 'onLine'>
        >,
        location: { protocol: 'file:' }
      })
    ).toBe(true);
  });
});
