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

import { _errorForResponse } from './error';

describe('Error handling', () => {
  describe('_errorForResponse()', () => {
    it('returns null if ok', () => {
      expect(_errorForResponse(200, null)).toBeNull();
    });
    it('returns null if ok and json has no error', () => {
      expect(_errorForResponse(200, { data: 'hello' })).toBeNull();
    });
    it('returns ok error if json error.status is OK', () => {
      const err = _errorForResponse(
        200,
        { error: { status: 'OK', message: 'explicit ok', details: 'v1' } },
        'http://wrong-url.com'
      );
      expect(err?.message).toBe('explicit ok [200]');
      expect(err?.code).toBe('functions/ok');
      expect(err?.details).toBe('v1');
      expect(err?.customData?.url).toBe('http://wrong-url.com');
    });
    it('returns ok error if httpStatus is 0 and json error.status is OK', () => {
      const err = _errorForResponse(0, {
        error: { status: 'OK', message: 'explicit ok' }
      });
      expect(err?.message).toBe('explicit ok [0]');
      expect(err?.code).toBe('functions/ok');
    });
    it('returns internal error if json error has no status, even with data and a 2xx status', () => {
      const err = _errorForResponse(200, {
        data: 'ignored',
        error: { message: 'nope', details: 'v1' }
      });
      expect(err?.message).toBe('nope [200]');
      expect(err?.code).toBe('functions/internal');
      expect(err?.details).toBe('v1');
    });
    it('returns internal error if json error is empty and httpStatus is 2xx', () => {
      const err = _errorForResponse(200, { error: {} });
      expect(err?.message).toBe('internal [200]');
      expect(err?.code).toBe('functions/internal');
    });
    it('keeps the http status code if json error has no status and httpStatus is not 2xx', () => {
      const err = _errorForResponse(404, { error: { message: 'nope' } });
      expect(err?.message).toBe('nope [404]');
      expect(err?.code).toBe('functions/not-found');
    });
    it('returns not-found error if 404', () => {
      const err = _errorForResponse(404, null, 'http://wrong-url.com');
      expect(err?.message).toBe('not-found [404]');
      expect(err?.code).toBe('functions/not-found');
      expect(err?.customData?.url).toBe('http://wrong-url.com');
    });
    it('returns internal error and httpStatus if 0', () => {
      const cause = new TypeError('Failed to fetch');
      const err = _errorForResponse(0, null, 'http://wrong-url.com', cause);
      expect(err?.message).toBe('internal [0]');
      expect(err?.code).toBe('functions/internal');
      expect(err?.customData?.url).toBe('http://wrong-url.com');
      expect(err?.cause).toBe(cause);
    });
    it('returns internal error and httpStatus if 500', () => {
      const err = _errorForResponse(500, null, 'http://wrong-url.com');
      expect(err?.message).toBe('internal [500]');
      expect(err?.code).toBe('functions/internal');
      expect(err?.customData?.url).toBe('http://wrong-url.com');
    });
    it('returns unknown and httpStatus if unknown http status', () => {
      const err = _errorForResponse(300, null, 'http://wrong-url.com');
      expect(err?.message).toBe('unknown [300]');
      expect(err?.code).toBe('functions/unknown');
      expect(err?.customData?.url).toBe('http://wrong-url.com');
    });
    it('returns backend error message if json error.status is a known code', () => {
      const err = _errorForResponse(
        404,
        { error: { status: 'NOT_FOUND' } },
        'http://wrong-url.com'
      );
      expect(err?.message).toBe('Backend error status: NOT_FOUND [404]');
      expect(err?.code).toBe('functions/not-found');
      expect(err?.customData?.url).toBe('http://wrong-url.com');
    });
    it(
      'returns backend error message if httpStatus is 0 and ' +
        'json error.status is a known code',
      () => {
        const err = _errorForResponse(
          0,
          { error: { status: 'NOT_FOUND' } },
          'http://wrong-url.com'
        );
        expect(err?.message).toBe('Backend error status: NOT_FOUND [0]');
        expect(err?.code).toBe('functions/not-found');
        expect(err?.customData?.url).toBe('http://wrong-url.com');
      }
    );
    it(
      'returns unknown backend error status if ' +
        'json error.status does not match known code',
      () => {
        const err = _errorForResponse(
          404,
          {
            error: { status: 'page not found' }
          },
          'http://wrong-url.com'
        );
        expect(err?.message).toBe(
          'Unknown backend error status: page not found [404]'
        );
        expect(err?.code).toBe('functions/internal');
        expect(err?.customData?.url).toBe('http://wrong-url.com');
      }
    );
    it(
      'returns unknown backend error status if httpStatus is 0 and ' +
        'json error.status does not match known code',
      () => {
        const err = _errorForResponse(
          0,
          {
            error: { status: 'weird' }
          },
          'http://wrong-url.com'
        );
        expect(err?.message).toBe('Unknown backend error status: weird [0]');
        expect(err?.code).toBe('functions/internal');
        expect(err?.customData?.url).toBe('http://wrong-url.com');
      }
    );
    it('processes details correctly', () => {
      const err = _errorForResponse(
        404,
        {
          error: {
            status: 'NOT_FOUND',
            details: {
              '@type': 'type.googleapis.com/google.protobuf.Int64Value',
              value: 4
            }
          }
        },
        'http://wrong-url.com'
      );
      expect(err?.message).toBe('Backend error status: NOT_FOUND [404]');
      expect(err?.code).toBe('functions/not-found');
      expect(err?.customData?.url).toBe('http://wrong-url.com');
      expect(err?.details).toBe(4);
    });
    it('processes details correctly (no url)', () => {
      const err = _errorForResponse(404, {
        error: {
          status: 'NOT_FOUND',
          details: {
            '@type': 'type.googleapis.com/google.protobuf.Int64Value',
            value: 4
          }
        }
      });
      expect(err?.message).toBe('Backend error status: NOT_FOUND [404]');
      expect(err?.code).toBe('functions/not-found');
      expect(err?.customData?.url).toBeUndefined();
      expect(err?.details).toBe(4);
    });
    it('processes correctly when there are no details and no url', () => {
      const err = _errorForResponse(404, null);
      expect(err?.message).toBe('not-found [404]');
      expect(err?.code).toBe('functions/not-found');
      expect(err?.customData).toBeUndefined();
    });
  });
});
