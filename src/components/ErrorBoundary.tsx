import { AlertTriangle, RefreshCw } from "lucide-react";
import { Component, type ReactNode } from "react";

/** Keeps a crash in one part of the UI (a pane, a view) from blanking the whole window. */
export class ErrorBoundary extends Component<{ children: ReactNode; label: string }, { error: Error | null }> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    console.error(`[${this.props.label}]`, error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="empty-state" role="alert">
        <AlertTriangle size={36} strokeWidth={1.2} />
        <div className="empty-title">Something went wrong in this {this.props.label}</div>
        <div className="muted empty-msg">{this.state.error.message}</div>
        <div className="empty-actions">
          <button className="btn" onClick={() => this.setState({ error: null })}>
            <RefreshCw size={13} /> Try Again
          </button>
        </div>
      </div>
    );
  }
}
