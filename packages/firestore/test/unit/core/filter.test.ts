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

import {
  compositeFilterIsConjunction,
  compositeFilterIsDisjunction,
  compositeFilterIsFlat,
  compositeFilterIsFlatConjunction,
  FieldFilter,
  Operator
} from '../../../src/core/filter';
import { canonifyQuery, queryMatches } from '../../../src/core/query';
import { ObjectValue } from '../../../src/model/object_value';
import {
  andFilter,
  doc,
  field,
  filter,
  orFilter,
  query
} from '../../util/helpers';

describe('FieldFilter', () => {
  it('exposes field filter members', () => {
    const f = filter('foo', '==', 'bar');

    expect(f.field.toString()).toBe('foo');
    expect(f.value.stringValue).toBe('bar');
    expect(f.op).toBe(Operator.EQUAL);
  });
});

describe('FieldFilter matching', () => {
  const intDoc = doc(
    'collection/1',
    0,
    new ObjectValue({
      mapValue: {
        fields: {
          v: { integerValue: 1 },
          a: { arrayValue: { values: [{ integerValue: 1 }] } }
        }
      }
    })
  );
  const doubleDoc = doc(
    'collection/2',
    0,
    new ObjectValue({
      mapValue: {
        fields: {
          v: { doubleValue: 1 },
          a: { arrayValue: { values: [{ doubleValue: 1 }] } }
        }
      }
    })
  );

  it('matches integer and double values in equality filters', () => {
    // The document stores 1 as an integer, but the query compares against the
    // double 1.0, which the backend treats as equal.
    const doubleIn = FieldFilter.create(field('v'), Operator.IN, {
      arrayValue: { values: [{ doubleValue: 1 }] }
    });
    const doubleArrayContains = FieldFilter.create(
      field('a'),
      Operator.ARRAY_CONTAINS,
      { doubleValue: 1 }
    );
    const doubleArrayContainsAny = FieldFilter.create(
      field('a'),
      Operator.ARRAY_CONTAINS_ANY,
      { arrayValue: { values: [{ doubleValue: 1 }] } }
    );
    const doubleNotIn = FieldFilter.create(field('v'), Operator.NOT_IN, {
      arrayValue: { values: [{ doubleValue: 1 }] }
    });

    expect(queryMatches(query('collection', doubleIn), intDoc)).toBe(true);
    expect(queryMatches(query('collection', doubleArrayContains), intDoc)).toBe(
      true
    );
    expect(
      queryMatches(query('collection', doubleArrayContainsAny), intDoc)
    ).toBe(true);
    expect(queryMatches(query('collection', doubleNotIn), intDoc)).toBe(false);

    // The reverse also holds: a document that stores 1 as a double matches an
    // integer query value.
    expect(
      queryMatches(query('collection', filter('v', 'in', [1])), doubleDoc)
    ).toBe(true);
    expect(
      queryMatches(
        query('collection', filter('a', 'array-contains', 1)),
        doubleDoc
      )
    ).toBe(true);
  });

  it('matches 0 and -0 in equality filters', () => {
    const negativeZeroDoc = doc(
      'collection/1',
      0,
      new ObjectValue({
        mapValue: { fields: { v: { doubleValue: -0 } } }
      })
    );

    expect(
      queryMatches(query('collection', filter('v', 'in', [0])), negativeZeroDoc)
    ).toBe(true);
  });

  it('does not match NaN in range filters', () => {
    const nanDoc = doc('collection/1', 0, { v: NaN });
    const numberDoc = doc('collection/2', 0, { v: 1 });

    expect(
      queryMatches(query('collection', filter('v', '<=', 5)), nanDoc)
    ).toBe(false);
    expect(queryMatches(query('collection', filter('v', '<', 5)), nanDoc)).toBe(
      false
    );
    expect(
      queryMatches(query('collection', filter('v', '>=', 5)), nanDoc)
    ).toBe(false);
    expect(queryMatches(query('collection', filter('v', '>', 5)), nanDoc)).toBe(
      false
    );

    // A NaN query value does not match any number either.
    expect(
      queryMatches(query('collection', filter('v', '<=', NaN)), numberDoc)
    ).toBe(false);

    // `==` still matches NaN, but the value-list filters never do, matching
    // the backend.
    expect(
      queryMatches(query('collection', filter('v', '==', NaN)), nanDoc)
    ).toBe(true);
    expect(
      queryMatches(query('collection', filter('v', 'in', [NaN])), nanDoc)
    ).toBe(false);
  });
});

describe('CompositeFilter', () => {
  let a: FieldFilter;
  let b: FieldFilter;
  let c: FieldFilter;
  let d: FieldFilter;

  function nameFilter(name: string): FieldFilter {
    return filter('name', '==', name);
  }

  beforeEach(async () => {
    a = nameFilter('A');
    b = nameFilter('B');
    c = nameFilter('C');
    d = nameFilter('D');
  });

  it('exposes composite filter members for AND filter', () => {
    const f = andFilter(a, b, c);

    expect(compositeFilterIsConjunction(f)).toBe(true);
    expect(f.getFilters()).toEqual([a, b, c]);
  });

  it('exposes composite filter members for OR filter', () => {
    const f = orFilter(a, b, c);

    expect(compositeFilterIsDisjunction(f)).toBe(true);
    expect(f.getFilters()).toEqual([a, b, c]);
  });

  it('has working composite filter nested checks', () => {
    const andFilter1 = andFilter(a, b, c);
    expect(compositeFilterIsFlat(andFilter1)).toBe(true);
    expect(compositeFilterIsConjunction(andFilter1)).toBe(true);
    expect(compositeFilterIsDisjunction(andFilter1)).toBe(false);
    expect(compositeFilterIsFlatConjunction(andFilter1)).toBe(true);

    const orFilter1 = orFilter(a, b, c);
    expect(compositeFilterIsConjunction(orFilter1)).toBe(false);
    expect(compositeFilterIsDisjunction(orFilter1)).toBe(true);
    expect(compositeFilterIsFlat(orFilter1)).toBe(true);
    expect(compositeFilterIsFlatConjunction(orFilter1)).toBe(false);

    const andFilter2 = andFilter(d, andFilter1);
    expect(compositeFilterIsConjunction(andFilter2)).toBe(true);
    expect(compositeFilterIsDisjunction(andFilter2)).toBe(false);
    expect(compositeFilterIsFlat(andFilter2)).toBe(false);
    expect(compositeFilterIsFlatConjunction(andFilter2)).toBe(false);

    const orFilter2 = orFilter(d, andFilter1);
    expect(compositeFilterIsConjunction(orFilter2)).toBe(false);
    expect(compositeFilterIsDisjunction(orFilter2)).toBe(true);
    expect(compositeFilterIsFlat(orFilter2)).toBe(false);
    expect(compositeFilterIsFlatConjunction(orFilter2)).toBe(false);
  });

  it('computes canonical id of flat conjunctions', () => {
    const query1 = query('col', a, b, c);
    const query2 = query('col', andFilter(a, b, c));
    expect(canonifyQuery(query1)).toBe(canonifyQuery(query2));
  });
});
