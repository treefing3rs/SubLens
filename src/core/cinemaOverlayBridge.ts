import { useEffect, useRef } from 'react';
import { isTauriRuntime, tauriApi } from './tauriBridge';
import type {
  AskPreset,
  DictEntry,
  FuriganaMode,
  SubtitleCue,
  SubtitleDisplayMode,
  SubtitleSelection,
} from './types';

export interface CinemaOverlayState {
  activeCue: SubtitleCue | null;
  displayMode: SubtitleDisplayMode;
  furiganaMode: FuriganaMode;
  selection: SubtitleSelection | null;
  dictResult: DictEntry | null;
  dictLoading: boolean;
  presets: AskPreset[];
  includeFrame: boolean;
  noteSavedToast: boolean;
  fontSizePx: number;
  showBackdrop: boolean;
  baseBottomPx: number;
}

export type CinemaOverlayAction =
  | { type: 'selectWord'; cueId: string; tokenIndex: number }
  | { type: 'selectPhrase'; cueId: string; startTokenIndex: number; endTokenIndex: number }
  | { type: 'selectSentence'; cueId: string }
  | { type: 'clearSelection' }
  | { type: 'askPreset'; presetId: string; includeFrame: boolean }
  | { type: 'askCustom'; question: string; includeFrame: boolean }
  | { type: 'toggleIncludeFrame' }
  | { type: 'saveNote' }
  | { type: 'setOverlayBottom'; bottomPx: number }
  | { type: 'setOverlayFontSize'; fontSizePx: number }
  | { type: 'toggleOverlayBackdrop' }
  | { type: 'resetOverlayBottom' }
  | { type: 'togglePlay' }
  | { type: 'toggleFullscreen' }
  | { type: 'adjustVolume'; delta: number }
  | {
      type: 'forwardKey';
      key: string;
      code: string;
      shiftKey?: boolean;
      ctrlKey?: boolean;
      altKey?: boolean;
      metaKey?: boolean;
    };

/**
 * Headless host hook for syncing the native Tauri transparent owned subtitle overlay window.
 * No-ops gracefully in browser preview mode (where the shell renders the same React view inline).
 */
export function useCinemaOverlayHost(params: {
  visible: boolean;
  bottomOffsetCss: number;
  state: CinemaOverlayState;
  onAction: (action: CinemaOverlayAction) => void;
}) {
  const { visible, bottomOffsetCss, state, onAction } = params;
  const onActionRef = useRef(onAction);
  onActionRef.current = onAction;

  const expanded = Boolean(state.selection);

  // Sync transparent owned window bounds & visibility in Tauri desktop
  useEffect(() => {
    if (!isTauriRuntime()) return;
    void tauriApi.overlaySyncBounds(visible, bottomOffsetCss, expanded).catch(() => {});
  }, [visible, bottomOffsetCss, expanded]);

  // Hide overlay cleanly on unmount
  useEffect(() => {
    if (!isTauriRuntime()) return;
    return () => {
      void tauriApi.overlaySyncBounds(false, 0, false).catch(() => {});
    };
  }, []);

  // Push subtitle & dictionary state snapshots to overlay window
  useEffect(() => {
    if (!isTauriRuntime() || !visible) return;
    void tauriApi.overlaySyncState(state).catch(() => {});
  }, [visible, state]);

  // Receive user interactions from the transparent overlay window
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    tauriApi
      .onOverlayAction((payload) => {
        if (!active || !payload || typeof payload !== 'object') return;
        onActionRef.current(payload as CinemaOverlayAction);
      })
      .then((fn) => {
        if (!active) fn();
        else unlisten = fn;
      })
      .catch(() => {});
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);
}

export function isOverlayWindowMode(): boolean {
  return (
    typeof window !== 'undefined' &&
    new URLSearchParams(window.location.search).get('overlay') === '1'
  );
}

export function isDesktopTauriRuntime(): boolean {
  return isTauriRuntime();
}

export { tauriApi as overlayWindowBridge };
