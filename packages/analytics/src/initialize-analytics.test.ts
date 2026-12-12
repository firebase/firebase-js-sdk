/**
 * @license
 * Copyright 2019 Google LLC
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

import type { Mock, MockInstance } from 'vitest';
import { _initializeAnalytics } from './initialize-analytics';
import {
  getFakeApp,
  getFakeInstallations
} from '../test/get-fake-firebase-services';
import { GtagCommand } from './constants';
import { DynamicConfig, Gtag } from './types';
import { FirebaseApp } from '@firebase/app';
import { Deferred } from '@firebase/util';
import { _FirebaseInstallationsInternal } from '@firebase/installations';
import { removeGtagScripts } from '../test/gtag-script-util';
import { setDefaultEventParameters } from './api';
import {
  defaultConsentSettingsForInit,
  defaultEventParametersForInit,
  _setConsentDefaultForInit
} from './functions';
import { ConsentSettings } from './public-types';

const fakeMeasurementId = 'abcd-efgh-ijkl';
const fakeFid = 'fid-1234-zyxw';
const fakeAppId = 'abcdefgh12345:23405';
const fakeAppParams = { appId: fakeAppId, apiKey: 'AAbbCCdd12345' };
let fetchStub: MockInstance;
let fakeInstallations: _FirebaseInstallationsInternal;

function stubFetch(): void {
  fetchStub = vi.spyOn(window, 'fetch');
  const mockResponse = new window.Response(
    JSON.stringify({ measurementId: fakeMeasurementId, appId: fakeAppId }),
    {
      status: 200
    }
  );
  fetchStub.mockResolvedValue(mockResponse);
}

describe('initializeAnalytics()', () => {
  const gtagStub: Mock<Gtag> = vi.fn();
  const dynamicPromisesList: Array<Promise<DynamicConfig>> = [];
  const measurementIdToAppId: { [key: string]: string } = {};
  let app: FirebaseApp;
  let fidDeferred: Deferred<string>;
  beforeEach(() => {
    fidDeferred = new Deferred<string>();
    app = getFakeApp(fakeAppParams);
    fakeInstallations = getFakeInstallations(fakeFid, fidDeferred.resolve);
  });
  afterEach(() => {
    removeGtagScripts();
  });
  it('gets FID and measurement ID and calls gtag config with them', async () => {
    stubFetch();
    await _initializeAnalytics(
      app,
      dynamicPromisesList,
      measurementIdToAppId,
      fakeInstallations,
      gtagStub,
      'dataLayer'
    );
    expect(gtagStub).toHaveBeenCalledWith(
      GtagCommand.CONFIG,
      fakeMeasurementId,
      {
        'firebase_id': fakeFid,
        'origin': 'firebase',
        update: true
      }
    );
  });
  it('configures gtag without a FID when Installations is offline', async () => {
    stubFetch();
    vi.spyOn(fakeInstallations, 'getId').mockRejectedValue(
      Object.assign(new Error('Application offline'), {
        code: 'installations/app-offline'
      })
    );
    await expect(
      _initializeAnalytics(
        app,
        dynamicPromisesList,
        measurementIdToAppId,
        fakeInstallations,
        gtagStub,
        'dataLayer'
      )
    ).resolves.toBe(fakeMeasurementId);
    expect(gtagStub).toHaveBeenCalledWith(
      GtagCommand.CONFIG,
      fakeMeasurementId,
      { origin: 'firebase', update: true }
    );
  });

  it('propagates other errors from Installations', async () => {
    stubFetch();
    const error = Object.assign(new Error('Installation request failed'), {
      code: 'installations/request-failed'
    });
    vi.spyOn(fakeInstallations, 'getId').mockRejectedValue(error);
    await expect(
      _initializeAnalytics(
        app,
        dynamicPromisesList,
        measurementIdToAppId,
        fakeInstallations,
        gtagStub,
        'dataLayer'
      )
    ).rejects.toBe(error);
    expect(gtagStub).not.toHaveBeenCalled();
  });

  it('calls gtag config with options if provided', async () => {
    stubFetch();
    await _initializeAnalytics(
      app,
      dynamicPromisesList,
      measurementIdToAppId,
      fakeInstallations,
      gtagStub,
      'dataLayer',
      { config: { 'send_page_view': false } }
    );
    expect(gtagStub).toHaveBeenCalledWith(
      GtagCommand.CONFIG,
      fakeMeasurementId,
      {
        'firebase_id': fakeFid,
        'origin': 'firebase',
        update: true,
        'send_page_view': false
      }
    );
  });
  it('calls gtag set if there are default event parameters', async () => {
    stubFetch();
    const eventParametersForInit = {
      'github_user': 'dwyfrequency',
      'company': 'google'
    };
    setDefaultEventParameters(eventParametersForInit);
    await _initializeAnalytics(
      app,
      dynamicPromisesList,
      measurementIdToAppId,
      fakeInstallations,
      gtagStub,
      'dataLayer'
    );
    expect(gtagStub).toHaveBeenCalledWith(
      GtagCommand.SET,
      eventParametersForInit
    );
    // defaultEventParametersForInit is reset after initialization.
    expect(defaultEventParametersForInit).toBe(undefined);
  });
  it('calls gtag consent if there are default consent parameters', async () => {
    stubFetch();
    const consentParametersForInit: ConsentSettings = {
      'analytics_storage': 'granted',
      'functionality_storage': 'denied'
    };
    _setConsentDefaultForInit(consentParametersForInit);
    await _initializeAnalytics(
      app,
      dynamicPromisesList,
      measurementIdToAppId,
      fakeInstallations,
      gtagStub,
      'dataLayer'
    );
    expect(gtagStub).toHaveBeenCalledWith(
      GtagCommand.CONSENT,
      'default',
      consentParametersForInit
    );
    // defaultEventParametersForInit is reset after initialization.
    expect(defaultConsentSettingsForInit).toBe(undefined);
  });
  it('puts dynamic fetch promise into dynamic promises list', async () => {
    stubFetch();
    await _initializeAnalytics(
      app,
      dynamicPromisesList,
      measurementIdToAppId,
      fakeInstallations,
      gtagStub,
      'dataLayer'
    );
    const dynamicPromiseResult = await dynamicPromisesList[0];
    expect(dynamicPromiseResult.measurementId).toBe(fakeMeasurementId);
    expect(dynamicPromiseResult.appId).toBe(fakeAppId);
  });
  it('puts dynamically fetched measurementId into lookup table', async () => {
    stubFetch();
    await _initializeAnalytics(
      app,
      dynamicPromisesList,
      measurementIdToAppId,
      fakeInstallations,
      gtagStub,
      'dataLayer'
    );
    expect(measurementIdToAppId[fakeMeasurementId]).toBe(fakeAppId);
  });
  it('warns on local/fetched measurement ID mismatch', async () => {
    stubFetch();
    const consoleStub = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await _initializeAnalytics(
      getFakeApp({ ...fakeAppParams, measurementId: 'old-measurement-id' }),
      dynamicPromisesList,
      measurementIdToAppId,
      fakeInstallations,
      gtagStub,
      'dataLayer'
    );
    expect(consoleStub).toHaveBeenCalled();
    const warningMessage = consoleStub.mock.calls[0][1];
    expect(warningMessage).toContain(fakeMeasurementId);
    expect(warningMessage).toContain('old-measurement-id');
    expect(warningMessage).toContain('does not match');
  });
});
