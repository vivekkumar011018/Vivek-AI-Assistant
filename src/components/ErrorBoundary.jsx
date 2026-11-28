import { Component } from 'react';

/**
 * Production Error Boundary preventing white-screen crashes in the HUD.
 */
export default class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      errorMessage: error?.message || 'Unexpected rendering error.',
    };
  }

  componentDidCatch(error, info) {
    console.error('Vivek AI UI ErrorBoundary caught:', error, info?.componentStack);
  }

  handleRecover = () => {
    this.setState({ hasError: false, errorMessage: '' });
    if (typeof this.props.onRecover === 'function') {
      this.props.onRecover();
    }
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          style={{
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '10px',
            padding: '20px',
            textAlign: 'center',
            background: 'rgba(18, 18, 22, 0.92)',
            color: '#f4f4f5',
            borderRadius: '14px',
            border: '1px solid rgba(248, 113, 113, 0.35)',
          }}
        >
          <div style={{ fontSize: '24px' }}>⚠️</div>
          <div style={{ fontSize: '13px', fontWeight: 600 }}>Something went wrong in the UI</div>
          <div style={{ fontSize: '11px', color: '#fca5a5', maxWidth: '300px', wordBreak: 'break-word' }}>
            {this.state.errorMessage}
          </div>
          <button type="button" className="btn-primary" onClick={this.handleRecover}>
            ↻ Recover Vivek AI
          </button>
        </div>
      );
    }

    return this.props.children;
  }
}
