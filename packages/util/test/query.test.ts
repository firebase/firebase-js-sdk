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
import { querystringDecode } from '../src/query';

describe('querystringDecode()', () => {
  it('keeps malformed percent escapes as they are', () => {
    expect(querystringDecode('?a=50%off&b=%20')).to.deep.equal({
      a: '50%off',
      b: ' '
    });
  });

  it('decodes a parameter without a value to an empty string', () => {
    expect(querystringDecode('?flag&b=1')).to.deep.equal({ flag: '', b: '1' });
  });
});
