import React, { Suspense, useEffect } from 'react';
import { isOverlayWindowMode } from '@/core/cinemaOverlayBridge';
import { logDiag } from '@/core/diagLog';
import { isTauriRuntime } from '@/core/tauriBridge';
import { useSubLensStore } from '@/stores/useSubLensStore';

// Code-split each runtime shell so Desktop, iPhone PWA & transparent Subtitle Overlay
// only download and parse their own bundle and CSS!
const AnthropicClaudeShell = React.lazy(() =>
  import('@/shells/anthropic-claude/AnthropicClaudeShell').then((m) => ({
    default: m.AnthropicClaudeShell,
  })),
);

const CinemaOverlayWindow = React.lazy(() =>
  import('@/shells/anthropic-claude/CinemaSubOverlay').then((m) => ({
    default: m.CinemaOverlayWindow,
  })),
);

const MobileShell = React.lazy(() =>
  import('@/shells/mobile-ios/MobileShell').then((m) => ({
    default: m.MobileShell,
  })),
);

function shouldUseMobileShell(runtimeMode: 'tauri' | 'remote' | 'preview'): boolean {
  if (isTauriRuntime()) return false;
  if (typeof window === 'undefined') return false;
  const params = new URLSearchParams(window.location.search);
  if (params.get('mobile') === '1') return true;
  if (params.get('desktop') === '1') return false;
  if (runtimeMode === 'remote') return true;
  const isTouchPhone =
    /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ||
    window.innerWidth <= 860;
  return isTouchPhone;
}

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[SubLens UI Crash]', error, info.componentStack);
    logDiag(
      'ERROR',
      'react:root',
      `${error.message || String(error)} :: ${(info.componentStack || '').slice(0, 600)}`,
    );
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            width: '100%',
            height: '100%',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: 14,
            padding: 32,
            background: '#1f1e1d',
            color: '#f4f3ee',
            fontFamily: 'system-ui, -apple-system, sans-serif',
            textAlign: 'center',
          }}
        >
          <div style={{ fontSize: 16, fontWeight: 600 }}>界面渲染遇到异常</div>
          <pre
            style={{
              maxWidth: 640,
              maxHeight: 200,
              overflow: 'auto',
              padding: '10px 14px',
              borderRadius: 10,
              background: '#282724',
              border: '1px solid #35342f',
              color: '#e57373',
              fontSize: 12,
              textAlign: 'left',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              userSelect: 'text',
            }}
          >
            {this.state.error.message || String(this.state.error)}
          </pre>
          <div style={{ display: 'flex', gap: 10 }}>
            <button
              onClick={() => this.setState({ error: null })}
              style={{
                padding: '7px 16px',
                borderRadius: 8,
                border: 'none',
                background: '#d97757',
                color: '#fff',
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              尝试恢复界面
            </button>
            <button
              onClick={() => window.location.reload()}
              style={{
                padding: '7px 16px',
                borderRadius: 8,
                border: '1px solid #4a4841',
                background: 'transparent',
                color: '#f4f3ee',
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              刷新窗口
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export const App: React.FC = () => {
  const isOverlay = isOverlayWindowMode();
  const init = useSubLensStore((s) => s.init);
  const runtimeMode = useSubLensStore((s) => s.runtimeMode);

  useEffect(() => {
    if (!isOverlay) {
      void init();
    }
  }, [init, isOverlay]);

  // Transparent owned floating subtitle window (`index.html?overlay=1`)
  if (isOverlay) {
    return (
      <Suspense fallback={null}>
        <CinemaOverlayWindow />
      </Suspense>
    );
  }

  const useMobile = shouldUseMobileShell(runtimeMode);

  return (
    <AppErrorBoundary>
      <div style={{ width: '100%', height: '100%', position: 'relative', overflow: 'hidden' }}>
        <Suspense
          fallback={<div style={{ width: '100%', height: '100%', background: '#1f1e1d' }} />}
        >
          {useMobile ? <MobileShell /> : <AnthropicClaudeShell />}
        </Suspense>
      </div>
    </AppErrorBoundary>
  );
};
