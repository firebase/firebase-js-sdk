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

import {
  BackendType,
  Content,
  GenerationConfig,
  HarmBlockThreshold,
  HarmCategory,
  Language,
  Modality,
  Outcome,
  SafetySetting,
  URLRetrievalStatus,
  getGenerativeModel
} from '../src';
import {
  cheapestModel,
  defaultAIInstance,
  defaultGenerativeModel,
  testConfigs
} from './constants';
import { TIMEOUT_EXPIRED_MESSAGE } from '../src/requests/request';
import { isNode } from '@firebase/util';

// gemini 3.x requests using grounding and URL context can take up to 90s.
describe('Generate Content', { timeout: 90_000 }, () => {
  testConfigs.forEach(testConfig => {
    describe(`${testConfig.toString()}`, () => {
      const commonGenerationConfig: GenerationConfig = {
        temperature: 0,
        topP: 0,
        responseMimeType: 'text/plain'
      };

      const commonSafetySettings: SafetySetting[] = [
        {
          category: HarmCategory.HARM_CATEGORY_HARASSMENT,
          threshold: HarmBlockThreshold.BLOCK_NONE
        },
        {
          category: HarmCategory.HARM_CATEGORY_HATE_SPEECH,
          threshold: HarmBlockThreshold.BLOCK_NONE
        },
        {
          category: HarmCategory.HARM_CATEGORY_SEXUALLY_EXPLICIT,
          threshold: HarmBlockThreshold.BLOCK_NONE
        },
        {
          category: HarmCategory.HARM_CATEGORY_DANGEROUS_CONTENT,
          threshold: HarmBlockThreshold.BLOCK_NONE
        }
      ];

      const commonSystemInstruction: Content = {
        role: 'system',
        parts: [
          {
            type: 'text',
            text: 'You are a friendly and helpful assistant.'
          }
        ]
      };

      it('generateContent: text input, text output', async () => {
        const model = getGenerativeModel(testConfig.ai, {
          model: testConfig.model,
          generationConfig: commonGenerationConfig,
          safetySettings: commonSafetySettings,
          systemInstruction: commonSystemInstruction
        });

        const result = await model.generateContent(
          'Where is Google headquarters located? Answer with the city name only.'
        );
        const response = result.response;

        const trimmedText = response.text().trim();
        expect(trimmedText).toBe('Mountain View');

        expect(response.usageMetadata).not.toBeNull();
        expect(response.usageMetadata!.promptTokenCount).not.toBe(0);
        expect(response.usageMetadata!.candidatesTokenCount).not.toBe(0);
        expect(response.usageMetadata!.totalTokenCount).toBeGreaterThan(0);
        expect(response.usageMetadata!.promptTokensDetails).not.toBeNull();
        expect(response.usageMetadata!.promptTokensDetails!.length).toBe(1);
        expect(response.usageMetadata!.promptTokensDetails![0].modality).toBe(
          Modality.TEXT
        );
        expect(
          response.usageMetadata!.promptTokensDetails![0].tokenCount
        ).toBeGreaterThan(0);
      });

      it('generateContent: google search grounding', async () => {
        const model = getGenerativeModel(testConfig.ai, {
          model: testConfig.model,
          generationConfig: commonGenerationConfig,
          safetySettings: commonSafetySettings,
          tools: [{ googleSearch: {} }]
        });

        const result = await model.generateContent(
          'What is the speed of light in a vaccuum in meters per second?'
        );
        const response = result.response;
        const trimmedText = response.text().trim();
        const groundingMetadata = response.candidates?.[0].groundingMetadata;
        expect(trimmedText).toContain('299,792,458');
        expect(groundingMetadata).toBeDefined();
        expect(groundingMetadata!.searchEntryPoint?.renderedContent).toContain(
          'div'
        );
        expect(
          groundingMetadata!.groundingChunks?.length
        ).toBeGreaterThanOrEqual(1);
        groundingMetadata!.groundingChunks!.forEach(groundingChunk => {
          expect(groundingChunk.web).toBeDefined();
          expect(groundingChunk.web!.uri).toBeDefined();
        });
        expect(
          groundingMetadata?.groundingSupports?.length
        ).toBeGreaterThanOrEqual(1);
        groundingMetadata!.groundingSupports!.forEach(groundingSupport => {
          expect(
            groundingSupport.groundingChunkIndices?.length
          ).toBeGreaterThanOrEqual(1);
          expect(groundingSupport.segment).toBeDefined();
          expect(groundingSupport.segment?.endIndex).toBeDefined();
          expect(groundingSupport.segment?.text).toBeDefined();
          // Since partIndex and startIndex are commonly 0, they may be omitted from responses.
        });
        expect(groundingMetadata!.googleMapsWidgetContextToken).toBeUndefined();
      });

      it('generateContent: google maps grounding prompt location', async () => {
        const model = getGenerativeModel(testConfig.ai, {
          model: testConfig.model,
          generationConfig: commonGenerationConfig,
          safetySettings: commonSafetySettings,
          tools: [{ googleMaps: {} }]
        });

        const result = await model.generateContent(
          'Where is a good place to grab a coffee near Arlington, MA?'
        );
        const response = result.response;
        const groundingMetadata = response.candidates?.[0].groundingMetadata;
        expect(groundingMetadata).toBeDefined();
        expect(
          groundingMetadata!.groundingChunks?.length
        ).toBeGreaterThanOrEqual(1);
        groundingMetadata!.groundingChunks!.forEach(groundingChunk => {
          expect(groundingChunk.maps).toBeDefined();
          expect(groundingChunk.maps!.uri).toBeDefined();
          expect(groundingChunk.maps!.title).toBeDefined();
          expect(groundingChunk.maps!.placeId).toBeDefined();
        });
        expect(
          groundingMetadata?.groundingSupports?.length
        ).toBeGreaterThanOrEqual(1);
        groundingMetadata!.groundingSupports!.forEach(groundingSupport => {
          expect(
            groundingSupport.groundingChunkIndices?.length
          ).toBeGreaterThanOrEqual(1);
          expect(groundingSupport.segment).toBeDefined();
          expect(groundingSupport.segment?.endIndex).toBeDefined();
          expect(groundingSupport.segment?.text).toBeDefined();
        });
        expect(groundingMetadata!.googleMapsWidgetContextToken).toBeUndefined();
      });

      it('generateContent: google maps grounding with RetrievalConfig', async () => {
        const model = getGenerativeModel(testConfig.ai, {
          model: testConfig.model,
          generationConfig: commonGenerationConfig,
          safetySettings: commonSafetySettings,
          tools: [{ googleMaps: {} }],
          toolConfig: {
            retrievalConfig: {
              latLng: {
                latitude: 42.4154,
                longitude: -71.1565
              }
            }
          }
        });

        const result = await model.generateContent(
          'Where is a good place to grab a coffee near here?'
        );
        const response = result.response;
        const groundingMetadata = response.candidates?.[0].groundingMetadata;
        expect(groundingMetadata).toBeDefined();
        expect(
          groundingMetadata!.groundingChunks?.length
        ).toBeGreaterThanOrEqual(1);
        groundingMetadata!.groundingChunks!.forEach(groundingChunk => {
          expect(groundingChunk.maps).toBeDefined();
          expect(groundingChunk.maps!.uri).toBeDefined();
          expect(groundingChunk.maps!.title).toBeDefined();
          expect(groundingChunk.maps!.placeId).toBeDefined();
        });
        expect(
          groundingMetadata?.groundingSupports?.length
        ).toBeGreaterThanOrEqual(1);
        groundingMetadata!.groundingSupports!.forEach(groundingSupport => {
          expect(
            groundingSupport.groundingChunkIndices?.length
          ).toBeGreaterThanOrEqual(1);
          expect(groundingSupport.segment).toBeDefined();
          expect(groundingSupport.segment?.endIndex).toBeDefined();
          expect(groundingSupport.segment?.text).toBeDefined();
        });
        expect(groundingMetadata!.googleMapsWidgetContextToken).toBeUndefined();
      });

      describe('URL Context', () => {
        it('generateContent: url context', async () => {
          const model = getGenerativeModel(testConfig.ai, {
            model: testConfig.model,
            generationConfig: commonGenerationConfig,
            safetySettings: commonSafetySettings,
            tools: [{ urlContext: {} }]
          });

          const result = await model.generateContent(
            'Summarize this website https://berkshirehathaway.com'
          );
          const response = result.response;
          const urlContextMetadata =
            response.candidates?.[0].urlContextMetadata;
          expect(urlContextMetadata?.urlMetadata).toBeDefined();
          expect(urlContextMetadata?.urlMetadata.length).toBeGreaterThanOrEqual(
            1
          );
          expect(urlContextMetadata?.urlMetadata[0].retrievedUrl).toBeDefined();
          expect(urlContextMetadata?.urlMetadata[0].retrievedUrl).toBe(
            'https://berkshirehathaway.com'
          );
          expect(urlContextMetadata?.urlMetadata[0].urlRetrievalStatus).toBe(
            URLRetrievalStatus.URL_RETRIEVAL_STATUS_SUCCESS
          );

          const usageMetadata = response.usageMetadata;
          expect(usageMetadata).toBeDefined();
          expect(usageMetadata?.toolUsePromptTokenCount).toBeDefined();
          expect(usageMetadata?.toolUsePromptTokenCount).toBeGreaterThan(0);
        });

        it('generateContent: url context and google search grounding', async () => {
          const model = getGenerativeModel(testConfig.ai, {
            model: testConfig.model,
            generationConfig: commonGenerationConfig,
            safetySettings: commonSafetySettings,
            tools: [{ urlContext: {} }, { googleSearch: {} }]
          });

          const result = await model.generateContent(
            'According to https://info.cern.ch/hypertext/WWW/TheProject.html, what is the WorldWideWeb? Search the web for other definitions.'
          );
          const response = result.response;
          const trimmedText = response.text().trim();
          const urlContextMetadata =
            response.candidates?.[0].urlContextMetadata;
          const groundingMetadata = response.candidates?.[0].groundingMetadata;
          expect(trimmedText.length).toBeGreaterThan(0);
          expect(urlContextMetadata?.urlMetadata).toBeDefined();
          expect(urlContextMetadata?.urlMetadata.length).toBeGreaterThanOrEqual(
            1
          );
          expect(urlContextMetadata?.urlMetadata[0].retrievedUrl).toBeDefined();
          expect(urlContextMetadata?.urlMetadata[0].retrievedUrl).toBe(
            'https://info.cern.ch/hypertext/WWW/TheProject.html'
          );
          expect(urlContextMetadata?.urlMetadata[0].urlRetrievalStatus).toBe(
            URLRetrievalStatus.URL_RETRIEVAL_STATUS_SUCCESS
          );
          expect(groundingMetadata).toBeDefined();
          expect(groundingMetadata?.groundingChunks).toBeDefined();
          expect(
            groundingMetadata?.groundingChunks!.length
          ).toBeGreaterThanOrEqual(1);
          expect(
            groundingMetadata?.groundingSupports!.length
          ).toBeGreaterThanOrEqual(1);

          const usageMetadata = response.usageMetadata;
          expect(usageMetadata).toBeDefined();
          expect(usageMetadata?.toolUsePromptTokenCount).toBeDefined();
          expect(usageMetadata?.toolUsePromptTokenCount).toBeGreaterThan(0);
        });

        it('generateContent: url context and google search grounding without URLs in prompt', async () => {
          const model = getGenerativeModel(testConfig.ai, {
            model: testConfig.model,
            generationConfig: commonGenerationConfig,
            safetySettings: commonSafetySettings,
            tools: [{ urlContext: {} }, { googleSearch: {} }]
          });

          const result = await model.generateContent(
            'Recommend 3 books for beginners to read to learn more about the latest advancements in Quantum Computing'
          );
          const response = result.response;
          const urlContextMetadata =
            response.candidates?.[0].urlContextMetadata;
          const groundingMetadata = response.candidates?.[0].groundingMetadata;
          if (testConfig.ai.backend.backendType === BackendType.GOOGLE_AI) {
            expect(urlContextMetadata?.urlMetadata).toBeDefined();
            expect(
              urlContextMetadata?.urlMetadata.length
            ).toBeGreaterThanOrEqual(1);
            expect(
              urlContextMetadata?.urlMetadata[0].retrievedUrl
            ).toBeDefined();
            expect(urlContextMetadata?.urlMetadata[0].urlRetrievalStatus).toBe(
              URLRetrievalStatus.URL_RETRIEVAL_STATUS_SUCCESS
            );
            expect(groundingMetadata).toBeDefined();
            expect(groundingMetadata?.groundingChunks).toBeDefined();

            const usageMetadata = response.usageMetadata;
            expect(usageMetadata).toBeDefined();
            expect(usageMetadata?.toolUsePromptTokenCount).toBeDefined();
            expect(usageMetadata?.toolUsePromptTokenCount).toBeGreaterThan(0);
          } else {
            // URL Context does not integrate with Google Search Grounding in Vertex AI
            expect(urlContextMetadata?.urlMetadata).toBeUndefined();
            expect(groundingMetadata).toBeDefined();
            expect(groundingMetadata?.groundingChunks).toBeDefined();
          }
        });
      });
      it('generateContent: code execution', async () => {
        const model = getGenerativeModel(testConfig.ai, {
          model: testConfig.model,
          generationConfig: commonGenerationConfig,
          safetySettings: commonSafetySettings,
          tools: [{ codeExecution: {} }]
        });
        const prompt =
          'What is the sum of the first 50 prime numbers? ' +
          'Generate and run code for the calculation, and make sure you get all 50.';

        const result = await model.generateContent(prompt);
        const parts = result.response.candidates?.[0].content.parts;
        expect(
          parts?.some(
            part =>
              part.type === 'executableCode' &&
              part.executableCode?.language === Language.PYTHON
          )
        ).toBe(true);
        expect(
          parts?.some(
            part =>
              part.type === 'codeExecutionResult' &&
              part.codeExecutionResult?.outcome === Outcome.OK
          )
        ).toBe(true);
        // Expect these to be truthy (!= null)
        expect(
          parts?.some(
            part =>
              part.type === 'executableCode' &&
              part.executableCode?.code != null
          )
        ).toBe(true);
        expect(
          parts?.some(
            part =>
              part.type === 'codeExecutionResult' &&
              part.codeExecutionResult?.output != null
          )
        ).toBe(true);
      });

      it('generateContentStream: text input, text output', async () => {
        const model = getGenerativeModel(testConfig.ai, {
          model: testConfig.model,
          generationConfig: commonGenerationConfig,
          safetySettings: commonSafetySettings,
          systemInstruction: commonSystemInstruction
        });

        const result = await model.generateContentStream(
          'Where is Google headquarters located? Answer with the city name only.'
        );

        let streamText = '';
        for await (const chunk of result.stream) {
          streamText += chunk.text();
        }
        expect(streamText.trim()).toBe('Mountain View');

        const response = await result.response;
        const trimmedText = response.text().trim();
        expect(trimmedText).toBe('Mountain View');
        expect(response.usageMetadata).toBeDefined();
        expect(response.usageMetadata?.totalTokenCount).toBeGreaterThan(0);
      });
    });
  });

  describe('Request Options', async () => {
    const defaultAbortReason = isNode()
      ? 'This operation was aborted'
      : 'signal is aborted without reason';
    describe('unary', async () => {
      it('timeout cancels request', async () => {
        await expect(
          defaultGenerativeModel.generateContent('hello', { timeout: 100 })
        ).rejects.toSatisfy((err: unknown) => {
          expect(err).toBeInstanceOf(DOMException);
          expect((err as DOMException).message).toContain(
            TIMEOUT_EXPIRED_MESSAGE
          );
          return true;
        });
      });

      it('long timeout does not cancel request', async () => {
        const result = await defaultGenerativeModel.generateContent('hello', {
          timeout: 50_000
        });
        expect(result.response.text().length).toBeGreaterThan(0);
      });

      it('abort signal with no reason causes request to throw AbortError', async () => {
        const abortController = new AbortController();
        const responsePromise = defaultGenerativeModel.generateContent(
          'hello',
          { signal: abortController.signal }
        );
        abortController.abort();
        await expect(responsePromise).rejects.toSatisfy((err: unknown) => {
          expect(err).toBeInstanceOf(DOMException);
          expect((err as DOMException).message).toContain(defaultAbortReason);
          expect((err as DOMException).name).toBe('AbortError');
          return true;
        });
      });

      it('abort signal with string reason causes request to throw reason string', async () => {
        const abortController = new AbortController();
        const responsePromise = defaultGenerativeModel.generateContent(
          'hello',
          { signal: abortController.signal }
        );
        const reason = 'Cancelled';
        abortController.abort(reason);
        await expect(responsePromise).rejects.toThrow(reason);
      });

      it('abort signal with error reason causes request to throw reason error', async () => {
        const abortController = new AbortController();
        const responsePromise = defaultGenerativeModel.generateContent(
          'hello',
          { signal: abortController.signal }
        );
        abortController.abort(new Error('Cancelled'));
        // `fetch()` will reject with the exact object we passed to `abort()`. Since we throw a generic
        // Error, we cannot differentiate between this error and other generic fetch errors, which
        // we wrap in an AIError.
        await expect(responsePromise).rejects.toSatisfy((err: unknown) => {
          expect(err).toBeInstanceOf(Error);
          expect((err as Error).message).toContain('Cancelled');
          expect((err as Error).name).toBe('FirebaseError');
          return true;
        });
      });
    });

    describe('streaming', async () => {
      it('timeout cancels initial request', async () => {
        await expect(
          defaultGenerativeModel.generateContent('hello', { timeout: 50 })
        ).rejects.toSatisfy((err: unknown) => {
          expect(err).toBeInstanceOf(DOMException);
          expect((err as DOMException).message).toContain(
            TIMEOUT_EXPIRED_MESSAGE
          );
          return true;
        });
      });

      it('timeout does not cancel request once streaming has begun', async () => {
        const generativeModel = getGenerativeModel(defaultAIInstance, {
          model: cheapestModel
        });
        // Setting a timeout that will be in the interval between the stream starting and ending.
        // Since the timeout will expire once the stream has begun, it should have already been
        // cleared, and so it shouldn't abort the stream.
        const { stream, response } =
          await generativeModel.generateContentStream(
            'tell me a short story with 200 words.',
            { timeout: 1_000 }
          );

        // We should be able to get through the entire stream without an error being thrown
        // from the async generator.
        for await (const chunk of stream) {
          expect(chunk.text().length).toBeGreaterThan(0);
        }

        expect((await response).text().length).toBeGreaterThan(0);
      });

      it('abort signal without reason should cancel stream with default abort reason', async () => {
        const abortController = new AbortController();
        const generativeModel = getGenerativeModel(defaultAIInstance, {
          model: cheapestModel
        });
        const { stream, response } =
          await generativeModel.generateContentStream(
            'tell me a short story with 200 words.',
            { signal: abortController.signal }
          );

        // As soon as the initial request resolves and the stream starts, abort the stream.
        abortController.abort();

        const consumeStream = async (): Promise<void> => {
          for await (const _ of stream) {
            expect.fail('Expected stream to throw an error');
          }
        };

        await expect(consumeStream()).rejects.toSatisfy((err: unknown) => {
          expect(err).toBeInstanceOf(DOMException);
          expect((err as Error).name).toBe('AbortError');
          expect((err as Error).message).toBe(defaultAbortReason);
          return true;
        });

        await expect(response).rejects.toSatisfy((err: unknown) => {
          expect(err).toBeInstanceOf(DOMException);
          expect((err as DOMException).message).toContain(defaultAbortReason);
          expect((err as DOMException).name).toBe('AbortError');
          return true;
        });
      });

      it('abort signal with reason string should cancel stream with string abort reason', async () => {
        const abortController = new AbortController();
        const generativeModel = getGenerativeModel(defaultAIInstance, {
          model: cheapestModel
        });
        const { stream, response } =
          await generativeModel.generateContentStream(
            'tell me a short story with 200 words.',
            { signal: abortController.signal }
          );

        // As soon as the initial request resolves and the stream starts, abort the stream.
        abortController.abort('Cancelled');

        const consumeStream = async (): Promise<void> => {
          for await (const _ of stream) {
            expect.fail('Expected stream to throw an error');
          }
        };

        await expect(consumeStream()).rejects.toBe('Cancelled');

        await expect(response).rejects.toThrow('Cancelled');
      });
    });
  });
});
