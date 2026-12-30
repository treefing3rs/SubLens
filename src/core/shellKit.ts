import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useSubLensStore } from '@/stores/useSubLensStore';
import { usePrefs, useSubtitles } from './hooks';
import { eventToKeyCombo, type KeybindingActionId } from './prefs';
import { tauriApi } from './tauriBridge';
import type {
  AgyModelInfo,
  FuriganaMode,
  MediaInfo,
  SubtitleDisplayMode,
  SubtitleToken,
} from './types';

function safeStorageGet(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeStorageSet(key: string, val: string): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(key, val);
  } catch {
    // Ignore restricted storage environments
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return (
    el.tagName === 'INPUT' ||
    el.tagName === 'TEXTAREA' ||
    el.tagName === 'SELECT' ||
    el.isContentEditable
  );
}

export interface UseMediaGesturesOptions {
  onToggleExplorer?: () => void;
  onToggleDrawer?: () => void;
  onToggleCinema?: () => void;
  onExitCinema?: () => void;
  onToggleHiddenFiles?: () => Promise<boolean> | void;
  onOpenSettings?: () => void;
  /** Disable global playback shortcuts while a modal (e.g. Settings key recorder) is open */
  disabled?: boolean;
}

/**
 * Shared Bilibili Web + Language Reactor keyboard & VideoStage gesture engine.
 * Driven dynamically by `prefs.keybindings`, `prefs.seekStepSec`, `prefs.holdSpeedRate`,
 * and `prefs.subOffsetStepSec`.
 */
export function useMediaGestures(options: UseMediaGesturesOptions = {}) {
  const { prefs } = usePrefs();
  const [osdHint, setOsdHint] = useState<string | null>(null);

  const osdTimerRef = useRef<number | null>(null);
  const clickTimerRef = useRef<number | null>(null);
  const holdForwardTimerRef = useRef<number | null>(null);
  const holdingForwardRef = useRef(false);
  const heldForwardCodeRef = useRef<string | null>(null);
  const prevRateRef = useRef(1.0);

  const optionsRef = useRef(options);
  optionsRef.current = options;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const flashOsd = useCallback((text: string, durationMs = 1500) => {
    setOsdHint(text);
    if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
    osdTimerRef.current = window.setTimeout(() => {
      setOsdHint(null);
      osdTimerRef.current = null;
    }, durationMs);
  }, []);

  // Single mount-time binding: reads live Zustand state via `getState()` instead of re-binding 15x/sec!
  useEffect(() => {
    const restoreHoldForward = () => {
      if (holdForwardTimerRef.current) {
        window.clearTimeout(holdForwardTimerRef.current);
        holdForwardTimerRef.current = null;
      }
      if (holdingForwardRef.current) {
        holdingForwardRef.current = false;
        heldForwardCodeRef.current = null;
        const rate = prevRateRef.current || 1.0;
        void useSubLensStore.getState().setPlaybackRate(rate);
        flashOsd(`恢复 ${rate}x`);
      }
    };

    const matchAction = (combo: string | null): KeybindingActionId | null => {
      if (!combo) return null;
      const kb = prefsRef.current.keybindings;
      for (const action of Object.keys(kb) as KeybindingActionId[]) {
        if (kb[action]?.includes(combo)) {
          return action;
        }
      }
      return null;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (optionsRef.current.disabled) return;
      if (isTypingTarget(e.target)) return;

      const store = useSubLensStore.getState();

      if (e.key === 'Escape') {
        if (store.selection) {
          store.clearSelection();
        } else if (store.player.isFullscreen) {
          void store.toggleFullscreen();
        } else {
          optionsRef.current.onExitCinema?.();
        }
        return;
      }

      const exactCombo = eventToKeyCombo(e);
      let action = matchAction(exactCombo);
      if (!action && e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
        const baseCombo = eventToKeyCombo(e, { ignoreShift: true });
        const baseAction = matchAction(baseCombo);
        if (baseAction === 'subOffsetMinus' || baseAction === 'subOffsetPlus') {
          action = baseAction;
        }
      }

      if (!action) return;
      e.preventDefault();

      const p = prefsRef.current;

      switch (action) {
        case 'toggleHiddenFiles': {
          const res = optionsRef.current.onToggleHiddenFiles?.();
          if (res && typeof (res as Promise<boolean>).then === 'function') {
            void (res as Promise<boolean>).then((shown) => {
              flashOsd(shown ? '已临时显示隐藏目录' : '已隐藏系统隐藏目录');
            });
          }
          break;
        }
        case 'toggleExplorer':
          optionsRef.current.onToggleExplorer?.();
          break;
        case 'toggleCompanion':
          optionsRef.current.onToggleDrawer?.();
          break;
        case 'openSettings':
          optionsRef.current.onOpenSettings?.();
          break;
        case 'playPause':
          void store.togglePlay();
          break;
        case 'seekForward': {
          if (e.repeat) return;
          holdingForwardRef.current = false;
          heldForwardCodeRef.current = e.code;
          prevRateRef.current = store.player.playbackRate;
          holdForwardTimerRef.current = window.setTimeout(() => {
            holdingForwardRef.current = true;
            void useSubLensStore.getState().setPlaybackRate(p.holdSpeedRate);
            setOsdHint(`${p.holdSpeedRate.toFixed(1)}x 倍速快进中`);
          }, 280);
          break;
        }
        case 'seekBack':
          void store.seekRelative(-p.seekStepSec);
          flashOsd(`-${p.seekStepSec}s`);
          break;
        case 'volumeUp': {
          const next = Math.min(130, Math.round(store.player.volume + 10));
          void store.setVolume(next);
          flashOsd(`音量 ${next}%`);
          break;
        }
        case 'volumeDown': {
          const next = Math.max(0, Math.round(store.player.volume - 10));
          void store.setVolume(next);
          flashOsd(`音量 ${next}%`);
          break;
        }
        case 'mute':
          void store.toggleMute();
          flashOsd(store.player.muted ? '取消静音' : '已静音');
          break;
        case 'fullscreen':
          void store.toggleFullscreen();
          break;
        case 'prevEpisode':
          void store.openPrevEpisode();
          break;
        case 'nextEpisode':
          void store.openNextEpisode();
          break;
        case 'prevCue':
          void store.jumpPrevCue();
          flashOsd('上一句');
          break;
        case 'nextCue':
          void store.jumpNextCue();
          flashOsd('下一句');
          break;
        case 'replayCue':
          void store.replayCurrentCue();
          flashOsd('重播当前句');
          break;
        case 'autoPause':
          store.toggleAutoPause();
          flashOsd(!store.autoPauseEnabled ? '逐句暂停: 开' : '逐句暂停: 关');
          break;
        case 'loopCue':
          store.toggleLoopCurrentCue();
          flashOsd(!store.isLoopingCue ? '单句复读: 开' : '单句复读: 关');
          break;
        case 'cycleSubMode':
          store.cycleDisplayMode();
          break;
        case 'subOffsetMinus': {
          const step = e.shiftKey ? -0.1 : -p.subOffsetStepSec;
          const next = Math.round((store.subOffsetSec + step) * 10) / 10;
          void store.adjustSubOffset(step);
          flashOsd(
            next === 0
              ? '字幕轴已归零'
              : `字幕提前 ${next > 0 ? `+${next.toFixed(1)}` : next.toFixed(1)}s`,
          );
          break;
        }
        case 'subOffsetPlus': {
          const step = e.shiftKey ? 0.1 : p.subOffsetStepSec;
          const next = Math.round((store.subOffsetSec + step) * 10) / 10;
          void store.adjustSubOffset(step);
          flashOsd(
            next === 0
              ? '字幕轴已归零'
              : `字幕延后 ${next > 0 ? `+${next.toFixed(1)}` : next.toFixed(1)}s`,
          );
          break;
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (heldForwardCodeRef.current && e.code === heldForwardCodeRef.current) {
        heldForwardCodeRef.current = null;
        if (holdForwardTimerRef.current) {
          window.clearTimeout(holdForwardTimerRef.current);
          holdForwardTimerRef.current = null;
        }
        if (holdingForwardRef.current) {
          holdingForwardRef.current = false;
          const rate = prevRateRef.current || 1.0;
          void useSubLensStore.getState().setPlaybackRate(rate);
          flashOsd(`恢复 ${rate}x`);
        } else if (!optionsRef.current.disabled && !isTypingTarget(e.target)) {
          const step = prefsRef.current.seekStepSec;
          void useSubLensStore.getState().seekRelative(step);
          flashOsd(`+${step}s`);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', restoreHoldForward);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', restoreHoldForward);
    };
  }, [flashOsd]);

  useEffect(() => {
    return () => {
      if (osdTimerRef.current) window.clearTimeout(osdTimerRef.current);
      if (clickTimerRef.current) window.clearTimeout(clickTimerRef.current);
      if (holdForwardTimerRef.current) window.clearTimeout(holdForwardTimerRef.current);
    };
  }, []);

  const onStageClick = useCallback(() => {
    if (!useSubLensStore.getState().player.media) return;
    if (clickTimerRef.current) window.clearTimeout(clickTimerRef.current);
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      void useSubLensStore.getState().togglePlay();
    }, 210);
  }, []);

  const onStageDoubleClick = useCallback(() => {
    if (!useSubLensStore.getState().player.media) return;
    if (clickTimerRef.current) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    if (optionsRef.current.onToggleCinema) {
      optionsRef.current.onToggleCinema();
    } else {
      void useSubLensStore.getState().toggleFullscreen();
    }
  }, []);

  const onStageWheel = useCallback(
    (e: React.WheelEvent) => {
      const store = useSubLensStore.getState();
      if (!store.player.media) return;
      e.preventDefault();
      const delta = e.deltaY < 0 ? 5 : -5;
      const next = Math.max(0, Math.min(130, Math.round(store.player.volume + delta)));
      void store.setVolume(next);
      flashOsd(`音量 ${next}%`);
    },
    [flashOsd],
  );

  return {
    osdHint,
    flashOsd,
    stageHandlers: {
      onClick: onStageClick,
      onDoubleClick: onStageDoubleClick,
      onWheel: onStageWheel,
    },
  };
}

/**
 * Executes a forwarded key event from the standalone Cinema subtitle overlay window
 * using the user's live `prefs.keybindings`, `seekStepSec`, and `subOffsetStepSec`.
 */
export function dispatchForwardedOverlayKey(
  ev: {
    key: string;
    code: string;
    shiftKey?: boolean;
    ctrlKey?: boolean;
    altKey?: boolean;
    metaKey?: boolean;
  },
  callbacks: { onExitCinema?: () => void },
): void {
  const store = useSubLensStore.getState();
  const p = store.prefs;
  if (ev.key === 'Escape') {
    if (store.selection) store.clearSelection();
    else if (store.player.isFullscreen) void store.toggleFullscreen();
    else callbacks.onExitCinema?.();
    return;
  }

  const fakeEvt = {
    code: ev.code,
    shiftKey: Boolean(ev.shiftKey),
    ctrlKey: Boolean(ev.ctrlKey),
    altKey: Boolean(ev.altKey),
    metaKey: Boolean(ev.metaKey),
  } as KeyboardEvent;

  const matchAction = (combo: string | null): KeybindingActionId | null => {
    if (!combo) return null;
    for (const action of Object.keys(p.keybindings) as KeybindingActionId[]) {
      if (p.keybindings[action]?.includes(combo)) return action;
    }
    return null;
  };

  let action = matchAction(eventToKeyCombo(fakeEvt));
  if (!action && fakeEvt.shiftKey && !fakeEvt.ctrlKey && !fakeEvt.metaKey && !fakeEvt.altKey) {
    const base = matchAction(eventToKeyCombo(fakeEvt, { ignoreShift: true }));
    if (base === 'subOffsetMinus' || base === 'subOffsetPlus') action = base;
  }
  if (!action) return;

  switch (action) {
    case 'playPause':
      void store.togglePlay();
      break;
    case 'seekBack':
      void store.seekRelative(-p.seekStepSec);
      break;
    case 'seekForward':
      void store.seekRelative(p.seekStepSec);
      break;
    case 'volumeUp':
      void store.setVolume(Math.min(130, Math.round(store.player.volume + 10)));
      break;
    case 'volumeDown':
      void store.setVolume(Math.max(0, Math.round(store.player.volume - 10)));
      break;
    case 'mute':
      void store.toggleMute();
      break;
    case 'fullscreen':
      void store.toggleFullscreen();
      break;
    case 'prevEpisode':
      void store.openPrevEpisode();
      break;
    case 'nextEpisode':
      void store.openNextEpisode();
      break;
    case 'prevCue':
      void store.jumpPrevCue();
      break;
    case 'nextCue':
      void store.jumpNextCue();
      break;
    case 'replayCue':
      void store.replayCurrentCue();
      break;
    case 'autoPause':
      store.toggleAutoPause();
      break;
    case 'loopCue':
      store.toggleLoopCurrentCue();
      break;
    case 'cycleSubMode':
      store.cycleDisplayMode();
      break;
    case 'subOffsetMinus':
      void store.adjustSubOffset(ev.shiftKey ? -0.1 : -p.subOffsetStepSec);
      break;
    case 'subOffsetPlus':
      void store.adjustSubOffset(ev.shiftKey ? 0.1 : p.subOffsetStepSec);
      break;
  }
}

/**
 * Shared token click, drag-to-phrase, Shift+click range, and double-click quick-ask helper.
 */
export function useTokenSelection(onDoubleClickWord?: () => void) {
  const subs = useSubtitles();
  const [dragAnchor, setDragAnchor] = useState<{
    cueId: string;
    tokenIdx: number;
  } | null>(null);

  useEffect(() => {
    if (!dragAnchor) return;
    const clear = () => setDragAnchor(null);
    window.addEventListener('mouseup', clear);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('mouseup', clear);
      window.removeEventListener('blur', clear);
    };
  }, [dragAnchor]);

  const handleTokenMouseDown = useCallback(
    (e: React.MouseEvent, cueId: string, tok: SubtitleToken) => {
      if (!tok.selectable) return;
      e.stopPropagation();
      if (e.shiftKey && subs.selection && subs.selection.cueId === cueId) {
        subs.selectPhrase(cueId, subs.selection.startTokenIndex, tok.index);
        return;
      }
      setDragAnchor({ cueId, tokenIdx: tok.index });
      subs.selectWord(cueId, tok.index);
    },
    [subs],
  );

  const handleTokenMouseEnter = useCallback(
    (cueId: string, tok: SubtitleToken) => {
      if (!dragAnchor || dragAnchor.cueId !== cueId || !tok.selectable) return;
      subs.selectPhrase(cueId, dragAnchor.tokenIdx, tok.index);
    },
    [dragAnchor, subs],
  );

  const handleTokenDoubleClick = useCallback(
    (e: React.MouseEvent, cueId: string, tok: SubtitleToken) => {
      if (!tok.selectable) return;
      e.stopPropagation();
      subs.selectWord(cueId, tok.index);
      onDoubleClickWord?.();
    },
    [subs, onDoubleClickWord],
  );

  const isTokenSelected = useCallback(
    (cueId: string, tokenIndex: number) => {
      const sel = subs.selection;
      return (
        sel !== null &&
        sel.cueId === cueId &&
        tokenIndex >= sel.startTokenIndex &&
        tokenIndex <= sel.endTokenIndex
      );
    },
    [subs.selection],
  );

  return {
    handleTokenMouseDown,
    handleTokenMouseEnter,
    handleTokenDoubleClick,
    isTokenSelected,
  };
}

export interface UseResizablePaneOptions {
  storageKey: string;
  defaultSize: number;
  min: number;
  max: number;
  axis: 'horizontal' | 'vertical';
  /** Invert delta when dragging left/top edge of a right/bottom-anchored pane */
  invert?: boolean;
}

export function useResizablePane({
  storageKey,
  defaultSize,
  min,
  max,
  axis,
  invert = false,
}: UseResizablePaneOptions) {
  const [size, setSize] = useState<number>(() => {
    const raw = Number(safeStorageGet(storageKey));
    if (Number.isFinite(raw) && raw >= min && raw <= max) return raw;
    return defaultSize;
  });
  const [isDragging, setIsDragging] = useState(false);
  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      cleanupRef.current?.();
      cleanupRef.current = null;
    };
  }, []);

  const onMouseDown = useCallback(
    (e: React.MouseEvent) => {
      e.preventDefault();
      cleanupRef.current?.();
      const startPos = axis === 'horizontal' ? e.clientX : e.clientY;
      const startSize = size;
      let latestSize = startSize;
      const prevCursor = document.body.style.cursor;
      document.body.style.cursor = axis === 'horizontal' ? 'col-resize' : 'row-resize';
      setIsDragging(true);

      const onMove = (ev: MouseEvent) => {
        const curPos = axis === 'horizontal' ? ev.clientX : ev.clientY;
        const delta = invert ? startPos - curPos : curPos - startPos;
        latestSize = Math.max(min, Math.min(max, Math.round(startSize + delta)));
        setSize(latestSize);
      };

      const finish = () => {
        document.body.style.cursor = prevCursor;
        setIsDragging(false);
        safeStorageSet(storageKey, String(latestSize));
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', finish);
        cleanupRef.current = null;
      };

      cleanupRef.current = finish;
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', finish);
    },
    [axis, invert, max, min, size, storageKey],
  );

  return { size, setSize, isDragging, onMouseDown };
}

export function useLiveElapsed(startedAt?: number, active = false): string {
  const [sec, setSec] = useState(0);
  useEffect(() => {
    if (!startedAt || !active) {
      setSec(0);
      return;
    }
    const update = () => setSec(Math.max(0, (Date.now() - startedAt) / 1000));
    update();
    const id = window.setInterval(update, 200);
    return () => window.clearInterval(id);
  }, [startedAt, active]);
  return `${sec.toFixed(1)}s`;
}

export function formatEpisodeTag(media: Pick<MediaInfo, 'season' | 'episode'>): string {
  if (media.season !== undefined && media.episode !== undefined) {
    return `S${String(media.season).padStart(2, '0')}E${String(media.episode).padStart(2, '0')}`;
  }
  if (media.episode !== undefined) {
    return `E${String(media.episode).padStart(2, '0')}`;
  }
  return '';
}

export function nextFuriganaMode(cur: FuriganaMode): FuriganaMode {
  return cur === 'on' ? 'hover' : cur === 'hover' ? 'off' : 'on';
}

export function furiganaLabel(mode: FuriganaMode): string {
  return mode === 'on' ? '振假名 开' : mode === 'hover' ? '振假名 悬停' : '振假名 关';
}

export function displayModeLabel(mode: SubtitleDisplayMode): string {
  return mode === 'bilingual' ? '双语' : mode === 'target' ? '仅外语' : '盲听';
}

export function resolveModelLabel(models: AgyModelInfo[], modelId?: string): string {
  if (!modelId) return '';
  return models.find((m) => m.id === modelId)?.label || modelId;
}

export function extractFolderLabel(rootPath: string | null): string {
  if (!rootPath) return '媒体目录';
  const parts = rootPath.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] || rootPath;
}

/**
 * Headless window controls hook for custom frameless titlebar (minimize / maximize / close / drag).
 */
export function useWindowControls() {
  const [isMaximized, setIsMaximized] = useState(false);

  useEffect(() => {
    let active = true;
    const sync = () => {
      void tauriApi
        .windowIsMaximized()
        .then((v) => {
          if (active) setIsMaximized(v);
        })
        .catch(() => {});
    };
    sync();

    let unlisten: (() => void) | undefined;
    tauriApi
      .windowOnResized(sync)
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

  const minimize = useCallback(() => {
    void tauriApi.windowMinimize().catch(() => {});
  }, []);

  const toggleMaximize = useCallback(() => {
    void tauriApi.windowToggleMaximize().catch(() => {});
  }, []);

  const close = useCallback(() => {
    void tauriApi.windowClose().catch(() => {});
  }, []);

  const startDragging = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0) return;
    void tauriApi.windowStartDragging().catch(() => {});
  }, []);

  return {
    isMaximized,
    minimize,
    toggleMaximize,
    close,
    startDragging,
  };
}
