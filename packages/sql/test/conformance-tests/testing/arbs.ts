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

const INVALID_HOST_CHARS = [
  '/',
  '?',
  '#',
  '@',
  '\\',
  '%',
  ' ',
  '\t',
  '\n',
  '\r',
  '\x00',
  '<',
  '>',
  '|',
  '^'
] as const;

const INVALID_IPV6_CHARS = [
  'g',
  'z',
  ' ',
  '/',
  '?',
  '#',
  '@',
  '%',
  '!'
] as const;

const ASCII_WHITESPACE_CHARS = [' ', '\t', '\n', '\r'] as const;

type HostTransform = (host: string) => Arbitrary<string>;

function injectInvalidChars(host: string): Arbitrary<string> {
  const charArb = fc.constantFrom(...INVALID_HOST_CHARS);
  const maxEdits = Math.max(1, host.length);
  return fc.oneof(
    fc
      .tuple(
        fc.shuffledSubarray(
          Array.from({ length: host.length }, (_, i) => i),
          { minLength: 1 }
        ),
        fc.array(charArb, { minLength: maxEdits, maxLength: maxEdits })
      )
      .map(([indices, chars]) => {
        const out = [...host];
        for (let i = 0; i < indices.length; i++) {
          out[indices[i]] = chars[i];
        }
        return out.join('');
      }),
    fc
      .array(fc.tuple(fc.integer({ min: 0, max: host.length }), charArb), {
        minLength: 1,
        maxLength: maxEdits
      })
      .map(insertions => {
        const sorted = [...insertions].sort((a, b) => b[0] - a[0]);
        const out = [...host];
        for (const [idx, ch] of sorted) {
          out.splice(idx, 0, ch);
        }
        return out.join('');
      })
  );
}

function injectConsecutiveDots(host: string): Arbitrary<string> {
  const dotIndices: number[] = [];
  for (let i = 0; i < host.length; i++) {
    if (host[i] === '.') {
      dotIndices.push(i);
    }
  }

  const leadingDotArb = fc.oneof(
    fc.constant(`.${host}`),
    fc
      .integer({ min: 1, max: host.length })
      .map(count => '.'.repeat(count) + host.slice(count))
  );

  const consecutiveDotArb =
    dotIndices.length > 0
      ? fc.constantFrom(...dotIndices).chain(dotIdx => {
          const maxAfter = Math.max(1, host.length - dotIdx - 1);
          return fc.oneof(
            fc
              .integer({ min: 1, max: 3 })
              .map(
                extra =>
                  host.slice(0, dotIdx) +
                  '.'.repeat(extra + 1) +
                  host.slice(dotIdx + 1)
              ),
            fc.integer({ min: 1, max: maxAfter }).map(count => {
              const start = Math.min(dotIdx + 1, host.length);
              const end = Math.min(start + count, host.length);
              return (
                host.slice(0, start) +
                '.'.repeat(Math.max(1, end - start)) +
                host.slice(end)
              );
            })
          );
        })
      : fc
          .integer({ min: 2, max: Math.max(2, host.length) })
          .map(count => '.'.repeat(count) + host.slice(count));

  return fc.oneof(
    { weight: 1, arbitrary: leadingDotArb },
    { weight: 1, arbitrary: consecutiveDotArb }
  );
}

function prependSchemeOrUserinfo(host: string): Arbitrary<string> {
  const schemeArb = fc.oneof(
    { weight: 2, arbitrary: fc.constant('http://') },
    { weight: 2, arbitrary: fc.constant('https://') },
    { weight: 1, arbitrary: fc.constant('ftp://') }
  );
  const userinfoArb = fc.constantFrom('user@', 'user:pass@');
  return fc.oneof(
    { weight: 2, arbitrary: schemeArb.map(scheme => `${scheme}${host}`) },
    { weight: 2, arbitrary: userinfoArb.map(userinfo => `${userinfo}${host}`) },
    {
      weight: 2,
      arbitrary: fc
        .tuple(schemeArb, userinfoArb)
        .map(([scheme, userinfo]) => `${scheme}${userinfo}${host}`)
    }
  );
}

function appendPortOrPath(host: string): Arbitrary<string> {
  const suffixArb = fc.oneof(
    fc.constant('/path'),
    fc.constant('?query=1'),
    fc.constant('#fragment'),
    fc.constant('/path?query=1'),
    fc.constant('/path#fragment'),
    fc.constant('?query=1#fragment'),
    fc.constant('/path?query=1#fragment')
  );
  return fc.oneof(
    { weight: 2, arbitrary: portArb().map(port => `${host}:${port}`) },
    { weight: 2, arbitrary: suffixArb.map(suffix => `${host}${suffix}`) },
    {
      weight: 1,
      arbitrary: fc
        .tuple(portArb(), suffixArb)
        .map(([port, suffix]) => `${host}:${port}${suffix}`)
    }
  );
}

function malformedIpv6Arb(): Arbitrary<string> {
  return fc.oneof(
    fc.ipV6(),
    fc.ipV6().map(ip => `${ip}]`),
    fc.ipV6().map(ip => `[${ip}`),
    fc
      .tuple(fc.ipV6(), fc.constantFrom(...INVALID_IPV6_CHARS))
      .chain(([ip, badChar]) =>
        fc
          .integer({ min: 0, max: ip.length })
          .map(idx => `[${ip.slice(0, idx)}${badChar}${ip.slice(idx)}]`)
      )
  );
}

function emptyOrWhitespaceArb(): Arbitrary<string> {
  return fc.oneof(
    { weight: 1, arbitrary: fc.constant('') },
    {
      weight: 1,
      arbitrary: fc
        .array(fc.constantFrom(...ASCII_WHITESPACE_CHARS), {
          minLength: 1,
          maxLength: 8
        })
        .map(chars => chars.join(''))
    }
  );
}

const ALL_HOST_TRANSFORMS: readonly HostTransform[] = [
  injectInvalidChars,
  injectConsecutiveDots,
  prependSchemeOrUserinfo,
  appendPortOrPath
];

function validNonIpv6BaseHostArb(): Arbitrary<string> {
  return fc.oneof(
    { weight: 3, arbitrary: fc.domain() },
    { weight: 1, arbitrary: fc.ipV4() }
  );
}

function validBaseHostArb(): Arbitrary<string> {
  return fc.oneof(
    { weight: 5, arbitrary: fc.domain() },
    { weight: 2, arbitrary: fc.ipV4() },
    { weight: 2, arbitrary: fc.ipV6().map(ip => `[${ip}]`) }
  );
}

function mutatedHostArb(): Arbitrary<string> {
  return fc
    .shuffledSubarray([...ALL_HOST_TRANSFORMS], { minLength: 1 })
    .chain(transforms => {
      const baseArb = transforms.includes(injectConsecutiveDots)
        ? validNonIpv6BaseHostArb()
        : validBaseHostArb();
      return baseArb.chain(base =>
        transforms.reduce<Arbitrary<string>>(
          (acc, transform) => acc.chain(transform),
          fc.constant(base)
        )
      );
    });
}

export function invalidHostArb(): Arbitrary<string> {
  return fc.oneof(
    { weight: 7, arbitrary: mutatedHostArb() },
    { weight: 2, arbitrary: emptyOrWhitespaceArb() },
    { weight: 1, arbitrary: malformedIpv6Arb() }
  );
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
