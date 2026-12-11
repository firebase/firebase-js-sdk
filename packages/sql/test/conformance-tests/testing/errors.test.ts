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

import {
  Code,
  FirebaseSqlError,
  FirebaseSqlErrorCategory
} from '../../../src/core/error';

import { expectThrowsFirebaseSqlError } from './errors';

describe('expectThrowsFirebaseSqlError', () => {
  it('returns the thrown FirebaseSqlError', () => {
    const expected = new FirebaseSqlError(
      Code.INVALID_ARGUMENT,
      'serviceId must not be empty.',
      FirebaseSqlErrorCategory.SQL_CLIENT
    );
    const actual = expectThrowsFirebaseSqlError(() => {
      throw expected;
    });
    expect(actual).toBe(expected);
  });

  it('fails when the callback does not throw', () => {
    expect(() => expectThrowsFirebaseSqlError(() => 'ok')).toThrow(
      'expected FirebaseSqlError to be thrown, but no exception was thrown'
    );
  });

  it('fails when the callback throws a non-FirebaseSqlError', () => {
    expect(() =>
      expectThrowsFirebaseSqlError(() => {
        throw new TypeError('wrong error');
      })
    ).toThrow(
      'expected FirebaseSqlError to be thrown, but something else was thrown: TypeError: wrong error'
    );
  });
});
