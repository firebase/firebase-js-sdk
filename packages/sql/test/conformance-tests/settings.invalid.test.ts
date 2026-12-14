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

  it('akzzstpvem getSql(serviceId="") throws', () => {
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

  it('akzzstpvem getSql(serviceId=".") throws', () => {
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

  it('akzzstpvem getSql(serviceId="..") throws', () => {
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

  it('ybaydwt77f getSql(location="") throws', () => {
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

  it('ybaydwt77f getSql(location=".") throws', () => {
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

  it('ybaydwt77f getSql(location="..") throws', () => {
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

  it('ztacjxnzge getSql(projectId="") throws', () => {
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

  it('ztacjxnzge getSql(projectId=".") throws', () => {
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

  it('ztacjxnzge getSql(projectId="..") throws', () => {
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

  it('vwkpgsdbz5 getSql(projectId absent) throws', () => {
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

  it('f6zcbckftn getSql(projectId=undefined) throws', () => {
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

  it('s35ng73aty getSql(port=-1) throws', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.port = -1;
        const error = expectThrowsFirebaseSqlError(() => getSql(serviceConfig));
        expect(error.code, 'code').toBe('invalid-argument');
        expect(error.category, 'category').toBe('sql-client');
        expect(error.message, 'message').toMatch(wordRegExp('port', 'i'));
        expect(error.message, 'message').toMatch(wordRegExp('1'));
        expect(error.message, 'message').toMatch(wordRegExp('65535'));
        expect(error.message, 'message').toMatch(wordRegExp('-1'));
      })
    );
  });

  it('s35ng73aty getSql(port=0) throws', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.port = 0;
        const error = expectThrowsFirebaseSqlError(() => getSql(serviceConfig));
        expect(error.code, 'code').toBe('invalid-argument');
        expect(error.category, 'category').toBe('sql-client');
        expect(error.message, 'message').toMatch(wordRegExp('port', 'i'));
        expect(error.message, 'message').toMatch(wordRegExp('1'));
        expect(error.message, 'message').toMatch(wordRegExp('65535'));
        expect(error.message, 'message').toMatch(wordRegExp('0'));
      })
    );
  });

  it('s35ng73aty getSql(port=65536) throws', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.port = 65536;
        const error = expectThrowsFirebaseSqlError(() => getSql(serviceConfig));
        expect(error.code, 'code').toBe('invalid-argument');
        expect(error.category, 'category').toBe('sql-client');
        expect(error.message, 'message').toMatch(wordRegExp('port', 'i'));
        expect(error.message, 'message').toMatch(wordRegExp('1'));
        expect(error.message, 'message').toMatch(wordRegExp('65535'));
        expect(error.message, 'message').toMatch(wordRegExp('65536'));
      })
    );
  });
});
