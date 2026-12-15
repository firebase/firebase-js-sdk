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

import { Code, FirebaseSqlError, FirebaseSqlErrorCategory } from './error';
import {
  copyServiceConfig,
  ServiceConfig,
  validateServiceConfig
} from './serviceConfig';

describe('ServiceConfig', () => {
  const baseServiceConfig: ServiceConfig = {
    serviceId: 'my-service',
    location: 'us-central1'
  };

  describe('copyServiceConfig', () => {
    it('returns an isolated defensive clone of minimal and full ServiceConfig', () => {
      const minimalCopy = copyServiceConfig(baseServiceConfig);
      expect(minimalCopy).toEqual(baseServiceConfig);
      expect(minimalCopy).not.toBe(baseServiceConfig);

      const original: ServiceConfig = {
        serviceId: 'my-service',
        location: 'us-central1',
        schemaName: 'custom',
        host: '127.0.0.1',
        port: 5432,
        sslEnabled: false
      };

      const serviceConfigCopy = copyServiceConfig(original);
      expect(serviceConfigCopy).toEqual(original);
      expect(serviceConfigCopy).not.toBe(original);

      original.serviceId = 'mutated-service';
      original.schemaName = 'mutated-schema';
      original.port = 9999;

      expect(serviceConfigCopy.serviceId).toBe('my-service');
      expect(serviceConfigCopy.schemaName).toBe('custom');
      expect(serviceConfigCopy.port).toBe(5432);
    });
  });

  describe('validateServiceConfig', () => {
    it('returns a frozen defensive copy of valid ServiceConfig', () => {
      const input: ServiceConfig = {
        serviceId: 'svc-1',
        location: 'europe-west1',
        schemaName: 'app_data',
        host: 'localhost',
        port: 8080,
        sslEnabled: false
      };

      const validated = validateServiceConfig(input);
      expect(validated).toEqual(input);
      expect(validated).not.toBe(input);
      expect(Object.isFrozen(validated)).toBe(true);

      input.schemaName = 'mutated';
      expect(validated.schemaName).toBe('app_data');
    });

    it.each([
      'localhost',
      '127.0.0.1',
      '[::1]',
      'placeholder.invalid',
      'firebasedataconnect.googleapis.com'
    ])('accepts valid host %j', host => {
      const validated = validateServiceConfig({
        ...baseServiceConfig,
        host
      });
      expect(validated.host).toBe(host);
    });

    it.each([
      ['empty string', ''],
      ['spaces only', '   '],
      ['tab character', 'exa\tmple.com'],
      ['newline character', 'exa\nmple.com'],
      ['carriage return', 'exa\rmple.com'],
      ['NUL control character', 'exa\x00mple.com'],
      ['DEL control character', 'exa\x7fmple.com'],
      ['path delimiter', 'example.com/path'],
      ['query delimiter', 'example.com?a=1'],
      ['fragment delimiter', 'example.com#x'],
      ['backslash delimiter', 'example.com\\path'],
      ['userinfo delimiter', 'user@example.com'],
      ['percent-encoded dot', 'example%2ecom'],
      ['percent-encoded slash', 'example%2Fcom'],
      ['leading dot', '.example.com'],
      ['consecutive dots', 'example..com'],
      ['embedded port', 'example.com:8080'],
      ['scheme prefix', 'http://example.com'],
      ['unbracketed IPv6', '::1'],
      ['unclosed IPv6 bracket', '[::1'],
      ['forbidden host code point', 'example<>.com']
    ])('rejects invalid host (%s: %j)', (_label, host) => {
      let caught: unknown;
      try {
        validateServiceConfig({
          ...baseServiceConfig,
          host
        });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(FirebaseSqlError);
      expect((caught as FirebaseSqlError).code).toBe(Code.INVALID_ARGUMENT);
      expect((caught as FirebaseSqlError).category).toBe(
        FirebaseSqlErrorCategory.SQL_CLIENT
      );
    });
  });
});
