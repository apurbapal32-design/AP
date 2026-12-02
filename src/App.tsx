import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import './firebase';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

class TerminalErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, errorMessage: error?.message || 'Unexpected terminal error' };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('TerminalErrorBoundary caught error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex h-screen w-screen flex-col items-center justify-center bg-[#070410] px-6 text-center text-slate-200">
          <h1 className="text-xl font-bold text-rose-400">Nifty200 Intraday AI Scanner</h1>
          <p className="mt-2 max-w-md text-sm text-slate-400">{this.state.errorMessage}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-4 rounded-lg bg-cyan-500/20 px-4 py-2 text-xs font-semibold text-cyan-300 border border-cyan-400/40 hover:bg-cyan-500/30 cursor-pointer"
          >
            Reload Terminal
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

export function App() {
  return (
    <TerminalErrorBoundary>
      <main className="h-screen w-screen overflow-hidden bg-[#070410]">
        <iframe
          src="/quant_screener_dashboard.html"
          title="Nifty200 Intraday AI Scanner"
          className="h-full w-full border-0 block"
          allow="clipboard-read; clipboard-write"
        />
      </main>
    </TerminalErrorBoundary>
  );
}

export default App;
