/**
 * @license
 * Copyright 2025 Google LLC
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

import { LoggerProvider, ReadWriteLogRecord } from '@opentelemetry/sdk-logs';
import { Logger, LogRecord, trace, TracerProvider } from '@opentelemetry/api';
import { isNode } from '@firebase/util';
import {
  registerListeners,
  startNewSession,
  logVisibilityEvent,
  generateUuid,
  getClientConfigUrl,
  getOtlpExportEndpointUrl,
  isClientConfigUrl,
  isOtlpExportUrl,
  sanitizeUrlsInJson,
  stripUrlQueryAndFragment,
  templateUrlPathname
} from './helpers';
import { AUTO_CONSTANTS } from './auto-constants';
import { CrashlyticsService } from './service';
import { CrashlyticsInternal } from './types';
import {
  AttributesStore,
  LOG_ATTR_KEY,
  SESSION_STORAGE_SESSION_ID_KEY
} from './attributes-store';
import { TelemetryStore } from './telemetry-store';
import { FirebaseAttributesLogProcessor } from './logging/attributes-log-processor';
import { breadcrumbs, lifecycleEvents } from './breadcrumbs';
import type { MockInstance } from 'vitest';

describe('helpers', () => {
  let originalSessionStorage: Storage | undefined;
  let originalCrypto: Crypto | undefined;
  let storage: Record<string, string> = {};
  let emittedLogs: LogRecord[] = [];
  let flushed = false;

  const fakeLoggerProvider = {
    getLogger: (): Logger => {
      return {
        emit: (logRecord: LogRecord) => {
          const processor = new FirebaseAttributesLogProcessor(
            fakeAttributesStore,
            'my-project'
          );
          processor.onEmit(logRecord as unknown as ReadWriteLogRecord);
          emittedLogs.push(logRecord);
        },
        enabled: () => true
      };
    },
    forceFlush: () => {
      flushed = true;
      return Promise.resolve();
    },
    shutdown: () => Promise.resolve()
  } as unknown as LoggerProvider;

  const fakeTracingProvider = {
    getTracer: () => ({}),
    register: () => {},
    shutdown: () => Promise.resolve()
  } as unknown as TracerProvider;
  let fakeAttributesStore: AttributesStore;
  let fakeTelemetryStore: TelemetryStore;
  let fakeCrashlytics: CrashlyticsInternal;
  let getActiveSpanStub: MockInstance;

  beforeEach(() => {
    emittedLogs = [];
    flushed = false;
    storage = {};
    // @ts-ignore
    originalSessionStorage = globalThis.sessionStorage;
    // @ts-ignore
    originalCrypto = globalThis.crypto;

    const sessionStorageMock: Partial<Storage> = {
      getItem: (key: string) => storage[key] || null,
      setItem: (key: string, value: string) => {
        storage[key] = value;
      }
    };
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: sessionStorageMock,
      writable: true
    });

    fakeAttributesStore = new AttributesStore({ projectId: 'my-project' });
    fakeTelemetryStore = new TelemetryStore();
    fakeCrashlytics = {
      app: {
        name: 'DEFAULT',
        automaticDataCollectionEnabled: true,
        options: {
          projectId: 'my-project',
          appId: 'my-appid'
        }
      },
      loggerProvider: fakeLoggerProvider,
      tracingProvider: fakeTracingProvider,
      attributesStore: fakeAttributesStore,
      telemetryStore: fakeTelemetryStore
    };
    getActiveSpanStub = vi
      .spyOn(trace, 'getActiveSpan')
      .mockReturnValue(undefined);
  });

  afterEach(() => {
    Object.defineProperty(globalThis, 'sessionStorage', {
      value: originalSessionStorage,
      writable: true
    });
    if (!isNode()) {
      Object.defineProperty(document, 'visibilityState', {
        value: 'visible',
        writable: true
      });
    }
    delete AUTO_CONSTANTS.appVersion;
    getActiveSpanStub.mockRestore();
  });

  describe('startNewSession', () => {
    const MOCK_SESSION_ID = '00000000-0000-0000-0000-000000000000';

    beforeEach(() => {
      const cryptoMock: Partial<Crypto> = {
        randomUUID: () => MOCK_SESSION_ID
      };
      Object.defineProperty(globalThis, 'crypto', {
        value: cryptoMock,
        writable: true
      });
    });

    afterEach(() => {
      Object.defineProperty(globalThis, 'crypto', {
        value: originalCrypto,
        writable: true
      });
    });

    it('should create a new session and log it with app version (unset)', () => {
      startNewSession(fakeCrashlytics);

      expect(storage[SESSION_STORAGE_SESSION_ID_KEY]).toBe(MOCK_SESSION_ID);
      expect(emittedLogs.length).toBe(1);
      expect(emittedLogs[0].attributes).toEqual({
        [LOG_ATTR_KEY.SESSION_ID]: MOCK_SESSION_ID,
        [LOG_ATTR_KEY.APP_VERSION]: 'unset'
      });
    });

    it('should log app version from AUTO_CONSTANTS', () => {
      AUTO_CONSTANTS.appVersion = '1.2.3';
      fakeAttributesStore = new AttributesStore({ projectId: 'my-project' });
      fakeCrashlytics.attributesStore = fakeAttributesStore;
      startNewSession(fakeCrashlytics);

      expect(emittedLogs[0].attributes).toEqual({
        [LOG_ATTR_KEY.SESSION_ID]: MOCK_SESSION_ID,
        [LOG_ATTR_KEY.APP_VERSION]: '1.2.3'
      });
    });

    it('should log app version from telemetry options', () => {
      const telemetryWithVersion = new CrashlyticsService(
        fakeCrashlytics.app,
        fakeLoggerProvider,
        fakeTracingProvider,
        fakeAttributesStore,
        fakeTelemetryStore
      );
      telemetryWithVersion.options = { appVersion: '9.9.9' };

      startNewSession(telemetryWithVersion);

      expect(emittedLogs[0].attributes).toEqual({
        [LOG_ATTR_KEY.SESSION_ID]: MOCK_SESSION_ID,
        [LOG_ATTR_KEY.APP_VERSION]: '9.9.9'
      });
    });

    it('should log trace and span id from context', () => {
      const mockRootSpan = {
        spanContext: () => ({ traceId: 'traceId2', spanId: 'spanId2' })
      };
      getActiveSpanStub.mockReturnValue(mockRootSpan);
      startNewSession(fakeCrashlytics);

      expect(emittedLogs[0].attributes).toEqual({
        [LOG_ATTR_KEY.SESSION_ID]: MOCK_SESSION_ID,
        [LOG_ATTR_KEY.APP_VERSION]: 'unset',
        [LOG_ATTR_KEY.TRACE]: 'projects/my-project/traces/traceId2',
        [LOG_ATTR_KEY.SPAN_ID]: 'spanId2'
      });
    });
  });

  describe('generateUuid', () => {
    const MOCK_UUID = '11111111-2222-3333-4444-555555555555';
    const UUID_REGEX =
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

    afterEach(() => {
      Object.defineProperty(globalThis, 'crypto', {
        value: originalCrypto,
        writable: true
      });
    });

    it('should generate a valid v4 UUID using crypto.randomUUID when crypto is available', () => {
      const randomUUIDStub = vi.fn().mockReturnValue(MOCK_UUID);
      const cryptoMock: Partial<Crypto> = {
        randomUUID: randomUUIDStub
      };

      Object.defineProperty(globalThis, 'crypto', {
        value: cryptoMock,
        writable: true
      });

      const uuid = generateUuid();
      expect(uuid).toBe(MOCK_UUID);
      expect(randomUUIDStub).toHaveBeenCalled();
    });

    it('should fall back to crypto.getRandomValues when crypto.randomUUID is unavailable', () => {
      const getRandomValuesStub = vi
        .fn()
        .mockImplementation((arr: Uint8Array) => {
          for (let i = 0; i < arr.length; i++) {
            arr[i] = i;
          }
          return arr;
        });
      const cryptoMock: Partial<Crypto> = {
        randomUUID: undefined,
        getRandomValues: getRandomValuesStub
      };

      Object.defineProperty(globalThis, 'crypto', {
        value: cryptoMock,
        writable: true
      });

      const uuid = generateUuid();
      expect(uuid).toMatch(UUID_REGEX);
      expect(uuid).toBe('00010203-0405-4607-8809-0a0b0c0d0e0f');
      expect(getRandomValuesStub).toHaveBeenCalledOnce();
    });

    it('should throw when Web Crypto API is completely unavailable', () => {
      Object.defineProperty(globalThis, 'crypto', {
        value: undefined,
        writable: true
      });
      expect(() => generateUuid()).toThrow(
        'Web Crypto API is not available to generate a UUID.'
      );
      expect(() => startNewSession(fakeCrashlytics)).not.toThrow();
    });
  });

  describe('registerListeners', () => {
    let addEventListenerStub: MockInstance;
    let listeners: Record<string, (...args: any[]) => any>;

    beforeEach(() => {
      listeners = {};
      if (typeof window !== 'undefined') {
        addEventListenerStub = vi
          .spyOn(window, 'addEventListener')
          .mockImplementation((event, callback) => {
            listeners[event] = callback as (...args: any[]) => any;
          });
      }
    });

    afterEach(() => {
      if (typeof window !== 'undefined') {
        addEventListenerStub.mockRestore();
      }
    });

    if (isNode()) {
      it('should do nothing in node', () => {
        registerListeners(fakeCrashlytics);
      });
    } else {
      it('should emit a log and flush when the visibility changes to hidden and lifecycleEvents() is captured', async () => {
        fakeCrashlytics.options = {
          features: [breadcrumbs({ capture: [lifecycleEvents()] })]
        };
        registerListeners(fakeCrashlytics);

        expect(flushed).toBe(false);
        expect(emittedLogs).toHaveLength(0);
        expect(listeners['visibilitychange']).toBeTruthy();

        Object.defineProperty(document, 'visibilityState', {
          value: 'hidden',
          writable: true
        });
        await listeners['visibilitychange']();

        expect(flushed).toBe(true);
        expect(emittedLogs).toHaveLength(1);
      });

      it('should emit a log but not flush when the visibility changes to visible and lifecycleEvents() is captured', async () => {
        fakeCrashlytics.options = {
          features: [breadcrumbs({ capture: [lifecycleEvents()] })]
        };
        registerListeners(fakeCrashlytics);

        expect(flushed).toBe(false);
        expect(emittedLogs).toHaveLength(0);
        expect(listeners['visibilitychange']).toBeTruthy();

        Object.defineProperty(document, 'visibilityState', {
          value: 'visible',
          writable: true
        });
        await listeners['visibilitychange']();

        expect(flushed).toBe(false);
        expect(emittedLogs).toHaveLength(1);
      });

      it('should not emit a visibility log when breadcrumbs() is not enabled, but still flush on hidden', async () => {
        registerListeners(fakeCrashlytics);

        Object.defineProperty(document, 'visibilityState', {
          value: 'hidden',
          writable: true
        });
        await listeners['visibilitychange']();

        expect(flushed).toBe(true);
        expect(emittedLogs).toHaveLength(0);
      });

      it('should not emit a visibility log when breadcrumbs() does not capture lifecycleEvents(), but still flush on hidden', async () => {
        fakeCrashlytics.options = { features: [breadcrumbs({ capture: [] })] };
        registerListeners(fakeCrashlytics);

        Object.defineProperty(document, 'visibilityState', {
          value: 'hidden',
          writable: true
        });
        await listeners['visibilitychange']();

        expect(flushed).toBe(true);
        expect(emittedLogs).toHaveLength(0);
      });

      it('should flush logs when the pagehide event fires', async () => {
        startNewSession(fakeCrashlytics);
        registerListeners(fakeCrashlytics);

        expect(flushed).toBe(false);
        expect(listeners['pagehide']).toBeTruthy();

        await listeners['pagehide']();

        expect(flushed).toBe(true);
      });
    }
  });

  describe('logVisibilityEvent', () => {
    it("should emit a log record for a hidden visibility with body of 'Background lifecycle event'", () => {
      logVisibilityEvent(fakeCrashlytics, 'hidden');

      expect(emittedLogs).toHaveLength(1);
      const log = emittedLogs[0];
      expect(log.body).toBe('Background lifecycle event');
    });

    it("should emit a log record for a visible visibility with body of 'Foreground lifecycle event'", () => {
      logVisibilityEvent(fakeCrashlytics, 'visible');

      expect(emittedLogs).toHaveLength(1);
      const log = emittedLogs[0];
      expect(log.body).toBe('Foreground lifecycle event');
    });
  });

  describe('getOtlpExportEndpointUrl', () => {
    it('should return the default global clienttelemetry endpoint when no options are provided', () => {
      expect(getOtlpExportEndpointUrl()).toBe(
        'https://clienttelemetry.googleapis.com'
      );
      expect(getOtlpExportEndpointUrl({ region: 'global' })).toBe(
        'https://clienttelemetry.googleapis.com'
      );
    });

    it('should return a regional REP endpoint when a non-global region is provided', () => {
      expect(getOtlpExportEndpointUrl({ region: 'us-east5' })).toBe(
        'https://clienttelemetry.us-east5.rep.googleapis.com'
      );
      expect(getOtlpExportEndpointUrl({ region: 'europe-west1' })).toBe(
        'https://clienttelemetry.europe-west1.rep.googleapis.com'
      );
    });

    it('should use custom endpointUrl and strip trailing slashes', () => {
      expect(
        getOtlpExportEndpointUrl({
          endpointUrl: 'https://custom-proxy.internal.net/'
        })
      ).toBe('https://custom-proxy.internal.net');
      expect(
        getOtlpExportEndpointUrl({
          endpointUrl: 'https://custom-proxy.internal.net///'
        })
      ).toBe('https://custom-proxy.internal.net');
      const longSlashesPrefix = `https://custom-proxy.internal.net/${'/'.repeat(
        10000
      )}v1`;
      expect(
        getOtlpExportEndpointUrl({
          endpointUrl: `${longSlashesPrefix}///`
        })
      ).toBe(longSlashesPrefix);
      expect(
        getOtlpExportEndpointUrl({
          endpointUrl: 'https://custom-proxy.internal.net',
          region: 'us-east5'
        })
      ).toBe('https://custom-proxy.internal.net');
    });
  });

  describe('getClientConfigUrl', () => {
    it('should build the GetClientConfig URL from the project id, region and app id', () => {
      expect(
        getClientConfigUrl({
          projectId: 'my-project',
          appId: '1:123456789012:web:abcdef'
        })
      ).toBe(
        'https://firebasetelemetry.googleapis.com/v1alpha/projects/my-project/locations/global/apps/1:123456789012:web:abcdef/clientConfig'
      );
      expect(
        getClientConfigUrl(
          { projectId: 'my-project', appId: '1:1:web:a' },
          { region: 'us-east5' }
        )
      ).toBe(
        'https://firebasetelemetry.us-east5.rep.googleapis.com/v1alpha/projects/my-project/locations/us-east5/apps/1:1:web:a/clientConfig'
      );
    });

    it('should use the global endpoint for the global region', () => {
      expect(
        getClientConfigUrl(
          { projectId: 'my-project', appId: '1:1:web:a' },
          { region: 'global' }
        )
      ).toBe(
        'https://firebasetelemetry.googleapis.com/v1alpha/projects/my-project/locations/global/apps/1:1:web:a/clientConfig'
      );
    });

    it('should not be affected by a custom OTLP endpointUrl', () => {
      expect(
        getClientConfigUrl(
          { projectId: 'my-project', appId: '1:1:web:a' },
          { endpointUrl: 'https://custom-proxy.internal.net' }
        )
      ).toBe(
        'https://firebasetelemetry.googleapis.com/v1alpha/projects/my-project/locations/global/apps/1:1:web:a/clientConfig'
      );
    });

    it('should return undefined when the project id or app id is missing', () => {
      expect(getClientConfigUrl({ projectId: 'my-project' })).toBeUndefined();
      expect(
        getClientConfigUrl({ appId: '1:123456789012:web:abcdef' })
      ).toBeUndefined();
      expect(getClientConfigUrl({})).toBeUndefined();
    });
  });

  describe('isOtlpExportUrl', () => {
    it('should identify default global and regional clienttelemetry endpoint URLs', () => {
      expect(
        isOtlpExportUrl('https://clienttelemetry.googleapis.com/v1/logs')
      ).toBe(true);
      expect(
        isOtlpExportUrl(
          'https://clienttelemetry.us-east5.rep.googleapis.com/v1/logs'
        )
      ).toBe(true);
      expect(
        isOtlpExportUrl(
          'https://clienttelemetry.googleapis.com.attacker.com/v1/logs'
        )
      ).toBe(false);
      expect(
        isOtlpExportUrl(
          'https://clienttelemetry.us-east5.rep.googleapis.com.attacker.com/v1/logs'
        )
      ).toBe(false);
    });

    it('should not treat Firebase Telemetry API client config URLs as OTLP export URLs', () => {
      expect(
        isOtlpExportUrl(
          'https://firebasetelemetry.googleapis.com/v1alpha/projects/p/locations/global/apps/a/clientConfig'
        )
      ).toBe(false);
    });

    it('should identify custom endpoint URLs when provided', () => {
      expect(
        isOtlpExportUrl(
          'https://custom-proxy.internal.net/v1/logs',
          'https://custom-proxy.internal.net'
        )
      ).toBe(true);
    });

    it('should return false for unrelated URLs (e.g. Auth, Firestore, APIs)', () => {
      expect(
        isOtlpExportUrl('https://identitytoolkit.googleapis.com/v1/accounts')
      ).toBe(false);
      expect(
        isOtlpExportUrl(
          'https://firestore.googleapis.com/v1/projects/p/databases'
        )
      ).toBe(false);
      expect(isOtlpExportUrl('https://api.example.com/data')).toBe(false);
      expect(
        isOtlpExportUrl(
          'https://example.com/search?query=clienttelemetry.googleapis.com'
        )
      ).toBe(false);
    });

    it('should handle undefined or non-string inputs safely', () => {
      expect(isOtlpExportUrl(undefined)).toBe(false);
      expect(isOtlpExportUrl(null)).toBe(false);
      expect(isOtlpExportUrl(12345)).toBe(false);
      expect(isOtlpExportUrl('')).toBe(false);
    });
  });

  describe('isClientConfigUrl', () => {
    it('should identify the global and regional URLs built by getClientConfigUrl', () => {
      expect(
        isClientConfigUrl(
          getClientConfigUrl({ projectId: 'p', appId: '1:1:web:a' })
        )
      ).toBe(true);
      expect(
        isClientConfigUrl(
          getClientConfigUrl(
            { projectId: 'p', appId: '1:1:web:a' },
            { region: 'us-east5' }
          )
        )
      ).toBe(true);
    });

    it('should return false for telemetry export and unrelated URLs', () => {
      expect(
        isClientConfigUrl('https://clienttelemetry.googleapis.com/v1/logs')
      ).toBe(false);
      expect(
        isClientConfigUrl('https://firebasetelemetry.googleapis.com/v1/logs')
      ).toBe(false);
      expect(
        isClientConfigUrl(
          'https://firebasetelemetry.googleapis.com.attacker.com/v1alpha/projects/p/locations/global/apps/a/clientConfig'
        )
      ).toBe(false);
      expect(
        isClientConfigUrl(
          'https://example.com/?url=https://firebasetelemetry.googleapis.com/v1alpha/projects/p/locations/global/apps/a/clientConfig'
        )
      ).toBe(false);
    });

    it('should handle undefined or non-string inputs safely', () => {
      expect(isClientConfigUrl(undefined)).toBe(false);
      expect(isClientConfigUrl(null)).toBe(false);
      expect(isClientConfigUrl(12345)).toBe(false);
      expect(isClientConfigUrl('')).toBe(false);
    });
  });

  describe('templateUrlPathname', () => {
    it('should keep https origin and replace pathname while preserving query and fragment', () => {
      expect(
        templateUrlPathname(
          'https://app.example.com/users/12345/profile?page=2&token=abc#bio',
          '/users/:id/profile'
        )
      ).toBe('https://app.example.com/users/:id/profile?page=2&token=abc#bio');
    });

    it('should keep http origin and replace pathname', () => {
      expect(
        templateUrlPathname(
          'http://app.example.com/users/123?page=2#top',
          '/users/:id'
        )
      ).toBe('http://app.example.com/users/:id?page=2#top');
    });

    it('should preserve non-default port in origin', () => {
      expect(
        templateUrlPathname(
          'https://app.example.com:8443/users/123?page=2#top',
          '/users/:id'
        )
      ).toBe('https://app.example.com:8443/users/:id?page=2#top');
    });

    it('should handle root route pattern', () => {
      expect(
        templateUrlPathname('https://app.example.com/users/123?page=2', '/')
      ).toBe('https://app.example.com/?page=2');
    });

    it('should normalize route patterns without a leading slash', () => {
      expect(
        templateUrlPathname(
          'https://app.example.com/users/123?page=2',
          'users/:id'
        )
      ).toBe('https://app.example.com/users/:id?page=2');
    });

    it('should preserve dynamic bracket and wildcard syntax without percent-encoding', () => {
      expect(
        templateUrlPathname(
          'https://app.example.com/users/123/docs/a/b',
          '/users/[id]/docs/:parts*'
        )
      ).toBe('https://app.example.com/users/[id]/docs/:parts*');
    });

    it('should preserve fragment-before-query suffix', () => {
      expect(
        templateUrlPathname(
          'https://app.example.com/users/123#section?page=2',
          '/users/:id'
        )
      ).toBe('https://app.example.com/users/:id#section?page=2');
    });

    it('should return original URL unchanged when pathname is empty', () => {
      expect(
        templateUrlPathname('https://app.example.com/users/123?page=2', '')
      ).toBe('https://app.example.com/users/123?page=2');
    });

    it('should return original URL unchanged for unparseable, relative, or non-http(s) URLs', () => {
      expect(templateUrlPathname('not-a-url', '/users/:id')).toBe('not-a-url');
      expect(templateUrlPathname('/users/123?page=2', '/users/:id')).toBe(
        '/users/123?page=2'
      );
      expect(
        templateUrlPathname('file:///Users/alice/index.html', '/users/:id')
      ).toBe('file:///Users/alice/index.html');
      expect(templateUrlPathname('about:blank', '/users/:id')).toBe(
        'about:blank'
      );
      expect(
        templateUrlPathname(
          'blob:https://app.example.com/550e8400-e29b-41d4-a716-446655440000',
          '/users/:id'
        )
      ).toBe(
        'blob:https://app.example.com/550e8400-e29b-41d4-a716-446655440000'
      );
    });
  });

  describe('stripUrlQueryAndFragment', () => {
    it('should strip query strings and fragments', () => {
      expect(
        stripUrlQueryAndFragment(
          'https://app.example.com/verify?token=abc#step=2'
        )
      ).toBe('https://app.example.com/verify');
    });

    it('should strip from # when fragment precedes query string', () => {
      expect(
        stripUrlQueryAndFragment(
          'https://app.example.com/verify#step=2?token=abc'
        )
      ).toBe('https://app.example.com/verify');
    });

    it('should strip query-only suffix', () => {
      expect(
        stripUrlQueryAndFragment('https://app.example.com/verify?token=abc')
      ).toBe('https://app.example.com/verify');
    });

    it('should strip fragment-only suffix', () => {
      expect(
        stripUrlQueryAndFragment('https://app.example.com/verify#step=2')
      ).toBe('https://app.example.com/verify');
    });

    it('should strip trailing ? or # delimiter', () => {
      expect(stripUrlQueryAndFragment('https://app.example.com/verify?')).toBe(
        'https://app.example.com/verify'
      );
      expect(stripUrlQueryAndFragment('https://app.example.com/verify#')).toBe(
        'https://app.example.com/verify'
      );
    });

    it('should strip query and fragment from relative URLs', () => {
      expect(stripUrlQueryAndFragment('/verify?token=abc#step=2')).toBe(
        '/verify'
      );
    });

    it('should return clean URLs unchanged', () => {
      expect(stripUrlQueryAndFragment('https://app.example.com/verify')).toBe(
        'https://app.example.com/verify'
      );
    });

    it('should return empty string for empty or delimiter-only URLs', () => {
      expect(stripUrlQueryAndFragment('?token=abc')).toBe('');
      expect(stripUrlQueryAndFragment('#step=2')).toBe('');
      expect(stripUrlQueryAndFragment('')).toBe('');
    });
  });

  describe('sanitizeUrlsInJson', () => {
    it('should strip query and fragment from http(s) URL strings in nested objects and arrays', () => {
      const input = JSON.stringify({
        endpoint: 'https://app.example.com/verify?token=abc#step=2',
        nested: {
          items: ['http://cdn.example.com/a.js?v=1#top']
        }
      });

      expect(JSON.parse(sanitizeUrlsInJson(input))).toEqual({
        endpoint: 'https://app.example.com/verify',
        nested: {
          items: ['http://cdn.example.com/a.js']
        }
      });
    });

    it('should strip root-relative URLs starting with /', () => {
      const input = JSON.stringify({
        url: '/assets/hero.png?cache=bust#top',
        navigationEntry: {
          name: '/verify?code=123#step=2',
          entryType: 'navigation'
        },
        lcpResourceEntry: {
          name: '/img/logo.svg?sig=xyz'
        },
        scripts: [{ sourceURL: '/static/chunk.js?hash=abc#init' }]
      });

      expect(JSON.parse(sanitizeUrlsInJson(input))).toEqual({
        url: '/assets/hero.png',
        navigationEntry: {
          name: '/verify',
          entryType: 'navigation'
        },
        lcpResourceEntry: {
          name: '/img/logo.svg'
        },
        scripts: [{ sourceURL: '/static/chunk.js' }]
      });
    });

    it('should preserve non-URL strings containing # such as CSS selectors', () => {
      const input = JSON.stringify({
        largestShiftTarget: 'main#content > section#banner',
        otherEntry: { name: 'paint#first' }
      });

      expect(sanitizeUrlsInJson(input)).toBe(input);
    });

    it('should return invalid JSON or non-object payloads unchanged', () => {
      expect(sanitizeUrlsInJson('not-json?token=1#frag')).toBe(
        'not-json?token=1#frag'
      );
      expect(sanitizeUrlsInJson('"just a string?a=1"')).toBe(
        '"just a string?a=1"'
      );
    });
  });
});
