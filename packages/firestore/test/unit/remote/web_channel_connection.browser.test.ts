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

import {
  WebChannelOptions,
  WebChannelTransport
} from '@firebase/webchannel-wrapper';

import { DatabaseId, DatabaseInfo } from '../../../src/core/database_info';
import { WebChannelConnection } from '../../../src/platform/browser/webchannel_connection';
import { Code } from '../../../src/util/error';

export class TestWebChannelConnection extends WebChannelConnection {
  transport: { lastOptions?: WebChannelOptions } & WebChannelTransport = {
    lastOptions: undefined,
    createWebChannel(url: string, options: WebChannelOptions): never {
      this.lastOptions = options;

      // Throw here so we don't have to mock out any more of Web Channel
      throw new Error('Not implemented for test');
    }
  };
  protected createWebChannelTransport(): WebChannelTransport {
    return this.transport;
  }

  sendRPC(): Promise<unknown> {
    return this.performRPCRequest(
      'mockRpc',
      'http://example.com/mockRpc',
      {},
      {},
      false
    );
  }
}

/** Stubs XMLHttpRequest so that every request completes with `status`/`body`. */
function stubXhrResponse(status: number, body: string): void {
  vi.stubGlobal(
    'XMLHttpRequest',
    class {
      readyState = 0;
      status = 0;
      statusText = '';
      responseText = '';
      onreadystatechange = (): void => {};

      open(): void {
        this.readyState = 1;
      }
      setRequestHeader(): void {}
      getResponseHeader(): null {
        return null;
      }
      getAllResponseHeaders(): string {
        return '';
      }
      abort(): void {}
      send(): void {
        setTimeout(() => {
          this.readyState = 4;
          this.status = status;
          this.responseText = body;
          this.onreadystatechange();
        });
      }
    }
  );
}

describe('WebChannelConnection', () => {
  const testDatabaseInfo = new DatabaseInfo(
    new DatabaseId('testproject'),
    'test-app-id',
    'persistenceKey',
    'example.com',
    /*ssl=*/ false,
    /*forceLongPolling=*/ false,
    /*autoDetectLongPolling=*/ false,
    /*longPollingOptions=*/ {},
    /*useFetchStreams=*/ false,
    /*isUsingEmulator=*/ false,
    'wc-connection-test-api-key'
  );

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('Passes the API Key from DatabaseInfo to makeHeaders for openStream', async () => {
    const connection = new TestWebChannelConnection(testDatabaseInfo);

    expect(() => connection.openStream('mockRpc', null, null)).toThrow(
      'Not implemented for test'
    );

    const headers = connection.transport.lastOptions
      ?.initMessageHeaders as unknown as { [key: string]: string };
    expect(headers['x-goog-api-key']).toEqual('wc-connection-test-api-key');
  });

  it('rejects an HTTP error whose body is not JSON', async () => {
    const connection = new TestWebChannelConnection(testDatabaseInfo);

    for (const body of ['', '<html>Gateway Timeout</html>']) {
      stubXhrResponse(504, body);

      await expect(connection.sendRPC()).rejects.toMatchObject({
        code: Code.UNKNOWN,
        message: 'Server responded with status 504'
      });
    }
  });

  it('rejects a successful response whose body is not JSON', async () => {
    const connection = new TestWebChannelConnection(testDatabaseInfo);
    stubXhrResponse(200, '');

    await expect(connection.sendRPC()).rejects.toMatchObject({
      code: Code.UNKNOWN
    });
  });
});
