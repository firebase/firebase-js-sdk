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
  _addComponent,
  _getProvider,
  deleteApp,
  getApps,
  initializeApp
} from '@firebase/app';
import { FirebaseAppCheckInternal } from '@firebase/app-check-interop-types';
import { FirebaseAuthInternal } from '@firebase/auth-interop-types';
import {
  Component,
  ComponentType,
  InstantiationMode,
  Name
} from '@firebase/component';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { FirebaseSqlContext } from '../core/context';
import {
  Code,
  FirebaseSqlError,
  FirebaseSqlErrorCategory
} from '../core/error';
import { ServiceConfig, validateServiceConfig } from '../core/serviceConfig';
import { SDK_VERSION, setSDKVersion } from '../core/version';
import { LOWERCASE_DISALLOWED_HEADER_KEYS } from '../network/headers';
import { registerSql } from '../register';

import * as FirebaseSql from './FirebaseSql';

registerSql();

const defaultServiceConfig: ServiceConfig = {
  serviceId: 'my-service',
  location: 'us-central1'
};

interface FirebaseSqlWithInternals {
  _state:
    | { name: 'active'; context: FirebaseSqlContext }
    | { name: 'terminated' };
}

describe('FirebaseSql', () => {
  afterEach(async () => {
    await Promise.all(getApps().map(app => deleteApp(app)));
  });

  describe('terminate()', () => {
    it('evicts the instance from the registry and is safe when called repeatedly', async () => {
      const app = initializeApp({ projectId: 'test-project' });
      const client1 = FirebaseSql.getSql(app, defaultServiceConfig);
      const client2 = FirebaseSql.getSql(app, defaultServiceConfig);
      expect(client1).toBe(client2);

      await FirebaseSql.terminate(client1);

      const client3 = FirebaseSql.getSql(app, defaultServiceConfig);
      expect(client3).not.toBe(client1);

      // Re-terminating an already-terminated instance must not evict the new live instance.
      await FirebaseSql.terminate(client1);
      expect(FirebaseSql.getSql(app, defaultServiceConfig)).toBe(client3);

      client3.from('users');
      await FirebaseSql.terminate(client3);

      const client4 = FirebaseSql.getSql(app, defaultServiceConfig);
      expect(client4).not.toBe(client3);

      await FirebaseSql.terminate(client3);
      expect(FirebaseSql.getSql(app, defaultServiceConfig)).toBe(client4);
    });

    it('terminates auth and App Check token providers once and is idempotent on repeated calls', async () => {
      const app = initializeApp({ projectId: 'test-project' });
      const client = FirebaseSql.getSql(app, defaultServiceConfig);
      const internals = client as unknown as FirebaseSqlWithInternals;

      expect(internals._state.name).toBe('active');
      if (internals._state.name !== 'active') {
        throw new Error('Expected active state');
      }
      const { context } = internals._state;

      const authTerminateSpy = vi.spyOn(
        context.resources!.authTokenProvider,
        'terminate'
      );
      const appCheckTerminateSpy = vi.spyOn(
        context.resources!.appCheckTokenProvider,
        'terminate'
      );

      await FirebaseSql.terminate(client);

      expect(internals._state.name).toBe('terminated');
      expect(context.resources).toBeNull();
      expect(authTerminateSpy).toHaveBeenCalledTimes(1);
      expect(appCheckTerminateSpy).toHaveBeenCalledTimes(1);

      await FirebaseSql.terminate(client);

      expect(internals._state.name).toBe('terminated');
      expect(context.resources).toBeNull();
      expect(authTerminateSpy).toHaveBeenCalledTimes(1);
      expect(appCheckTerminateSpy).toHaveBeenCalledTimes(1);
    });

    it('terminates auth and App Check token providers when deleteApp() is called', async () => {
      const app = initializeApp({ projectId: 'test-project' });
      const client = FirebaseSql.getSql(app, defaultServiceConfig);
      const internals = client as unknown as FirebaseSqlWithInternals;

      if (internals._state.name !== 'active') {
        throw new Error('Expected active state');
      }
      const { context } = internals._state;

      const authTerminateSpy = vi.spyOn(
        context.resources!.authTokenProvider,
        'terminate'
      );
      const appCheckTerminateSpy = vi.spyOn(
        context.resources!.appCheckTokenProvider,
        'terminate'
      );

      await deleteApp(app);

      expect(internals._state.name).toBe('terminated');
      expect(context.resources).toBeNull();
      expect(authTerminateSpy).toHaveBeenCalledTimes(1);
      expect(appCheckTerminateSpy).toHaveBeenCalledTimes(1);
      expect(() => client.from('users')).toThrow(
        expect.objectContaining({
          code: Code.NOT_INITIALIZED,
          category: FirebaseSqlErrorCategory.SQL_CLIENT
        })
      );
    });

    it('aborts abortSignal before terminating token providers and evicts the instance even if context.resources is already null', async () => {
      const app = initializeApp({ projectId: 'test-project' });
      const client = FirebaseSql.getSql(app, defaultServiceConfig);
      const internals = client as unknown as FirebaseSqlWithInternals;

      if (internals._state.name !== 'active') {
        throw new Error('Expected active state');
      }
      const { context } = internals._state;
      const events: string[] = [];

      context.abortSignal.addEventListener('abort', () => {
        events.push('abort');
      });

      vi.spyOn(
        context.resources!.appCheckTokenProvider,
        'terminate'
      ).mockImplementation(() => {
        expect(context.abortSignal.aborted).toBe(true);
        events.push('appCheckTerminate');
      });

      vi.spyOn(
        context.resources!.authTokenProvider,
        'terminate'
      ).mockImplementation(() => {
        expect(context.abortSignal.aborted).toBe(true);
        // Instance should still be registered while token providers are terminating.
        expect(FirebaseSql.getSql(app, defaultServiceConfig)).toBe(client);
        events.push('authTerminate');
      });

      await FirebaseSql.terminate(client);

      expect(events).toEqual(['abort', 'appCheckTerminate', 'authTerminate']);
      expect(context.abortSignal.aborted).toBe(true);
      expect(context.abortSignal.reason).toBeInstanceOf(FirebaseSqlError);
      expect(context.abortSignal.reason).toEqual(
        expect.objectContaining({
          code: Code.NOT_INITIALIZED,
          category: FirebaseSqlErrorCategory.SQL_CLIENT
        })
      );
      const replacementClient = FirebaseSql.getSql(app, defaultServiceConfig);
      expect(replacementClient).not.toBe(client);

      // Verify that even if context.resources is already null on an active instance,
      // abortSignal is still aborted and the cached instance is still evicted.
      const replacementInternals =
        replacementClient as unknown as FirebaseSqlWithInternals;
      if (replacementInternals._state.name !== 'active') {
        throw new Error('Expected active state');
      }
      const replacementContext = replacementInternals._state.context;
      replacementContext.resources!.appCheckTokenProvider.terminate();
      replacementContext.resources!.authTokenProvider.terminate();
      replacementContext.resources = null;

      await FirebaseSql.terminate(replacementClient);

      expect(replacementContext.abortSignal.aborted).toBe(true);
      expect(replacementContext.abortSignal.reason).toBeInstanceOf(
        FirebaseSqlError
      );
      expect(replacementContext.abortSignal.reason).toEqual(
        expect.objectContaining({
          code: Code.NOT_INITIALIZED,
          category: FirebaseSqlErrorCategory.SQL_CLIENT
        })
      );
      expect(FirebaseSql.getSql(app, defaultServiceConfig)).not.toBe(
        replacementClient
      );
    });

    it('does not register auth or App Check onInit listeners if PostgrestClient instantiation throws', () => {
      const app = initializeApp({ projectId: 'test-project' });

      const authOnInitSpy = vi.spyOn(
        _getProvider(app, 'auth-internal'),
        'onInit'
      );
      const appCheckOnInitSpy = vi.spyOn(
        _getProvider(app, 'app-check-internal'),
        'onInit'
      );

      const originalFetchDescriptor = Object.getOwnPropertyDescriptor(
        globalThis,
        'fetch'
      );
      Object.defineProperty(globalThis, 'fetch', {
        configurable: true,
        get() {
          throw new Error('Simulated fetch getter failure');
        }
      });

      try {
        expect(() => FirebaseSql.getSql(app, defaultServiceConfig)).toThrow(
          'Simulated fetch getter failure'
        );
      } finally {
        if (originalFetchDescriptor) {
          Object.defineProperty(globalThis, 'fetch', originalFetchDescriptor);
        }
      }

      expect(authOnInitSpy).not.toHaveBeenCalled();
      expect(appCheckOnInitSpy).not.toHaveBeenCalled();
    });
  });

  describe('sqlSettingsEqual()', () => {
    it('treats {} and { headers: undefined } as equal, but unequal to { headers: {} }', () => {
      expect(FirebaseSql.sqlSettingsEqual({}, {})).toBe(true);
      expect(
        FirebaseSql.sqlSettingsEqual({}, { headers: undefined })
      ).toBe(true);
      expect(
        FirebaseSql.sqlSettingsEqual({ headers: undefined }, {})
      ).toBe(true);
      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: undefined },
          { headers: undefined }
        )
      ).toBe(true);

      expect(FirebaseSql.sqlSettingsEqual({}, { headers: {} })).toBe(false);
      expect(FirebaseSql.sqlSettingsEqual({}, { headers: [] })).toBe(false);
      expect(
        FirebaseSql.sqlSettingsEqual({}, { headers: new Headers() })
      ).toBe(false);
    });

    it('requires matching headers representations regardless of contents', () => {
      const headersInstance = new Headers({ 'x-foo': 'bar' });
      const tupleArray: Array<[string, string]> = [['x-foo', 'bar']];
      const plainObject: Record<string, string> = { 'x-foo': 'bar' };

      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: headersInstance },
          { headers: tupleArray }
        )
      ).toBe(false);
      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: headersInstance },
          { headers: plainObject }
        )
      ).toBe(false);
      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: tupleArray },
          { headers: plainObject }
        )
      ).toBe(false);

      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: new Headers() },
          { headers: [] }
        )
      ).toBe(false);
      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: new Headers() },
          { headers: {} }
        )
      ).toBe(false);
      expect(
        FirebaseSql.sqlSettingsEqual({ headers: [] }, { headers: {} })
      ).toBe(false);
    });

    it('compares matching Headers, tuple array, and plain object representations accurately', () => {
      // Headers vs Headers
      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: new Headers({ 'X-One': '1', 'X-Two': '2' }) },
          { headers: new Headers({ 'x-two': '2', 'x-one': '1' }) }
        )
      ).toBe(true);
      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: new Headers({ 'x-one': '1' }) },
          { headers: new Headers({ 'x-one': '2' }) }
        )
      ).toBe(false);
      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: new Headers({ 'x-one': '1' }) },
          { headers: new Headers({ 'x-one': '1', 'x-two': '2' }) }
        )
      ).toBe(false);

      // Tuple array vs tuple array (ordered, case-sensitive)
      expect(
        FirebaseSql.sqlSettingsEqual(
          {
            headers: [
              ['X-One', '1'],
              ['X-Two', '2']
            ]
          },
          {
            headers: [
              ['X-One', '1'],
              ['X-Two', '2']
            ]
          }
        )
      ).toBe(true);
      expect(
        FirebaseSql.sqlSettingsEqual(
          {
            headers: [
              ['X-One', '1'],
              ['X-Two', '2']
            ]
          },
          {
            headers: [
              ['X-Two', '2'],
              ['X-One', '1']
            ]
          }
        )
      ).toBe(false);
      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: [['X-One', '1']] },
          { headers: [['x-one', '1']] }
        )
      ).toBe(false);

      // Plain object vs plain object (key-order independent, case-sensitive)
      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: { 'X-One': '1', 'X-Two': '2' } },
          { headers: { 'X-Two': '2', 'X-One': '1' } }
        )
      ).toBe(true);
      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: { 'X-One': '1' } },
          { headers: { 'x-one': '1' } }
        )
      ).toBe(false);
      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: { 'X-One': '1' } },
          { headers: { 'X-One': '2' } }
        )
      ).toBe(false);
      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: { a: undefined as unknown as string } },
          { headers: {} }
        )
      ).toBe(false);
      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: { a: undefined as unknown as string } },
          { headers: { b: undefined as unknown as string } }
        )
      ).toBe(false);
    });

    it('does not normalize headers, throw TypeError, or reject protected headers', () => {
      expect(() =>
        FirebaseSql.sqlSettingsEqual(
          { headers: { Authorization: 'Bearer tok' } },
          { headers: { Authorization: 'Bearer tok' } }
        )
      ).not.toThrow();
      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: { Authorization: 'Bearer tok' } },
          { headers: { Authorization: 'Bearer tok' } }
        )
      ).toBe(true);

      expect(
        FirebaseSql.sqlSettingsEqual(
          { headers: { 'Invalid Header': 'a\nb' } },
          { headers: { 'Invalid Header': 'a\nb' } }
        )
      ).toBe(true);

      expect(
        FirebaseSql.sqlSettingsEqual(
          null as unknown as FirebaseSql.FirebaseSqlSettings,
          {}
        )
      ).toBe(false);
      expect(
        FirebaseSql.sqlSettingsEqual(
          {},
          undefined as unknown as FirebaseSql.FirebaseSqlSettings
        )
      ).toBe(false);
    });
  });

  describe('initializeSql()', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('supports both overloads (default app and explicit app) and validates app/settings arguments', async () => {
      expect(() =>
        FirebaseSql.initializeSql(defaultServiceConfig, {})
      ).toThrow(/no-app/);

      const defaultApp = initializeApp({ projectId: 'proj-default' });
      const fromDefault = FirebaseSql.initializeSql(defaultServiceConfig, {
        headers: { 'X-App': 'default' }
      });
      expect(fromDefault.app).toBe(defaultApp);

      // Explicit undefined app falls back to default app
      const fromUndefinedApp = FirebaseSql.initializeSql(
        undefined as unknown as FirebaseApp,
        defaultServiceConfig,
        { headers: { 'X-App': 'default' } }
      );
      expect(fromUndefinedApp).toBe(fromDefault);

      // Invalid first argument throws INVALID_ARGUMENT
      for (const invalidApp of ['invalid', null]) {
        let caughtErr: unknown;
        try {
          FirebaseSql.initializeSql(
            invalidApp as unknown as FirebaseApp,
            defaultServiceConfig,
            {}
          );
        } catch (err) {
          caughtErr = err;
        }
        expect(caughtErr).toBeInstanceOf(FirebaseSqlError);
        expect((caughtErr as FirebaseSqlError).code).toBe(
          Code.INVALID_ARGUMENT
        );
        expect((caughtErr as FirebaseSqlError).category).toBe(
          FirebaseSqlErrorCategory.SQL_CLIENT
        );
      }

      // Non-object settings throw INVALID_ARGUMENT in both 2-arg and 3-arg forms
      for (const invalidSettings of [null, undefined, 'bad', 123, []]) {
        for (const call of [
          () =>
            FirebaseSql.initializeSql(
              defaultServiceConfig,
              invalidSettings as unknown as FirebaseSql.FirebaseSqlSettings
            ),
          () =>
            FirebaseSql.initializeSql(
              defaultApp,
              defaultServiceConfig,
              invalidSettings as unknown as FirebaseSql.FirebaseSqlSettings
            )
        ]) {
          let caughtErr: unknown;
          try {
            call();
          } catch (err) {
            caughtErr = err;
          }
          expect(caughtErr).toBeInstanceOf(FirebaseSqlError);
          expect((caughtErr as FirebaseSqlError).code).toBe(
            Code.INVALID_ARGUMENT
          );
          expect((caughtErr as FirebaseSqlError).category).toBe(
            FirebaseSqlErrorCategory.SQL_CLIENT
          );
        }
      }
    });

    it('sends configured headers for Record, Headers, and tuple array inputs, defensively copies them, and allows Builder.setHeader() override', async () => {
      const app = initializeApp({ projectId: 'proj-1' });

      // 1. Plain object input
      const mutableRecord: Record<string, string> = {
        'X-Second': 'two',
        'X-Shared': 'initial'
      };
      const sqlRecord = FirebaseSql.initializeSql(
        app,
        { serviceId: 'svc-record', location: 'us-central1' },
        { headers: mutableRecord }
      );
      mutableRecord['X-Second'] = 'mutated';
      mutableRecord['X-Injected'] = 'late';

      // Re-initializing with original values succeeds (proving snapshot was defensively copied)
      expect(
        FirebaseSql.initializeSql(
          app,
          { serviceId: 'svc-record', location: 'us-central1' },
          { headers: { 'X-Second': 'two', 'X-Shared': 'initial' } }
        )
      ).toBe(sqlRecord);

      // 2. Headers instance input
      const callerHeaders = new Headers({ 'X-From-Headers': 'h1' });
      const sqlHeaders = FirebaseSql.initializeSql(
        app,
        { serviceId: 'svc-headers', location: 'us-central1' },
        { headers: callerHeaders }
      );
      callerHeaders.set('X-From-Headers', 'mutated');
      callerHeaders.set('X-Late-Header', 'late');

      expect(
        FirebaseSql.initializeSql(
          app,
          { serviceId: 'svc-headers', location: 'us-central1' },
          { headers: new Headers({ 'x-from-headers': 'h1' }) }
        )
      ).toBe(sqlHeaders);

      // 3. Tuple array input
      const callerTupleFirst: [string, string] = ['X-From-Tuple', 't1'];
      const callerTuples: Array<[string, string]> = [
        callerTupleFirst,
        ['X-Second-Tuple', 't2']
      ];
      const sqlTuples = FirebaseSql.initializeSql(
        app,
        { serviceId: 'svc-tuples', location: 'us-central1' },
        { headers: callerTuples }
      );
      callerTupleFirst[1] = 'mutated';
      callerTuples.push(['X-Late-Tuple', 'late']);

      expect(
        FirebaseSql.initializeSql(
          app,
          { serviceId: 'svc-tuples', location: 'us-central1' },
          {
            headers: [
              ['X-From-Tuple', 't1'],
              ['X-Second-Tuple', 't2']
            ]
          }
        )
      ).toBe(sqlTuples);

      const mockFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('[]', { status: 200 }))
        .mockResolvedValueOnce(new Response('[]', { status: 200 }))
        .mockResolvedValueOnce(new Response('[]', { status: 200 }))
        .mockResolvedValueOnce(new Response('[]', { status: 200 }));
      vi.stubGlobal('fetch', mockFetch);

      await sqlRecord
        .from('users')
        .select()
        .setHeader('X-Shared', 'overridden')
        .setHeader('X-Op', 'op1');
      await sqlRecord.from('users').select();
      await sqlHeaders.from('users').select();
      await sqlTuples.from('users').select();

      const wireRecord1 = mockFetch.mock.calls[0][1]?.headers as Record<
        string,
        string
      >;
      expect(wireRecord1['x-second']).toBe('two');
      expect(wireRecord1['x-shared']).toBe('overridden');
      expect(wireRecord1['x-injected']).toBeUndefined();
      expect(wireRecord1['x-op']).toBe('op1');

      const wireRecord2 = mockFetch.mock.calls[1][1]?.headers as Record<
        string,
        string
      >;
      expect(wireRecord2['x-second']).toBe('two');
      expect(wireRecord2['x-shared']).toBe('initial');
      expect(wireRecord2['x-op']).toBeUndefined();

      const wireHeaders = mockFetch.mock.calls[2][1]?.headers as Record<
        string,
        string
      >;
      expect(wireHeaders['x-from-headers']).toBe('h1');
      expect(wireHeaders['x-late-header']).toBeUndefined();

      const wireTuples = mockFetch.mock.calls[3][1]?.headers as Record<
        string,
        string
      >;
      expect(wireTuples['x-from-tuple']).toBe('t1');
      expect(wireTuples['x-second-tuple']).toBe('t2');
      expect(wireTuples['x-late-tuple']).toBeUndefined();
    });

    it('is idempotent on equal settings, throws ALREADY_INITIALIZED on unequal settings, and interoperates with getSql() and terminate()', async () => {
      const app = initializeApp({ projectId: 'proj-1' });

      // 1. getSql() initializes with default settings {}
      const fromGetSql = FirebaseSql.getSql(app, defaultServiceConfig);
      expect(FirebaseSql.initializeSql(app, defaultServiceConfig, {})).toBe(
        fromGetSql
      );
      expect(
        FirebaseSql.initializeSql(app, defaultServiceConfig, {
          headers: undefined
        })
      ).toBe(fromGetSql);

      // Different settings (including { headers: {} } vs {}) throw ALREADY_INITIALIZED
      for (const conflictingSettings of [
        { headers: {} },
        { headers: { 'X-Custom': '1' } },
        { headers: new Headers() },
        { headers: [] }
      ] as FirebaseSql.FirebaseSqlSettings[]) {
        let caughtErr: unknown;
        try {
          FirebaseSql.initializeSql(
            app,
            defaultServiceConfig,
            conflictingSettings
          );
        } catch (err) {
          caughtErr = err;
        }
        expect(caughtErr).toBeInstanceOf(FirebaseSqlError);
        expect((caughtErr as FirebaseSqlError).code).toBe(
          Code.ALREADY_INITIALIZED
        );
        expect((caughtErr as FirebaseSqlError).category).toBe(
          FirebaseSqlErrorCategory.SQL_CLIENT
        );
      }

      // 2. After terminate(), initializeSql() can create a fresh instance with new settings
      await FirebaseSql.terminate(fromGetSql);
      const customSql = FirebaseSql.initializeSql(app, defaultServiceConfig, {
        headers: { 'X-Tenant': 'acme' }
      });
      expect(customSql).not.toBe(fromGetSql);

      // getSql() returns the instance created by initializeSql()
      expect(FirebaseSql.getSql(app, defaultServiceConfig)).toBe(customSql);

      // initializeSql() with a different representation of the same headers throws ALREADY_INITIALIZED
      let representationErr: unknown;
      try {
        FirebaseSql.initializeSql(app, defaultServiceConfig, {
          headers: new Headers({ 'X-Tenant': 'acme' })
        });
      } catch (err) {
        representationErr = err;
      }
      expect(representationErr).toBeInstanceOf(FirebaseSqlError);
      expect((representationErr as FirebaseSqlError).code).toBe(
        Code.ALREADY_INITIALIZED
      );
      expect((representationErr as FirebaseSqlError).category).toBe(
        FirebaseSqlErrorCategory.SQL_CLIENT
      );
    });

    it('validates malformed and disallowed headers synchronously before checking cache (precedence over ALREADY_INITIALIZED) and coerces stateful objects only once', async () => {
      const app = initializeApp({ projectId: 'proj-1' });

      // Stateful object single coercion on tuple array
      let keyCoercions = 0;
      let valCoercions = 0;
      const statefulKey = {
        toString(): string {
          keyCoercions += 1;
          return keyCoercions === 1 ? 'X-Allowed' : 'Authorization';
        }
      };
      const statefulVal = {
        toString(): string {
          valCoercions += 1;
          return valCoercions === 1 ? 'safe-value' : 'mutated-value';
        }
      };
      const sql = FirebaseSql.initializeSql(app, defaultServiceConfig, {
        headers: [
          [statefulKey as unknown as string, statefulVal as unknown as string]
        ]
      });
      expect(keyCoercions).toBe(1);
      expect(valCoercions).toBe(1);

      const mockFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('[]', { status: 200 }));
      vi.stubGlobal('fetch', mockFetch);

      await sql.from('users').select();
      expect(keyCoercions).toBe(1);
      expect(valCoercions).toBe(1);
      const wireHeaders = mockFetch.mock.calls[0][1]?.headers as Record<
        string,
        string
      >;
      expect(wireHeaders['x-allowed']).toBe('safe-value');

      // Now an instance is cached: malformed headers MUST still throw TypeError before ALREADY_INITIALIZED
      for (const badHeaders of [
        { 'Invalid Header': 'val' },
        { 'X-Val': 'a\nb' },
        null as unknown as HeadersInit
      ]) {
        expect(() =>
          FirebaseSql.initializeSql(app, defaultServiceConfig, {
            headers: badHeaders
          })
        ).toThrow(TypeError);
      }

      // Disallowed headers MUST still throw INVALID_ARGUMENT before ALREADY_INITIALIZED
      for (const key of LOWERCASE_DISALLOWED_HEADER_KEYS) {
        const upperKey = key.toUpperCase();
        for (const disallowedHeaders of [
          { [upperKey]: 'blocked' },
          new Headers({ [upperKey]: 'blocked' }),
          [[upperKey, 'blocked']] as Array<[string, string]>
        ]) {
          let caughtErr: unknown;
          try {
            FirebaseSql.initializeSql(app, defaultServiceConfig, {
              headers: disallowedHeaders
            });
          } catch (err) {
            caughtErr = err;
          }
          expect(caughtErr).toBeInstanceOf(FirebaseSqlError);
          expect((caughtErr as FirebaseSqlError).code).toBe(
            Code.INVALID_ARGUMENT
          );
          expect((caughtErr as FirebaseSqlError).category).toBe(
            FirebaseSqlErrorCategory.SQL_CLIENT
          );
        }
      }
    });
  });
});

describe('getSql()', () => {
  let app: FirebaseApp;

  beforeEach(() => {
    app = initializeApp({ projectId: 'test-project' });
  });

  afterEach(async () => {
    await Promise.all(getApps().map(app => deleteApp(app)));
  });

  it('throws FirebaseSqlError(INVALID_ARGUMENT) when first argument is invalid', () => {
    initializeApp({ projectId: 'test-project' });

    for (const invalidApp of ['invalid', null]) {
      let caughtError: unknown;
      try {
        FirebaseSql.getSql(
          invalidApp as unknown as FirebaseApp,
          defaultServiceConfig
        );
      } catch (err) {
        caughtError = err;
      }

      expect(caughtError).toBeInstanceOf(FirebaseSqlError);
      expect((caughtError as FirebaseSqlError).code).toBe(
        Code.INVALID_ARGUMENT
      );
      expect((caughtError as FirebaseSqlError).category).toBe(
        FirebaseSqlErrorCategory.SQL_CLIENT
      );
      expect((caughtError as FirebaseSqlError).message).toBe(
        'First argument passed to getSql() must be a FirebaseApp or ServiceConfig instance.'
      );
    }
  });

  describe('app resolution', () => {
    it('throws app/no-app when no default FirebaseApp is initialized', async () => {
      await Promise.all(getApps().map(app => deleteApp(app)));
      expect(() => FirebaseSql.getSql(defaultServiceConfig)).toThrow(/no-app/);
    });

    it('resolves the default FirebaseApp when called with ServiceConfig only', () => {
      const defaultApp = initializeApp({ projectId: 'test-project' });
      const client = FirebaseSql.getSql(defaultServiceConfig);

      expect(client).toBeInstanceOf(FirebaseSql.FirebaseSql);
      expect(client.app).toBe(defaultApp);
      expect(client.restUrl).toBe(
        'https://firebasedataconnect.googleapis.com/v1/projects/test-project/locations/us-central1/services/my-service/postgrest'
      );
      expect(client.schemaName).toBeUndefined();
    });

    it('resolves the default FirebaseApp when first argument is explicitly undefined', () => {
      const defaultApp = initializeApp({ projectId: 'test-project' });
      const client = FirebaseSql.getSql(
        undefined as unknown as FirebaseApp,
        defaultServiceConfig
      );

      expect(client).toBeInstanceOf(FirebaseSql.FirebaseSql);
      expect(client.app).toBe(defaultApp);
      expect(client.restUrl).toBe(
        'https://firebasedataconnect.googleapis.com/v1/projects/test-project/locations/us-central1/services/my-service/postgrest'
      );
    });

    it('throws FirebaseSqlError(INVALID_ARGUMENT) when projectId is missing or empty in app options', () => {
      const appWithoutProject = initializeApp({}, 'missing-project');
      const appWithEmptyProject = initializeApp(
        { projectId: '' },
        'empty-project'
      );

      for (const badApp of [appWithoutProject, appWithEmptyProject]) {
        let caughtError: unknown;
        try {
          FirebaseSql.getSql(badApp, defaultServiceConfig);
        } catch (err) {
          caughtError = err;
        }

        expect(caughtError).toBeInstanceOf(FirebaseSqlError);
        expect((caughtError as FirebaseSqlError).code).toBe(
          Code.INVALID_ARGUMENT
        );
        expect((caughtError as FirebaseSqlError).category).toBe(
          FirebaseSqlErrorCategory.SQL_CLIENT
        );
      }
    });
  });

  describe('ServiceConfig validation and defensive copy', () => {
    it('defensively copies and freezes valid minimal and full ServiceConfig and derives restUrl and schemaName on getSql()', () => {
      const minimalInput: ServiceConfig = Object.assign(
        {},
        defaultServiceConfig
      );
      const validatedMinimal = validateServiceConfig(minimalInput);
      expect(validatedMinimal).toEqual(defaultServiceConfig);
      expect(validatedMinimal).not.toBe(minimalInput);
      expect(Object.isFrozen(validatedMinimal)).toBe(true);

      const minimalClient = FirebaseSql.getSql(app, minimalInput);
      expect(minimalClient.restUrl).toBe(
        'https://firebasedataconnect.googleapis.com/v1/projects/test-project/locations/us-central1/services/my-service/postgrest'
      );
      expect(minimalClient.schemaName).toBeUndefined();

      const full: ServiceConfig = {
        serviceId: 'svc-1',
        location: 'europe-west1',
        schemaName: 'app_data',
        host: 'localhost',
        port: 8080,
        sslEnabled: false
      };
      const validatedFull = validateServiceConfig(full);
      expect(validatedFull).toEqual(full);
      expect(validatedFull).not.toBe(full);
      expect(Object.isFrozen(validatedFull)).toBe(true);

      const fullClient = FirebaseSql.getSql(app, full);
      full.schemaName = 'mutated';
      full.serviceId = 'mutated-svc';

      expect(fullClient.restUrl).toBe(
        'http://localhost:8080/v1/projects/test-project/locations/europe-west1/services/svc-1/postgrest'
      );
      expect(fullClient.schemaName).toBe('app_data');
    });

    it('rejects nullish ServiceConfig or missing required serviceId/location with FirebaseSqlError (invalid-argument, sql-client)', () => {
      const invalidCandidates: unknown[] = [
        null,
        undefined,
        { location: 'us-central1' },
        { serviceId: '', location: 'us-central1' },
        { serviceId: 'my-service' },
        { serviceId: 'my-service', location: '' }
      ];

      for (const candidate of invalidCandidates) {
        let caughtError: unknown;
        try {
          FirebaseSql.getSql(app, candidate as ServiceConfig);
        } catch (e) {
          caughtError = e;
        }
        expect(caughtError).toBeInstanceOf(FirebaseSqlError);
        expect((caughtError as FirebaseSqlError).code).toBe(
          Code.INVALID_ARGUMENT
        );
        expect((caughtError as FirebaseSqlError).category).toBe(
          FirebaseSqlErrorCategory.SQL_CLIENT
        );
      }
    });

    describe('port validation', () => {
      it('allows undefined port', () => {
        expect(() =>
          FirebaseSql.getSql(app, {
            serviceId: 'my-service',
            location: 'us-central1',
            port: undefined
          })
        ).not.toThrow();
      });

      it('allows valid port numbers within [1, 65535]', () => {
        expect(() =>
          FirebaseSql.getSql(app, {
            serviceId: 'my-service',
            location: 'us-central1',
            port: 1
          })
        ).not.toThrow();
        expect(() =>
          FirebaseSql.getSql(app, {
            serviceId: 'my-service',
            location: 'us-central1',
            port: 80
          })
        ).not.toThrow();
        expect(() =>
          FirebaseSql.getSql(app, {
            serviceId: 'my-service',
            location: 'us-central1',
            port: 443
          })
        ).not.toThrow();
        expect(() =>
          FirebaseSql.getSql(app, {
            serviceId: 'my-service',
            location: 'us-central1',
            port: 8080
          })
        ).not.toThrow();
        expect(() =>
          FirebaseSql.getSql(app, {
            serviceId: 'my-service',
            location: 'us-central1',
            port: 65535
          })
        ).not.toThrow();
      });

      it('throws FirebaseSqlError(INVALID_ARGUMENT) on invalid ports', () => {
        const invalidPorts = [
          NaN,
          -1,
          0,
          65536,
          100000,
          80.5,
          Infinity,
          -Infinity,
          '8080',
          null,
          {},
          true
        ];

        for (const badPort of invalidPorts) {
          let caughtError: unknown;
          try {
            FirebaseSql.getSql(app, {
              serviceId: 'my-service',
              location: 'us-central1',
              port: badPort as unknown as number
            });
          } catch (e) {
            caughtError = e;
          }

          expect(caughtError).toBeInstanceOf(FirebaseSqlError);
          expect((caughtError as FirebaseSqlError).code).toBe(
            Code.INVALID_ARGUMENT
          );
          expect((caughtError as FirebaseSqlError).category).toBe(
            FirebaseSqlErrorCategory.SQL_CLIENT
          );
        }
      });
    });
  });

  describe('instance caching and deduplication', () => {
    it('returns different instances for missing schemaName vs explicit schemaName: public', () => {
      const client1 = FirebaseSql.getSql(app, {
        serviceId: 'my-service',
        location: 'us-central1'
      });
      const client2 = FirebaseSql.getSql(app, {
        serviceId: 'my-service',
        location: 'us-central1',
        schemaName: 'public'
      });

      expect(client1).not.toBe(client2);
    });

    it('returns the exact same instance for implicit vs explicit sslEnabled: true', () => {
      const client1 = FirebaseSql.getSql(app, {
        serviceId: 'my-service',
        location: 'us-central1'
      });
      const client2 = FirebaseSql.getSql(app, {
        serviceId: 'my-service',
        location: 'us-central1',
        sslEnabled: true
      });

      expect(client1).toBe(client2);
    });

    it('returns distinct instances for different apps or ServiceConfig fields', () => {
      const otherApp = initializeApp(
        { projectId: 'test-project' },
        'secondary'
      );
      const baseClient = FirebaseSql.getSql(app, {
        serviceId: 'my-service',
        location: 'us-central1'
      });

      expect(
        FirebaseSql.getSql(otherApp, {
          serviceId: 'my-service',
          location: 'us-central1'
        })
      ).not.toBe(baseClient);

      expect(
        FirebaseSql.getSql(app, {
          serviceId: 'other-service',
          location: 'us-central1'
        })
      ).not.toBe(baseClient);

      expect(
        FirebaseSql.getSql(app, {
          serviceId: 'my-service',
          location: 'europe-west1'
        })
      ).not.toBe(baseClient);

      expect(
        FirebaseSql.getSql(app, {
          serviceId: 'my-service',
          location: 'us-central1',
          host: 'localhost'
        })
      ).not.toBe(baseClient);

      expect(
        FirebaseSql.getSql(app, {
          serviceId: 'my-service',
          location: 'us-central1',
          port: 8080
        })
      ).not.toBe(baseClient);

      expect(
        FirebaseSql.getSql(app, {
          serviceId: 'my-service',
          location: 'us-central1',
          sslEnabled: false
        })
      ).not.toBe(baseClient);

      expect(
        FirebaseSql.getSql(app, {
          serviceId: 'my-service',
          location: 'us-central1',
          schemaName: 'analytics'
        })
      ).not.toBe(baseClient);
    });

    it('shares client headers across cached getSql() lookups for an initializeSql() instance', async () => {
      const client1 = FirebaseSql.initializeSql(
        app,
        {
          serviceId: 'my-service',
          location: 'us-central1'
        },
        { headers: { 'X-Two': '2' } }
      );

      const client2 = FirebaseSql.getSql(app, {
        serviceId: 'my-service',
        location: 'us-central1'
      });

      expect(client1).toBe(client2);

      const mockFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('[]', { status: 200 }));
      vi.stubGlobal('fetch', mockFetch);
      try {
        await client2.from('users').select();
      } finally {
        vi.unstubAllGlobals();
      }
      const wireHeaders = mockFetch.mock.calls[0][1]?.headers as Record<
        string,
        string
      >;
      expect(wireHeaders['x-two']).toBe('2');
    });
  });
});

function registerAuthMock(
  app: FirebaseApp,
  getTokenImpl: (
    forceRefresh?: boolean
  ) => Promise<{ accessToken: string } | null>
): ReturnType<typeof vi.fn<typeof getTokenImpl>> {
  const getTokenMock = vi.fn<typeof getTokenImpl>(getTokenImpl);
  const authMock: FirebaseAuthInternal = {
    getToken: getTokenMock,
    getUid: () => 'uid-123',
    addAuthTokenListener: vi.fn(),
    removeAuthTokenListener: vi.fn()
  };
  _addComponent(
    app,
    new Component(
      'auth-internal' as Name,
      () => authMock as never,
      ComponentType.PRIVATE
    ).setInstantiationMode(InstantiationMode.EAGER)
  );
  return getTokenMock;
}

function registerAppCheckMock(
  app: FirebaseApp,
  token: string
): ReturnType<
  typeof vi.fn<(forceRefresh?: boolean) => Promise<{ token: string }>>
> {
  const getTokenMock = vi.fn(async () => ({ token }));
  const appCheckMock: FirebaseAppCheckInternal = {
    getToken: getTokenMock,
    getLimitedUseToken: getTokenMock,
    addTokenListener: vi.fn(),
    removeTokenListener: vi.fn()
  };
  _addComponent(
    app,
    new Component(
      'app-check-internal' as Name,
      () => appCheckMock as never,
      ComponentType.PRIVATE
    ).setInstantiationMode(InstantiationMode.EAGER)
  );
  return getTokenMock;
}

describe('FirebaseSql end-to-end operations', () => {
  const originalSdkVersion = SDK_VERSION;

  beforeEach(() => {
    setSDKVersion('0.0.1');
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    setSDKVersion(originalSdkVersion);
    await Promise.all(getApps().map(existingApp => deleteApp(existingApp)));
  });

  describe('from() CRUD, custom headers, and schemaName', () => {
    it('executes select, insert, upsert, update, and delete with filters and transforms', async () => {
      const app = initializeApp({ projectId: 'proj-1' });
      const sql = FirebaseSql.initializeSql(app, defaultServiceConfig, {
        headers: { 'X-Custom-Client': 'yes' }
      });

      const mockFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify([{ id: 1, name: 'Ada' }]), {
            status: 200,
            headers: { 'content-range': '0-0/5' }
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify([{ id: 2, name: 'Grace' }]), {
            status: 201
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify([{ id: 2, name: 'Grace Hopper' }]), {
            status: 201
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify([{ id: 2, name: 'Updated' }]), {
            status: 200
          })
        )
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      vi.stubGlobal('fetch', mockFetch);

      const selectRes = await sql
        .from('users')
        .select('id,name', { count: 'exact' })
        .eq('id', 1)
        .order('id', { ascending: false })
        .limit(1);
      expect(selectRes.success).toBe(true);
      expect(selectRes.data).toEqual([{ id: 1, name: 'Ada' }]);
      expect(selectRes.count).toBe(5);

      const [selectUrl, selectInit] = mockFetch.mock.calls[0];
      expect(String(selectUrl)).toContain(
        '/v1/projects/proj-1/locations/us-central1/services/my-service/postgrest/users?'
      );
      expect(String(selectUrl)).toContain('select=id%2Cname');
      expect(String(selectUrl)).toContain('id=eq.1');
      const selectHeaders = selectInit?.headers as Record<string, string>;
      expect(selectHeaders['x-custom-client']).toBe('yes');
      expect('accept-profile' in selectHeaders).toBe(false);
      expect('content-profile' in selectHeaders).toBe(false);

      const insertRes = await sql
        .from('users')
        .insert({ id: 2, name: 'Grace' })
        .select();
      expect(insertRes.success).toBe(true);
      expect(mockFetch.mock.calls[1][1]?.method).toBe('POST');

      const upsertRes = await sql
        .from('users')
        .upsert({ id: 2, name: 'Grace Hopper' }, { onConflict: 'id' })
        .select();
      expect(upsertRes.success).toBe(true);
      expect(mockFetch.mock.calls[2][1]?.method).toBe('POST');

      const updateRes = await sql
        .from('users')
        .update({ name: 'Updated' })
        .eq('id', 2)
        .select();
      expect(updateRes.success).toBe(true);
      expect(mockFetch.mock.calls[3][1]?.method).toBe('PATCH');

      const deleteRes = await sql.from('users').delete().eq('id', 2);
      expect(deleteRes.success).toBe(true);
      expect(deleteRes.status).toBe(204);
      expect(mockFetch.mock.calls[4][1]?.method).toBe('DELETE');
    });

    it('sends Accept-Profile on GET/HEAD and Content-Profile on mutations when schemaName is configured', async () => {
      const app = initializeApp({ projectId: 'proj-1' });
      const sql = FirebaseSql.getSql(app, {
        ...defaultServiceConfig,
        schemaName: 'analytics'
      });

      const mockFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('[]', { status: 200 }))
        .mockResolvedValueOnce(new Response('', { status: 201 }));
      vi.stubGlobal('fetch', mockFetch);

      await sql.from('events').select();
      await sql.from('events').insert({ kind: 'click' });

      const getHeaders = mockFetch.mock.calls[0][1]?.headers as Record<
        string,
        string
      >;
      const postHeaders = mockFetch.mock.calls[1][1]?.headers as Record<
        string,
        string
      >;
      expect(getHeaders['accept-profile']).toBe('analytics');
      expect('content-profile' in getHeaders).toBe(false);
      expect(postHeaders['content-profile']).toBe('analytics');
      expect('accept-profile' in postHeaders).toBe(false);
    });
  });

  describe('rpc()', () => {
    interface LeaderboardRow {
      userId: number;
      score: number;
    }

    it('supports default POST JSON body, GET/HEAD options, overrideTypes<Row[]>(), and filters/transforms', async () => {
      const app = initializeApp({ projectId: 'proj-1' });
      const sql = FirebaseSql.getSql(app, defaultServiceConfig);

      const mockFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(JSON.stringify([{ userId: 7, score: 99 }]), {
            status: 200
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify([{ userId: 7, score: 99 }]), {
            status: 200
          })
        )
        .mockResolvedValueOnce(
          new Response('', {
            status: 200,
            headers: { 'content-range': '*/12' }
          })
        );
      vi.stubGlobal('fetch', mockFetch);

      const postRes = await sql
        .rpc('top_users', { minScore: 50 })
        .eq('userId', 7)
        .limit(5)
        .overrideTypes<LeaderboardRow[]>();
      expect(postRes.success).toBe(true);
      if (postRes.success) {
        const rows: LeaderboardRow[] = postRes.data;
        expect(rows).toEqual([{ userId: 7, score: 99 }]);
      }
      expect(mockFetch.mock.calls[0][1]?.method).toBe('POST');
      expect(mockFetch.mock.calls[0][1]?.body).toBe('{"minScore":50}');
      expect(String(mockFetch.mock.calls[0][0])).toContain(
        '/postgrest/rpc/top_users?userId=eq.7&limit=5'
      );

      const getRes = await sql.rpc(
        'top_users',
        { minScore: 50 },
        { get: true }
      );
      expect(getRes.success).toBe(true);
      expect(mockFetch.mock.calls[1][1]?.method).toBe('GET');
      expect(String(mockFetch.mock.calls[1][0])).toContain(
        '/postgrest/rpc/top_users?minScore=50'
      );

      const headRes = await sql.rpc(
        'top_users',
        { minScore: 50 },
        { head: true, count: 'exact' }
      );
      expect(headRes.success).toBe(true);
      expect(headRes.data).toBeNull();
      expect(headRes.count).toBe(12);
      expect(mockFetch.mock.calls[2][1]?.method).toBe('HEAD');
    });

    it('rejects dot-segments, percent-encodes /, ../, ?, and # in from() and rpc(), and preserves raw Error on blank from()', async () => {
      const app = initializeApp({ projectId: 'proj-1' });
      const sql = FirebaseSql.getSql(app, defaultServiceConfig);

      for (const dotSegment of ['.', '..']) {
        let fromDotErr: unknown;
        try {
          sql.from(dotSegment);
        } catch (err) {
          fromDotErr = err;
        }
        expect(fromDotErr).toBeInstanceOf(FirebaseSqlError);
        expect((fromDotErr as FirebaseSqlError).code).toBe(
          Code.INVALID_ARGUMENT
        );
        expect((fromDotErr as FirebaseSqlError).category).toBe(
          FirebaseSqlErrorCategory.SQL_CLIENT
        );

        let rpcDotErr: unknown;
        try {
          void sql.rpc(dotSegment);
        } catch (err) {
          rpcDotErr = err;
        }
        expect(rpcDotErr).toBeInstanceOf(FirebaseSqlError);
        expect((rpcDotErr as FirebaseSqlError).code).toBe(
          Code.INVALID_ARGUMENT
        );
        expect((rpcDotErr as FirebaseSqlError).category).toBe(
          FirebaseSqlErrorCategory.SQL_CLIENT
        );
      }

      for (const blankTable of ['', '   ']) {
        let blankErr: unknown;
        try {
          sql.from(blankTable);
        } catch (err) {
          blankErr = err;
        }
        expect(blankErr).toBeInstanceOf(Error);
        expect(blankErr).not.toBeInstanceOf(FirebaseSqlError);
      }

      const mockFetch = vi
        .fn<typeof fetch>()
        .mockImplementation(async () => new Response('[]', { status: 200 }));
      vi.stubGlobal('fetch', mockFetch);

      await sql.from('a/b').select();
      await sql.from('../other').select();
      await sql.from('users?select=secret#frag').select();
      await sql.rpc('../users', { id: 1 });
      await sql.rpc('ns/fn?admin=true#frag', { id: 1 });

      const basePrefix =
        '/v1/projects/proj-1/locations/us-central1/services/my-service/postgrest';

      const url0 = new URL(String(mockFetch.mock.calls[0][0]));
      expect(url0.pathname).toBe(`${basePrefix}/a%2Fb`);

      const url1 = new URL(String(mockFetch.mock.calls[1][0]));
      expect(url1.pathname).toBe(`${basePrefix}/..%2Fother`);

      const url2 = new URL(String(mockFetch.mock.calls[2][0]));
      expect(url2.pathname).toBe(
        `${basePrefix}/users%3Fselect%3Dsecret%23frag`
      );
      expect(url2.searchParams.get('select')).not.toBe('secret');
      expect(url2.hash).toBe('');

      const url3 = new URL(String(mockFetch.mock.calls[3][0]));
      expect(url3.pathname).toBe(`${basePrefix}/rpc/..%2Fusers`);

      const url4 = new URL(String(mockFetch.mock.calls[4][0]));
      expect(url4.pathname).toBe(
        `${basePrefix}/rpc/ns%2Ffn%3Fadmin%3Dtrue%23frag`
      );
      expect(url4.searchParams.has('admin')).toBe(false);
      expect(url4.hash).toBe('');
    });
  });

  describe('headers, apiKey omission, disallowed headers, and 1x 401 retry', () => {
    it('attaches required headers, respects appId presence, and omits apiKey even when configured on FirebaseApp', async () => {
      const appWithIds = initializeApp(
        {
          projectId: 'proj-1',
          appId: '1:999:web:abc',
          apiKey: 'AIzaSyTestKeyShouldNotBeSent'
        },
        'with-ids'
      );
      registerAuthMock(appWithIds, async () => ({ accessToken: 'id-token-1' }));
      registerAppCheckMock(appWithIds, 'appcheck-token-1');

      const appWithoutIds = initializeApp(
        {
          projectId: 'proj-1',
          apiKey: 'AIzaSyTestKeyShouldNotBeSent'
        },
        'without-ids'
      );

      const mockFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(new Response('[]', { status: 200 }))
        .mockResolvedValueOnce(new Response('[]', { status: 200 }));
      vi.stubGlobal('fetch', mockFetch);

      await FirebaseSql.getSql(appWithIds, defaultServiceConfig)
        .from('users')
        .select();
      await FirebaseSql.getSql(appWithoutIds, defaultServiceConfig).rpc(
        'ping',
        {},
        { get: true }
      );

      const [url1, init1] = mockFetch.mock.calls[0];
      const headers1 = init1?.headers as Record<string, string>;
      expect(String(url1)).not.toContain('key=');
      expect(String(url1)).not.toContain('AIzaSy');
      expect(headers1['x-goog-api-client']).toBe('gl-js/ fire/0.0.1');
      expect(headers1['x-client-version']).toBe('web/0.0.1');
      expect(headers1['x-firebase-gmpid']).toBe('1:999:web:abc');
      expect(headers1['x-firebase-auth-token']).toBe('id-token-1');
      expect(headers1['x-firebase-appcheck']).toBe('appcheck-token-1');
      expect('x-goog-api-key' in headers1).toBe(false);
      expect('authorization' in headers1).toBe(false);

      const [url2, init2] = mockFetch.mock.calls[1];
      const headers2 = init2?.headers as Record<string, string>;
      expect(String(url2)).not.toContain('key=');
      expect('x-firebase-gmpid' in headers2).toBe(false);
      expect('x-firebase-auth-token' in headers2).toBe(false);
      expect('x-firebase-appcheck' in headers2).toBe(false);
    });

    it('rejects all disallowed headers synchronously in both initializeSql() and builder.setHeader()', () => {
      const app = initializeApp({ projectId: 'proj-1' });
      const sql = FirebaseSql.getSql(app, defaultServiceConfig);

      for (const key of LOWERCASE_DISALLOWED_HEADER_KEYS) {
        const upperKey = key.toUpperCase();
        let initErr: unknown;
        try {
          FirebaseSql.initializeSql(
            app,
            {
              ...defaultServiceConfig,
              serviceId: 'disallowed-header-service'
            },
            { headers: { [upperKey]: 'blocked' } }
          );
        } catch (err) {
          initErr = err;
        }
        expect(initErr).toBeInstanceOf(FirebaseSqlError);
        expect((initErr as FirebaseSqlError).code).toBe(Code.INVALID_ARGUMENT);
        expect((initErr as FirebaseSqlError).category).toBe(
          FirebaseSqlErrorCategory.SQL_CLIENT
        );

        let setHeaderErr: unknown;
        try {
          void sql.from('users').select().setHeader(upperKey, 'blocked');
        } catch (err) {
          setHeaderErr = err;
        }
        expect(setHeaderErr).toBeInstanceOf(FirebaseSqlError);
        expect((setHeaderErr as FirebaseSqlError).code).toBe(
          Code.INVALID_ARGUMENT
        );
        expect((setHeaderErr as FirebaseSqlError).category).toBe(
          FirebaseSqlErrorCategory.SQL_CLIENT
        );
      }
    });

    it('performs a 1x token-refresh retry on HTTP 401 end-to-end through sql.from().select()', async () => {
      const app = initializeApp({ projectId: 'proj-1' });
      const getTokenMock = registerAuthMock(app, async forceRefresh => ({
        accessToken: forceRefresh ? 'refreshed-jwt' : 'expired-jwt'
      }));
      const sql = FirebaseSql.getSql(app, defaultServiceConfig);

      const mockFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              error: {
                code: 401,
                status: 'UNAUTHENTICATED',
                message: 'Token expired'
              }
            }),
            { status: 401 }
          )
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify([{ id: 9 }]), { status: 200 })
        );
      vi.stubGlobal('fetch', mockFetch);

      const res = await sql.from('users').select();
      expect(res.success).toBe(true);
      expect(res.data).toEqual([{ id: 9 }]);
      expect(mockFetch).toHaveBeenCalledTimes(2);
      expect(getTokenMock).toHaveBeenCalledTimes(3);
      expect(getTokenMock).toHaveBeenNthCalledWith(1, false);
      expect(getTokenMock).toHaveBeenNthCalledWith(2, false);
      expect(getTokenMock).toHaveBeenNthCalledWith(3, true);
      expect(
        (mockFetch.mock.calls[1][1]?.headers as Record<string, string>)[
          'x-firebase-auth-token'
        ]
      ).toBe('refreshed-jwt');
    });
  });

  describe('error mapping, Preserve404, RawSync, and throwOnError()', () => {
    it('maps sql-postgrest, sql-platform, and sql-client errors and supports Preserve404 and throwOnError()', async () => {
      const app = initializeApp({ projectId: 'proj-1' });
      const sql = FirebaseSql.getSql(app, defaultServiceConfig);

      const mockFetch = vi
        .fn<typeof fetch>()
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              code: 'PGRST205',
              message: 'Table missing',
              details: null,
              hint: 'Check schema'
            }),
            { status: 404, statusText: 'Not Found' }
          )
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              error: {
                code: 403,
                status: 'PERMISSION_DENIED',
                message: 'IAM denied'
              }
            }),
            { status: 403, statusText: 'Forbidden' }
          )
        )
        .mockRejectedValueOnce(new TypeError('Failed to fetch'))
        .mockResolvedValueOnce(
          new Response('[]', { status: 404, statusText: 'Not Found' })
        )
        .mockResolvedValueOnce(
          new Response('', { status: 404, statusText: 'Not Found' })
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              code: '23505',
              message: 'duplicate key',
              details: 'Key (id)=(1) exists',
              hint: null
            }),
            { status: 409, statusText: 'Conflict' }
          )
        );
      vi.stubGlobal('fetch', mockFetch);

      const pgRes = await sql.from('missing').select().retry(false);
      expect(pgRes.success).toBe(false);
      expect(pgRes.error).toBeInstanceOf(FirebaseSqlError);
      expect(pgRes.error?.code).toBe('PGRST205');
      expect(pgRes.error?.category).toBe(
        FirebaseSqlErrorCategory.SQL_POSTGREST
      );
      expect(pgRes.error?.hint).toBe('Check schema');
      expect(pgRes.error?.status).toBe(404);

      const platformRes = await sql.from('users').select().retry(false);
      expect(platformRes.success).toBe(false);
      expect(platformRes.error?.code).toBe(Code.UNAUTHORIZED);
      expect(platformRes.error?.category).toBe(
        FirebaseSqlErrorCategory.SQL_PLATFORM
      );
      expect(platformRes.error?.message).toBe('IAM denied');
      expect(platformRes.error?.status).toBe(403);

      const netRes = await sql.from('users').select().retry(false);
      expect(netRes.success).toBe(false);
      expect(netRes.status).toBe(0);
      expect(netRes.error?.code).toBe(Code.OTHER);
      expect(netRes.error?.category).toBe(FirebaseSqlErrorCategory.SQL_CLIENT);
      expect(netRes.error?.status).toBeUndefined();

      const preserve404Array = await sql.from('users').select();
      expect(preserve404Array.success).toBe(true);
      expect(preserve404Array.status).toBe(200);
      expect(preserve404Array.data).toEqual([]);

      const preserve404Empty = await sql.from('users').delete().eq('id', 999);
      expect(preserve404Empty.success).toBe(true);
      expect(preserve404Empty.status).toBe(204);
      expect(preserve404Empty.data).toBeNull();

      let thrownErr: unknown;
      try {
        await sql.from('users').insert({ id: 1 }).throwOnError();
      } catch (err) {
        thrownErr = err;
      }
      expect(thrownErr).toBeInstanceOf(FirebaseSqlError);
      expect((thrownErr as FirebaseSqlError).code).toBe('23505');
      expect((thrownErr as FirebaseSqlError).category).toBe(
        FirebaseSqlErrorCategory.SQL_POSTGREST
      );
    });

    it('propagates synchronous plain Error unwrapped on from("") and .csv().stripNulls()', () => {
      const app = initializeApp({ projectId: 'proj-1' });
      const sql = FirebaseSql.getSql(app, defaultServiceConfig);

      let emptyFromErr: unknown;
      try {
        sql.from('');
      } catch (err) {
        emptyFromErr = err;
      }
      expect(emptyFromErr).toBeInstanceOf(Error);
      expect(emptyFromErr).not.toBeInstanceOf(FirebaseSqlError);

      let csvStripErr: unknown;
      try {
        void sql.from('users').select().csv().stripNulls();
      } catch (err) {
        csvStripErr = err;
      }
      expect(csvStripErr).toBeInstanceOf(Error);
      expect(csvStripErr).not.toBeInstanceOf(FirebaseSqlError);
    });
  });

  describe('terminate() lifecycle on client methods and active builders', () => {
    it('throws NOT_INITIALIZED on from/rpc after terminate(), while pre-existing builders chain normally and fail on await', async () => {
      const app = initializeApp({ projectId: 'proj-1' });
      const sql = FirebaseSql.getSql(app, defaultServiceConfig);

      const mockFetch = vi.fn<typeof fetch>();
      vi.stubGlobal('fetch', mockFetch);

      // Create builders BEFORE terminate(sql)
      const activeQueryBuilder = sql.from('users');
      const activeSelectBuilder = sql.from('users').select();
      const activeRpcBuilder = sql.rpc('my_fn', { x: 1 });

      await FirebaseSql.terminate(sql);
      // Re-entrant terminate()
      await expect(FirebaseSql.terminate(sql)).resolves.toBeUndefined();

      // Direct client methods throw synchronously with NOT_INITIALIZED
      for (const call of [() => sql.from('users'), () => sql.rpc('my_fn')]) {
        let syncErr: unknown;
        try {
          void call();
        } catch (err) {
          syncErr = err;
        }
        expect(syncErr).toBeInstanceOf(FirebaseSqlError);
        expect((syncErr as FirebaseSqlError).code).toBe(Code.NOT_INITIALIZED);
        expect((syncErr as FirebaseSqlError).category).toBe(
          FirebaseSqlErrorCategory.SQL_CLIENT
        );
      }

      // Active builders continue chaining synchronously without throwing
      const chainedFromQueryBuilder = activeQueryBuilder
        .select('id')
        .eq('id', 1)
        .order('id')
        .limit(5);
      const chainedSelect = activeSelectBuilder.eq('active', true).limit(10);
      const chainedRpcThrowing = activeRpcBuilder.limit(1).throwOnError();

      const res1 = await chainedFromQueryBuilder;
      expect(res1.success).toBe(false);
      expect(res1.status).toBe(0);
      expect(res1.error).toBeInstanceOf(FirebaseSqlError);
      expect(res1.error?.code).toBe(Code.NOT_INITIALIZED);
      expect(res1.error?.category).toBe(FirebaseSqlErrorCategory.SQL_CLIENT);

      const res2 = await chainedSelect;
      expect(res2.success).toBe(false);
      expect(res2.error?.code).toBe(Code.NOT_INITIALIZED);

      let rpcThrown: unknown;
      try {
        await chainedRpcThrowing;
      } catch (err) {
        rpcThrown = err;
      }
      expect(rpcThrown).toBeInstanceOf(FirebaseSqlError);
      expect((rpcThrown as FirebaseSqlError).code).toBe(Code.NOT_INITIALIZED);
      expect((rpcThrown as FirebaseSqlError).category).toBe(
        FirebaseSqlErrorCategory.SQL_CLIENT
      );

      expect(mockFetch).not.toHaveBeenCalled();
    });

    it('throws NOT_INITIALIZED before argument validation on from() and rpc() after terminate() and deleteApp()', async () => {
      const terminationModes: Array<{
        label: string;
        shutdown: (
          app: FirebaseApp,
          sql: FirebaseSql.FirebaseSql
        ) => Promise<void>;
      }> = [
        {
          label: 'terminate()',
          shutdown: async (_app, sql) => FirebaseSql.terminate(sql)
        },
        {
          label: 'deleteApp()',
          shutdown: async app => deleteApp(app)
        }
      ];

      for (const { label, shutdown } of terminationModes) {
        const app = initializeApp(
          { projectId: 'proj-1' },
          `terminated-ordering-${label}`
        );
        const sql = FirebaseSql.getSql(app, defaultServiceConfig);
        await shutdown(app, sql);

        const invalidCalls: Array<() => unknown> = [
          () => sql.from('.'),
          () => sql.from('..'),
          () => sql.from(''),
          () => sql.from(' '),
          () => sql.rpc('.'),
          () => sql.rpc('..')
        ];

        for (const call of invalidCalls) {
          let caughtErr: unknown;
          try {
            void call();
          } catch (err) {
            caughtErr = err;
          }
          expect(caughtErr).toBeInstanceOf(FirebaseSqlError);
          expect((caughtErr as FirebaseSqlError).code).toBe(
            Code.NOT_INITIALIZED
          );
          expect((caughtErr as FirebaseSqlError).category).toBe(
            FirebaseSqlErrorCategory.SQL_CLIENT
          );
        }
      }
    });
  });
});
