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

import { Component, ReactNode, ErrorInfo } from 'react';

interface CrashlyticsErrorBoundaryProps {
  children: ReactNode;
  onError: (error: Error) => void;
  pathname: string;
}

interface CrashlyticsErrorBoundaryState {
  error: Error | null;
}

/**
 * Error boundary component that captures errors thrown by its children and reports them to Crashlytics.
 *
 * @internal
 */
export class CrashlyticsErrorBoundary extends Component<
  CrashlyticsErrorBoundaryProps,
  CrashlyticsErrorBoundaryState
> {
  constructor(props: CrashlyticsErrorBoundaryProps) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error): CrashlyticsErrorBoundaryState {
    return { error };
  }

  componentDidCatch(error: Error, _errorInfo: ErrorInfo): void {
    this.props.onError(error);
    // Re-throw the error to allow other boundaries to catch it.
    throw error;
  }

  componentDidUpdate(prevProps: CrashlyticsErrorBoundaryProps): void {
    if (this.state.error && prevProps.pathname !== this.props.pathname) {
      this.setState({ error: null });
    }
  }

  render(): ReactNode {
    if (this.state.error) {
      return null;
    }
    return this.props.children;
  }
}
