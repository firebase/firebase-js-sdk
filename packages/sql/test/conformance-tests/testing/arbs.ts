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

import fc, { type Arbitrary } from 'fast-check';

import type { ServiceConfig } from '../../../src/core/serviceConfig';

export function pathSegmentArb(): Arbitrary<string> {
  return fc
    .oneof(
      { weight: 3, arbitrary: fc.string({ minLength: 1 }) },
      { weight: 3, arbitrary: fc.string({ minLength: 1, unit: 'grapheme' }) },
      { weight: 1, arbitrary: fc.constant('%2e') },
      { weight: 1, arbitrary: fc.constant('%2E') },
      { weight: 1, arbitrary: fc.constant('%2e%2e') },
      { weight: 1, arbitrary: fc.constant('%2E%2E') }
    )
    .filter(s => s !== '.' && s !== '..');
}

export function projectIdArb(): Arbitrary<string> {
  return pathSegmentArb();
}

export function schemaNameArb(): Arbitrary<string> {
  return fc.oneof(
    {
      weight: 10,
      arbitrary: fc
        .string({ minLength: 1 })
        .filter(s => s.length > 0 && s.trim() === s)
    },
    { weight: 1, arbitrary: fc.constant('public') }
  );
}

export function serviceIdArb(): Arbitrary<string> {
  return pathSegmentArb();
}

export function locationArb(): Arbitrary<string> {
  return pathSegmentArb();
}

export interface Host {
  value: string;
  canonicalValue: string;
}

export function hostArb(): Arbitrary<Host> {
  return fc.oneof(
    {
      weight: 5,
      arbitrary: fc
        .domain()
        .map(value => ({ value, canonicalValue: value.toLowerCase() }))
    },
    {
      weight: 3,
      arbitrary: fc.ipV4().map(value => ({ value, canonicalValue: value }))
    },
    {
      weight: 2,
      arbitrary: fc.ipV6().map(ip => {
        const value = `[${ip}]`;
        return { value, canonicalValue: new URL(`https://${value}`).hostname };
      })
    },
    {
      weight: 1,
      arbitrary: fc.constant({
        value: 'localhost',
        canonicalValue: 'localhost'
      })
    },
    {
      weight: 1,
      arbitrary: fc.constant({
        value: 'firebasedataconnect.googleapis.com',
        canonicalValue: 'firebasedataconnect.googleapis.com'
      })
    }
  );
}

function isInvalidHost(host: string): boolean {
  const placeholder =
    host === 'placeholder.invalid'
      ? 'placeholder2.invalid'
      : 'placeholder.invalid';
  const url = new URL(`https://${placeholder}`);
  url.hostname = host;
  return url.hostname === placeholder || url.hostname === '';
}

export function invalidHostArb(): Arbitrary<string> {
  return fc
    .oneof(
      { weight: 1, arbitrary: fc.constant('') },
      { weight: 1, arbitrary: fc.constant('   ') },
      { weight: 1, arbitrary: fc.constant('bad host') },
      { weight: 1, arbitrary: fc.constant('http://example.com') },
      { weight: 1, arbitrary: fc.constant('example.com:8080') },
      { weight: 1, arbitrary: fc.constant('user@example.com') },
      { weight: 1, arbitrary: fc.constant('::1') },
      { weight: 1, arbitrary: fc.constant('[::1') },
      {
        weight: 1,
        arbitrary: fc
          .tuple(fc.domain(), portArb())
          .map(([domain, port]) => `${domain}:${port}`)
      },
      {
        weight: 1,
        arbitrary: fc
          .tuple(fc.constantFrom('http://', 'https://'), fc.domain())
          .map(([scheme, domain]) => `${scheme}${domain}`)
      },
      {
        weight: 1,
        arbitrary: fc.oneof(
          fc.ipV6(),
          fc.tuple(fc.domain(), fc.domain()).map(([a, b]) => `${a} ${b}`)
        )
      }
    )
    .filter(isInvalidHost);
}

export interface PortArbParameters {
  exclude: number | undefined;
}

export function portArb(
  parameters?: Readonly<Partial<PortArbParameters>>
): Arbitrary<number> {
  const exclude = parameters?.exclude;
  const weightedArbs: Array<{ weight: number; arbitrary: Arbitrary<number> }> =
    [{ weight: 6, arbitrary: fc.integer({ min: 1, max: 65535 }) }];
  for (const specialPort of [1, 80, 443, 65535]) {
    if (exclude !== specialPort) {
      weightedArbs.push({ weight: 1, arbitrary: fc.constant(specialPort) });
    }
  }
  const arb = fc.oneof(...weightedArbs);
  return exclude !== undefined ? arb.filter(port => port !== exclude) : arb;
}

export function invalidPortArb(): Arbitrary<number> {
  return fc.oneof(
    { weight: 5, arbitrary: fc.integer({ max: -2 }) },
    { weight: 5, arbitrary: fc.integer({ min: 65537 }) },
    { weight: 1, arbitrary: fc.constant(-1) },
    { weight: 1, arbitrary: fc.constant(0) },
    { weight: 1, arbitrary: fc.constant(65536) }
  );
}

export type ServiceConfigArbs = {
  [K in keyof Required<ServiceConfig>]: Arbitrary<ServiceConfig[K]>;
};

export function serviceConfigArb(
  arbs?: Partial<ServiceConfigArbs> | undefined
): Arbitrary<ServiceConfig> {
  const model: ServiceConfigArbs = {
    serviceId: arbs?.serviceId ?? serviceIdArb(),
    location: arbs?.location ?? locationArb(),
    schemaName:
      arbs?.schemaName ??
      fc.option(schemaNameArb(), { nil: undefined, freq: 10 }),
    host:
      arbs?.host ??
      fc.option(
        hostArb().map(h => h.value),
        { nil: undefined, freq: 10 }
      ),
    port: arbs?.port ?? fc.option(portArb(), { nil: undefined, freq: 10 }),
    sslEnabled:
      arbs?.sslEnabled ?? fc.option(fc.boolean(), { nil: undefined, freq: 10 })
  };

  const requiredKeys: Array<keyof ServiceConfigArbs> = [
    'serviceId',
    'location'
  ];
  if (arbs?.schemaName !== undefined) {
    requiredKeys.push('schemaName');
  }
  if (arbs?.host !== undefined) {
    requiredKeys.push('host');
  }
  if (arbs?.port !== undefined) {
    requiredKeys.push('port');
  }
  if (arbs?.sslEnabled !== undefined) {
    requiredKeys.push('sslEnabled');
  }

  return fc.record(model, { requiredKeys });
}
