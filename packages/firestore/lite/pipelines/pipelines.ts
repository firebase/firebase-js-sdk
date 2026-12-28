/**
 * Firestore Lite Pipelines
 *
 * @remarks Firestore Lite is a small online-only SDK that allows read
 * and write access to your Firestore database. All operations connect
 * directly to the backend, and `onSnapshot()` APIs are not supported.
 * Several helpers exported from `'firebase/firestore/lite/pipelines'` (such as `and`, `or`, `sum`,
 * `average`, and `count`) share names with classic query helpers in `'firebase/firestore/lite'`;
 * alias colliding symbols when importing both in the same file. Execute pipelines with
 * `execute(pipeline)` and read rows from `snapshot.results`. Under Firestore Security Rules, place
 * rules-required `.where()` filters before document-modifying stages (`addFields`, `select`,
 * `replaceWith`, `unnest`, `aggregate`, `findNearest`).
 * @packageDocumentation
 */
/**
 * @license
 * Copyright 2025 Google LLC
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

// External exports: ./index
// These external exports will be stripped from the dist/pipelines.d.ts file
// by the prune-dts script, in order to reduce type duplication. However, these
// types need to be exported here to ensure that api-extractor behaves
// correctly. If a type from api.ts is missing from this export, then
// api-extractor may rename it with a suffix `_#`, e.g. `YourType_2`.
export {
  Timestamp,
  DocumentReference,
  VectorValue,
  GeoPoint,
  FieldPath,
  DocumentData,
  Query,
  Firestore,
  FirestoreDataConverter,
  WithFieldValue,
  PartialWithFieldValue,
  SetOptions,
  QueryDocumentSnapshot,
  Primitive,
  FieldValue,
  Bytes
} from '../index';

export {
  PipelineSource,
  subcollection
} from '../../src/lite-api/pipeline-source';

export { OneOf } from '../../src/util/types';

export {
  PipelineResult,
  PipelineSnapshot
} from '../../src/lite-api/pipeline-result';

export { Pipeline } from '../../src/lite-api/pipeline';

export { execute } from '../../src/lite-api/pipeline_impl';

export { PipelineExecuteOptions } from '../../src/lite-api/pipeline_options';

export {
  StageOptions,
  CollectionStageOptions,
  CollectionGroupStageOptions,
  SubcollectionStageOptions,
  DatabaseStageOptions,
  DocumentsStageOptions,
  AddFieldsStageOptions,
  RemoveFieldsStageOptions,
  DefineStageOptions,
  DeleteStageOptions,
  SelectStageOptions,
  WhereStageOptions,
  OffsetStageOptions,
  LimitStageOptions,
  DistinctStageOptions,
  AggregateStageOptions,
  FindNearestStageOptions,
  InsertStageOptions,
  LiteralsStageOptions,
  ReplaceWithStageOptions,
  SampleStageOptions,
  UnionStageOptions,
  UnnestStageOptions,
  UpdateStageOptions,
  UpsertStageOptions,
  SortStageOptions,
  SearchStageOptions,
  AddWindowFieldsStageOptions,
  WindowSpec,
  DocumentWindowFrame,
  RangeWindowFrame
  // TODO(search) export with backend support
  // QueryEnhancement
} from '../../src/lite-api/stage_options';

export {
  Expression,
  field,
  and,
  constant,
  add,
  subtract,
  multiply,
  average,
  substring,
  count,
  mapMerge,
  mapRemove,
  ifError,
  isAbsent,
  isError,
  or,
  divide,
  map,
  mod,
  documentId,
  parent,
  equal,
  notEqual,
  lessThan,
  countIf,
  lessThanOrEqual,
  greaterThan,
  greaterThanOrEqual,
  array,
  arrayConcat,
  arrayContains,
  arrayContainsAny,
  arrayContainsAll,
  arrayFilter,
  arrayFirst,
  arrayFirstN,
  arrayTransform,
  arrayTransformWithIndex,
  arrayGet,
  arraySlice,
  arrayIndexOf,
  arrayIndexOfAll,
  arrayLast,
  arrayLastIndexOf,
  arrayLastN,
  arrayLength,
  arrayMaximum,
  arrayMaximumN,
  arrayMinimum,
  arrayMinimumN,
  equalAny,
  notEqualAny,
  xor,
  nor,
  switchOn,
  conditional,
  not,
  logicalMaximum,
  logicalMinimum,
  exists,
  reverse,
  byteLength,
  charLength,
  like,
  regexContains,
  regexFind,
  regexFindAll,
  regexMatch,
  stringContains,
  startsWith,
  endsWith,
  toLower,
  toUpper,
  trim,
  ltrim,
  rtrim,
  type,
  isType,
  stringConcat,
  stringIndexOf,
  stringRepeat,
  stringReplaceAll,
  stringReplaceOne,
  mapGet,
  mapSet,
  mapKeys,
  mapValues,
  mapEntries,
  countAll,
  minimum,
  maximum,
  first,
  last,
  arrayAgg,
  arrayAggDistinct,
  cosineDistance,
  dotProduct,
  euclideanDistance,
  vectorLength,
  unixMicrosToTimestamp,
  timestampToUnixMicros,
  unixMillisToTimestamp,
  timestampToUnixMillis,
  unixSecondsToTimestamp,
  timestampToUnixSeconds,
  timestampAdd,
  timestampSubtract,
  timestampDiff,
  ascending,
  descending,
  abs,
  sum,
  countDistinct,
  ceil,
  floor,
  exp,
  pow,
  rand,
  round,
  collectionId,
  ln,
  log,
  sqrt,
  trunc,
  stringReverse,
  log10,
  concat,
  currentTimestamp,
  ifAbsent,
  ifNull,
  coalesce,
  join,
  length,
  arraySum,
  split,
  timestampTruncate,
  variable,
  currentDocument,
  timestampExtract,
  // snippet,
  // SnippetOptions,
  score,
  // matches,
  documentMatches,
  geoDistance,
  AliasedExpression,
  Field,
  Constant,
  FunctionExpression,
  Ordering,
  ExpressionType,
  AliasedAggregate,
  Selectable,
  BooleanExpression,
  AggregateFunction,
  WindowFunction,
  AliasedWindowFunction,
  rank,
  TimeGranularity,
  TimePart,
  TimeUnit
} from '../../src/lite-api/expressions';
