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

export interface WordRegExpOptions {
  flags?: 'i' | undefined;
  onEmpty?: 'skip' | undefined;
}

export function wordRegExp(
  word: string,
  options?: 'i' | Readonly<WordRegExpOptions> | undefined
): RegExp {
  const flags = typeof options === 'string' ? options : options?.flags;
  const onEmpty = typeof options === 'string' ? undefined : options?.onEmpty;
  if (word.length === 0) {
    if (onEmpty === 'skip') {
      return /.*/;
    }
    throw new Error('word must not be empty');
  }
  // @ts-expect-error -- RegExp.escape is available at runtime but missing from TypeScript 5.5 lib types.
  const escaped: string = RegExp.escape(word);
  const startsWithWordChar = /^\w/.test(word);
  const endsWithWordChar = /\w$/.test(word);
  if (startsWithWordChar && endsWithWordChar) {
    return new RegExp(`\\b${escaped}\\b`, flags);
  }
  const leftBoundary = startsWithWordChar ? '\\b' : '(?:^|\\s)';
  const rightBoundary = endsWithWordChar ? '\\b' : '(?=$|\\s)';
  return new RegExp(
    `(?:${leftBoundary}${escaped}${rightBoundary}|'${escaped}'|"${escaped}"|\`${escaped}\`)`,
    flags
  );
}
