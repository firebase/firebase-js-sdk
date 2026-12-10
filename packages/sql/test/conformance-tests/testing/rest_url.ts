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

export function componentsFromRestUrl(url: string): RestUrlComponents {
  let protocol: string;
  let afterScheme: string;
  if (url.startsWith('https://')) {
    protocol = 'https';
    afterScheme = url.slice('https://'.length);
  } else if (url.startsWith('http://')) {
    protocol = 'http';
    afterScheme = url.slice('http://'.length);
  } else {
    throw new Error(`invalid restUrl protocol: ${url}`);
  }

  if (afterScheme.includes('?') || afterScheme.includes('#')) {
    throw new Error(`unexpected query or fragment in restUrl: ${url}`);
  }

  const slashIdx = afterScheme.indexOf('/');
  if (slashIdx < 0) {
    throw new Error(`missing path in restUrl: ${url}`);
  }

  const authority = afterScheme.slice(0, slashIdx);
  const pathname = afterScheme.slice(slashIdx);
  const { hostname, port } = parseAuthority(authority, url);

  const pathComponents = pathname.split('/');
  if (
    pathComponents.length !== 9 ||
    pathComponents[0] !== '' ||
    pathComponents[1] !== 'v1' ||
    pathComponents[2] !== 'projects' ||
    pathComponents[3].length === 0 ||
    pathComponents[4] !== 'locations' ||
    pathComponents[5].length === 0 ||
    pathComponents[6] !== 'services' ||
    pathComponents[7].length === 0 ||
    pathComponents[8] !== 'postgrest'
  ) {
    throw new Error(`invalid restUrl path: ${url}`);
  }

  const projectId = decodeURIComponent(pathComponents[3]);
  const location = decodeURIComponent(pathComponents[5]);
  const serviceId = decodeURIComponent(pathComponents[7]);
  return { protocol, hostname, port, projectId, serviceId, location };
}

export interface RestUrlComponents {
  protocol: string;
  hostname: string;
  port: number | undefined;
  projectId: string;
  serviceId: string;
  location: string;
}

function parseAuthority(
  authority: string,
  fullUrl: string
): { hostname: string; port: number | undefined } {
  if (authority.length === 0 || authority.includes('@')) {
    throw new Error(`invalid restUrl authority: ${fullUrl}`);
  }

  if (authority.startsWith('[')) {
    const closeBracket = authority.indexOf(']');
    if (closeBracket < 2) {
      throw new Error(`invalid IPv6 host in restUrl: ${fullUrl}`);
    }
    const hostname = authority.slice(0, closeBracket + 1);
    const rest = authority.slice(closeBracket + 1);
    if (rest.length === 0) {
      return { hostname, port: undefined };
    }
    if (!rest.startsWith(':')) {
      throw new Error(
        `unexpected characters after IPv6 host in restUrl: ${fullUrl}`
      );
    }
    return { hostname, port: parsePort(rest.slice(1), fullUrl) };
  }

  if (authority.includes('[') || authority.includes(']')) {
    throw new Error(`unexpected brackets in restUrl authority: ${fullUrl}`);
  }

  const colonIdx = authority.indexOf(':');
  if (colonIdx < 0) {
    return { hostname: authority, port: undefined };
  }
  if (colonIdx === 0 || authority.indexOf(':', colonIdx + 1) >= 0) {
    throw new Error(`invalid restUrl authority: ${fullUrl}`);
  }

  const hostname = authority.slice(0, colonIdx);
  const port = parsePort(authority.slice(colonIdx + 1), fullUrl);
  return { hostname, port };
}

function parsePort(portStr: string, fullUrl: string): number {
  if (!/^\d+$/.test(portStr)) {
    throw new Error(`invalid port string '${portStr}' in restUrl: ${fullUrl}`);
  }
  return Number(portStr);
}
