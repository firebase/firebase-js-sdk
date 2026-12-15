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

import { wordRegExp } from './word_regexp';

describe('wordRegExp', () => {
  it('matches alphanumeric words case-sensitively on word boundaries', () => {
    const re = wordRegExp('serviceId');
    expect('serviceId must not be empty.').toMatch(re);
    expect('Invalid "serviceId" value.').toMatch(re);
    expect('Invalid serviceId: empty').toMatch(re);
    expect('ServiceId must not be empty.').not.toMatch(re);
    expect('myServiceId is invalid.').not.toMatch(re);
    expect('serviceId2 is invalid.').not.toMatch(re);
  });

  it("matches alphanumeric words case-insensitively when flags is 'i'", () => {
    const re = wordRegExp('empty', 'i');
    expect('serviceId must not be empty.').toMatch(re);
    expect('Empty serviceId is invalid.').toMatch(re);
    expect('EMPTY').toMatch(re);
    expect('nonempty').not.toMatch(re);
    expect('emptiness').not.toMatch(re);
  });

  it('matches standalone dot-segment tokens without false positives on sentence periods or longer dot runs', () => {
    const singleDot = wordRegExp('.');
    expect('serviceId must not be ".".').toMatch(singleDot);
    expect("serviceId must not be '.'.").toMatch(singleDot);
    expect('serviceId must not be `.`.').toMatch(singleDot);
    expect('serviceId cannot be .').toMatch(singleDot);
    expect('. is not allowed').toMatch(singleDot);
    expect('serviceId must not be empty.').not.toMatch(singleDot);
    expect('Invalid "serviceId".').not.toMatch(singleDot);
    expect('serviceId must not be "..".').not.toMatch(singleDot);
    expect('a.b').not.toMatch(singleDot);

    const doubleDot = wordRegExp('..');
    expect('serviceId must not be "..".').toMatch(doubleDot);
    expect("serviceId must not be '..'.").toMatch(doubleDot);
    expect('serviceId cannot be ..').toMatch(doubleDot);
    expect('serviceId must not be ".".').not.toMatch(doubleDot);
    expect('serviceId must not be "...".').not.toMatch(doubleDot);
    expect('a..b').not.toMatch(doubleDot);
  });

  it('matches negative numbers with independent left/right boundaries', () => {
    const re = wordRegExp('-1');
    expect(
      'Port must be a valid integer between 1 and 65535 if provided. Received: -1.'
    ).toMatch(re);
    expect('-1').toMatch(re);
    expect("'-1'").toMatch(re);
    expect('"-1"').toMatch(re);
    expect('`-1`').toMatch(re);
    expect('Received: -10.').not.toMatch(re);
    expect('foo-1').not.toMatch(re);
    expect('--1').not.toMatch(re);
  });

  it('throws on an empty word', () => {
    expect(() => wordRegExp('')).toThrow('word must not be empty');
  });

  it("matches any string on an empty word when onEmpty is 'skip'", () => {
    const re = wordRegExp('', { onEmpty: 'skip' });
    expect('Invalid host: "".').toMatch(re);
    expect('').toMatch(re);

    const reCaseInsensitive = wordRegExp('', { flags: 'i', onEmpty: 'skip' });
    expect('Invalid host: "".').toMatch(reCaseInsensitive);
    expect('').toMatch(reCaseInsensitive);
  });

  it("still applies word boundaries and flags when onEmpty is 'skip' and word is non-empty", () => {
    const re = wordRegExp('host', { flags: 'i', onEmpty: 'skip' });
    expect('Host').toMatch(re);
    expect('Invalid Host value').toMatch(re);
    expect('hosted').not.toMatch(re);
  });
});
