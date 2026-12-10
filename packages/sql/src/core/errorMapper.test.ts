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

import { describe, expect, it } from 'vitest';

import { Code, FirebaseSqlError, FirebaseSqlErrorCategory } from './error';
import { mapPostgrestFailureToFirebaseSqlError } from './errorMapper';

describe('mapPostgrestFailureToFirebaseSqlError', () => {
  it('returns an existing FirebaseSqlError instance unchanged', () => {
    const existing = new FirebaseSqlError(
      Code.TERMINATED,
      'Already terminated',
      FirebaseSqlErrorCategory.SQL_CLIENT
    );
    expect(mapPostgrestFailureToFirebaseSqlError(existing, 0, '')).toBe(
      existing
    );
  });

  describe('client / network / abort errors (status === 0)', () => {
    it('maps PostgrestBuilder network failure (status 0) to SQL_CLIENT Code.OTHER without status', () => {
      const mapped = mapPostgrestFailureToFirebaseSqlError(
        {
          message: 'TypeError: fetch failed',
          details: 'TypeError: fetch failed\n\nCaused by: Error: ENOTFOUND',
          hint: '',
          code: ''
        },
        0,
        ''
      );

      expect(mapped).toBeInstanceOf(FirebaseSqlError);
      expect(mapped.code).toBe(Code.OTHER);
      expect(mapped.category).toBe(FirebaseSqlErrorCategory.SQL_CLIENT);
      expect(mapped.message).toBe('TypeError: fetch failed');
      expect(mapped.details).toContain('Caused by: Error: ENOTFOUND');
      expect(mapped.hint).toBeUndefined();
      expect(mapped.status).toBeUndefined();
    });

    it('preserves AbortError hint on status 0 and handles missing rawError fields', () => {
      const aborted = mapPostgrestFailureToFirebaseSqlError(
        {
          message: 'AbortError: The operation was aborted',
          details: '',
          hint: 'Request was aborted (timeout or manual cancellation)',
          code: ''
        },
        0,
        ''
      );

      expect(aborted.code).toBe(Code.OTHER);
      expect(aborted.category).toBe(FirebaseSqlErrorCategory.SQL_CLIENT);
      expect(aborted.details).toBeUndefined();
      expect(aborted.hint).toBe(
        'Request was aborted (timeout or manual cancellation)'
      );
      expect(aborted.status).toBeUndefined();

      const empty = mapPostgrestFailureToFirebaseSqlError(null, 0, '');
      expect(empty.code).toBe(Code.OTHER);
      expect(empty.category).toBe(FirebaseSqlErrorCategory.SQL_CLIENT);
      expect(empty.message).toBe('Network request failed.');
      expect(empty.status).toBeUndefined();
    });

    it('extracts message and stack details from native Error instances on status 0', () => {
      const typeError = new TypeError('fetch failed');
      const mapped = mapPostgrestFailureToFirebaseSqlError(typeError, 0, '');

      expect(mapped).toBeInstanceOf(FirebaseSqlError);
      expect(mapped.code).toBe(Code.OTHER);
      expect(mapped.category).toBe(FirebaseSqlErrorCategory.SQL_CLIENT);
      expect(mapped.message).toBe('fetch failed');
      expect(mapped.details).toBe(typeError.stack);
      expect(mapped.hint).toBeUndefined();
      expect(mapped.status).toBeUndefined();
    });
  });

  describe('Google OnePlatform nested error envelopes (SQL_PLATFORM)', () => {
    it('unwraps 401 UNAUTHENTICATED to Code.UNAUTHENTICATED and 403 PERMISSION_DENIED to Code.PERMISSION_DENIED', () => {
      const unauth = mapPostgrestFailureToFirebaseSqlError(
        {
          error: {
            code: 401,
            message: 'Firebase App Check token is invalid.',
            status: 'UNAUTHENTICATED'
          }
        },
        401,
        'Unauthorized'
      );

      expect(unauth.code).toBe(Code.UNAUTHENTICATED);
      expect(unauth.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(unauth.message).toBe('Firebase App Check token is invalid.');
      expect(unauth.details).toBeUndefined();
      expect(unauth.hint).toBeUndefined();
      expect(unauth.status).toBe(401);

      const permDenied = mapPostgrestFailureToFirebaseSqlError(
        {
          error: {
            code: 403,
            message: 'Permission denied on resource.',
            status: 'PERMISSION_DENIED'
          }
        },
        403,
        'Forbidden'
      );

      expect(permDenied.code).toBe(Code.PERMISSION_DENIED);
      expect(permDenied.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(permDenied.status).toBe(403);
    });

    it('passes through 400 FAILED_PRECONDITION as kebab-case and stringifies array details', () => {
      const detailsList = [
        {
          '@type': 'type.googleapis.com/google.rpc.PreconditionFailure',
          violations: [{ type: 'MISSING_SCHEMA' }]
        }
      ];
      const mapped = mapPostgrestFailureToFirebaseSqlError(
        {
          error: {
            code: 400,
            message: 'Service schema is not configured.',
            status: 'FAILED_PRECONDITION',
            details: detailsList
          }
        },
        400,
        'Bad Request'
      );

      expect(mapped.code).toBe(Code.FAILED_PRECONDITION);
      expect(mapped.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(mapped.message).toBe('Service schema is not configured.');
      expect(mapped.details).toBe(JSON.stringify(detailsList));
      expect(mapped.status).toBe(400);
    });

    it('maps 501 UNIMPLEMENTED to Code.UNIMPLEMENTED, 404 NOT_FOUND to Code.NOT_FOUND, 429 RESOURCE_EXHAUSTED to Code.RESOURCE_EXHAUSTED, and 504 DEADLINE_EXCEEDED to Code.DEADLINE_EXCEEDED', () => {
      const notImpl = mapPostgrestFailureToFirebaseSqlError(
        {
          error: {
            code: 501,
            message: 'PostgrestService is not enabled.',
            status: 'UNIMPLEMENTED'
          }
        },
        501,
        'Not Implemented'
      );
      expect(notImpl.code).toBe(Code.UNIMPLEMENTED);
      expect(notImpl.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(notImpl.status).toBe(501);

      const notFound = mapPostgrestFailureToFirebaseSqlError(
        {
          error: {
            code: 404,
            message: 'Resource projects/p/locations/l/services/s was not found',
            status: 'NOT_FOUND'
          }
        },
        404,
        'Not Found'
      );
      expect(notFound.code).toBe(Code.NOT_FOUND);
      expect(notFound.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(notFound.status).toBe(404);

      const quotaExceeded = mapPostgrestFailureToFirebaseSqlError(
        {
          error: {
            code: 429,
            message: 'Quota exceeded.',
            status: 'RESOURCE_EXHAUSTED'
          }
        },
        429,
        'Too Many Requests'
      );
      expect(quotaExceeded.code).toBe(Code.RESOURCE_EXHAUSTED);
      expect(quotaExceeded.category).toBe(
        FirebaseSqlErrorCategory.SQL_PLATFORM
      );
      expect(quotaExceeded.status).toBe(429);

      const deadline = mapPostgrestFailureToFirebaseSqlError(
        {
          error: {
            code: 504,
            message: 'Deadline exceeded.',
            status: 'DEADLINE_EXCEEDED'
          }
        },
        504,
        'Gateway Timeout'
      );
      expect(deadline.code).toBe(Code.DEADLINE_EXCEEDED);
      expect(deadline.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(deadline.status).toBe(504);
    });
  });

  describe('PostgREST and PostgreSQL flat errors (SQL_POSTGREST)', () => {
    it('preserves PGRST wire codes and normalizes null details and hint to undefined', () => {
      const mapped = mapPostgrestFailureToFirebaseSqlError(
        {
          code: 'PGRST205',
          details: null,
          hint: null,
          message:
            "Could not find the table 'public.missing' in the schema cache"
        },
        404,
        'Not Found'
      );

      expect(mapped.code).toBe('PGRST205');
      expect(mapped.category).toBe(FirebaseSqlErrorCategory.SQL_POSTGREST);
      expect(mapped.message).toBe(
        "Could not find the table 'public.missing' in the schema cache"
      );
      expect(mapped.details).toBeUndefined();
      expect(mapped.hint).toBeUndefined();
      expect(mapped.status).toBe(404);
    });

    it('preserves PostgreSQL SQLSTATE codes on 401/403 RLS errors and stringifies PGRST201 array details on 300', () => {
      const anonRls = mapPostgrestFailureToFirebaseSqlError(
        {
          code: '42501',
          details: null,
          hint: 'Grant privileges to anon',
          message: 'permission denied for table users'
        },
        401,
        'Unauthorized'
      );

      expect(anonRls.code).toBe('42501');
      expect(anonRls.category).toBe(FirebaseSqlErrorCategory.SQL_POSTGREST);
      expect(anonRls.hint).toBe('Grant privileges to anon');
      expect(anonRls.status).toBe(401);

      const relDetails = [
        { cardinality: 'many-to-one', embedding: 'users with posts' }
      ];
      const ambiguous = mapPostgrestFailureToFirebaseSqlError(
        {
          code: 'PGRST201',
          details: relDetails,
          hint: "Try changing 'posts' to one of the following...",
          message:
            'Could not embed because more than one relationship was found'
        },
        300,
        'Multiple Choices'
      );

      expect(ambiguous.code).toBe('PGRST201');
      expect(ambiguous.category).toBe(FirebaseSqlErrorCategory.SQL_POSTGREST);
      expect(ambiguous.details).toBe(JSON.stringify(relDetails));
      expect(ambiguous.status).toBe(300);
    });

    it('maps client-generated PGRST116 (.maybeSingle() multiple rows) to SQL_POSTGREST with status 406', () => {
      const maybeSingleErr = mapPostgrestFailureToFirebaseSqlError(
        {
          code: 'PGRST116',
          details:
            'Results contain 2 rows, application/vnd.pgrst.object+json requires 1 row',
          hint: null,
          message: 'JSON object requested, multiple (or no) rows returned'
        },
        406,
        'Not Acceptable'
      );

      expect(maybeSingleErr.code).toBe('PGRST116');
      expect(maybeSingleErr.category).toBe(
        FirebaseSqlErrorCategory.SQL_POSTGREST
      );
      expect(maybeSingleErr.details).toContain('Results contain 2 rows');
      expect(maybeSingleErr.hint).toBeUndefined();
      expect(maybeSingleErr.status).toBe(406);
    });
  });

  describe('non-JSON HTTP and 2xx body parse fallbacks (SQL_PLATFORM)', () => {
    it('maps non-JSON HTTP error bodies and 2xx parse failures to SQL_PLATFORM with HTTP-derived Code', () => {
      const plain500 = mapPostgrestFailureToFirebaseSqlError(
        { message: 'Something went wrong' },
        500,
        'Internal Server Error'
      );
      expect(plain500.code).toBe(Code.INTERNAL);
      expect(plain500.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(plain500.message).toBe('Something went wrong');
      expect(plain500.status).toBe(500);

      const empty502 = mapPostgrestFailureToFirebaseSqlError(
        { message: '' },
        502,
        'Bad Gateway'
      );
      expect(empty502.code).toBe(Code.OTHER);
      expect(empty502.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(empty502.message).toBe('Bad Gateway');
      expect(empty502.status).toBe(502);

      const html200 = mapPostgrestFailureToFirebaseSqlError(
        { message: '<html>proxy login</html>' },
        200,
        'OK'
      );
      expect(html200.code).toBe(Code.OTHER);
      expect(html200.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(html200.message).toBe('<html>proxy login</html>');
      expect(html200.status).toBe(200);

      const text403 = mapPostgrestFailureToFirebaseSqlError(
        { message: 'Forbidden by WAF' },
        403,
        'Forbidden'
      );
      expect(text403.code).toBe(Code.PERMISSION_DENIED);
      expect(text403.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(text403.status).toBe(403);
    });

    it('unwraps single-element OnePlatform array envelopes [{ error: { ... } }] to SQL_PLATFORM', () => {
      const detailsList = [{ reason: 'API_DISABLED' }];
      const mapped = mapPostgrestFailureToFirebaseSqlError(
        [
          {
            error: {
              code: 500,
              message: 'Method not implemented by backend.',
              status: 'UNIMPLEMENTED',
              details: detailsList,
              hint: 'Enable PostgREST service'
            }
          }
        ],
        500,
        ''
      );

      expect(mapped.code).toBe(Code.UNIMPLEMENTED);
      expect(mapped.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(mapped.message).toBe('Method not implemented by backend.');
      expect(mapped.details).toBe(JSON.stringify(detailsList));
      expect(mapped.hint).toBe('Enable PostgREST service');
      expect(mapped.status).toBe(500);
    });

    it('classifies OAuth/proxy { error: "<string>" } payloads as SQL_PLATFORM with description/message/error priority', () => {
      const withDescription = mapPostgrestFailureToFirebaseSqlError(
        {
          error: 'invalid_token',
          'error_description': 'Token expired',
          code: 'oauth_401',
          details: { scope: 'sql' },
          hint: 'Refresh token'
        },
        401,
        'Unauthorized'
      );
      expect(withDescription.code).toBe(Code.UNAUTHENTICATED);
      expect(withDescription.category).toBe(
        FirebaseSqlErrorCategory.SQL_PLATFORM
      );
      expect(withDescription.message).toBe('Token expired');
      expect(withDescription.details).toBe(JSON.stringify({ scope: 'sql' }));
      expect(withDescription.hint).toBe('Refresh token');
      expect(withDescription.status).toBe(401);

      const withMessage = mapPostgrestFailureToFirebaseSqlError(
        {
          error: 'invalid_request',
          message: 'Malformed header',
          status: 'INVALID_ARGUMENT'
        },
        422,
        ''
      );
      expect(withMessage.code).toBe(Code.INVALID_ARGUMENT);
      expect(withMessage.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(withMessage.message).toBe('Malformed header');
      expect(withMessage.status).toBe(422);

      const errorOnly = mapPostgrestFailureToFirebaseSqlError(
        { error: 'temporarily_unavailable' },
        503,
        ''
      );
      expect(errorOnly.code).toBe(Code.UNAVAILABLE);
      expect(errorOnly.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(errorOnly.message).toBe('temporarily_unavailable');
      expect(errorOnly.status).toBe(503);
    });

    it('classifies unnested RPC status objects ({ code, status, message }) as SQL_PLATFORM instead of SQL_POSTGREST', () => {
      const unavailable = mapPostgrestFailureToFirebaseSqlError(
        {
          code: 'UNAVAILABLE',
          status: 'UNAVAILABLE',
          message: 'Backend unavailable',
          details: [{ retryDelay: '1s' }]
        },
        503,
        'Service Unavailable'
      );
      expect(unavailable.code).toBe(Code.UNAVAILABLE);
      expect(unavailable.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(unavailable.message).toBe('Backend unavailable');
      expect(unavailable.details).toBe(JSON.stringify([{ retryDelay: '1s' }]));
      expect(unavailable.status).toBe(503);

      const unimplemented = mapPostgrestFailureToFirebaseSqlError(
        {
          code: 'UNIMPLEMENTED',
          status: 'UNIMPLEMENTED',
          message: 'RPC unsupported'
        },
        500,
        ''
      );
      expect(unimplemented.code).toBe(Code.UNIMPLEMENTED);
      expect(unimplemented.category).toBe(
        FirebaseSqlErrorCategory.SQL_PLATFORM
      );
      expect(unimplemented.message).toBe('RPC unsupported');
      expect(unimplemented.status).toBe(500);
    });

    it('preserves JSON string error messages and array body details in status > 0 SQL_PLATFORM fallback', () => {
      const jsonString429 = mapPostgrestFailureToFirebaseSqlError(
        'Too Many Requests',
        429,
        ''
      );
      expect(jsonString429.code).toBe(Code.RESOURCE_EXHAUSTED);
      expect(jsonString429.category).toBe(
        FirebaseSqlErrorCategory.SQL_PLATFORM
      );
      expect(jsonString429.message).toBe('Too Many Requests');
      expect(jsonString429.details).toBeUndefined();
      expect(jsonString429.status).toBe(429);

      const arrayPayload = [{ field: 'limit', issue: 'must be positive' }, 2];
      const jsonArray400 = mapPostgrestFailureToFirebaseSqlError(
        arrayPayload,
        400,
        ''
      );
      expect(jsonArray400.code).toBe(Code.INVALID_ARGUMENT);
      expect(jsonArray400.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(jsonArray400.message).toBe('HTTP Error 400');
      expect(jsonArray400.details).toBe(JSON.stringify(arrayPayload));
      expect(jsonArray400.status).toBe(400);
    });

    it('rejects non-plain objects (e.g. Date, Set) from envelope detection and maps as unrecognized fallback', () => {
      const dateWithCode = Object.assign(new Date(), {
        code: 'PGRST205',
        message: 'fake postgrest error'
      });
      const mappedDate = mapPostgrestFailureToFirebaseSqlError(
        dateWithCode,
        500,
        'Internal Server Error'
      );
      expect(mappedDate.code).toBe(Code.INTERNAL);
      expect(mappedDate.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(mappedDate.message).toBe('Internal Server Error');
      expect(mappedDate.details).toBeUndefined();

      const setPayload = new Set(['item']);
      const mappedSet = mapPostgrestFailureToFirebaseSqlError(
        setPayload,
        400,
        'Bad Request'
      );
      expect(mappedSet.code).toBe(Code.INVALID_ARGUMENT);
      expect(mappedSet.category).toBe(FirebaseSqlErrorCategory.SQL_PLATFORM);
      expect(mappedSet.message).toBe('Bad Request');
      expect(mappedSet.details).toBeUndefined();
    });
  });
});
