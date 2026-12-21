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

import { _enableRealtimePipeline } from '../../../src/api/pipeline_impl';
import { toEvaluable } from '../../../src/core/expressions';
import { toCorePipeline } from '../../../src/core/pipeline-util';
import {
  registerExpressionEvaluator,
  runPipeline
} from '../../../src/core/pipeline_run';
import { field } from '../../../src/lite-api/expressions';
import { newTestFirestore } from '../../util/api_helpers';
import { doc } from '../../util/helpers';

describe('_enableRealtimePipeline()', () => {
  // Test files share modules in the browser: don't leave a fake evaluator behind.
  afterEach(() => {
    registerExpressionEvaluator(toEvaluable);
  });

  it('registers the evaluator for local pipelines', () => {
    const db = newTestFirestore();
    const alice = doc('users/alice', 1000, { name: 'alice' });
    const bob = doc('users/bob', 1000, { name: 'bob' });
    const run = (): unknown =>
      runPipeline(
        toCorePipeline(
          db.pipeline().collection('/users').where(field('name').like('al%'))
        ),
        [alice, bob]
      );

    registerExpressionEvaluator(() => {
      throw new Error('not enabled');
    });
    expect(run).toThrow('not enabled');

    _enableRealtimePipeline(db);
    expect(run()).toEqual([alice]);
  });
});
