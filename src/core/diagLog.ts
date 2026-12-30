import { isRemoteLanActive, remoteApi } from './remoteBridge';
import { isTauriRuntime, tauriApi } from './tauriBridge';

export type DiagLevel = 'INFO' | 'WARN' | 'ERROR';

let globalHandlersInstalled = false;

/**
 * Sends lightweight structured diagnostics & crash stacks to `<data_dir>/logs/sublens.log`.
 * Works on both Desktop Tauri and iPhone LAN PWA (forwarding mobile errors to PC log).
 */
export function logDiag(level: DiagLevel, scope: string, message: string): void {
  if (isTauriRuntime()) {
    void tauriApi.diagLogWrite(level, scope, message).catch(() => {});
  } else if (isRemoteLanActive()) {
    void remoteApi.diagLogWrite(level, scope, message).catch(() => {});
  }
}

export function installGlobalErrorHandlers(): void {
  if (globalHandlersInstalled || typeof window === 'undefined') return;
  globalHandlersInstalled = true;

  window.addEventListener('error', (event) => {
    const loc = event.filename
      ? `${event.filename}:${event.lineno}:${event.colno}`
      : 'unknown';
    const stack =
      event.error && typeof event.error === 'object' && 'stack' in event.error
        ? String((event.error as Error).stack).slice(0, 600)
        : '';
    logDiag(
      'ERROR',
      'window:error',
      `${event.message || 'Uncaught error'} @ ${loc}${stack ? ` :: ${stack}` : ''}`,
    );
  });

  window.addEventListener('unhandledrejection', (event) => {
    const reason = event.reason;
    const msg =
      reason instanceof Error
        ? `${reason.message}${reason.stack ? ` :: ${reason.stack.slice(0, 600)}` : ''}`
        : String(reason);
    logDiag('ERROR', 'window:promise', `Unhandled rejection: ${msg}`);
  });
}
