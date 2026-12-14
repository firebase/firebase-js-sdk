"use strict";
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
 */Object.defineProperty(exports,"__esModule",{value:true});exports.getVitestProject=getVitestProject;exports.getVitestArgs=getVitestArgs;function getVitestProject(platform){return platform==="browser"||platform==="browser_lite"?"browser":"node"}function getVitestArgs(options){var _a;var project="--project=".concat(getVitestProject(options.platform));var args=options.debug?["--inspect-brk",options.vitestMjs,project,"--no-file-parallelism"]:["run",project];if(options.grep){args.push("-t",options.grep)}return args.concat((_a=options.files)!==null&&_a!==void 0?_a:[])}