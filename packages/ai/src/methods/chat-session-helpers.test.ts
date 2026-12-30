/**
 * @license
 * Copyright 2024 Google LLC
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

import { validateChatHistory } from './chat-session-helpers';
import { Content, Language, Outcome } from '../types';
import { FirebaseError } from '@firebase/util';

describe('chat-session-helpers', () => {
  describe('validateChatHistory', () => {
    const TCS: Array<{
      history: Content[];
      isValid: boolean;
      errorShouldInclude?: string;
    }> = [
      {
        history: [{ role: 'user', parts: [{ type: 'text', text: 'hi' }] }],
        isValid: true
      },
      {
        history: [
          {
            role: 'user',
            parts: [
              { type: 'text', text: 'hi' },
              {
                type: 'inlineData',
                inlineData: { mimeType: 'image/jpeg', data: 'base64==' }
              }
            ]
          }
        ],
        isValid: true
      },
      {
        history: [
          { role: 'user', parts: [{ type: 'text', text: 'hi' }] },
          {
            role: 'model',
            parts: [
              { type: 'text', text: 'hi' },
              { type: 'text', text: 'hi' }
            ]
          }
        ],
        isValid: true
      },
      {
        history: [
          { role: 'user', parts: [{ type: 'text', text: 'hi' }] },
          {
            role: 'model',
            parts: [
              {
                type: 'functionCall',
                functionCall: { name: 'greet', args: { name: 'user' } }
              }
            ]
          }
        ],
        isValid: true
      },
      {
        history: [
          { role: 'user', parts: [{ type: 'text', text: 'hi' }] },
          {
            role: 'model',
            parts: [
              {
                type: 'functionCall',
                functionCall: { name: 'greet', args: { name: 'user' } }
              }
            ]
          },
          {
            role: 'function',
            parts: [
              {
                type: 'functionResponse',
                functionResponse: { name: 'greet', response: { name: 'user' } }
              }
            ]
          }
        ],
        isValid: true
      },
      {
        history: [
          { role: 'user', parts: [{ type: 'text', text: 'hi' }] },
          {
            role: 'model',
            parts: [
              {
                type: 'functionCall',
                functionCall: { name: 'greet', args: { name: 'user' } }
              }
            ]
          },
          {
            role: 'function',
            parts: [
              {
                type: 'functionResponse',
                functionResponse: { name: 'greet', response: { name: 'user' } }
              }
            ]
          },
          {
            role: 'model',
            parts: [{ type: 'text', text: 'hi name' }]
          }
        ],
        isValid: true
      },
      {
        //@ts-expect-error
        history: [{ role: 'user', parts: '' }],
        errorShouldInclude: `array of Parts`,
        isValid: false
      },
      {
        //@ts-expect-error
        history: [{ role: 'user' }],
        errorShouldInclude: `array of Parts`,
        isValid: false
      },
      {
        history: [{ role: 'user', parts: [] }],
        errorShouldInclude: `at least one part`,
        isValid: false
      },
      {
        history: [{ role: 'model', parts: [{ type: 'text', text: 'hi' }] }],
        errorShouldInclude: `model`,
        isValid: false
      },
      {
        history: [
          {
            role: 'function',
            parts: [
              {
                type: 'functionResponse',
                functionResponse: { name: 'greet', response: { name: 'user' } }
              }
            ]
          }
        ],
        errorShouldInclude: `function`,
        isValid: false
      },
      {
        history: [
          { role: 'user', parts: [{ type: 'text', text: 'hi' }] },
          { role: 'user', parts: [{ type: 'text', text: 'hi' }] }
        ],
        errorShouldInclude: `can't follow 'user'`,
        isValid: false
      },
      {
        history: [
          { role: 'user', parts: [{ type: 'text', text: 'hi' }] },
          { role: 'model', parts: [{ type: 'text', text: 'hi' }] },
          { role: 'model', parts: [{ type: 'text', text: 'hi' }] }
        ],
        errorShouldInclude: `can't follow 'model'`,
        isValid: false
      },
      {
        history: [
          { role: 'user', parts: [{ type: 'text', text: 'hi' }] },
          {
            role: 'model',
            parts: [
              { type: 'text', text: 'hi' },
              {
                type: 'text',
                text: 'thought about hi',
                thought: true,
                thoughtSignature: 'thought signature'
              }
            ]
          }
        ],
        isValid: true
      },
      {
        history: [
          {
            role: 'user',
            parts: [
              {
                type: 'text',
                text: 'hi',
                thought: true,
                thoughtSignature: 'sig'
              }
            ]
          },
          {
            role: 'model',
            parts: [
              { type: 'text', text: 'hi' },
              {
                type: 'text',
                text: 'thought about hi',
                thought: true,
                thoughtSignature: 'thought signature'
              }
            ]
          }
        ],
        errorShouldInclude: 'thought',
        isValid: false
      }
    ];
    TCS.forEach((tc, index) => {
      it(`case ${index}`, () => {
        const fn = (): void => validateChatHistory(tc.history);
        if (tc.isValid) {
          expect(fn).to.not.throw();
        } else {
          try {
            fn();
          } catch (e) {
            expect(e).to.be.instanceOf(FirebaseError);
            if (e instanceof FirebaseError && tc.errorShouldInclude) {
              expect(e.message).to.include(tc.errorShouldInclude);
            }
          }
        }
      });
    });

    it('accepts saved model turns with signed inlineData, fileData, executableCode, and codeExecutionResult parts', () => {
      const history: Content[] = [
        {
          role: 'user',
          parts: [
            { type: 'text', text: 'analyze this file' },
            {
              type: 'fileData',
              fileData: {
                mimeType: 'image/jpeg',
                fileUri: 'gs://bucket/input.jpg'
              }
            }
          ]
        },
        {
          role: 'model',
          parts: [
            {
              type: 'inlineData',
              inlineData: { mimeType: 'image/png', data: 'AAAA' },
              thoughtSignature: 'sig-inline'
            },
            {
              type: 'fileData',
              fileData: {
                mimeType: 'image/jpeg',
                fileUri: 'gs://bucket/output.jpg'
              },
              thoughtSignature: 'sig-file'
            },
            {
              type: 'executableCode',
              executableCode: {
                language: Language.PYTHON,
                code: 'print(42)'
              },
              thoughtSignature: 'sig-exec'
            },
            {
              type: 'codeExecutionResult',
              codeExecutionResult: {
                outcome: Outcome.OK,
                output: '42'
              },
              thoughtSignature: 'sig-result'
            }
          ]
        }
      ];

      expect(() => validateChatHistory(history)).to.not.throw();
    });

    it('rejects invalid part combinations such as functionResponse on model or executableCode on user', () => {
      const modelWithFnResponse: Content[] = [
        { role: 'user', parts: [{ type: 'text', text: 'hi' }] },
        {
          role: 'model',
          parts: [
            {
              type: 'functionResponse',
              functionResponse: { name: 'greet', response: { ok: true } }
            }
          ]
        }
      ];
      expect(() => validateChatHistory(modelWithFnResponse)).to.throw(
        FirebaseError,
        "Content with role 'model' can't contain 'functionResponse' part"
      );

      const userWithExecCode: Content[] = [
        {
          role: 'user',
          parts: [
            {
              type: 'executableCode',
              executableCode: { language: Language.PYTHON, code: 'print(1)' }
            }
          ]
        }
      ];
      expect(() => validateChatHistory(userWithExecCode)).to.throw(
        FirebaseError,
        "Content with role 'user' can't contain 'executableCode' part"
      );
    });
  });
});
