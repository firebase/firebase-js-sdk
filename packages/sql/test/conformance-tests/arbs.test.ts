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
// Source: arbs.ts

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  hostArb,
  invalidHostArb,
  invalidPortArb,
  locationArb,
  portArb,
  projectIdArb,
  schemaNameArb,
  serviceIdArb
} from './testing/arbs';

describe('arbs', () => {
  it('c9eqzhmekq host property values include special hosts', () => {
    const hosts: string[] = [];
    fc.assert(
      fc.property(hostArb(), host => {
        hosts.push(host.value);
      })
    );
    expect(hosts).toEqual(
      expect.arrayContaining([
        'firebasedataconnect.googleapis.com',
        'localhost'
      ])
    );
  });

  it('gbjmhvfehb port property values include special ports', () => {
    const ports: number[] = [];
    fc.assert(
      fc.property(portArb(), port => {
        ports.push(port);
      })
    );
    expect(ports).toEqual(expect.arrayContaining([1, 80, 443, 65535]));
  });

  it('qngk6rrwe7 port(exclude=80) property values excludes 80 and includes special ports', () => {
    const ports: number[] = [];
    fc.assert(
      fc.property(portArb({ exclude: 80 }), port => {
        ports.push(port);
      })
    );
    expect(ports).not.toContain(80);
    expect(ports).toEqual(expect.arrayContaining([1, 443, 65535]));
  });

  it('hn8rgs26fy port(exclude=443) property values excludes 443 and includes special ports', () => {
    const ports: number[] = [];
    fc.assert(
      fc.property(portArb({ exclude: 443 }), port => {
        ports.push(port);
      })
    );
    expect(ports).not.toContain(443);
    expect(ports).toEqual(expect.arrayContaining([1, 80, 65535]));
  });

  it('xp26by3wyj schemaName property values include special schema names', () => {
    const schemaNames: string[] = [];
    fc.assert(
      fc.property(schemaNameArb(), schemaName => {
        schemaNames.push(schemaName);
      })
    );
    expect(schemaNames).toEqual(expect.arrayContaining(['public']));
  });

  it('jrstfzvdh7 invalidPort property values include special invalid ports', () => {
    const ports: number[] = [];
    fc.assert(
      fc.property(invalidPortArb(), invalidPort => {
        ports.push(invalidPort);
      })
    );
    expect(ports).toEqual(expect.arrayContaining([-1, 0, 65536]));
  });

  it('aj3drgyvty projectId property values include percent-encoded dots', () => {
    const projectIds: string[] = [];
    fc.assert(
      fc.property(projectIdArb(), projectId => {
        projectIds.push(projectId);
      })
    );
    expect(projectIds).toEqual(
      expect.arrayContaining(['%2e', '%2E', '%2e%2e', '%2E%2E'])
    );
  });

  it('za6248p93z serviceId property values include percent-encoded dots', () => {
    const serviceIds: string[] = [];
    fc.assert(
      fc.property(serviceIdArb(), serviceId => {
        serviceIds.push(serviceId);
      })
    );
    expect(serviceIds).toEqual(
      expect.arrayContaining(['%2e', '%2E', '%2e%2e', '%2E%2E'])
    );
  });

  it('fdky7x2khk location property values include percent-encoded dots', () => {
    const locations: string[] = [];
    fc.assert(
      fc.property(locationArb(), location => {
        locations.push(location);
      })
    );
    expect(locations).toEqual(
      expect.arrayContaining(['%2e', '%2E', '%2e%2e', '%2E%2E'])
    );
  });

  it('wrn2hzbf6e invalidHost property values cover all invalid host categories', () => {
    const hosts: string[] = [];
    fc.assert(
      fc.property(invalidHostArb(), invalidHost => {
        hosts.push(invalidHost);
      })
    );
    expect(
      hosts.some(item => /^$/.test(item)),
      'hosts matches /^$/'
    ).toBe(true);
    expect(
      hosts.some(item => /^\s+$/.test(item)),
      'hosts matches /^\\s+$/'
    ).toBe(true);
    expect(
      hosts.some(item => item.includes('..')),
      'hosts contains ".."'
    ).toBe(true);
    expect(
      hosts.some(item => /^\./.test(item)),
      'hosts matches /^\\./'
    ).toBe(true);
    expect(
      hosts.some(item => /^https?:\/\//.test(item)),
      'hosts matches /^https?:\\/\\//'
    ).toBe(true);
    expect(
      hosts.some(item => item.includes('@')),
      'hosts contains "@"'
    ).toBe(true);
    expect(
      hosts.some(item => /:\d+$/.test(item)),
      'hosts matches /:\\d+$/'
    ).toBe(true);
    expect(
      hosts.some(item => item.includes('/')),
      'hosts contains "/"'
    ).toBe(true);
    expect(
      hosts.some(item => item.includes('?')),
      'hosts contains "?"'
    ).toBe(true);
    expect(
      hosts.some(item => item.includes('#')),
      'hosts contains "#"'
    ).toBe(true);
    expect(
      hosts.some(item => item.includes('%')),
      'hosts contains "%"'
    ).toBe(true);
    expect(
      hosts.some(item => item.includes(' ')),
      'hosts contains " "'
    ).toBe(true);
  });
});
