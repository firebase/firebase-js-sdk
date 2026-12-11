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

// GENERATED CODE - DO NOT MODIFY BY HAND.
// Source: settings.invalid.ts

import { initializeApp } from '@firebase/app';
import fc from 'fast-check';
import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';

import { getSql } from '../../src/api/FirebaseSql';
import { registerSql } from '../../src/register';

import { serviceConfigArb } from './testing/arbs';
import { expectThrowsFirebaseSqlError } from './testing/errors';
import { deleteAllApps } from './testing/firebase_app_management';
import { wordRegExp } from './testing/word_regexp';

describe('settings.invalid', () => {
  beforeAll(() => registerSql());
  beforeEach(() => deleteAllApps());
  afterEach(() => deleteAllApps());

  it('akzzstpvem getSql(ServiceConfig) throws when serviceId is empty', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.serviceId = '';
        const error = expectThrowsFirebaseSqlError(() => getSql(serviceConfig));
        expect(error.code, 'code').toBe('invalid-argument');
        expect(error.category, 'category').toBe('sql-client');
        expect(error.message, 'message').toMatch(wordRegExp('serviceId'));
        expect(error.message, 'message').toMatch(wordRegExp('empty', 'i'));
      })
    );
  });

  it("g6kt23s7dr getSql(ServiceConfig) throws when serviceId is '.'", () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.serviceId = '.';
        const error = expectThrowsFirebaseSqlError(() => getSql(serviceConfig));
        expect(error.code, 'code').toBe('invalid-argument');
        expect(error.category, 'category').toBe('sql-client');
        expect(error.message, 'message').toMatch(wordRegExp('serviceId'));
        expect(error.message, 'message').toMatch(wordRegExp('.'));
      })
    );
  });

  it("ywh8t9nzxy getSql(ServiceConfig) throws when serviceId is '..'", () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.serviceId = '..';
        const error = expectThrowsFirebaseSqlError(() => getSql(serviceConfig));
        expect(error.code, 'code').toBe('invalid-argument');
        expect(error.category, 'category').toBe('sql-client');
        expect(error.message, 'message').toMatch(wordRegExp('serviceId'));
        expect(error.message, 'message').toMatch(wordRegExp('..'));
      })
    );
  });

  it('ybaydwt77f getSql(ServiceConfig) throws when location is empty', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.location = '';
        const error = expectThrowsFirebaseSqlError(() => getSql(serviceConfig));
        expect(error.code, 'code').toBe('invalid-argument');
        expect(error.category, 'category').toBe('sql-client');
        expect(error.message, 'message').toMatch(wordRegExp('location'));
        expect(error.message, 'message').toMatch(wordRegExp('empty', 'i'));
      })
    );
  });

  it("y3pv8xr2h3 getSql(ServiceConfig) throws when location is '.'", () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.location = '.';
        const error = expectThrowsFirebaseSqlError(() => getSql(serviceConfig));
        expect(error.code, 'code').toBe('invalid-argument');
        expect(error.category, 'category').toBe('sql-client');
        expect(error.message, 'message').toMatch(wordRegExp('location'));
        expect(error.message, 'message').toMatch(wordRegExp('.'));
      })
    );
  });

  it("pmz5nac3st getSql(ServiceConfig) throws when location is '..'", () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.location = '..';
        const error = expectThrowsFirebaseSqlError(() => getSql(serviceConfig));
        expect(error.code, 'code').toBe('invalid-argument');
        expect(error.category, 'category').toBe('sql-client');
        expect(error.message, 'message').toMatch(wordRegExp('location'));
        expect(error.message, 'message').toMatch(wordRegExp('..'));
      })
    );
  });

  it('ztacjxnzge getSql(ServiceConfig) throws when projectId is empty', () => {
    initializeApp({ projectId: '' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        const error = expectThrowsFirebaseSqlError(() => getSql(serviceConfig));
        expect(error.code, 'code').toBe('invalid-argument');
        expect(error.category, 'category').toBe('sql-client');
        expect(error.message, 'message').toMatch(wordRegExp('projectId'));
        expect(error.message, 'message').toMatch(wordRegExp('empty', 'i'));
      })
    );
  });

  it("bd3xrzfawc getSql(ServiceConfig) throws when projectId is '.'", () => {
    initializeApp({ projectId: '.' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        const error = expectThrowsFirebaseSqlError(() => getSql(serviceConfig));
        expect(error.code, 'code').toBe('invalid-argument');
        expect(error.category, 'category').toBe('sql-client');
        expect(error.message, 'message').toMatch(wordRegExp('projectId'));
        expect(error.message, 'message').toMatch(wordRegExp('.'));
      })
    );
  });

  it("qpgz2ygy9n getSql(ServiceConfig) throws when projectId is '..'", () => {
    initializeApp({ projectId: '..' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        const error = expectThrowsFirebaseSqlError(() => getSql(serviceConfig));
        expect(error.code, 'code').toBe('invalid-argument');
        expect(error.category, 'category').toBe('sql-client');
        expect(error.message, 'message').toMatch(wordRegExp('projectId'));
        expect(error.message, 'message').toMatch(wordRegExp('..'));
      })
    );
  });

  it('vwkpgsdbz5 getSql(ServiceConfig) throws when projectId is absent', () => {
    initializeApp({});
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        const error = expectThrowsFirebaseSqlError(() => getSql(serviceConfig));
        expect(error.code, 'code').toBe('invalid-argument');
        expect(error.category, 'category').toBe('sql-client');
        expect(error.message, 'message').toMatch(wordRegExp('projectId'));
        expect(error.message, 'message').toMatch(wordRegExp('required', 'i'));
      })
    );
  });

  it('f6zcbckftn getSql(ServiceConfig) throws when projectId is undefined', () => {
    initializeApp({ projectId: undefined });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        const error = expectThrowsFirebaseSqlError(() => getSql(serviceConfig));
        expect(error.code, 'code').toBe('invalid-argument');
        expect(error.category, 'category').toBe('sql-client');
        expect(error.message, 'message').toMatch(wordRegExp('projectId'));
        expect(error.message, 'message').toMatch(wordRegExp('required', 'i'));
      })
    );
  });
});
