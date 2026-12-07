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

import * as crashlytics from '../api';
import { FirebaseApp } from '@firebase/app';
import { Crashlytics } from '../public-types';
import { CrashlyticsRoutes } from '.';
import { CrashlyticsErrorBoundary } from './types';
import React from 'react';
import { act, fireEvent, render } from '@testing-library/react';
import {
  MemoryRouter,
  Outlet,
  Route,
  useNavigate,
  useParams
} from 'react-router-dom';
import { LOG_ATTR_KEY, AttributesStore } from '../attributes-store';
import type { Mock, MockInstance } from 'vitest';

vi.mock('../api', { spy: true });

class TestErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  componentDidCatch(error: Error): void {
    // We can also log here if needed
  }

  render(): React.ReactNode {
    if (this.state.error) {
      return null;
    }
    return this.props.children;
  }
}

describe('CrashlyticsRoutes', () => {
  let getCrashlyticsStub: MockInstance;
  let recordErrorStub: MockInstance;
  let logViewBoundaryStub: MockInstance;
  let fakeApp: FirebaseApp;
  let fakeAttributesStore: AttributesStore;
  let fakeCrashlytics: Crashlytics;
  let emitStub: Mock;
  let setActiveAppScreenIdStub: Mock;

  beforeEach(() => {
    fakeApp = { name: 'fakeApp' } as FirebaseApp;
    emitStub = vi.fn();
    setActiveAppScreenIdStub = vi.fn();

    fakeAttributesStore = new AttributesStore({ projectId: 'project-id' });
    fakeCrashlytics = {
      app: fakeApp,
      loggerProvider: {
        getLogger: vi.fn().mockReturnValue({
          emit: emitStub
        })
      },
      contextManager: {
        setActiveAppScreenId: setActiveAppScreenIdStub
      },
      attributesStore: fakeAttributesStore
    } as unknown as Crashlytics;

    getCrashlyticsStub = vi
      .spyOn(crashlytics, 'getCrashlytics')
      .mockReturnValue(fakeCrashlytics);
    recordErrorStub = vi
      .spyOn(crashlytics, 'recordError')
      .mockImplementation(() => {});
    logViewBoundaryStub = vi
      .spyOn(crashlytics, 'logViewBoundary')
      .mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const ThrowingComponent = () => {
    throw new Error('render error');
  };

  it('captures render errors in routes and re-throws them', () => {
    // Stub console.error to avoid React error logging in test output
    const consoleErrorStub = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    const { container } = render(
      <TestErrorBoundary>
        <MemoryRouter>
          <CrashlyticsRoutes firebaseApp={fakeApp}>
            <Route path="/" element={<ThrowingComponent />} />
          </CrashlyticsRoutes>
        </MemoryRouter>
      </TestErrorBoundary>
    );

    // Verify the error was recorded

    expect(getCrashlyticsStub).toHaveBeenCalledWith(fakeApp, undefined);
    expect(recordErrorStub).toHaveBeenCalledWith(
      fakeCrashlytics,
      expect.objectContaining({ message: 'render error' })
    );
    expect(recordErrorStub.mock.calls[0][1]).toBeInstanceOf(Error);
    // Verify the error was caught by our TestErrorBoundary (meaning it was re-thrown)
    // Since TestErrorBoundary returns null on error, container should be empty
    expect(container.firstChild).toBeNull();

    consoleErrorStub.mockRestore();
  });

  it('captures parameterized route pattern and re-throws', () => {
    const consoleErrorStub = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    const { container } = render(
      <TestErrorBoundary>
        <MemoryRouter initialEntries={['/users/123']}>
          <CrashlyticsRoutes firebaseApp={fakeApp}>
            <Route path="/users/:id" element={<ThrowingComponent />} />
          </CrashlyticsRoutes>
        </MemoryRouter>
      </TestErrorBoundary>
    );

    expect(getCrashlyticsStub).toHaveBeenCalledWith(fakeApp, undefined);
    expect(recordErrorStub).toHaveBeenCalledWith(
      fakeCrashlytics,
      expect.objectContaining({ message: 'render error' })
    );
    expect(recordErrorStub.mock.calls[0][1]).toBeInstanceOf(Error);
    // Verify re-throw
    expect(container.firstChild).toBeNull();

    consoleErrorStub.mockRestore();
  });

  it('filters empty paths and normalizes leading slashes', () => {
    const consoleErrorStub = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    const { container } = render(
      <TestErrorBoundary>
        <MemoryRouter initialEntries={['/about']}>
          <CrashlyticsRoutes firebaseApp={fakeApp}>
            <Route path="/">
              <Route path="" />
              <Route path="about" element={<ThrowingComponent />} />
            </Route>
          </CrashlyticsRoutes>
        </MemoryRouter>
      </TestErrorBoundary>
    );

    expect(getCrashlyticsStub).toHaveBeenCalledWith(fakeApp, undefined);
    expect(recordErrorStub).toHaveBeenCalledWith(
      fakeCrashlytics,
      expect.objectContaining({ message: 'render error' })
    );
    expect(recordErrorStub.mock.calls[0][1]).toBeInstanceOf(Error);
    // Verify re-throw
    expect(container.firstChild).toBeNull();

    consoleErrorStub.mockRestore();
  });

  it('registers routePath in attributesStore and cleans up on unmount', () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/users/123']}>
        <CrashlyticsRoutes firebaseApp={fakeApp}>
          <Route path="/users/:id" element={<div>User Profile</div>} />
        </CrashlyticsRoutes>
      </MemoryRouter>
    );

    expect(
      fakeAttributesStore.getLogAttributes()[LOG_ATTR_KEY.APP_SCREEN_ID]
    ).toBe('/users/:id');

    unmount();
    expect(
      fakeAttributesStore.getLogAttributes()[LOG_ATTR_KEY.APP_SCREEN_ID]
    ).toBeUndefined();
  });

  it('invokes logViewBoundary on mount and on subsequent navigation events', async () => {
    const NavigationTrigger = () => {
      const navigate = useNavigate();
      React.useEffect(() => {
        navigate('/about');
      }, [navigate]);
      return <div>Home</div>;
    };

    const { findByText } = render(
      <MemoryRouter initialEntries={['/']}>
        <CrashlyticsRoutes firebaseApp={fakeApp}>
          <Route path="/" element={<NavigationTrigger />} />
          <Route path="/about" element={<div>About Page</div>} />
        </CrashlyticsRoutes>
      </MemoryRouter>
    );

    await findByText('About Page');

    expect(logViewBoundaryStub).toHaveBeenCalledTimes(2);
    expect(logViewBoundaryStub).toHaveBeenNthCalledWith(
      1,
      fakeCrashlytics,
      '/'
    );
    expect(logViewBoundaryStub).toHaveBeenNthCalledWith(
      2,
      fakeCrashlytics,
      '/about'
    );
  });

  it('invokes logViewBoundary with correct route patterns', async () => {
    const NavigationTrigger = () => {
      const navigate = useNavigate();
      React.useEffect(() => {
        navigate('/users/123');
      }, [navigate]);
      return <div>Home</div>;
    };

    const { findByText } = render(
      <MemoryRouter initialEntries={['/']}>
        <CrashlyticsRoutes firebaseApp={fakeApp}>
          <Route path="/" element={<NavigationTrigger />} />
          <Route path="/users/:id" element={<div>User Profile</div>} />
        </CrashlyticsRoutes>
      </MemoryRouter>
    );

    await findByText('User Profile');

    expect(logViewBoundaryStub).toHaveBeenCalledTimes(2);
    expect(logViewBoundaryStub).toHaveBeenNthCalledWith(
      1,
      fakeCrashlytics,
      '/'
    );
    expect(logViewBoundaryStub).toHaveBeenNthCalledWith(
      2,
      fakeCrashlytics,
      '/users/:id'
    );
  });

  it('preserves state and does not remount shared layouts across pathname transitions', () => {
    let layoutMounts = 0;
    let layoutUnmounts = 0;
    let detailsMounts = 0;
    let detailsUnmounts = 0;

    const ProductsLayout = (): React.ReactElement => {
      const [count, setCount] = React.useState(0);
      const navigate = useNavigate();

      React.useEffect(() => {
        layoutMounts++;
        return () => {
          layoutUnmounts++;
        };
      }, []);

      return (
        <div>
          <span data-testid="layout-count">{count}</span>
          <button onClick={() => setCount(c => c + 1)}>Increment Layout</button>
          <button onClick={() => void navigate('/products/99/details')}>
            Go To Product 99
          </button>
          <button onClick={() => void navigate('/products/overview')}>
            Go To Overview
          </button>
          <Outlet />
        </div>
      );
    };

    const ProductDetails = (): React.ReactElement => {
      const { id } = useParams();
      const [note, setNote] = React.useState('initial');

      React.useEffect(() => {
        detailsMounts++;
        return () => {
          detailsUnmounts++;
        };
      }, []);

      return (
        <div>
          <span data-testid="product-id">{id}</span>
          <span data-testid="product-note">{note}</span>
          <button onClick={() => setNote('edited')}>Edit Note</button>
        </div>
      );
    };

    const { getByTestId, getByText } = render(
      <MemoryRouter initialEntries={['/products/42/details']}>
        <CrashlyticsRoutes firebaseApp={fakeApp}>
          <Route path="/products" element={<ProductsLayout />}>
            <Route path=":id/details" element={<ProductDetails />} />
            <Route path="overview" element={<div>Products Overview</div>} />
          </Route>
        </CrashlyticsRoutes>
      </MemoryRouter>
    );

    expect(getByTestId('product-id').textContent).toBe('42');
    expect(getByTestId('layout-count').textContent).toBe('0');
    expect(getByTestId('product-note').textContent).toBe('initial');
    expect(layoutMounts).toBe(1);
    expect(layoutUnmounts).toBe(0);
    expect(detailsMounts).toBe(1);
    expect(detailsUnmounts).toBe(0);

    fireEvent.click(getByText('Increment Layout'));
    fireEvent.click(getByText('Edit Note'));
    expect(getByTestId('layout-count').textContent).toBe('1');
    expect(getByTestId('product-note').textContent).toBe('edited');

    // Navigate to a different product ID under the same parameterized route
    fireEvent.click(getByText('Go To Product 99'));

    expect(getByTestId('product-id').textContent).toBe('99');
    expect(getByTestId('layout-count').textContent).toBe('1');
    expect(getByTestId('product-note').textContent).toBe('edited');
    expect(layoutMounts).toBe(1);
    expect(layoutUnmounts).toBe(0);
    expect(detailsMounts).toBe(1);
    expect(detailsUnmounts).toBe(0);

    // Navigate to a sibling child route under the same shared layout
    fireEvent.click(getByText('Go To Overview'));

    expect(getByText('Products Overview')).toBeTruthy();
    expect(getByTestId('layout-count').textContent).toBe('1');
    expect(layoutMounts).toBe(1);
    expect(layoutUnmounts).toBe(0);
    expect(detailsUnmounts).toBe(1);
  });

  it('resets error boundary state in componentDidUpdate when pathname changes', () => {
    const onError = vi.fn();
    const boundaryRef = React.createRef<CrashlyticsErrorBoundary>();

    const { rerender, queryByText } = render(
      <CrashlyticsErrorBoundary
        ref={boundaryRef}
        onError={onError}
        pathname="/broken"
      >
        <div>Route Content</div>
      </CrashlyticsErrorBoundary>
    );

    expect(queryByText('Route Content')).not.toBeNull();

    // Put the boundary into error state via getDerivedStateFromError
    act(() => {
      boundaryRef.current!.setState(
        CrashlyticsErrorBoundary.getDerivedStateFromError(
          new Error('render error')
        )
      );
    });
    expect(queryByText('Route Content')).toBeNull();

    // Re-rendering with the same pathname should not reset the error state
    rerender(
      <CrashlyticsErrorBoundary
        ref={boundaryRef}
        onError={onError}
        pathname="/broken"
      >
        <div>Route Content</div>
      </CrashlyticsErrorBoundary>
    );
    expect(queryByText('Route Content')).toBeNull();

    // Re-rendering with a different pathname resets the error state
    rerender(
      <CrashlyticsErrorBoundary
        ref={boundaryRef}
        onError={onError}
        pathname="/healthy"
      >
        <div>Route Content</div>
      </CrashlyticsErrorBoundary>
    );
    expect(queryByText('Route Content')).not.toBeNull();

    // Navigating again when there is no error should not trigger an unnecessary setState
    const setStateSpy = vi.spyOn(boundaryRef.current!, 'setState');
    rerender(
      <CrashlyticsErrorBoundary
        ref={boundaryRef}
        onError={onError}
        pathname="/next"
      >
        <div>Route Content</div>
      </CrashlyticsErrorBoundary>
    );
    expect(setStateSpy).not.toHaveBeenCalled();
    expect(queryByText('Route Content')).not.toBeNull();
  });

  it('recovers after an outer error boundary resets on navigation and captures subsequent errors', () => {
    const consoleErrorStub = vi
      .spyOn(console, 'error')
      .mockImplementation(() => {});

    let navigateFn!: ReturnType<typeof useNavigate>;
    let resetOuterBoundary!: () => void;

    const NavCapture = (): null => {
      navigateFn = useNavigate();
      return null;
    };

    class ResettableErrorBoundary extends React.Component<
      { children: React.ReactNode },
      { error: Error | null }
    > {
      constructor(props: { children: React.ReactNode }) {
        super(props);
        this.state = { error: null };
        resetOuterBoundary = () => this.setState({ error: null });
      }

      static getDerivedStateFromError(error: Error): { error: Error } {
        return { error };
      }

      componentDidCatch(): void {
        // Handled by outer fallback
      }

      render(): React.ReactNode {
        if (this.state.error) {
          return <div>Outer Fallback</div>;
        }
        return this.props.children;
      }
    }

    const { queryByText } = render(
      <MemoryRouter initialEntries={['/broken']}>
        <NavCapture />
        <ResettableErrorBoundary>
          <CrashlyticsRoutes firebaseApp={fakeApp}>
            <Route path="/broken" element={<ThrowingComponent />} />
            <Route path="/healthy" element={<div>Healthy Page</div>} />
            <Route path="/broken-again" element={<ThrowingComponent />} />
          </CrashlyticsRoutes>
        </ResettableErrorBoundary>
      </MemoryRouter>
    );

    expect(recordErrorStub).toHaveBeenCalledTimes(1);
    expect(queryByText('Outer Fallback')).not.toBeNull();

    act(() => {
      void navigateFn('/healthy');
    });
    act(() => {
      resetOuterBoundary();
    });
    expect(queryByText('Healthy Page')).not.toBeNull();

    act(() => {
      void navigateFn('/broken-again');
    });
    expect(recordErrorStub).toHaveBeenCalledTimes(2);
    expect(queryByText('Outer Fallback')).not.toBeNull();

    consoleErrorStub.mockRestore();
  });
});
