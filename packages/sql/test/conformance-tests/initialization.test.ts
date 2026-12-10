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
// Source: initialization.ts

import { deleteApp, initializeApp } from '@firebase/app';
import fc from 'fast-check';
import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';

import { getSql } from '../../src/api/FirebaseSql';
import { registerSql } from '../../src/register';

import {
  hostArb,
  locationArb,
  projectIdArb,
  serviceConfigArb,
  serviceIdArb
} from './testing/arbs';
import { deleteAllApps } from './testing/firebase_app_management';
import { componentsFromRestUrl } from './testing/rest_url';

describe('initialization', () => {
  beforeAll(() => registerSql());
  beforeEach(() => deleteAllApps());
  afterEach(() => deleteAllApps());

  it('j4x5skpqg3 getSql(ServiceConfig) incorporates projectId into restUrl', () => {
    return fc.assert(
      fc.asyncProperty(
        projectIdArb(),
        serviceConfigArb(),
        async (projectId, serviceConfig) => {
          const app = initializeApp({ projectId });
          try {
            const sql = getSql(serviceConfig);
            const restUrlComponents = componentsFromRestUrl(sql.restUrl);
            expect(restUrlComponents.projectId, 'projectId').toBe(projectId);
          } finally {
            await deleteApp(app);
          }
        }
      )
    );
  });

  it('k78wdetjp3 getSql(ServiceConfig) incorporates serviceId into restUrl', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(
        serviceIdArb(),
        serviceConfigArb(),
        (serviceId, serviceConfig) => {
          serviceConfig.serviceId = serviceId;
          const sql = getSql(serviceConfig);
          const restUrlComponents = componentsFromRestUrl(sql.restUrl);
          expect(restUrlComponents.serviceId, 'serviceId').toBe(serviceId);
        }
      )
    );
  });

  it('s74qmp2sv6 getSql(ServiceConfig) incorporates location into restUrl', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(
        locationArb(),
        serviceConfigArb(),
        (location, serviceConfig) => {
          serviceConfig.location = location;
          const sql = getSql(serviceConfig);
          const restUrlComponents = componentsFromRestUrl(sql.restUrl);
          expect(restUrlComponents.location, 'location').toBe(location);
        }
      )
    );
  });

  it('wg43dgpy46 getSql(ServiceConfig) incorporates host into restUrl', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(hostArb(), serviceConfigArb(), (host, serviceConfig) => {
        serviceConfig.host = host.value;
        const sql = getSql(serviceConfig);
        const restUrlComponents = componentsFromRestUrl(sql.restUrl);
        expect(restUrlComponents.hostname, 'host').toBe(host.canonicalValue);
      })
    );
  });

  it('pf5ywbt49k getSql(ServiceConfig) incorporates default host into restUrl when absent', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        delete serviceConfig.host;
        const sql = getSql(serviceConfig);
        const restUrlComponents = componentsFromRestUrl(sql.restUrl);
        expect(restUrlComponents.hostname, 'host').toBe(
          'firebasedataconnect.googleapis.com'
        );
      })
    );
  });

  it('hm89tnmmvq getSql(ServiceConfig) incorporates default host into restUrl when undefined', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.host = undefined;
        const sql = getSql(serviceConfig);
        const restUrlComponents = componentsFromRestUrl(sql.restUrl);
        expect(restUrlComponents.hostname, 'host').toBe(
          'firebasedataconnect.googleapis.com'
        );
      })
    );
  });
});
