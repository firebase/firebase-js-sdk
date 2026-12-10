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
// Source: settings.valid.ts

import { deleteApp, initializeApp } from '@firebase/app';
import fc from 'fast-check';
import { beforeAll, beforeEach, afterEach, describe, expect, it } from 'vitest';

import { getSql } from '../../src/api/FirebaseSql';
import { registerSql } from '../../src/register';

import {
  hostArb,
  locationArb,
  portArb,
  projectIdArb,
  schemaNameArb,
  serviceConfigArb,
  serviceIdArb
} from './testing/arbs';
import { deleteAllApps } from './testing/firebase_app_management';
import { componentsFromRestUrl } from './testing/rest_url';

describe('settings.valid', () => {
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
            const encodedProjectId = encodeURIComponent(projectId);
            expect(restUrlComponents.projectId, 'projectId').toBe(
              encodedProjectId
            );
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
          const encodedServiceId = encodeURIComponent(serviceId);
          expect(restUrlComponents.serviceId, 'serviceId').toBe(
            encodedServiceId
          );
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
          const encodedLocation = encodeURIComponent(location);
          expect(restUrlComponents.location, 'location').toBe(encodedLocation);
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

  it('kf7aftwry8 getSql(ServiceConfig) incorporates port into restUrl when sslEnabled=false', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(
        portArb({ exclude: 80 }),
        serviceConfigArb(),
        (port, serviceConfig) => {
          serviceConfig.port = port;
          serviceConfig.sslEnabled = false;
          const sql = getSql(serviceConfig);
          const restUrlComponents = componentsFromRestUrl(sql.restUrl);
          expect(restUrlComponents.port, 'port').toBe(port);
        }
      )
    );
  });

  it('hmeewvg4h2 getSql(ServiceConfig) incorporates port into restUrl when sslEnabled=true', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(
        portArb({ exclude: 443 }),
        serviceConfigArb(),
        (port, serviceConfig) => {
          serviceConfig.port = port;
          serviceConfig.sslEnabled = true;
          const sql = getSql(serviceConfig);
          const restUrlComponents = componentsFromRestUrl(sql.restUrl);
          expect(restUrlComponents.port, 'port').toBe(port);
        }
      )
    );
  });

  it('xt35fyf7w9 getSql(ServiceConfig) omits port from restUrl when absent', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        delete serviceConfig.port;
        const sql = getSql(serviceConfig);
        const restUrlComponents = componentsFromRestUrl(sql.restUrl);
        expect(restUrlComponents.port, 'port').toBeUndefined();
      })
    );
  });

  it('rda43aahnf getSql(ServiceConfig) omits port from restUrl when undefined', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.port = undefined;
        const sql = getSql(serviceConfig);
        const restUrlComponents = componentsFromRestUrl(sql.restUrl);
        expect(restUrlComponents.port, 'port').toBeUndefined();
      })
    );
  });

  it('jagz5kzt8v getSql(ServiceConfig) omits port 443 from restUrl when sslEnabled=true', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.port = 443;
        serviceConfig.sslEnabled = true;
        const sql = getSql(serviceConfig);
        const restUrlComponents = componentsFromRestUrl(sql.restUrl);
        expect(restUrlComponents.port, 'port').toBeUndefined();
      })
    );
  });

  it('cth62t8b53 getSql(ServiceConfig) incorporates port 443 into restUrl when sslEnabled=false', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.port = 443;
        serviceConfig.sslEnabled = false;
        const sql = getSql(serviceConfig);
        const restUrlComponents = componentsFromRestUrl(sql.restUrl);
        expect(restUrlComponents.port, 'port').toBe(443);
      })
    );
  });

  it('yj2czxmabm getSql(ServiceConfig) omits port 80 from restUrl when sslEnabled=false', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.port = 80;
        serviceConfig.sslEnabled = false;
        const sql = getSql(serviceConfig);
        const restUrlComponents = componentsFromRestUrl(sql.restUrl);
        expect(restUrlComponents.port, 'port').toBeUndefined();
      })
    );
  });

  it('hahy8s2bas getSql(ServiceConfig) incorporates port 80 into restUrl when sslEnabled=true', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.port = 80;
        serviceConfig.sslEnabled = true;
        const sql = getSql(serviceConfig);
        const restUrlComponents = componentsFromRestUrl(sql.restUrl);
        expect(restUrlComponents.port, 'port').toBe(80);
      })
    );
  });

  it('kajcwdjanm getSql(ServiceConfig) uses https protocol in restUrl when sslEnabled=true', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.sslEnabled = true;
        const sql = getSql(serviceConfig);
        const restUrlComponents = componentsFromRestUrl(sql.restUrl);
        expect(restUrlComponents.protocol, 'protocol').toBe('https');
      })
    );
  });

  it('mbgjnbpcbz getSql(ServiceConfig) uses http protocol in restUrl when sslEnabled=false', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.sslEnabled = false;
        const sql = getSql(serviceConfig);
        const restUrlComponents = componentsFromRestUrl(sql.restUrl);
        expect(restUrlComponents.protocol, 'protocol').toBe('http');
      })
    );
  });

  it('vhht79q8y6 getSql(ServiceConfig) uses default https protocol in restUrl when sslEnabled is absent', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        delete serviceConfig.sslEnabled;
        const sql = getSql(serviceConfig);
        const restUrlComponents = componentsFromRestUrl(sql.restUrl);
        expect(restUrlComponents.protocol, 'protocol').toBe('https');
      })
    );
  });

  it('cdgkp56ds4 getSql(ServiceConfig) uses default https protocol in restUrl when sslEnabled is undefined', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.sslEnabled = undefined;
        const sql = getSql(serviceConfig);
        const restUrlComponents = componentsFromRestUrl(sql.restUrl);
        expect(restUrlComponents.protocol, 'protocol').toBe('https');
      })
    );
  });

  it('y8h9evqzz8 getSql(ServiceConfig) sets schemaName', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(
        schemaNameArb(),
        serviceConfigArb(),
        (schemaName, serviceConfig) => {
          serviceConfig.schemaName = schemaName;
          const sql = getSql(serviceConfig);
          expect(sql.schemaName, 'schemaName').toBe(schemaName);
        }
      )
    );
  });

  it('zenzg85gfx getSql(ServiceConfig) sets schemaName to undefined when absent', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        delete serviceConfig.schemaName;
        const sql = getSql(serviceConfig);
        expect(sql.schemaName, 'schemaName').toBeUndefined();
      })
    );
  });

  it('s88q6d69ex getSql(ServiceConfig) sets schemaName to undefined when undefined', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.schemaName = undefined;
        const sql = getSql(serviceConfig);
        expect(sql.schemaName, 'schemaName').toBeUndefined();
      })
    );
  });

  it('nsms3bhere getSql(ServiceConfig) preserves explicit public schemaName', () => {
    initializeApp({ projectId: 'test-project' });
    fc.assert(
      fc.property(serviceConfigArb(), serviceConfig => {
        serviceConfig.schemaName = 'public';
        const sql = getSql(serviceConfig);
        expect(sql.schemaName, 'schemaName').toBe('public');
      })
    );
  });
});
