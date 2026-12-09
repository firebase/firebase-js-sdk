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
  const parsedUrl = new URL(url);
  const protocol = parsedUrl.protocol.slice(0, -1); // remove trailing ":"
  const hostname = parsedUrl.hostname;
  const port = numberFromPortString(parsedUrl.port);
  const pathComponents = parsedUrl.pathname.split('/');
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

function numberFromPortString(s: string): number | undefined {
  if (s.length === 0) {
    return undefined;
  }
  if (!/^\d+$/.test(s)) {
    throw new Error(`invalid port string: ${s} [ec3a7rjazb]`);
  }
  return Number(s);
}
