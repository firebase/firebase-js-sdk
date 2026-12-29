/**
 * @license
 * Copyright 2017 Google LLC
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
import { FirebaseApp } from '@firebase/app';
import { FunctionsErrorCodeCore } from './public-types';
import {
  Provider,
  ComponentContainer,
  Component,
  ComponentType
} from '@firebase/component';
import {
  MessagingInternal,
  MessagingInternalComponentName
} from '@firebase/messaging-interop-types';
import {
  FirebaseAuthInternal,
  FirebaseAuthInternalName
} from '@firebase/auth-interop-types';
import {
  FirebaseAppCheckInternal,
  AppCheckInternalComponentName
} from '@firebase/app-check-interop-types';
import { makeFakeApp, createTestService } from '../test/utils';
import {
  FunctionsService,
  httpsCallable,
  httpsCallableFromURL
} from './service';
import { FUNCTIONS_TYPE } from './constants';
import { FunctionsError } from './error';
import TEST_PROJECT from '../../../config/project.json';

// Chai doesn't handle Error comparisons in a useful way.
// https://github.com/chaijs/chai/issues/608
async function expectError(
  promise: Promise<any>,
  code: FunctionsErrorCodeCore,
  message: string,
  httpStatus?: number,
  details?: any,
  cause?: unknown
): Promise<void> {
  let failed = false;
  try {
    await promise;
  } catch (e) {
    failed = true;
    expect(e).toBeInstanceOf(FunctionsError);
    const error = e as FunctionsError;
    expect(error.code).toBe(`${FUNCTIONS_TYPE}/${code}`);
    if (httpStatus != null) {
      expect(error.message).toBe(`${message} [${httpStatus}]`);
    } else {
      expect(error.message).toBe(message);
    }
    expect(error.details).toEqual(details);
    if (cause !== undefined) {
      expect(error.cause).toBe(cause);
    }
  }
  if (!failed) {
    expect(false, 'Promise should have failed.').toBe(true);
  }
}

describe('Firebase Functions > Call', () => {
  let app: FirebaseApp;
  const region = 'us-central1';

  beforeAll(() => {
    const useEmulator =
      typeof process !== 'undefined' &&
      !!process.env?.FIREBASE_FUNCTIONS_EMULATOR_ORIGIN;
    const projectId = useEmulator
      ? 'functions-integration-test'
      : TEST_PROJECT.projectId;
    const messagingSenderId = 'messaging-sender-id';

    app = makeFakeApp({ projectId, messagingSenderId });
  });

  it('simple data', async () => {
    const functions = createTestService(app, region);
    // TODO(klimt): Should we add an API to create a "long" in JS?
    const data = {
      bool: true,
      int: 2,
      str: 'four',
      array: [5, 6],
      null: null
    };

    const func = httpsCallable<
      Record<string, any>,
      { message: string; code: number; long: number }
    >(functions, 'dataTestv2');
    const result = await func(data);

    expect(result.data).toEqual({
      message: 'stub response',
      code: 42,
      long: 420
    });
  });

  it('scalars', async () => {
    const functions = createTestService(app, region);
    const func = httpsCallable<number, number>(functions, 'scalarTestv2');
    const result = await func(17);
    expect(result.data).toBe(76);
  });

  it('auth token', async () => {
    // mock auth-internal service
    const authMock: FirebaseAuthInternal = {
      getToken: async () => ({ accessToken: 'token' })
    } as unknown as FirebaseAuthInternal;
    const authProvider = new Provider<FirebaseAuthInternalName>(
      'auth-internal',
      new ComponentContainer('test')
    );
    authProvider.setComponent(
      new Component('auth-internal', () => authMock, ComponentType.PRIVATE)
    );

    const functions = createTestService(app, region, authProvider);

    // Stub out the internals to get an auth token.
    const stub = vi.spyOn(authMock, 'getToken');
    const func = httpsCallable(functions, 'tokenTestv2');
    const result = await func({});
    expect(result.data).toEqual({});

    expect(stub).toHaveBeenCalledTimes(1);
    stub.mockRestore();
  });

  it('app check token', async () => {
    const appCheckMock: FirebaseAppCheckInternal = {
      getToken: async () => ({ token: 'app-check-token' })
    } as unknown as FirebaseAppCheckInternal;
    const appCheckProvider = new Provider<AppCheckInternalComponentName>(
      'app-check-internal',
      new ComponentContainer('test')
    );
    appCheckProvider.setComponent(
      new Component(
        'app-check-internal',
        () => appCheckMock,
        ComponentType.PRIVATE
      )
    );
    const functions = createTestService(
      app,
      region,
      undefined,
      undefined,
      appCheckProvider
    );

    // Stub out the internals to get an app check token.
    const stub = vi.spyOn(appCheckMock, 'getToken');
    const func = httpsCallable(functions, 'appCheckTestv2');
    const result = await func({});
    expect(result.data).toEqual({ token: 'app-check-token' });

    expect(stub).toHaveBeenCalledTimes(1);
    stub.mockRestore();
  });

  it('app check limited use token', async () => {
    const appCheckMock: FirebaseAppCheckInternal = {
      getLimitedUseToken: async () => ({ token: 'app-check-single-use-token' })
    } as unknown as FirebaseAppCheckInternal;
    const appCheckProvider = new Provider<AppCheckInternalComponentName>(
      'app-check-internal',
      new ComponentContainer('test')
    );
    appCheckProvider.setComponent(
      new Component(
        'app-check-internal',
        () => appCheckMock,
        ComponentType.PRIVATE
      )
    );
    const functions = createTestService(
      app,
      region,
      undefined,
      undefined,
      appCheckProvider
    );

    // Stub out the internals to get an app check token.
    const stub = vi.spyOn(appCheckMock, 'getLimitedUseToken');
    const func = httpsCallable(functions, 'appCheckTestv2', {
      limitedUseAppCheckTokens: true
    });
    const result = await func({});
    expect(result.data).toEqual({ token: 'app-check-single-use-token' });

    expect(stub).toHaveBeenCalledTimes(1);
    stub.mockRestore();
  });

  it('instance id', async () => {
    // Should effectively skip this test in environments where messaging doesn't work.
    // (Node, IE)
    if (typeof process !== 'undefined' || !('Notification' in self)) {
      console.log('No Notification API: skipping instance id test.');
      return;
    }
    // mock firebase messaging
    const messagingMock: MessagingInternal = {
      getToken: async () => 'iid'
    } as unknown as MessagingInternal;
    const messagingProvider = new Provider<MessagingInternalComponentName>(
      'messaging-internal',
      new ComponentContainer('test')
    );
    messagingProvider.setComponent(
      new Component(
        'messaging-internal',
        () => messagingMock,
        ComponentType.PRIVATE
      )
    );

    const functions = createTestService(
      app,
      region,
      undefined,
      messagingProvider
    );

    // Stub out the messaging method get an instance id token.
    const stub = vi.spyOn(messagingMock, 'getToken');
    const permissionSpy = vi
      .spyOn(Notification, 'permission', 'get')
      .mockReturnValue('granted');

    const func = httpsCallable(functions, 'instanceIdTestv2');
    const result = await func({});
    expect(result.data).toEqual({});

    expect(stub).toHaveBeenCalledTimes(1);
    stub.mockRestore();
    permissionSpy.mockRestore();
  });

  it('null', async () => {
    const functions = createTestService(app, region);
    const func = httpsCallable(functions, 'nullTestv2');
    let result = await func(null);
    expect(result.data).toBeNull();

    // Test with void arguments version.
    result = await func();
    expect(result.data).toBeNull();
  });

  it('missing result', async () => {
    const functions = createTestService(app, region);
    const func = httpsCallable(functions, 'missingResultTestv2');
    await expectError(func(), 'internal', 'Response is missing data field.');
  });

  it('unhandled error', async () => {
    const functions = createTestService(app, region);
    const func = httpsCallable(functions, 'unhandledErrorTestv2');
    await expectError(func(), 'internal', 'internal', 500);
  });

  it('unknown error', async () => {
    const functions = createTestService(app, region);
    const func = httpsCallable(functions, 'unknownErrorTestv2');
    await expectError(
      func(),
      'internal',
      'Unknown backend error status: THIS_IS_NOT_VALID',
      400
    );
  });

  it('explicit error', async () => {
    const functions = createTestService(app, region);
    const func = httpsCallable(functions, 'explicitErrorTestv2');
    await expectError(func(), 'out-of-range', 'explicit nope', 400, {
      start: 10,
      end: 20,
      long: 30
    });
  });

  it('rejects with internal when the server error has no status', async () => {
    const functions = createTestService(app, region);
    const mockFetch = vi
      .spyOn(functions, 'fetchImpl' as any)
      .mockResolvedValue({
        status: 200,
        json: async () => ({ data: 'ignored', error: { message: 'no status' } })
      } as Response);
    const func = httpsCallable(functions, 'errorWithoutStatus');
    await expectError(func(), 'internal', 'no status', 200);
    mockFetch.mockRestore();
  });

  it('http error', async () => {
    const functions = createTestService(app, region);
    const func = httpsCallable(functions, 'httpErrorTestv2');
    await expectError(func(), 'invalid-argument', 'invalid-argument', 400);
  });

  it('timeout', async () => {
    const functions = createTestService(app, region);
    const func = httpsCallable(functions, 'timeoutTestv2', { timeout: 10 });
    await expectError(func(), 'deadline-exceeded', 'deadline-exceeded');
  });

  it('network error preserves cause on internal [0]', async () => {
    const functions = createTestService(app, region);
    const networkError = new TypeError('Load failed');
    const mockFetch = vi
      .spyOn(functions, 'fetchImpl' as any)
      .mockRejectedValue(networkError);

    const func = httpsCallable(functions, 'dataTestv2');
    await expectError(
      func({}),
      'internal',
      'internal',
      0,
      undefined,
      networkError
    );

    mockFetch.mockRestore();
  });

  it('aborts in-flight call when AbortSignal is triggered', async () => {
    const functions = createTestService(app, region);
    const controller = new AbortController();
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';

    const fetchPromise = new Promise<Response>((_, reject) => {
      controller.signal.addEventListener('abort', () => {
        reject(abortError);
      });
    });
    const mockFetch = vi
      .spyOn(functions, 'fetchImpl' as any)
      .mockReturnValue(fetchPromise);

    const func = httpsCallable(functions, 'dataTestv2', {
      signal: controller.signal
    });
    const callPromise = func({});
    controller.abort();

    await expectError(
      callPromise,
      'cancelled',
      'Request was cancelled.',
      undefined,
      undefined,
      abortError
    );

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [_, options] = mockFetch.mock.calls[0] as [unknown, RequestInit];
    expect(options.signal).toBe(controller.signal);
    mockFetch.mockRestore();
  });

  it('fails immediately when called with pre-aborted AbortSignal', async () => {
    const functions = createTestService(app, region);
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';

    const mockFetch = vi
      .spyOn(functions, 'fetchImpl' as any)
      .mockImplementation((_url: unknown, options: unknown) => {
        const reqInit = options as RequestInit;
        if (reqInit.signal?.aborted) {
          return Promise.reject(abortError);
        }
        return Promise.resolve(new Response());
      });

    const func = httpsCallable(functions, 'dataTestv2', {
      signal: AbortSignal.abort()
    });
    await expectError(
      func({}),
      'cancelled',
      'Request was cancelled.',
      undefined,
      undefined,
      abortError
    );

    mockFetch.mockRestore();
  });
});

describe('Firebase Functions > Stream', () => {
  let app: FirebaseApp;
  let functions: FunctionsService;
  let mockFetch: ReturnType<typeof vi.spyOn>;
  const region = 'us-central1';

  beforeEach(() => {
    const useEmulator =
      typeof process !== 'undefined' &&
      !!process.env?.FIREBASE_FUNCTIONS_EMULATOR_ORIGIN;
    const projectId = useEmulator
      ? 'functions-integration-test'
      : TEST_PROJECT.projectId;
    const messagingSenderId = 'messaging-sender-id';
    app = makeFakeApp({ projectId, messagingSenderId });
    functions = createTestService(app, region);
    mockFetch = vi.spyOn(functions, 'fetchImpl' as any);
  });

  afterEach(() => {
    mockFetch.mockRestore();
  });

  it('successfully streams data and resolves final result', async () => {
    const mockResponse = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode('data: {"message":"Hello"}\n')
        );
        controller.enqueue(
          new TextEncoder().encode('data: {"message":"World"}\n')
        );
        controller.enqueue(
          new TextEncoder().encode('data: {"result":"Final Result"}\n')
        );
        controller.close();
      }
    });

    mockFetch.mockResolvedValue({
      body: mockResponse,
      headers: new Headers({ 'Content-Type': 'text/event-stream' }),
      status: 200,
      statusText: 'OK'
    } as Response);

    const func = httpsCallable<Record<string, any>, string, string>(
      functions,
      'streamTest'
    );
    const streamResult = await func.stream({});

    const messages: string[] = [];
    for await (const message of streamResult.stream) {
      messages.push(message);
    }

    expect(messages).toEqual(['Hello', 'World']);
    expect(await streamResult.data).toBe('Final Result');
  });

  it('successfully process request chunk with multiple events', async () => {
    const mockResponse = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            'data: {"message":"Hello"}\n\ndata: {"message":"World"}\n'
          )
        );
        controller.enqueue(
          new TextEncoder().encode('data: {"result":"Final Result"}\n')
        );
        controller.close();
      }
    });

    mockFetch.mockResolvedValue({
      body: mockResponse,
      headers: new Headers({ 'Content-Type': 'text/event-stream' }),
      status: 200,
      statusText: 'OK'
    } as Response);

    const func = httpsCallable<Record<string, any>, string, string>(
      functions,
      'streamTest'
    );
    const streamResult = await func.stream({});

    const messages: string[] = [];
    for await (const message of streamResult.stream) {
      messages.push(message);
    }

    expect(messages).toEqual(['Hello', 'World']);
    expect(await streamResult.data).toBe('Final Result');
  });

  it('handles network errors', async () => {
    const networkError = new Error('Network error');
    mockFetch.mockRejectedValue(networkError);

    const func = httpsCallable<Record<string, any>, string, string>(
      functions,
      'errTest'
    );
    const streamResult = await func.stream({});
    const dataErrorPromise = expectError(
      streamResult.data,
      'internal',
      'internal',
      0,
      undefined,
      networkError
    );

    let errorThrown = false;
    try {
      for await (const _ of streamResult.stream) {
        // This should not execute
      }
    } catch (error: unknown) {
      errorThrown = true;
      expect((error as FunctionsError).code).toBe(`${FUNCTIONS_TYPE}/internal`);
      expect((error as FunctionsError).cause).toBe(networkError);
    }
    expect(errorThrown).toBe(true);
    await dataErrorPromise;
  });

  it('handles server-side errors', async () => {
    const mockResponse = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            'data: {"error":{"status":"INVALID_ARGUMENT","message":"Invalid input"}}\n'
          )
        );
        controller.close();
      }
    });

    mockFetch.mockResolvedValue({
      body: mockResponse,
      headers: new Headers({ 'Content-Type': 'text/event-stream' }),
      status: 200,
      statusText: 'OK'
    } as Response);

    const func = httpsCallable<Record<string, any>, string, string>(
      functions,
      'stream'
    );
    const streamResult = await func.stream({});
    const dataErrorPromise = expectError(
      streamResult.data,
      'invalid-argument',
      'Invalid input',
      0
    );

    let errorThrown = false;
    try {
      for await (const _ of streamResult.stream) {
        // This should not execute
      }
    } catch (error) {
      errorThrown = true;
      expect((error as FunctionsError).code).toBe(
        `${FUNCTIONS_TYPE}/invalid-argument`
      );
      expect((error as FunctionsError).message).toBe('Invalid input [0]');
    }

    expect(errorThrown).toBe(true);
    await dataErrorPromise;
  });

  it('rejects with the server error when its status is OK', async () => {
    const mockResponse = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode(
            'data: {"error":{"status":"OK","message":"explicit ok"}}\n'
          )
        );
        controller.close();
      }
    });

    mockFetch.mockResolvedValue({
      body: mockResponse,
      headers: new Headers({ 'Content-Type': 'text/event-stream' }),
      status: 200,
      statusText: 'OK'
    } as Response);

    const func = httpsCallable<Record<string, any>, string, string>(
      functions,
      'stream'
    );
    const streamResult = await func.stream({});
    const dataErrorPromise = expectError(
      streamResult.data,
      'ok',
      'explicit ok',
      0
    );
    const streamErrorPromise = expectError(
      streamResult.stream[Symbol.asyncIterator]().next(),
      'ok',
      'explicit ok',
      0
    );

    await Promise.all([dataErrorPromise, streamErrorPromise]);
  });

  it('rejects with internal when the server error has no status', async () => {
    const mockResponse = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode('data: {"error":{"message":"no status"}}\n')
        );
        controller.close();
      }
    });

    mockFetch.mockResolvedValue({
      body: mockResponse,
      headers: new Headers({ 'Content-Type': 'text/event-stream' }),
      status: 200,
      statusText: 'OK'
    } as Response);

    const func = httpsCallable<Record<string, any>, string, string>(
      functions,
      'stream'
    );
    const streamResult = await func.stream({});
    const dataErrorPromise = expectError(
      streamResult.data,
      'internal',
      'no status',
      0
    );
    const streamErrorPromise = expectError(
      streamResult.stream[Symbol.asyncIterator]().next(),
      'internal',
      'no status',
      0
    );

    await Promise.all([dataErrorPromise, streamErrorPromise]);
  });

  it('includes authentication and app check tokens in request headers', async () => {
    const authMock: FirebaseAuthInternal = {
      getToken: async () => ({ accessToken: 'auth-token' })
    } as unknown as FirebaseAuthInternal;
    const authProvider = new Provider<FirebaseAuthInternalName>(
      'auth-internal',
      new ComponentContainer('test')
    );
    authProvider.setComponent(
      new Component('auth-internal', () => authMock, ComponentType.PRIVATE)
    );
    const appCheckMock: FirebaseAppCheckInternal = {
      getToken: async () => ({ token: 'app-check-token' })
    } as unknown as FirebaseAppCheckInternal;
    const appCheckProvider = new Provider<AppCheckInternalComponentName>(
      'app-check-internal',
      new ComponentContainer('test')
    );
    appCheckProvider.setComponent(
      new Component(
        'app-check-internal',
        () => appCheckMock,
        ComponentType.PRIVATE
      )
    );

    const functions = createTestService(
      app,
      region,
      authProvider,
      undefined,
      appCheckProvider
    );
    const mockFetch = vi.spyOn(functions, 'fetchImpl' as any);

    const mockResponse = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode('data: {"result":"Success"}\n')
        );
        controller.close();
      }
    });

    mockFetch.mockResolvedValue({
      body: mockResponse,
      headers: new Headers({ 'Content-Type': 'text/event-stream' }),
      status: 200,
      statusText: 'OK'
    } as Response);

    const func = httpsCallable<Record<string, any>, string, string>(
      functions,
      'stream'
    );
    await func.stream({});

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [_, options] = mockFetch.mock.calls[0] as [
      unknown,
      RequestInit & { headers: Record<string, string> }
    ];
    expect(options.headers['Authorization']).toBe('Bearer auth-token');
    expect(options.headers['Content-Type']).toBe('application/json');
    expect(options.credentials).toBe(undefined);
    expect(options.headers['Accept']).toBe('text/event-stream');
  });

  it('calls cloud workstations with credentials', async () => {
    const authMock: FirebaseAuthInternal = {
      getToken: async () => ({ accessToken: 'auth-token' })
    } as unknown as FirebaseAuthInternal;
    const authProvider = new Provider<FirebaseAuthInternalName>(
      'auth-internal',
      new ComponentContainer('test')
    );
    authProvider.setComponent(
      new Component('auth-internal', () => authMock, ComponentType.PRIVATE)
    );
    const appCheckMock: FirebaseAppCheckInternal = {
      getToken: async () => ({ token: 'app-check-token' })
    } as unknown as FirebaseAppCheckInternal;
    const appCheckProvider = new Provider<AppCheckInternalComponentName>(
      'app-check-internal',
      new ComponentContainer('test')
    );
    appCheckProvider.setComponent(
      new Component(
        'app-check-internal',
        () => appCheckMock,
        ComponentType.PRIVATE
      )
    );

    const functions = createTestService(
      app,
      region,
      authProvider,
      undefined,
      appCheckProvider
    );
    functions.emulatorOrigin = 'test.cloudworkstations.dev';
    const mockFetch = vi.spyOn(functions, 'fetchImpl' as any);

    const mockResponse = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode('data: {"result":"Success"}\n')
        );
        controller.close();
      }
    });

    mockFetch.mockResolvedValue({
      body: mockResponse,
      headers: new Headers({ 'Content-Type': 'text/event-stream' }),
      status: 200,
      statusText: 'OK'
    } as Response);

    const func = httpsCallable<Record<string, any>, string, string>(
      functions,
      'stream'
    );
    await func.stream({});

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [_, options] = mockFetch.mock.calls[0] as [unknown, RequestInit];
    expect(options.credentials).toBe('include');
  });

  it('calls streamFromURL cloud workstations with credentials', async () => {
    const authMock: FirebaseAuthInternal = {
      getToken: async () => ({ accessToken: 'auth-token' })
    } as unknown as FirebaseAuthInternal;
    const authProvider = new Provider<FirebaseAuthInternalName>(
      'auth-internal',
      new ComponentContainer('test')
    );
    authProvider.setComponent(
      new Component('auth-internal', () => authMock, ComponentType.PRIVATE)
    );
    const appCheckMock: FirebaseAppCheckInternal = {
      getToken: async () => ({ token: 'app-check-token' })
    } as unknown as FirebaseAppCheckInternal;
    const appCheckProvider = new Provider<AppCheckInternalComponentName>(
      'app-check-internal',
      new ComponentContainer('test')
    );
    appCheckProvider.setComponent(
      new Component(
        'app-check-internal',
        () => appCheckMock,
        ComponentType.PRIVATE
      )
    );

    const functions = createTestService(
      app,
      region,
      authProvider,
      undefined,
      appCheckProvider
    );
    functions.emulatorOrigin = 'test.cloudworkstations.dev';
    const mockFetch = vi.spyOn(functions, 'fetchImpl' as any);

    const mockResponse = new ReadableStream({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode('data: {"result":"Success"}\n')
        );
        controller.close();
      }
    });

    mockFetch.mockResolvedValue({
      body: mockResponse,
      headers: new Headers({ 'Content-Type': 'text/event-stream' }),
      status: 200,
      statusText: 'OK'
    } as Response);

    const func = httpsCallableFromURL<Record<string, any>, string, string>(
      functions,
      'stream'
    );
    await func.stream({});

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [_, options] = mockFetch.mock.calls[0] as [unknown, RequestInit];
    expect(options.credentials).toBe('include');
  });

  it('aborts during initial fetch', async () => {
    const controller = new AbortController();

    // Create a fetch that rejects when aborted
    const fetchPromise = new Promise<Response>((_, reject) => {
      controller.signal.addEventListener('abort', () => {
        const error = new Error('The operation was aborted');
        error.name = 'AbortError';
        reject(error);
      });
    });
    mockFetch.mockReturnValue(fetchPromise);

    const func = httpsCallable<Record<string, any>, string, string>(
      functions,
      'streamTest'
    );
    const streamPromise = func.stream({}, { signal: controller.signal });

    controller.abort();

    const streamResult = await streamPromise;
    const dataErrorPromise = expectError(
      streamResult.data,
      'cancelled',
      'Request was cancelled.'
    );

    // Verify fetch was called with abort signal
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [_, options] = mockFetch.mock.calls[0];
    expect(options.signal).toBe(controller.signal);

    // Verify stream iteration throws AbortError
    let errorThrown = false;
    try {
      for await (const _ of streamResult.stream) {
        // Should not execute
      }
    } catch (error) {
      errorThrown = true;
      expect((error as FunctionsError).code).toBe(
        `${FUNCTIONS_TYPE}/cancelled`
      );
    }
    expect(errorThrown).toBe(true);
    await dataErrorPromise;
  });

  it('aborts during streaming', async () => {
    const controller = new AbortController();

    const mockResponse = new ReadableStream({
      async start(controller) {
        controller.enqueue(
          new TextEncoder().encode('data: {"message":"First"}\n')
        );
        // Add delay to simulate network latency
        await new Promise(resolve => setTimeout(resolve, 50));
        controller.enqueue(
          new TextEncoder().encode('data: {"message":"Second"}\n')
        );
        await new Promise(resolve => setTimeout(resolve, 50));
        controller.enqueue(
          new TextEncoder().encode('data: {"result":"Final"}\n')
        );
        controller.close();
      }
    });

    mockFetch.mockResolvedValue({
      body: mockResponse,
      headers: new Headers({ 'Content-Type': 'text/event-stream' }),
      status: 200,
      statusText: 'OK'
    } as Response);

    const func = httpsCallable<Record<string, any>, string, string>(
      functions,
      'streamTest'
    );
    const streamResult = await func.stream({}, { signal: controller.signal });
    const dataErrorPromise = expectError(
      streamResult.data,
      'cancelled',
      'Request was cancelled.'
    );

    const messages: string[] = [];
    try {
      for await (const message of streamResult.stream) {
        messages.push(message);
        if (messages.length === 1) {
          // Abort after receiving first message
          controller.abort();
        }
      }
      throw new Error('Stream should have been aborted');
    } catch (error) {
      expect((error as FunctionsError).code).toBe(
        `${FUNCTIONS_TYPE}/cancelled`
      );
    }
    expect(messages).toEqual(['First']);
    await dataErrorPromise;
  });

  it('fails immediately with pre-aborted signal', async () => {
    mockFetch.mockImplementation((url: string, options: RequestInit) => {
      if (options.signal?.aborted) {
        const error = new Error('The operation was aborted');
        error.name = 'AbortError';
        return Promise.reject(error);
      }
      return Promise.resolve(new Response());
    });
    const func = httpsCallable<Record<string, any>, string, string>(
      functions,
      'streamTest'
    );
    const streamResult = await func.stream({}, { signal: AbortSignal.abort() });
    const dataErrorPromise = expectError(
      streamResult.data,
      'cancelled',
      'Request was cancelled.'
    );

    let errorThrown = false;
    try {
      for await (const _ of streamResult.stream) {
        // Should not execute
      }
    } catch (error) {
      errorThrown = true;
      expect((error as FunctionsError).code).toBe(
        `${FUNCTIONS_TYPE}/cancelled`
      );
    }
    expect(errorThrown).toBe(true);
    await dataErrorPromise;
  });

  it('properly handles AbortSignal.timeout()', async () => {
    const timeoutMs = 50;
    const signal = AbortSignal.timeout(timeoutMs);

    mockFetch.mockImplementation(async (url: string, options: RequestInit) => {
      await new Promise((resolve, reject) => {
        options.signal?.addEventListener('abort', () => {
          const error = new Error('The operation was aborted');
          error.name = 'AbortError';
          reject(error);
        });
        setTimeout(resolve, timeoutMs * 3);
      });

      // If we get here, timeout didn't occur
      return new Response();
    });

    const func = httpsCallable<Record<string, any>, string, string>(
      functions,
      'streamTest'
    );
    const streamResult = await func.stream({}, { signal });
    const dataErrorPromise = expectError(
      streamResult.data,
      'cancelled',
      'Request was cancelled.'
    );

    try {
      for await (const _ of streamResult.stream) {
        // Should not execute
      }
      throw new Error('Stream should have timed out');
    } catch (error) {
      expect((error as FunctionsError).code).toBe(
        `${FUNCTIONS_TYPE}/cancelled`
      );
    }
    await dataErrorPromise;
  });
});
