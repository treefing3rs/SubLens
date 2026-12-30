import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  BookmarkPlus,
  BookOpen,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Cpu,
  FastForward,
  FileText,
  Film,
  Folder,
  Layers,
  Library,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Moon,
  Pause,
  Play,
  Power,
  Repeat,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  Subtitles,
  Sun,
  Trash2,
  Unlock,
  Wand2,
  X,
} from 'lucide-react';
import {
  useCompanion,
  useExplorer,
  useLibrary,
  usePlaybackTime,
  usePlayer,
  usePrefs,
  useRemoteCompanion,
  useSubtitles,
} from '@/core/hooks';
import { formatTime } from '@/core/mediaMeta';
import { filterNotesByQuery } from '@/core/notesExport';
import type { ExplorerSortMode } from '@/core/prefs';
import {
  remotePlayerHost,
  type RemoteStreamSnapshot,
} from '@/core/remotePlayerHost';
import {
  displayModeLabel,
  formatEpisodeTag,
  resolveModelLabel,
} from '@/core/shellKit';
import type {
  DirEntryItem,
  HistoryEntry,
  SubtitleDisplayMode,
  SubtitleToken,
} from '@/core/types';
import { AntigravityMessage } from '@/components/AntigravityMessage';
import { groupModelsByFamily } from '@/shells/anthropic-claude/modelGrouping';
import styles from './mobileIos.module.css';

type MobileTab = 'library' | 'study' | 'transcript' | 'notes';
type GestureMode = 'idle' | 'seek' | 'brightness' | 'speed';

const SPEED_STEPS = [1, 1.25, 1.5, 2, 0.75];

const MOBILE_SORT_OPTIONS: { id: ExplorerSortMode; label: string }[] = [
  { id: 'name', label: '名称' },
  { id: 'recent-watch', label: '最近看' },
  { id: 'modified', label: '修改' },
];

const MOBILE_SUB_DISPLAY_OPTIONS: { id: SubtitleDisplayMode; label: string }[] = [
  { id: 'bilingual', label: '双语' },
  { id: 'target', label: '仅外语' },
  { id: 'off', label: '无字幕' },
];

function mobileDisplayModeLabel(mode: SubtitleDisplayMode): string {
  return mode === 'off' ? '无字幕' : displayModeLabel(mode);
}

function normMobilePath(p: string): string {
  return p
    .replace(/^\\\\\?\\/, '')
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase();
}

function getFolderLatestWatch(folderPath: string, allHistory: HistoryEntry[]): number {
  const prefix = `${normMobilePath(folderPath)}\\`;
  let latest = 0;
  for (const h of allHistory) {
    if (normMobilePath(h.mediaPath).startsWith(prefix) && h.updatedAt > latest) {
      latest = h.updatedAt;
    }
  }
  return latest;
}

export const MobileShell: React.FC = () => {
  const player = usePlayer();
  const subs = useSubtitles();
  const ai = useCompanion();
  const library = useLibrary();
  const explorer = useExplorer();
  const { prefs, updatePrefs } = usePrefs();
  const remote = useRemoteCompanion();

  const darkMode = prefs.darkMode;
  const media = player.state.media;
  const activeCue = subs.activeCue;

  const [tab, setTab] = useState<MobileTab>('library');
  const [recentCollapsed, setRecentCollapsed] = useState<boolean>(
    () => localStorage.getItem('sublens:mobile:recent-collapsed') === '1',
  );

  // Bilibili comment-style scroll-collapse: collapses video+sub into a 44px mini bar so AI Chat gets 75%+ screen height!
  const [readerExpanded, setReaderExpanded] = useState(false);

  // Ported Desktop Subtitle Appearance Customizations (persisted locally on phone)
  const [subFontSizePx, setSubFontSizePx] = useState<number>(() => {
    const raw = Number(localStorage.getItem('sublens:mobile:sub-font'));
    return Number.isFinite(raw) && raw >= 14 && raw <= 26 ? raw : 18;
  });
  const [subBackdrop, setSubBackdrop] = useState<boolean>(
    () => localStorage.getItem('sublens:mobile:sub-backdrop') !== '0',
  );
  const [cinemaSubBottomPx, setCinemaSubBottomPx] = useState<number>(() => {
    const raw = Number(localStorage.getItem('sublens:mobile:cinema-sub-bottom'));
    return Number.isFinite(raw) && raw >= 10 && raw <= 110 ? raw : 18;
  });

  // Viewport tracking for native landscape & forced 90° landscape on iOS without unlocking rotation lock
  const [viewport, setViewport] = useState<{ w: number; h: number }>(() =>
    typeof window !== 'undefined'
      ? { w: window.innerWidth, h: window.innerHeight }
      : { w: 393, h: 852 },
  );
  const isPhysicalLandscape = viewport.w > viewport.h && viewport.h <= 560;
  const [cinemaManual, setCinemaManual] = useState(false);
  const isCinema = cinemaManual || (isPhysicalLandscape && Boolean(media));
  const isForcedLandscape = cinemaManual && !isPhysicalLandscape;

  const [hudVisible, setHudVisible] = useState(true);
  const [screenLocked, setScreenLocked] = useState(false);
  const [videoBrightness, setVideoBrightness] = useState(1.0);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const [gestureToast, setGestureToast] = useState<string | null>(null);
  const [speedHoldLabel, setSpeedHoldLabel] = useState<string | null>(null);
  const [seekOsd, setSeekOsd] = useState<{
    targetSec: number;
    deltaSec: number;
  } | null>(null);
  const [brightnessOsd, setBrightnessOsd] = useState<number | null>(null);

  const [powerSheetOpen, setPowerSheetOpen] = useState(false);
  const [studioSheetOpen, setStudioSheetOpen] = useState(false);
  const [modelSheetOpen, setModelSheetOpen] = useState(false);
  const [hiddenPinSheetOpen, setHiddenPinSheetOpen] = useState(false);
  const [hiddenPinInput, setHiddenPinInput] = useState('');
  const [hiddenPinErr, setHiddenPinErr] = useState<string | null>(null);

  // Pairing PIN input state
  const [pairPinInput, setPairPinInput] = useState('');
  const [pairBusy, setPairBusy] = useState(false);

  // Bedtime power 2-step confirmation
  const [confirmPowerAction, setConfirmPowerAction] = useState<
    'shutdown-now' | 'sleep-now' | null
  >(null);

  // Explorer drill-down path
  const [browseDir, setBrowseDir] = useState<string | null>(null);

  // AI composer, Transcript & Notes search
  const [draft, setDraft] = useState('');
  const [transcriptQuery, setTranscriptQuery] = useState('');
  const [notesQuery, setNotesQuery] = useState('');
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  // Remote HLS stream status
  const [streamSnap, setStreamSnap] = useState<RemoteStreamSnapshot>(() =>
    remotePlayerHost.getSnapshot(),
  );

  // Scrubber drag state (ref holds exact latest target so touchEnd/touchCancel never reads stale state!)
  const [scrubValue, setScrubValue] = useState<number | null>(null);
  const scrubTargetRef = useRef<number | null>(null);
  const scrubberTrackRef = useRef<HTMLDivElement | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const paneRef = useRef<HTMLElement | null>(null);
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  const activeTranscriptRowRef = useRef<HTMLDivElement | null>(null);
  const panePullRef = useRef<{ startY: number; eligible: boolean; triggered: boolean }>({
    startY: 0,
    eligible: false,
    triggered: false,
  });
  const miniBarDragYRef = useRef<number | null>(null);
  const lastExpandTsRef = useRef<number>(0);
  const hudTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const singleTapTimerRef = useRef<number | null>(null);
  const lastTapTimeRef = useRef<number>(0);

  // Bilibili Gesture tracking refs
  const touchRef = useRef<{
    active: boolean;
    startX: number;
    startY: number;
    relX: number;
    mode: GestureMode;
    startTimeSec: number;
    startBrightness: number;
    targetSec: number;
    holdTimer: number | null;
    preHoldRate: number;
    moved: boolean;
  }>({
    active: false,
    startX: 0,
    startY: 0,
    relX: 0.5,
    mode: 'idle',
    startTimeSec: 0,
    startBrightness: 1,
    targetSec: 0,
    holdTimer: null,
    preHoldRate: 1,
    moved: false,
  });

  // Sync html/body background & iOS theme-color dynamically -> ZERO white bars on full-screen iPhone!
  useEffect(() => {
    const bg = isCinema ? '#000000' : darkMode ? '#1F1E1D' : '#FAF9F5';
    document.documentElement.style.backgroundColor = bg;
    document.body.style.backgroundColor = bg;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', bg);
  }, [darkMode, isCinema]);

  useEffect(() => {
    return remotePlayerHost.subscribeSnapshot(setStreamSnap);
  }, []);

  const setVideoNode = useCallback((el: HTMLVideoElement | null) => {
    videoRef.current = el;
    remotePlayerHost.attachVideo(el);
  }, []);

  useEffect(() => {
    const updateSize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    window.addEventListener('resize', updateSize);
    window.addEventListener('orientationchange', updateSize);
    window.visualViewport?.addEventListener('resize', updateSize);
    return () => {
      window.removeEventListener('resize', updateSize);
      window.removeEventListener('orientationchange', updateSize);
      window.visualViewport?.removeEventListener('resize', updateSize);
    };
  }, []);

  useEffect(() => {
    if (!browseDir && explorer.rootPath) {
      setBrowseDir(explorer.rootPath);
    }
  }, [browseDir, explorer.rootPath]);

  const hasCountdown = Boolean(remote.powerStatus?.scheduledAction);
  const refreshPower = remote.refreshPowerStatus;
  useEffect(() => {
    if (!powerSheetOpen && !hasCountdown) return;
    void refreshPower();
    const id = window.setInterval(() => {
      void refreshPower();
    }, 3000);
    return () => window.clearInterval(id);
  }, [powerSheetOpen, hasCountdown, refreshPower]);

  // Auto-switch to Study tab when a word is tapped in Portrait mode
  useEffect(() => {
    if (subs.selection && !isCinema) {
      setTab('study');
    }
  }, [subs.selection, isCinema]);

  // Auto-grow AI composer textarea (1–5 lines, matching Desktop ergonomics)
  useLayoutEffect(() => {
    const el = composerInputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(124, Math.max(34, el.scrollHeight))}px`;
  }, [draft, tab, isCinema]);

  // Auto-scroll Transcript tab to active cue when entering the tab
  useEffect(() => {
    if (tab !== 'transcript' || isCinema || transcriptQuery.trim()) return;
    const id = window.setTimeout(() => {
      activeTranscriptRowRef.current?.scrollIntoView({
        block: 'center',
        behavior: 'smooth',
      });
    }, 80);
    return () => window.clearTimeout(id);
  }, [tab, isCinema, transcriptQuery, media?.filePath]);

  // Reset scroll-to-bottom indicator when switching tabs
  useEffect(() => {
    if (tab !== 'study') setShowScrollBottom(false);
  }, [tab]);

  const updateSubFontSize = (px: number) => {
    const v = Math.max(14, Math.min(26, Math.round(px)));
    setSubFontSizePx(v);
    localStorage.setItem('sublens:mobile:sub-font', String(v));
  };

  const toggleSubBackdrop = () => {
    setSubBackdrop((prev) => {
      const next = !prev;
      localStorage.setItem('sublens:mobile:sub-backdrop', next ? '1' : '0');
      return next;
    });
  };

  const updateCinemaSubBottom = (px: number) => {
    const v = Math.max(10, Math.min(110, Math.round(px)));
    setCinemaSubBottomPx(v);
    localStorage.setItem('sublens:mobile:cinema-sub-bottom', String(v));
  };

  const toggleRecentCollapsed = () => {
    setRecentCollapsed((prev) => {
      const next = !prev;
      localStorage.setItem('sublens:mobile:recent-collapsed', next ? '1' : '0');
      return next;
    });
  };

  const enterLandscapeCinema = () => {
    setReaderExpanded(false);
    setCinemaManual(true);
    setScreenLocked(false);
    try {
      const orient = screen.orientation as unknown as {
        lock?: (o: string) => Promise<void>;
      };
      void orient?.lock?.('landscape')?.catch?.(() => {});
    } catch {
      // iOS Safari falls back to CSS 90° landscape automatically
    }
  };

  const exitLandscapeCinema = () => {
    setCinemaManual(false);
    setScreenLocked(false);
    try {
      const orient = screen.orientation as unknown as { unlock?: () => void };
      orient?.unlock?.();
    } catch {
      // Ignore
    }
  };

  const showToast = useCallback((text: string) => {
    setGestureToast(text);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => {
      setGestureToast(null);
    }, 1350);
  }, []);

  const bumpHud = useCallback(
    (forceShow = true) => {
      if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
      if (forceShow) setHudVisible(true);
      if (player.state.isPlaying) {
        hudTimerRef.current = window.setTimeout(() => {
          setHudVisible(false);
        }, 3200);
      }
    },
    [player.state.isPlaying],
  );

  useEffect(() => {
    if (!player.state.isPlaying) {
      if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
      setHudVisible(true);
    } else {
      bumpHud(false);
    }
  }, [player.state.isPlaying, bumpHud]);

  const expandMediaRegion = useCallback(() => {
    lastExpandTsRef.current = Date.now();
    setReaderExpanded(false);
    if (paneRef.current) paneRef.current.scrollTop = 0;
  }, []);

  // Bilibili comment-style bidirectional scroll listener:
  // - Scroll down (>36px) collapses video+sub into 44px mini bar
  // - Pull down at top (scrollTop <= 2) smoothly re-expands video+sub!
  const handlePaneScroll = (e: React.UIEvent<HTMLElement>) => {
    const el = e.currentTarget;
    if (
      media &&
      !readerExpanded &&
      el.scrollTop > 36 &&
      Date.now() - lastExpandTsRef.current > 400
    ) {
      setReaderExpanded(true);
    }
    if (tab === 'study') {
      const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
      setShowScrollBottom(dist > 80);
    }
  };

  const handlePaneTouchStart = (e: React.TouchEvent<HTMLElement>) => {
    if (!readerExpanded || e.touches.length !== 1) {
      panePullRef.current = { startY: 0, eligible: false, triggered: false };
      return;
    }
    const atTop = e.currentTarget.scrollTop <= 4;
    panePullRef.current = {
      startY: e.touches[0].clientY,
      eligible: atTop,
      triggered: false,
    };
  };

  const handlePaneTouchMove = (e: React.TouchEvent<HTMLElement>) => {
    if (!readerExpanded || e.touches.length !== 1 || panePullRef.current.triggered) return;
    const y = e.touches[0].clientY;
    // Support continuous single-finger swipe: once scrolling up hits top, latch pull start here
    if (!panePullRef.current.eligible) {
      if (e.currentTarget.scrollTop <= 1) {
        panePullRef.current.eligible = true;
        panePullRef.current.startY = y;
      }
      return;
    }
    const dy = y - panePullRef.current.startY;
    if (dy > 38 && e.currentTarget.scrollTop <= 2) {
      panePullRef.current.triggered = true;
      expandMediaRegion();
    }
  };

  const handlePaneTouchEnd = () => {
    panePullRef.current = { startY: 0, eligible: false, triggered: false };
  };

  const handlePaneWheel = (e: React.WheelEvent<HTMLElement>) => {
    if (readerExpanded && e.deltaY < -28 && e.currentTarget.scrollTop <= 1) {
      expandMediaRegion();
    }
  };

  // ---------- Bilibili Mobile Gesture Engine ----------
  const handleStageTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!media || e.touches.length !== 1) return;
    const targetEl = e.target as HTMLElement;
    if (
      targetEl.closest('button') ||
      targetEl.closest('input') ||
      targetEl.closest('[data-stop-gesture="1"]')
    ) {
      return;
    }

    const t = e.touches[0];
    const rect = e.currentTarget.getBoundingClientRect();
    const visualRelX = isForcedLandscape
      ? (t.clientY - rect.top) / Math.max(1, rect.height)
      : (t.clientX - rect.left) / Math.max(1, rect.width);

    const tr = touchRef.current;
    if (tr.holdTimer) window.clearTimeout(tr.holdTimer);

    tr.active = true;
    tr.startX = t.clientX;
    tr.startY = t.clientY;
    tr.relX = visualRelX;
    tr.mode = 'idle';
    tr.startTimeSec = player.state.currentTimeSec;
    tr.startBrightness = videoBrightness;
    tr.targetSec = player.state.currentTimeSec;
    tr.moved = false;

    if (!screenLocked && player.state.isPlaying) {
      tr.holdTimer = window.setTimeout(() => {
        if (!tr.active || tr.moved || tr.mode !== 'idle') return;
        tr.mode = 'speed';
        tr.preHoldRate = player.state.playbackRate || 1;
        const boost = Math.min(3.0, Math.max(2.0, prefs.holdSpeedRate || 2.0));
        void player.setPlaybackRate(boost);
        setSpeedHoldLabel(`${boost.toFixed(1)}x 倍速播放中`);
      }, 380);
    }
  };

  const handleStageTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    const tr = touchRef.current;
    if (!tr.active || e.touches.length !== 1 || screenLocked) return;

    const t = e.touches[0];
    const rawDx = t.clientX - tr.startX;
    const rawDy = t.clientY - tr.startY;
    const visualDx = isForcedLandscape ? rawDy : rawDx;
    const visualDy = isForcedLandscape ? -rawDx : rawDy;

    if (tr.mode === 'speed') return;

    if (tr.mode === 'idle') {
      if (Math.abs(visualDx) > 14 || Math.abs(visualDy) > 14) {
        tr.moved = true;
        if (tr.holdTimer) {
          window.clearTimeout(tr.holdTimer);
          tr.holdTimer = null;
        }
        if (Math.abs(visualDx) >= Math.abs(visualDy)) {
          tr.mode = 'seek';
        } else if (tr.relX < 0.5) {
          tr.mode = 'brightness';
        }
      }
    }

    if (tr.mode === 'seek') {
      const dur = Math.max(1, player.state.durationSec || 1);
      const deltaSec = Math.round((visualDx / 100) * 22);
      const nextTarget = Math.max(0, Math.min(dur - 0.5, tr.startTimeSec + deltaSec));
      tr.targetSec = nextTarget;
      setSeekOsd({ targetSec: nextTarget, deltaSec: Math.round(nextTarget - tr.startTimeSec) });
    } else if (tr.mode === 'brightness') {
      const nextB = Math.max(
        0.42,
        Math.min(1.0, tr.startBrightness - visualDy / 260),
      );
      setVideoBrightness(nextB);
      setBrightnessOsd(Math.round(nextB * 100));
    }
  };

  const handleStageTouchEnd = () => {
    const tr = touchRef.current;
    if (!tr.active) return;
    tr.active = false;
    if (tr.holdTimer) {
      window.clearTimeout(tr.holdTimer);
      tr.holdTimer = null;
    }

    if (tr.mode === 'speed') {
      void player.setPlaybackRate(tr.preHoldRate || 1);
      setSpeedHoldLabel(null);
      tr.mode = 'idle';
      return;
    }

    if (tr.mode === 'seek') {
      const target = tr.targetSec;
      setSeekOsd(null);
      tr.mode = 'idle';
      void player.seek(target);
      return;
    }

    if (tr.mode === 'brightness') {
      setBrightnessOsd(null);
      tr.mode = 'idle';
      return;
    }

    if (!tr.moved) {
      if (screenLocked) {
        bumpHud(true);
        return;
      }
      const now = Date.now();
      if (now - lastTapTimeRef.current < 270) {
        if (singleTapTimerRef.current) {
          window.clearTimeout(singleTapTimerRef.current);
          singleTapTimerRef.current = null;
        }
        lastTapTimeRef.current = 0;
        const willPlay = !player.state.isPlaying;
        void player.togglePlay();
        showToast(willPlay ? '▶ 继续播放' : '⏸ 已暂停');
      } else {
        lastTapTimeRef.current = now;
        singleTapTimerRef.current = window.setTimeout(() => {
          singleTapTimerRef.current = null;
          setHudVisible((prev) => {
            const next = !prev;
            if (next) bumpHud(true);
            else if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
            return next;
          });
        }, 250);
      }
    }
  };

  const handleStageMouseClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ('ontouchstart' in window) return;
    if (!media) return;
    const targetEl = e.target as HTMLElement;
    if (
      targetEl.closest('button') ||
      targetEl.closest('input') ||
      targetEl.closest('[data-stop-gesture="1"]')
    ) {
      return;
    }
    if (screenLocked) {
      bumpHud(true);
      return;
    }
    setHudVisible((prev) => !prev);
  };

  // Touchscreens have no hover: map any non-off mode to visible furigana
  const furiganaOn = subs.furiganaMode !== 'off';
  const renderTokenContent = (tok: SubtitleToken) => {
    const showRuby = furiganaOn && tok.ruby && tok.ruby.length > 0;
    if (!showRuby) return tok.surface;
    return tok.ruby!.map((seg, i) =>
      seg.reading ? (
        <ruby key={i}>
          {seg.text}
          <rt>{seg.reading}</rt>
        </ruby>
      ) : (
        <React.Fragment key={i}>{seg.text}</React.Fragment>
      ),
    );
  };

  const latestAiSummary = useMemo(() => {
    for (let i = ai.messages.length - 1; i >= 0; i--) {
      const m = ai.messages[i];
      if (m.role === 'assistant' && m.content.trim()) {
        return m.content.trim().slice(0, 220);
      }
    }
    return undefined;
  }, [ai.messages]);

  const modelGroups = useMemo(() => {
    const list =
      ai.models.length > 0
        ? ai.models
        : [{ id: ai.selectedModel, label: ai.selectedModel }];
    return groupModelsByFamily(list);
  }, [ai.models, ai.selectedModel]);

  const { hasPrevEp, hasNextEp } = useMemo(() => {
    if (!media || player.siblingVideos.length <= 1) {
      return { hasPrevEp: false, hasNextEp: false };
    }
    const curNorm = normMobilePath(media.filePath);
    const idx = player.siblingVideos.findIndex(
      (v) => normMobilePath(v.path) === curNorm,
    );
    return {
      hasPrevEp: idx > 0,
      hasNextEp: idx >= 0 && idx < player.siblingVideos.length - 1,
    };
  }, [media, player.siblingVideos]);

  const isTokenSelected = (cueId: string, tokenIndex: number) => {
    const sel = subs.selection;
    if (!sel || sel.cueId !== cueId) return false;
    return tokenIndex >= sel.startTokenIndex && tokenIndex <= sel.endTokenIndex;
  };

  // Keep current tab (e.g. Library) so users can browse/try multiple episodes without getting kicked to Study tab
  const handleOpenVideo = async (filePath: string) => {
    setReaderExpanded(false);
    await player.openFile(filePath);
    bumpHud(true);
  };

  const handleEnterDir = async (dirPath: string) => {
    setBrowseDir(dirPath);
    if (!explorer.entriesByDir[dirPath]) {
      await explorer.refreshDir(dirPath);
    }
  };

  const handleDirUp = () => {
    if (!browseDir || !explorer.rootPath) return;
    if (browseDir.toLowerCase() === explorer.rootPath.toLowerCase()) return;
    const parent = browseDir.replace(/[\\/][^\\/]+$/, '');
    if (parent.length >= explorer.rootPath.length) {
      void handleEnterDir(parent);
    } else {
      setBrowseDir(explorer.rootPath);
    }
  };

  const handleAutoSync = async () => {
    setSyncNotice('正在分析对话音轨…');
    try {
      const res = await subs.autoSyncSubtitles();
      setSyncNotice(res.message);
      window.setTimeout(() => setSyncNotice(null), 4000);
    } catch (err) {
      setSyncNotice(err instanceof Error ? err.message : String(err));
      window.setTimeout(() => setSyncNotice(null), 4000);
    }
  };

  const handleSendChat = async () => {
    const text = draft.trim();
    if (!text || ai.isStreaming) return;
    setDraft('');
    if (media) setReaderExpanded(true);
    await ai.askCustom(text);
  };

  const handleCycleSpeed = () => {
    const cur = player.state.playbackRate || 1;
    const idx = SPEED_STEPS.findIndex((s) => Math.abs(s - cur) < 0.05);
    const next = SPEED_STEPS[(idx + 1) % SPEED_STEPS.length];
    void player.setPlaybackRate(next);
    showToast(`倍速 ${next}x`);
  };

  const handleCycleDisplayMode = () => {
    const order: SubtitleDisplayMode[] = ['bilingual', 'target', 'off'];
    const next = order[(order.indexOf(subs.displayMode) + 1) % order.length];
    subs.setDisplayMode(next);
    showToast(
      next === 'bilingual'
        ? '字幕：双语'
        : next === 'target'
          ? '字幕：仅外语'
          : '字幕：无字幕（盲听）',
    );
  };

  const filteredCues = useMemo(() => {
    const q = transcriptQuery.trim().toLowerCase();
    if (!q) return subs.cues;
    return subs.cues.filter(
      (c) =>
        c.primaryText.toLowerCase().includes(q) ||
        (c.secondaryText?.toLowerCase().includes(q) ?? false),
    );
  }, [subs.cues, transcriptQuery]);

  const filteredNotes = useMemo(
    () => filterNotesByQuery(library.notes, notesQuery),
    [library.notes, notesQuery],
  );

  const normHistoryMap = useMemo(() => {
    const map: Record<string, HistoryEntry> = {};
    for (const h of Object.values(library.historyByPath)) {
      map[normMobilePath(h.mediaPath)] = h;
    }
    return map;
  }, [library.historyByPath]);

  const currentBrowseEntries = useMemo(() => {
    if (!browseDir) return [];
    const raw = (explorer.entriesByDir[browseDir] ?? []).filter(
      (item) => item.kind !== 'subtitle',
    );
    if (raw.length <= 1) return raw;

    const mode: ExplorerSortMode =
      explorer.sortMode === 'recent-watch' || explorer.sortMode === 'modified'
        ? explorer.sortMode
        : 'name';
    const mul = explorer.sortDir === 'desc' ? -1 : 1;
    const allHistory = Object.values(library.historyByPath);

    return [...raw].sort((a: DirEntryItem, b: DirEntryItem) => {
      if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1;
      if (mode === 'modified') {
        const ma = a.modifiedMs ?? 0;
        const mb = b.modifiedMs ?? 0;
        if (ma !== mb) return (ma - mb) * mul;
      } else if (mode === 'recent-watch') {
        const wa =
          a.kind === 'dir'
            ? getFolderLatestWatch(a.path, allHistory)
            : normHistoryMap[normMobilePath(a.path)]?.updatedAt ?? 0;
        const wb =
          b.kind === 'dir'
            ? getFolderLatestWatch(b.path, allHistory)
            : normHistoryMap[normMobilePath(b.path)]?.updatedAt ?? 0;
        if (wa !== wb) return (wa - wb) * mul;
      }
      return (
        a.name.localeCompare(b.name, undefined, {
          numeric: true,
          sensitivity: 'base',
        }) * (mode === 'name' ? mul : 1)
      );
    });
  }, [
    browseDir,
    explorer.entriesByDir,
    explorer.sortMode,
    explorer.sortDir,
    library.historyByPath,
    normHistoryMap,
  ]);

  const canGoUp = Boolean(
    browseDir &&
      explorer.rootPath &&
      browseDir.toLowerCase() !== explorer.rootPath.toLowerCase(),
  );

  const playbackTimeSec = usePlaybackTime();
  const epTag = media ? formatEpisodeTag(media) : null;
  const displayTime = seekOsd?.targetSec ?? scrubValue ?? playbackTimeSec;
  const totalDur = Math.max(player.state.durationSec, 1);
  const scrubPct = Math.max(0, Math.min(100, (displayTime / totalDur) * 100));
  const isStreamBuffering = Boolean(media && (streamSnap.loading || streamSnap.buffering) && !streamSnap.error);
  const powerArmed =
    Boolean(remote.powerStatus?.scheduledAction) ||
    Boolean(remote.powerStatus?.afterEpisode);

  // Custom touch-native scrubber math: works 100% accurately in Portrait, Native Landscape & Forced 90° Landscape!
  const calcScrubSec = useCallback(
    (clientX: number, clientY: number) => {
      const el = scrubberTrackRef.current;
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      const rawRatio = isForcedLandscape
        ? (clientY - rect.top) / Math.max(1, rect.height)
        : (clientX - rect.left) / Math.max(1, rect.width);
      const ratio = Math.max(0, Math.min(1, rawRatio));
      return ratio * totalDur;
    },
    [isForcedLandscape, totalDur],
  );

  const commitScrub = useCallback(() => {
    const target = scrubTargetRef.current;
    scrubTargetRef.current = null;
    setScrubValue(null);
    if (target !== null) {
      void player.seek(target);
      bumpHud(true);
    }
  }, [player, bumpHud]);

  const handleScrubTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.touches.length !== 1) return;
    if (hudTimerRef.current) window.clearTimeout(hudTimerRef.current);
    const sec = calcScrubSec(e.touches[0].clientX, e.touches[0].clientY);
    if (sec !== null) {
      scrubTargetRef.current = sec;
      setScrubValue(sec);
    }
  };

  const handleScrubTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    e.stopPropagation();
    if (e.touches.length !== 1) return;
    const sec = calcScrubSec(e.touches[0].clientX, e.touches[0].clientY);
    if (sec !== null) {
      scrubTargetRef.current = sec;
      setScrubValue(sec);
    }
  };

  const handleScrubTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    e.stopPropagation();
    commitScrub();
  };

  const handleScrubMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const sec = calcScrubSec(e.clientX, e.clientY);
    if (sec !== null) {
      scrubTargetRef.current = sec;
      setScrubValue(sec);
    }
    const onMove = (ev: MouseEvent) => {
      const next = calcScrubSec(ev.clientX, ev.clientY);
      if (next !== null) {
        scrubTargetRef.current = next;
        setScrubValue(next);
      }
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      commitScrub();
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // ---------- Pairing PIN Screen ----------
  if (remote.remoteAuthRequired) {
    const submitPin = async (e: React.FormEvent) => {
      e.preventDefault();
      if (pairPinInput.trim().length < 4 || pairBusy) return;
      setPairBusy(true);
      await remote.submitRemotePin(pairPinInput.trim());
      setPairBusy(false);
    };
    return (
      <div className={`${styles.root} ${darkMode ? styles.dark : ''}`}>
        <div className={styles.pinScreen}>
          <svg width="52" height="52" viewBox="0 0 24 24" fill="none">
            <circle cx="12" cy="12" r="8.2" stroke="#57534C" strokeWidth="1.9" />
            <path
              d="M 6.2 6.2 A 8.2 8.2 0 1 1 12 20.2"
              stroke="#D97757"
              strokeWidth="2.1"
              strokeLinecap="round"
            />
            <rect x="7.5" y="10.8" width="5.5" height="1.9" rx="0.95" fill="#FAF9F5" />
            <rect x="13.9" y="10.8" width="2.8" height="1.9" rx="0.95" fill="#D97757" />
          </svg>
          <div style={{ fontSize: 20, fontWeight: 700 }}>连接 SubLens 电脑端</div>
          <div style={{ fontSize: 13, color: 'var(--text-muted)', maxWidth: 280 }}>
            请输入电脑端「局域网播放」弹窗中的 4 位配对 PIN 码（只需配对一次）
          </div>
          <form
            onSubmit={submitPin}
            style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 14 }}
          >
            <input
              className={styles.pinInput}
              type="tel"
              inputMode="numeric"
              maxLength={4}
              placeholder="••••"
              value={pairPinInput}
              onChange={(e) => setPairPinInput(e.target.value.replace(/\D/g, '').slice(0, 4))}
              autoFocus
            />
            {remote.remoteAuthError && (
              <div style={{ fontSize: 12.5, color: '#e57373' }}>
                {remote.remoteAuthError}
              </div>
            )}
            <button
              type="submit"
              disabled={pairPinInput.length < 4 || pairBusy}
              className={`${styles.chipBtn} ${styles.chipBtnSolid}`}
              style={{ height: 42, padding: '0 28px', fontSize: 14 }}
            >
              {pairBusy ? <Loader2 size={15} className={styles.spin} /> : '配对并进入'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const stageInlineStyle: React.CSSProperties | undefined = isForcedLandscape
    ? { width: viewport.h, height: viewport.w }
    : undefined;

  const effectiveCinemaBottom =
    hudVisible && !screenLocked
      ? Math.max(70, cinemaSubBottomPx + 50)
      : cinemaSubBottomPx;

  return (
    <div className={`${styles.root} ${darkMode ? styles.dark : ''}`}>
      {/* Top Bar (Portrait only) */}
      {!isCinema && (
        <header className={styles.topBar}>
          <div className={styles.brandGroup}>
            <svg className={styles.brandIcon} viewBox="0 0 24 24" fill="none">
              <circle
                cx="12"
                cy="12"
                r="8.2"
                stroke={darkMode ? '#57534C' : '#D1CCC0'}
                strokeWidth="1.9"
              />
              <path
                d="M 6.2 6.2 A 8.2 8.2 0 1 1 12 20.2"
                stroke="#D97757"
                strokeWidth="2.1"
                strokeLinecap="round"
              />
              <rect
                x="7.5"
                y="10.8"
                width="5.5"
                height="1.9"
                rx="0.95"
                fill={darkMode ? '#FAF9F5' : '#141413'}
              />
              <rect x="13.9" y="10.8" width="2.8" height="1.9" rx="0.95" fill="#D97757" />
            </svg>
            <div className={styles.titleWrap}>
              <span className={styles.titleText}>{media ? media.title : 'SubLens'}</span>
              {epTag && <span className={styles.epPill}>{epTag}</span>}
            </div>
          </div>

          <div className={styles.topActions}>
            {media && (
              <button
                type="button"
                className={`${styles.iconBtn} ${
                  subs.subOffsetSec !== 0 ? styles.iconBtnActive : ''
                }`}
                onClick={() => setStudioSheetOpen(true)}
                title="字幕样式、时间轴自动对齐与音轨"
              >
                <SlidersHorizontal size={16} />
              </button>
            )}
            <button
              type="button"
              className={`${styles.iconBtn} ${powerArmed ? styles.iconBtnActive : ''}`}
              onClick={() => setPowerSheetOpen(true)}
              title="睡前远程控制电脑电源"
            >
              <Power size={17} />
              {powerArmed && <span className={styles.armedDot} />}
            </button>
            {media && (
              <button
                type="button"
                className={styles.iconBtn}
                onClick={enterLandscapeCinema}
                title="一键横屏全屏"
              >
                <Maximize2 size={16} />
              </button>
            )}
            <button
              type="button"
              className={styles.iconBtn}
              onClick={() => updatePrefs({ darkMode: !darkMode })}
              title="切换深色/浅色"
            >
              <span
                className={`${styles.themeIconSpin} ${
                  darkMode ? styles.themeIconSpinDark : ''
                }`}
              >
                {darkMode ? <Sun size={16} /> : <Moon size={16} />}
              </span>
            </button>
          </div>
        </header>
      )}

      {/* Bilibili-Style Mini Player Bar when Video+Subtitle is scrolled/collapsed for spacious AI reading */}
      {!isCinema && media && readerExpanded && (
        <div
          className={styles.miniPlayBar}
          onTouchStart={(e) => {
            if (e.touches.length === 1) miniBarDragYRef.current = e.touches[0].clientY;
          }}
          onTouchMove={(e) => {
            if (
              miniBarDragYRef.current !== null &&
              e.touches.length === 1 &&
              e.touches[0].clientY - miniBarDragYRef.current > 24
            ) {
              miniBarDragYRef.current = null;
              expandMediaRegion();
            }
          }}
          onTouchEnd={() => {
            miniBarDragYRef.current = null;
          }}
        >
          <button
            type="button"
            className={`${styles.chipBtn} ${styles.chipBtnSolid}`}
            style={{ width: 28, height: 28, padding: 0, justifyContent: 'center', borderRadius: 99 }}
            onClick={() => void player.togglePlay()}
            aria-label={player.state.isPlaying ? '暂停' : '播放'}
          >
            {player.state.isPlaying ? <Pause size={13} /> : <Play size={13} />}
          </button>
          <span className={styles.miniCueText} onClick={expandMediaRegion}>
            {activeCue ? activeCue.primaryText : `${media.title} · ${formatTime(playbackTimeSec)}`}
          </span>
          <button
            type="button"
            className={styles.chipBtn}
            onClick={expandMediaRegion}
          >
            <ChevronDown size={13} /> 展开画面
          </button>
        </div>
      )}

      {/* Collapsible Media + Subtitle Wrapper (keeps <video> mounted continuously!) */}
      <div
        className={
          isCinema
            ? undefined
            : `${styles.mediaRegion} ${
                readerExpanded && media ? styles.mediaRegionCollapsed : ''
              }`
        }
      >
        {/* Persistent Video Stage */}
        <div
          className={`${styles.stageWrap} ${isCinema ? styles.cinemaStageWrap : ''} ${
            isForcedLandscape ? styles.cinemaRotated : ''
          }`}
          style={stageInlineStyle}
          onTouchStart={handleStageTouchStart}
          onTouchMove={handleStageTouchMove}
          onTouchEnd={handleStageTouchEnd}
          onTouchCancel={handleStageTouchEnd}
          onClick={handleStageMouseClick}
        >
          <video
            ref={setVideoNode}
            className={styles.videoEl}
            style={
              videoBrightness < 0.99
                ? { filter: `brightness(${videoBrightness.toFixed(2)})` }
                : undefined
            }
            playsInline
            x-webkit-airplay="allow"
            preload="auto"
          />

          {!media && (
            <div className={styles.stageEmpty} data-stop-gesture="1">
              <Film size={28} style={{ color: '#D97757' }} />
              <div className={styles.stageEmptyTitle}>在手机上接着看，随时停下来查一查</div>
              <div className={styles.stageEmptySub}>
                从下方「片库」选一集继续观看，进度、词卡与 AI 对话全部与电脑端实时同步。
              </div>
            </div>
          )}

          {/* Non-blocking circular spinner at dead center when HUD is hidden (zero text, zero shift!) */}
          {isStreamBuffering && (!hudVisible || screenLocked) && (
            <div className={styles.bufferingCircle} aria-label="缓冲中">
              <Loader2 size={22} className={styles.spin} style={{ color: '#D97757' }} />
            </div>
          )}

          {streamSnap.error && (
            <div
              className={styles.stageSpinner}
              style={{ pointerEvents: 'auto', background: 'rgba(20,19,18,0.88)', padding: 16 }}
              data-stop-gesture="1"
            >
              <span style={{ color: '#e57373', textAlign: 'center' }}>{streamSnap.error}</span>
              <button
                type="button"
                className={`${styles.chipBtn} ${styles.chipBtnSolid}`}
                onClick={() => media && void player.openFile(media.filePath)}
              >
                重新加载视频流
              </button>
            </div>
          )}

          {speedHoldLabel && (
            <div className={styles.speedHoldPill}>
              <FastForward size={14} style={{ color: '#D97757' }} />
              {speedHoldLabel}
            </div>
          )}

          {seekOsd && (
            <div className={styles.gestureOsd}>
              <div className={styles.gestureOsdTime}>
                {formatTime(seekOsd.targetSec)} / {formatTime(player.state.durationSec)}
              </div>
              <div className={styles.gestureOsdDelta}>
                {seekOsd.deltaSec >= 0 ? `+${seekOsd.deltaSec}s` : `${seekOsd.deltaSec}s`}
              </div>
              <div className={styles.gestureOsdBar}>
                <div
                  className={styles.gestureOsdFill}
                  style={{ width: `${Math.min(100, (seekOsd.targetSec / totalDur) * 100)}%` }}
                />
              </div>
            </div>
          )}

          {brightnessOsd !== null && (
            <div className={styles.gestureOsd}>
              <Sun size={18} style={{ color: '#D97757' }} />
              <div className={styles.gestureOsdTime}>夜间亮度 {brightnessOsd}%</div>
              <div className={styles.gestureOsdBar}>
                <div className={styles.gestureOsdFill} style={{ width: `${brightnessOsd}%` }} />
              </div>
            </div>
          )}

          {gestureToast && !speedHoldLabel && (
            <div className={styles.gestureToast}>{gestureToast}</div>
          )}

          {/* Floating Clickable Subtitles in Landscape / Cinema Mode (Crisp inline Japanese ruby!) */}
          {isCinema && subs.displayMode !== 'off' && activeCue && (
            <div
              className={`${styles.cinemaFloatingSub} ${
                !subBackdrop ? styles.cinemaFloatingSubNoBackdrop : ''
              }`}
              style={{ bottom: effectiveCinemaBottom }}
              data-stop-gesture="1"
            >
              <div
                className={`${styles.cinemaFloatingSubPrimary} ${
                  activeCue.lang === 'ja' ? styles.subPrimaryJa : ''
                }`}
                style={{ fontSize: Math.max(15, subFontSizePx - 1) }}
              >
                {activeCue.tokens.map((tok) => (
                  <span
                    key={tok.id}
                    className={`${styles.token} ${
                      activeCue.lang === 'en' ? styles.tokenEn : ''
                    } ${tok.selectable ? styles.tokenSelectable : ''} ${
                      isTokenSelected(activeCue.id, tok.index) ? styles.tokenSelected : ''
                    }`}
                    onClick={() => {
                      if (tok.selectable) subs.selectWord(activeCue.id, tok.index);
                    }}
                  >
                    {renderTokenContent(tok)}
                  </span>
                ))}
              </div>
              {subs.displayMode === 'bilingual' && activeCue.secondaryText && (
                <div className={styles.cinemaFloatingSubSecondary}>
                  {activeCue.secondaryText}
                </div>
              )}
            </div>
          )}

          {/* Floating Mini Dict Card in Cinema Mode */}
          {isCinema && subs.selection && (
            <div className={styles.cinemaMiniDict} data-stop-gesture="1">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
                <div className={styles.dictMetaRow}>
                  <span style={{ fontFamily: 'var(--font-serif)', fontSize: 18, fontWeight: 700 }}>
                    {subs.selection.selectedText}
                  </span>
                  {subs.dictResult?.reading && (
                    <span style={{ fontSize: 12, color: '#D97757' }}>
                      {subs.dictResult.reading}
                    </span>
                  )}
                  {subs.dictResult?.phonetic && (
                    <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11.5, color: '#a8a39a' }}>
                      /{subs.dictResult.phonetic}/
                    </span>
                  )}
                  {subs.dictResult?.pos && (
                    <span
                      style={{
                        fontSize: 10.5,
                        padding: '1px 6px',
                        borderRadius: 99,
                        background: 'rgba(255,255,255,0.1)',
                        color: '#d8d4ca',
                      }}
                    >
                      {subs.dictResult.pos}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className={styles.hudPillBtn}
                  onClick={subs.clearSelection}
                >
                  <X size={13} />
                </button>
              </div>
              <div style={{ fontFamily: 'var(--font-serif)', fontSize: 13, lineHeight: 1.5, color: '#d8d4ca' }}>
                {subs.dictLoading
                  ? '正在查离线词典…'
                  : subs.dictResult?.meaning || '本地词典未收录，可点下方问 AI'}
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className={`${styles.hudPillBtn} ${styles.hudPillBtnActive}`}
                  onClick={() => {
                    exitLandscapeCinema();
                    setTab('study');
                    setReaderExpanded(true);
                    void ai.askPreset('context-meaning');
                  }}
                >
                  <Sparkles size={12} /> 问 AI
                </button>
                <button
                  type="button"
                  className={styles.hudPillBtn}
                  onClick={() => {
                    void library.saveNoteFromSelection(latestAiSummary);
                    showToast('已收藏到生词笔记');
                  }}
                >
                  <BookmarkPlus size={12} /> 收藏
                </button>
              </div>
            </div>
          )}

          {/* Bilibili Cinema Screen-Lock Toggle Button */}
          {isCinema && media && hudVisible && (
            <button
              type="button"
              className={styles.hudLockBtn}
              onClick={(e) => {
                e.stopPropagation();
                setScreenLocked((v) => {
                  const next = !v;
                  showToast(next ? '🔒 已锁屏防误触' : '🔓 已解锁触控');
                  return next;
                });
              }}
              title={screenLocked ? '解锁屏幕' : '锁定屏幕防误触'}
            >
              {screenLocked ? <Lock size={16} /> : <Unlock size={16} />}
            </button>
          )}

          {/* Touch Video HUD */}
          {media && !screenLocked && (
            <div className={`${styles.videoHud} ${!hudVisible ? styles.videoHudHidden : ''}`}>
              <div className={styles.hudTopRow}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                  {isCinema && (
                    <button
                      type="button"
                      className={styles.hudPillBtn}
                      onClick={exitLandscapeCinema}
                    >
                      <Minimize2 size={13} /> 退出横屏
                    </button>
                  )}
                  {!isCinema && (hasPrevEp || hasNextEp) && (
                    <>
                      <button
                        type="button"
                        className={styles.hudPillBtn}
                        disabled={!hasPrevEp}
                        style={!hasPrevEp ? { opacity: 0.4 } : undefined}
                        onClick={() => {
                          void player.openPrevEpisode();
                          bumpHud(true);
                        }}
                      >
                        <ChevronLeft size={12} /> 上集
                      </button>
                      <button
                        type="button"
                        className={styles.hudPillBtn}
                        disabled={!hasNextEp}
                        style={!hasNextEp ? { opacity: 0.4 } : undefined}
                        onClick={() => {
                          void player.openNextEpisode();
                          bumpHud(true);
                        }}
                      >
                        下集 <ChevronRight size={12} />
                      </button>
                    </>
                  )}
                  <span
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {isCinema ? `${media.title}${epTag ? ` ${epTag}` : ''}` : ''}
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexShrink: 0 }}>
                  {isCinema && (hasPrevEp || hasNextEp) && (
                    <>
                      <button
                        type="button"
                        className={styles.hudPillBtn}
                        disabled={!hasPrevEp}
                        style={!hasPrevEp ? { opacity: 0.4 } : undefined}
                        onClick={() => {
                          void player.openPrevEpisode();
                          bumpHud(true);
                        }}
                      >
                        <ChevronLeft size={12} /> 上集
                      </button>
                      <button
                        type="button"
                        className={styles.hudPillBtn}
                        disabled={!hasNextEp}
                        style={!hasNextEp ? { opacity: 0.4 } : undefined}
                        onClick={() => {
                          void player.openNextEpisode();
                          bumpHud(true);
                        }}
                      >
                        下集 <ChevronRight size={12} />
                      </button>
                    </>
                  )}
                  {streamSnap.probe && (
                    <span className={styles.hudBadge}>
                      {streamSnap.probe.transcodeMode === 'direct'
                        ? '极速直出'
                        : streamSnap.probe.transcodeMode === 'remux'
                          ? '原画直出'
                          : streamSnap.probe.transcodeMode === 'nvenc'
                            ? 'NVENC 硬解'
                            : '软转码'}
                    </span>
                  )}
                  {isCinema && (
                    <button
                      type="button"
                      className={`${styles.hudPillBtn} ${
                        powerArmed ? styles.hudPillBtnActive : ''
                      }`}
                      onClick={() => setPowerSheetOpen(true)}
                    >
                      <Power size={12} /> 定时关机
                    </button>
                  )}
                </div>
              </div>

              {/* Clean Single Center Play/Pause/Buffering Button — pixel-locked dead center, zero shift! */}
              <div className={styles.hudCenterRow}>
                <button
                  type="button"
                  className={`${styles.hudPlayBtn} ${
                    isStreamBuffering ? styles.hudPlayBtnLoading : ''
                  }`}
                  onClick={() => {
                    void player.togglePlay();
                    bumpHud(true);
                  }}
                  aria-label={
                    isStreamBuffering
                      ? '缓冲中'
                      : player.state.isPlaying
                        ? '暂停'
                        : '播放'
                  }
                >
                  {isStreamBuffering ? (
                    <Loader2 size={22} className={styles.spin} style={{ color: '#D97757' }} />
                  ) : player.state.isPlaying ? (
                    <Pause size={22} />
                  ) : (
                    <Play size={22} />
                  )}
                </button>
              </div>

              <div className={styles.hudBottomRow}>
                <div className={styles.scrubberRow}>
                  <span className={styles.timeMono}>{formatTime(displayTime)}</span>
                  <div
                    ref={scrubberTrackRef}
                    className={styles.scrubberHitArea}
                    data-stop-gesture="1"
                    role="slider"
                    aria-label="播放进度"
                    aria-valuemin={0}
                    aria-valuemax={Math.round(totalDur)}
                    aria-valuenow={Math.round(displayTime)}
                    onTouchStart={handleScrubTouchStart}
                    onTouchMove={handleScrubTouchMove}
                    onTouchEnd={handleScrubTouchEnd}
                    onTouchCancel={handleScrubTouchEnd}
                    onMouseDown={handleScrubMouseDown}
                  >
                    <div className={styles.scrubberRail}>
                      <div
                        className={styles.scrubberFill}
                        style={{ width: `${scrubPct}%` }}
                      />
                    </div>
                    <span
                      className={`${styles.scrubberThumb} ${
                        scrubValue !== null ? styles.scrubberThumbDragging : ''
                      }`}
                      style={{ left: `${scrubPct}%` }}
                    />
                  </div>
                  <span className={styles.timeMono}>{formatTime(player.state.durationSec)}</span>
                </div>

                <div className={styles.hudMiniControls}>
                  <div className={styles.hudMiniGroup}>
                    <button
                      type="button"
                      className={styles.hudPillBtn}
                      onClick={() => void subs.jumpPrevCue()}
                    >
                      <ChevronLeft size={13} /> 上句
                    </button>
                    <button
                      type="button"
                      className={styles.hudPillBtn}
                      onClick={() => void subs.jumpNextCue()}
                    >
                      下句 <ChevronRight size={13} />
                    </button>
                    <button
                      type="button"
                      className={styles.hudPillBtn}
                      onClick={handleCycleSpeed}
                    >
                      {player.state.playbackRate}x
                    </button>
                  </div>
                  <div className={styles.hudMiniGroup}>
                    {isCinema && (
                      <button
                        type="button"
                        className={`${styles.hudPillBtn} ${
                          subs.displayMode !== 'bilingual' ? styles.hudPillBtnActive : ''
                        }`}
                        onClick={() => {
                          handleCycleDisplayMode();
                          bumpHud(true);
                        }}
                        title="切换字幕显示：双语 / 仅外语 / 无字幕（盲听）"
                      >
                        {mobileDisplayModeLabel(subs.displayMode)}
                      </button>
                    )}
                    <button
                      type="button"
                      className={styles.hudPillBtn}
                      onClick={() => setStudioSheetOpen(true)}
                    >
                      <Subtitles size={13} /> 字幕/音轨
                    </button>
                    {!isCinema && (
                      <button
                        type="button"
                        className={styles.hudPillBtn}
                        onClick={enterLandscapeCinema}
                        title="一键横屏全屏"
                      >
                        <Maximize2 size={13} /> 横屏
                      </button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Clickable Bilingual + Furigana Subtitle Deck (Fixed 92px editorial slot — zero vertical bounce, decoupled from Cinema backdrop!) */}
        {!isCinema && media && (
          <section className={styles.subDeck}>
            <div className={styles.subBox}>
              {subs.displayMode === 'off' ? (
                <span className={styles.subPlaceholder}>盲听模式（点击下方切换字幕）</span>
              ) : activeCue ? (
                <>
                  <div
                    className={`${styles.subPrimary} ${
                      activeCue.lang === 'ja' ? styles.subPrimaryJa : ''
                    }`}
                    style={{ fontSize: subFontSizePx }}
                  >
                    {activeCue.tokens.map((tok) => (
                      <span
                        key={tok.id}
                        className={`${styles.token} ${
                          activeCue.lang === 'en' ? styles.tokenEn : ''
                        } ${tok.selectable ? styles.tokenSelectable : ''} ${
                          isTokenSelected(activeCue.id, tok.index)
                            ? styles.tokenSelected
                            : ''
                        }`}
                        onClick={() => {
                          if (tok.selectable) subs.selectWord(activeCue.id, tok.index);
                        }}
                      >
                        {renderTokenContent(tok)}
                      </span>
                    ))}
                  </div>
                  {subs.displayMode === 'bilingual' && activeCue.secondaryText && (
                    <div className={styles.subSecondary}>{activeCue.secondaryText}</div>
                  )}
                </>
              ) : (
                <span className={styles.subPlaceholder}>
                  {subs.isExtractingMkvSub
                    ? '正在解析 MKV 内封字幕…'
                    : subs.cues.length > 0
                      ? '当前时间点暂无对白'
                      : '未检测到字幕，点击右侧字幕设置切换'}
                </span>
              )}
            </div>

            {/* Clean single-row Study Toolbar — fits 393px with zero clipping! */}
            <div className={styles.subToolbar}>
              <div className={styles.subToolbarGroup}>
                <button
                  type="button"
                  className={styles.chipBtn}
                  onClick={() => void subs.replayCurrentCue()}
                >
                  <RotateCcw size={12} /> 重播
                </button>
                <button
                  type="button"
                  className={`${styles.chipBtn} ${
                    subs.isLoopingCue ? styles.chipBtnAccent : ''
                  }`}
                  onClick={subs.toggleLoopCurrentCue}
                >
                  <Repeat size={12} /> 复读
                </button>
                <button
                  type="button"
                  className={`${styles.chipBtn} ${
                    subs.autoPauseEnabled ? styles.chipBtnAccent : ''
                  }`}
                  onClick={subs.toggleAutoPause}
                >
                  逐句停
                </button>
              </div>
              <div className={styles.subToolbarGroup}>
                <button
                  type="button"
                  className={`${styles.chipBtn} ${
                    subs.displayMode !== 'bilingual' ? styles.chipBtnAccent : ''
                  }`}
                  onClick={handleCycleDisplayMode}
                  title="切换字幕显示：双语 / 仅外语 / 无字幕（盲听）"
                >
                  {mobileDisplayModeLabel(subs.displayMode)}
                </button>
                <button
                  type="button"
                  className={`${styles.chipBtn} ${
                    subs.subOffsetSec !== 0 ? styles.chipBtnAccent : ''
                  }`}
                  onClick={() => setStudioSheetOpen(true)}
                >
                  <Clock size={12} />
                  {subs.subOffsetSec !== 0
                    ? `${subs.subOffsetSec > 0 ? '+' : ''}${subs.subOffsetSec}s`
                    : '字幕设置'}
                </button>
              </div>
            </div>
          </section>
        )}
      </div>

      {/* Tactile Grabber Handle to Expand/Collapse Study Pane (like Bilibili comments!) */}
      {!isCinema && media && !readerExpanded && (
        <div
          className={styles.sheetGrabberRow}
          onClick={() => setReaderExpanded(true)}
          title="点击收起视频，全屏浏览对话与片库"
        >
          <span className={styles.sheetGrabberPill} />
          <ChevronUp size={12} style={{ color: 'var(--text-muted)' }} />
        </div>
      )}

      {/* Main Scrollable Tab Pane (Portrait only — bidirectional pull-down to re-expand!) */}
      {!isCinema && (
        <main
          ref={paneRef}
          className={styles.paneBody}
          onScroll={handlePaneScroll}
          onTouchStart={handlePaneTouchStart}
          onTouchMove={handlePaneTouchMove}
          onTouchEnd={handlePaneTouchEnd}
          onTouchCancel={handlePaneTouchEnd}
          onWheel={handlePaneWheel}
        >
          {/* TAB 1: Library & Collapsible Recent History (Smooth CSS Grid Accordion!) */}
          {tab === 'library' && (
            <div key="tab-library" className={styles.tabPaneContent}>
              {library.recentHistory.length > 0 && (
                <>
                  <div className={styles.sectionTitle}>
                    <button
                      type="button"
                      className={styles.collapseToggleBtn}
                      onClick={toggleRecentCollapsed}
                    >
                      <ChevronDown
                        size={14}
                        className={`${styles.chevronAnim} ${
                          recentCollapsed ? styles.chevronCollapsed : ''
                        }`}
                      />
                      <span>最近观看</span>
                      <span className={styles.countPill}>
                        {Math.min(6, library.recentHistory.length)}
                      </span>
                    </button>
                    <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                      {recentCollapsed ? '点击展开' : '与电脑实时同步'}
                    </span>
                  </div>

                  <div
                    className={`${styles.recentAccordion} ${
                      !recentCollapsed ? styles.recentAccordionOpen : ''
                    }`}
                  >
                    <div className={styles.recentAccordionInner}>
                      {library.recentHistory.slice(0, 6).map((h) => {
                        const pct =
                          h.durationSec > 0
                            ? Math.min(100, Math.round((h.lastPositionSec / h.durationSec) * 100))
                            : 0;
                        const ep = formatEpisodeTag(h);
                        const isCurrent =
                          Boolean(media) &&
                          normMobilePath(media!.filePath) === normMobilePath(h.mediaPath);
                        return (
                          <button
                            key={h.mediaPath}
                            type="button"
                            className={`${styles.listRow} ${
                              isCurrent ? styles.listRowActive : ''
                            }`}
                            onClick={() => void handleOpenVideo(h.mediaPath)}
                          >
                            <Film size={18} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                            <div className={styles.listRowMain}>
                              <div className={styles.listRowTitle}>
                                {h.title} {ep ? `· ${ep}` : ''}
                              </div>
                              <div className={styles.listRowSub}>
                                <span>
                                  {formatTime(h.lastPositionSec)} / {formatTime(h.durationSec)}
                                </span>
                                <span>{pct}%</span>
                              </div>
                              <div className={styles.progressTrack}>
                                <div className={styles.progressFill} style={{ width: `${pct}%` }} />
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}

              <div className={styles.sectionTitle} style={{ marginTop: 4 }}>
                <span>片库浏览</span>
                {remote.remoteHiddenUnlocked ? (
                  <button
                    type="button"
                    className={`${styles.chipBtn} ${styles.chipBtnAccent}`}
                    style={{ height: 24, fontSize: 11 }}
                    onClick={() => void remote.lockRemoteHidden()}
                  >
                    <Unlock size={11} /> 已临时解锁 · 点击锁定
                  </button>
                ) : (
                  <button
                    type="button"
                    className={styles.chipBtn}
                    style={{ height: 24, fontSize: 11 }}
                    onClick={() => setHiddenPinSheetOpen(true)}
                  >
                    <Lock size={11} /> 解锁隐藏目录
                  </button>
                )}
              </div>

              {explorer.rootPath ? (
                <>
                  <div className={styles.sortStrip}>
                    <div className={styles.sortModes}>
                      {MOBILE_SORT_OPTIONS.map((opt) => {
                        const active =
                          explorer.sortMode === opt.id ||
                          (opt.id === 'name' &&
                            explorer.sortMode !== 'recent-watch' &&
                            explorer.sortMode !== 'modified');
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            className={`${styles.chipBtn} ${
                              active ? styles.chipBtnAccent : ''
                            }`}
                            style={{ height: 24, fontSize: 11, padding: '0 8px' }}
                            onClick={() => explorer.setSort(opt.id)}
                          >
                            {opt.label}
                          </button>
                        );
                      })}
                    </div>
                    <button
                      type="button"
                      className={styles.chipBtn}
                      style={{ height: 24, fontSize: 11, padding: '0 7px' }}
                      onClick={() =>
                        explorer.setSort(
                          explorer.sortMode === 'recent-watch' ||
                            explorer.sortMode === 'modified'
                            ? explorer.sortMode
                            : 'name',
                          explorer.sortDir === 'asc' ? 'desc' : 'asc',
                        )
                      }
                      title={explorer.sortDir === 'asc' ? '切换为降序' : '切换为升序'}
                    >
                      {explorer.sortDir === 'asc' ? (
                        <ArrowUp size={11} />
                      ) : (
                        <ArrowDown size={11} />
                      )}
                      {explorer.sortDir === 'asc' ? '升序' : '降序'}
                    </button>
                  </div>

                  <div className={styles.crumbBar}>
                    {canGoUp && (
                      <button
                        type="button"
                        className={styles.chipBtn}
                        style={{ height: 26, padding: '0 8px' }}
                        onClick={handleDirUp}
                      >
                        <ArrowLeft size={13} /> 返回
                      </button>
                    )}
                    <span
                      style={{
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        flex: 1,
                      }}
                    >
                      {browseDir || explorer.rootPath}
                    </span>
                  </div>

                  {currentBrowseEntries.length === 0 ? (
                    <div style={{ fontSize: 13, color: 'var(--text-muted)', padding: 12 }}>
                      该目录下暂无可播放视频
                    </div>
                  ) : (
                    currentBrowseEntries.map((item) => {
                        const itemKey = normMobilePath(item.path);
                        const hist =
                          library.historyByPath[item.path] ?? normHistoryMap[itemKey];
                        const pct =
                          hist && hist.durationSec > 0
                            ? Math.round((hist.lastPositionSec / hist.durationSec) * 100)
                            : null;
                        const isCurrent =
                          Boolean(media) && normMobilePath(media!.filePath) === itemKey;
                        return (
                          <button
                            key={item.path}
                            type="button"
                            className={`${styles.listRow} ${
                              isCurrent ? styles.listRowActive : ''
                            }`}
                            onClick={() => {
                              if (item.kind === 'dir') void handleEnterDir(item.path);
                              else void handleOpenVideo(item.path);
                            }}
                          >
                            {item.kind === 'dir' ? (
                              <Folder size={18} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                            ) : (
                              <Film
                                size={17}
                                style={{
                                  color: isCurrent ? 'var(--accent)' : 'var(--text-muted)',
                                  flexShrink: 0,
                                }}
                              />
                            )}
                            <div className={styles.listRowMain}>
                              <div className={styles.listRowTitle}>{item.name}</div>
                              {pct !== null && (
                                <div className={styles.listRowSub}>已看 {pct}%</div>
                              )}
                            </div>
                            {item.kind === 'dir' && (
                              <ChevronRight size={16} style={{ color: 'var(--text-muted)' }} />
                            )}
                          </button>
                        );
                      })
                  )}
                </>
              ) : (
                <div className={styles.card}>
                  <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                    电脑端尚未选择影视库目录，请先在电脑端 SubLens 左侧选择一个片库文件夹。
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 2: 0ms Offline Dict Card + Antigravity AI Companion */}
          {tab === 'study' && (
            <div key="tab-study" className={styles.tabPaneContent}>
              {subs.selection && (
                <div className={`${styles.card} ${styles.dictCard}`}>
                  <div className={styles.dictHeader}>
                    <div className={styles.dictMetaRow}>
                      <span className={styles.dictWord}>{subs.selection.selectedText}</span>
                      {subs.dictResult?.reading && (
                        <span className={styles.dictReading}>
                          {subs.dictResult.reading}
                        </span>
                      )}
                      {subs.dictResult?.phonetic && (
                        <span className={styles.dictPhonetic}>
                          /{subs.dictResult.phonetic}/
                        </span>
                      )}
                      {subs.dictResult?.pos && (
                        <span className={styles.dictPosPill}>{subs.dictResult.pos}</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 6, flexShrink: 0 }}>
                      <button
                        type="button"
                        className={styles.chipBtn}
                        style={{ height: 26 }}
                        onClick={() => {
                          void library.saveNoteFromSelection(latestAiSummary);
                          showToast('已收藏到生词笔记');
                        }}
                      >
                        <BookmarkPlus size={12} /> 收藏
                      </button>
                      <button
                        type="button"
                        className={styles.chipBtn}
                        style={{ height: 26, padding: '0 7px' }}
                        onClick={subs.clearSelection}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  </div>
                  <div className={styles.dictMeaning}>
                    {subs.dictLoading
                      ? '正在查询本地离线词典…'
                      : subs.dictResult?.meaning || '本地词典未收录，可点击下方按钮问 AI'}
                  </div>
                  <div className={styles.presetRow}>
                    {ai.presets.slice(0, 4).map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className={`${styles.chipBtn} ${styles.chipBtnAccent}`}
                        disabled={ai.isStreaming}
                        onClick={() => {
                          if (media) setReaderExpanded(true);
                          void ai.askPreset(p.id);
                        }}
                      >
                        <Sparkles size={11} /> {p.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {ai.messages.length === 0 ? (
                <div className={styles.card}>
                  <div style={{ fontSize: 13.5, fontWeight: 600 }}>
                    {ai.agyAvailable
                      ? `AI 对话已就绪${ai.aiStatus?.activeLabel ? ` · ${ai.aiStatus.activeLabel}` : ''}`
                      : '电脑端尚未连接 AI 引擎'}
                  </div>
                  <div style={{ fontSize: 12.5, color: 'var(--text-muted)', lineHeight: 1.55 }}>
                    {ai.agyAvailable
                      ? '点上方任意字幕词秒查 0ms 词典；上滑对话区或点击上方小横条可自动收起画面，方便阅读回复。'
                      : '请在电脑端 SubLens「对话」或「设置 → AI 对话」中连接 Antigravity / Codex / Claude Code 或填入通用 API Key；未连接 AI 时依然可免费使用离线词典与全部播放功能。'}
                  </div>
                  {media && ai.agyAvailable && (
                    <div className={styles.presetRow}>
                      {ai.presets.slice(0, 3).map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className={styles.chipBtn}
                          onClick={() => {
                            setReaderExpanded(true);
                            void ai.askPreset(p.id);
                          }}
                        >
                          <Sparkles size={11} /> {p.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                ai.messages.map((msg) =>
                  msg.role === 'user' ? (
                    <div key={msg.id} className={styles.msgUser}>
                      <div>{msg.content}</div>
                      {msg.attachedFrameUrl && (
                        <img
                          src={msg.attachedFrameUrl}
                          alt="画面截帧"
                          className={styles.frameThumb}
                        />
                      )}
                    </div>
                  ) : (
                    <div key={msg.id} className={styles.msgAssistant}>
                      <AntigravityMessage
                        msg={msg}
                        models={ai.models}
                        showSessionResumeTag={Boolean(ai.sessionId)}
                      />
                    </div>
                  ),
                )
              )}
            </div>
          )}

          {/* TAB 3: Searchable Transcript + 1-Tap Sync Alignment */}
          {tab === 'transcript' && (
            <div key="tab-transcript" className={styles.tabPaneContent}>
              <div className={styles.searchWrap}>
                <Search size={15} className={styles.searchIcon} />
                <input
                  className={styles.searchInput}
                  placeholder="搜索本集台词…"
                  value={transcriptQuery}
                  onFocus={() => media && setReaderExpanded(true)}
                  onChange={(e) => setTranscriptQuery(e.target.value)}
                />
              </div>

              {filteredCues.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--text-muted)', padding: 12 }}>
                  暂无可显示的台词
                </div>
              ) : (
                filteredCues.map((cue) => {
                  const isActive = subs.activeCue?.id === cue.id;
                  return (
                    <div
                      key={cue.id}
                      ref={isActive ? activeTranscriptRowRef : undefined}
                      className={`${styles.listRow} ${
                        isActive ? styles.listRowActive : ''
                      }`}
                      onClick={() => void subs.jumpToCue(cue.id)}
                    >
                      <div className={styles.listRowMain}>
                        <div
                          style={{
                            fontFamily: 'var(--font-serif)',
                            fontSize: 14.5,
                            lineHeight: 1.5,
                          }}
                        >
                          {cue.primaryText}
                        </div>
                        {cue.secondaryText && (
                          <div className={styles.listRowSub} style={{ fontFamily: 'var(--font-sans)' }}>
                            {cue.secondaryText}
                          </div>
                        )}
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'flex-end',
                          gap: 4,
                          flexShrink: 0,
                        }}
                      >
                        <span className={styles.timeMono} style={{ color: 'var(--text-muted)' }}>
                          {formatTime(cue.startSec)}
                        </span>
                        <button
                          type="button"
                          className={styles.chipBtn}
                          style={{ height: 24, fontSize: 10.5, padding: '0 7px' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            void subs.alignSubToCue(cue.id).then((off) => {
                              showToast(`已对齐到此句 (${off > 0 ? '+' : ''}${off}s)`);
                            });
                          }}
                        >
                          对齐到此
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}

          {/* TAB 4: Synced Notes + Quick Search */}
          {tab === 'notes' && (
            <div key="tab-notes" className={styles.tabPaneContent}>
              {library.notes.length > 0 && (
                <div className={styles.searchWrap}>
                  <Search size={15} className={styles.searchIcon} />
                  <input
                    className={styles.searchInput}
                    placeholder="搜索生词、原句或剧名…"
                    value={notesQuery}
                    onFocus={() => media && setReaderExpanded(true)}
                    onChange={(e) => setNotesQuery(e.target.value)}
                  />
                </div>
              )}
              {library.notes.length === 0 ? (
                <div className={styles.card}>
                  <div style={{ fontSize: 13, color: 'var(--text-muted)' }}>
                    点选字幕单词并点击「收藏」，就会同步归档到电脑片库 .sublens/ 笔记中。
                  </div>
                </div>
              ) : filteredNotes.length === 0 ? (
                <div style={{ fontSize: 13, color: 'var(--text-muted)', padding: 12 }}>
                  未找到匹配的生词笔记
                </div>
              ) : (
                filteredNotes.map((n) => (
                  <div key={n.id} className={`${styles.card} ${styles.cardEnter}`}>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                      }}
                    >
                      <span
                        style={{
                          fontFamily: 'var(--font-serif)',
                          fontSize: 16,
                          fontWeight: 700,
                        }}
                      >
                        {n.selectedText}
                      </span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className={styles.chipBtn}
                          style={{ height: 26, fontFamily: 'var(--font-mono)', fontSize: 11 }}
                          onClick={() => void library.jumpToNote(n)}
                        >
                          {formatTime(n.timestampSec)}
                        </button>
                        <button
                          type="button"
                          className={styles.chipBtn}
                          style={{ height: 26, padding: '0 7px' }}
                          onClick={() => void library.deleteNote(n.id)}
                        >
                          <Trash2 size={12} />
                        </button>
                      </div>
                    </div>
                    <div style={{ fontFamily: 'var(--font-serif)', fontSize: 14 }}>
                      {n.sentencePrimary}
                    </div>
                    {n.sentenceSecondary && (
                      <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>
                        {n.sentenceSecondary}
                      </div>
                    )}
                    {n.aiSummary && (
                      <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                        {n.aiSummary}
                      </div>
                    )}
                    {n.frameImageUrl && (
                      <img
                        src={n.frameImageUrl}
                        alt="笔记截图"
                        className={styles.frameThumb}
                      />
                    )}
                  </div>
                ))
              )}
            </div>
          )}
        </main>
      )}

      {/* Integrated Claude-style AI Chat Composer (visible on Study tab) */}
      {!isCinema && tab === 'study' && (
        <div className={styles.composerWrap}>
          <div className={styles.composerFade} />
          {showScrollBottom && (
            <button
              type="button"
              className={styles.scrollBottomBtn}
              aria-label="滚动到底部"
              onClick={() => {
                if (paneRef.current) {
                  paneRef.current.scrollTo({
                    top: paneRef.current.scrollHeight,
                    behavior: 'smooth',
                  });
                }
              }}
            >
              <ArrowDown size={15} />
            </button>
          )}
          <div className={styles.composerCard}>
            <div className={styles.composerRow}>
              <textarea
                ref={composerInputRef}
                className={styles.composerInput}
                rows={1}
                placeholder="问这句台词的语气、语法或文化梗…"
                value={draft}
                onFocus={() => media && setReaderExpanded(true)}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    void handleSendChat();
                  }
                }}
              />
              {ai.isStreaming ? (
                <button
                  type="button"
                  className={styles.sendBtn}
                  onClick={() => void ai.abort()}
                  aria-label="停止回答"
                >
                  <Square size={12} />
                </button>
              ) : (
                <button
                  type="button"
                  className={styles.sendBtn}
                  disabled={!draft.trim()}
                  onClick={() => void handleSendChat()}
                  aria-label="发送"
                >
                  <ArrowUp size={16} />
                </button>
              )}
            </div>

            <div className={styles.composerMeta}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                <button
                  type="button"
                  className={styles.chipBtn}
                  style={{ height: 25, fontSize: 11, maxWidth: 168, overflow: 'hidden' }}
                  onClick={() => setModelSheetOpen(true)}
                >
                  <Sparkles size={11} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {resolveModelLabel(ai.models, ai.selectedModel) || ai.selectedModel}
                  </span>
                </button>
                {ai.messages.length > 0 && (
                  <button
                    type="button"
                    className={styles.chipBtn}
                    style={{ height: 25, fontSize: 11, padding: '0 7px' }}
                    onClick={() => {
                      void ai.resetEpisodeSession();
                      showToast('已重置本集 AI 对话');
                    }}
                    title="清空本集对话重新开始"
                  >
                    <RotateCcw size={11} /> 新话题
                  </button>
                )}
              </div>

              <button
                type="button"
                className={`${styles.chipBtn} ${
                  ai.includeFrameByDefault ? styles.chipBtnAccent : ''
                }`}
                style={{ height: 25, fontSize: 11 }}
                onClick={() => ai.setIncludeFrameByDefault(!ai.includeFrameByDefault)}
              >
                <Camera size={11} />
                {ai.includeFrameByDefault ? '带画面' : '纯文本'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Tight Bottom 4-Tab Bar with Sliding Terracotta Indicator */}
      {!isCinema && (
        <nav className={styles.bottomTabBar}>
          <span
            className={styles.tabIndicator}
            style={{
              transform: `translateX(${
                (['library', 'study', 'transcript', 'notes'] as MobileTab[]).indexOf(tab) * 100
              }%)`,
            }}
            aria-hidden="true"
          />
          <button
            type="button"
            className={`${styles.tabBtn} ${tab === 'library' ? styles.tabBtnActive : ''}`}
            onClick={() => setTab('library')}
          >
            <Library size={18} />
            片库
          </button>
          <button
            type="button"
            className={`${styles.tabBtn} ${tab === 'study' ? styles.tabBtnActive : ''}`}
            onClick={() => setTab('study')}
          >
            <Sparkles size={18} />
            对话
          </button>
          <button
            type="button"
            className={`${styles.tabBtn} ${tab === 'transcript' ? styles.tabBtnActive : ''}`}
            onClick={() => setTab('transcript')}
          >
            <FileText size={18} />
            字幕
          </button>
          <button
            type="button"
            className={`${styles.tabBtn} ${tab === 'notes' ? styles.tabBtnActive : ''}`}
            onClick={() => setTab('notes')}
          >
            <BookOpen size={18} />
            笔记
          </button>
        </nav>
      )}

      {/* Unified Subtitle Studio, Timing Auto-Sync & Audio Track Sheet (Full Desktop Parity!) */}
      {studioSheetOpen && (
        <div
          className={styles.sheetBackdrop}
          onClick={(e) => {
            if (e.target === e.currentTarget) setStudioSheetOpen(false);
          }}
        >
          <div className={styles.sheetPanel}>
            <div className={styles.sheetHeader}>
              <span className={styles.sheetTitle}>
                <SlidersHorizontal size={16} style={{ color: 'var(--accent)' }} />
                字幕外观、时间轴对齐与音轨
              </span>
              <button
                type="button"
                className={styles.iconBtn}
                onClick={() => setStudioSheetOpen(false)}
              >
                <X size={16} />
              </button>
            </div>

            {/* 1. Auto-Sync & Fine Offset Controls (Clean 2-row grid, zero overflow on 393px) */}
            <div className={styles.sectionTitle}>字幕时间轴对齐（中置人声 VAD 算法）</div>
            <div className={styles.syncTopRow}>
              <button
                type="button"
                className={`${styles.chipBtn} ${styles.chipBtnSolid}`}
                style={{ height: 32, padding: '0 12px' }}
                disabled={subs.isSyncingSub || subs.cues.length < 3}
                onClick={() => void handleAutoSync()}
              >
                {subs.isSyncingSub ? (
                  <Loader2 size={13} className={styles.spin} />
                ) : (
                  <Wand2 size={13} />
                )}
                自动对齐字幕
              </button>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <span className={styles.syncVal}>
                  {subs.subOffsetSec > 0
                    ? `+${subs.subOffsetSec.toFixed(1)}`
                    : subs.subOffsetSec.toFixed(1)}
                  s
                </span>
                <button
                  type="button"
                  className={styles.chipBtn}
                  style={{ height: 30 }}
                  disabled={subs.subOffsetSec === 0}
                  onClick={() => void subs.resetSubOffset()}
                  title="归零"
                >
                  <RotateCcw size={12} /> 归零
                </button>
              </div>
            </div>
            <div className={styles.syncStepGrid}>
              <button
                type="button"
                className={styles.chipBtn}
                onClick={() => void subs.adjustSubOffset(-1)}
              >
                -1s
              </button>
              <button
                type="button"
                className={styles.chipBtn}
                onClick={() => void subs.adjustSubOffset(-0.5)}
              >
                -0.5s
              </button>
              <button
                type="button"
                className={styles.chipBtn}
                onClick={() => void subs.adjustSubOffset(-0.1)}
              >
                -0.1s
              </button>
              <button
                type="button"
                className={styles.chipBtn}
                onClick={() => void subs.adjustSubOffset(0.1)}
              >
                +0.1s
              </button>
              <button
                type="button"
                className={styles.chipBtn}
                onClick={() => void subs.adjustSubOffset(0.5)}
              >
                +0.5s
              </button>
              <button
                type="button"
                className={styles.chipBtn}
                onClick={() => void subs.adjustSubOffset(1)}
              >
                +1s
              </button>
            </div>
            {syncNotice && (
              <div style={{ fontSize: 12, color: 'var(--accent)' }}>{syncNotice}</div>
            )}

            {/* 2. Subtitle Appearance & Study Modes (Desktop Parity) */}
            <div className={styles.sectionTitle}>字幕外观与精听设置</div>

            <div className={styles.settingRow}>
              <div>
                <div className={styles.settingLabel}>字幕显示模式</div>
                <div className={styles.settingSub}>双语 / 仅外语 / 无字幕（盲听）</div>
              </div>
              <div style={{ display: 'flex', gap: 5, flexShrink: 0 }}>
                {MOBILE_SUB_DISPLAY_OPTIONS.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    className={`${styles.chipBtn} ${
                      subs.displayMode === opt.id ? styles.chipBtnSolid : ''
                    }`}
                    style={{ padding: '0 8px' }}
                    onClick={() => subs.setDisplayMode(opt.id)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className={styles.settingRow}>
              <div>
                <div className={styles.settingLabel}>横屏悬浮字幕黑框</div>
                <div className={styles.settingSub}>仅作用于横屏观影；关闭后以纯净描边悬浮，不影响竖屏</div>
              </div>
              <button
                type="button"
                className={`${styles.chipBtn} ${
                  subBackdrop ? styles.chipBtnSolid : ''
                }`}
                onClick={toggleSubBackdrop}
              >
                {subBackdrop ? '黑框 开' : '黑框 关'}
              </button>
            </div>

            <div className={styles.settingRow}>
              <div>
                <div className={styles.settingLabel}>字幕字号（{subFontSizePx}px）</div>
                <div className={styles.settingSub}>竖屏与横屏悬浮字幕同步生效</div>
              </div>
              <input
                type="range"
                className={styles.rangeInput}
                min={14}
                max={26}
                step={1}
                value={subFontSizePx}
                onChange={(e) => updateSubFontSize(Number(e.target.value))}
              />
            </div>

            <div className={styles.settingRow}>
              <div>
                <div className={styles.settingLabel}>
                  横屏字幕高度（距底 {cinemaSubBottomPx}px）
                </div>
                <div className={styles.settingSub}>控制栏隐藏时的悬浮位置</div>
              </div>
              <input
                type="range"
                className={styles.rangeInput}
                min={10}
                max={110}
                step={2}
                value={cinemaSubBottomPx}
                onChange={(e) => updateCinemaSubBottom(Number(e.target.value))}
              />
            </div>

            <div className={styles.settingRow}>
              <div className={styles.settingLabel}>日语振假名 & 精听模式</div>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  type="button"
                  className={`${styles.chipBtn} ${
                    furiganaOn ? styles.chipBtnAccent : ''
                  }`}
                  onClick={() =>
                    subs.setFuriganaMode(furiganaOn ? 'off' : 'on')
                  }
                >
                  {furiganaOn ? '振假名 开' : '振假名 关'}
                </button>
                <button
                  type="button"
                  className={`${styles.chipBtn} ${
                    subs.autoPauseEnabled ? styles.chipBtnAccent : ''
                  }`}
                  onClick={subs.toggleAutoPause}
                >
                  逐句暂停
                </button>
              </div>
            </div>

            {/* 3. Audio & Subtitle Track Pickers */}
            {player.state.audioTracks.length > 0 && (
              <>
                <div className={styles.sectionTitle}>音轨切换</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {player.state.audioTracks.map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`${styles.listRow} ${
                        t.selected ? styles.listRowActive : ''
                      }`}
                      onClick={() => {
                        void player.selectAudioTrack(t.id);
                        setStudioSheetOpen(false);
                      }}
                    >
                      <div className={styles.listRowMain}>
                        <div className={styles.listRowTitle}>{t.title}</div>
                      </div>
                    </button>
                  ))}
                </div>
              </>
            )}

            <div className={styles.sectionTitle}>外挂字幕</div>
            {subs.subtitleCandidates.length === 0 ? (
              <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
                同目录未发现外挂字幕
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                {subs.subtitleCandidates.map((c) => (
                  <button
                    key={c.filePath}
                    type="button"
                    className={`${styles.listRow} ${
                      subs.activeSubtitlePath === c.filePath ? styles.listRowActive : ''
                    }`}
                    onClick={() => {
                      void subs.loadExternalSubtitle(c.filePath);
                      setStudioSheetOpen(false);
                    }}
                  >
                    <div className={styles.listRowMain}>
                      <div className={styles.listRowTitle}>{c.fileName}</div>
                    </div>
                  </button>
                ))}
              </div>
            )}

            {subs.embeddedSubTracks.length > 0 && (
              <>
                <div className={styles.sectionTitle}>MKV 内封字幕</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {subs.embeddedSubTracks.map((t) => (
                    <button
                      key={t.trackNumber}
                      type="button"
                      className={styles.listRow}
                      onClick={() => {
                        void subs.loadEmbeddedSubtitle(t.trackNumber);
                        setStudioSheetOpen(false);
                      }}
                    >
                      <div className={styles.listRowMain}>
                        <div className={styles.listRowTitle}>
                          #{t.trackNumber} {t.name || t.lang || t.codec}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Categorized Antigravity Model Picker Sheet */}
      {modelSheetOpen && (
        <div
          className={styles.sheetBackdrop}
          onClick={(e) => {
            if (e.target === e.currentTarget) setModelSheetOpen(false);
          }}
        >
          <div className={styles.sheetPanel}>
            <div className={styles.sheetHeader}>
              <span className={styles.sheetTitle}>
                <Sparkles size={16} style={{ color: 'var(--accent)' }} />
                选择对话模型
              </span>
              <button
                type="button"
                className={styles.iconBtn}
                onClick={() => setModelSheetOpen(false)}
              >
                <X size={16} />
              </button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {modelGroups.map((group) => (
                <div key={group.family} className={styles.modelFamilyCard}>
                  <div className={styles.modelFamilyHeader}>
                    {group.vendor === 'claude' ? (
                      <span style={{ color: 'var(--accent)', fontSize: 13 }}>✳</span>
                    ) : group.vendor === 'gemini' ? (
                      <Sparkles size={13} style={{ color: 'var(--accent)' }} />
                    ) : group.vendor === 'orchestrator' ? (
                      <Layers size={13} style={{ color: 'var(--accent)' }} />
                    ) : (
                      <Cpu size={13} style={{ color: 'var(--text-muted)' }} />
                    )}
                    <span>{group.family}</span>
                  </div>
                  <div className={styles.modelEffortRow}>
                    {group.variants.map((v) => {
                      const active = ai.selectedModel === v.id;
                      return (
                        <button
                          key={v.id}
                          type="button"
                          className={`${styles.modelEffortBtn} ${
                            active ? styles.modelEffortBtnActive : ''
                          }`}
                          onClick={() => {
                            ai.setSelectedModel(v.id);
                            setModelSheetOpen(false);
                          }}
                        >
                          {v.effort}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Bedtime PC Power Control Sheet */}
      {powerSheetOpen && (
        <div
          className={styles.sheetBackdrop}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setPowerSheetOpen(false);
              setConfirmPowerAction(null);
            }
          }}
        >
          <div className={styles.sheetPanel}>
            <div className={styles.sheetHeader}>
              <span className={styles.sheetTitle}>
                <Power size={17} style={{ color: 'var(--accent)' }} />
                睡前远程控制电脑电源
              </span>
              <button
                type="button"
                className={styles.iconBtn}
                onClick={() => {
                  setPowerSheetOpen(false);
                  setConfirmPowerAction(null);
                }}
              >
                <X size={16} />
              </button>
            </div>

            <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
              目标主机：{remote.remoteHostname || '当前电脑'} ·{' '}
              {remote.powerStatus?.keepAwakeActive
                ? '看番期间已自动阻止电脑休眠'
                : '待机中'}
            </div>

            {powerArmed && (
              <div className={styles.powerBanner}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  {remote.powerStatus?.scheduledAction === 'shutdown' &&
                  typeof remote.powerStatus.remainingSec === 'number'
                    ? `电脑将在 ${Math.floor(remote.powerStatus.remainingSec / 60)} 分 ${
                        remote.powerStatus.remainingSec % 60
                      } 秒后关机`
                    : '已预约：本集播完保存进度后自动关机'}
                </div>
                <button
                  type="button"
                  className={`${styles.chipBtn} ${styles.chipBtnSolid}`}
                  onClick={() => void remote.sendPowerAction({ action: 'cancel' })}
                >
                  撤销关机
                </button>
              </div>
            )}

            <div className={styles.listRow} style={{ justifyContent: 'space-between' }}>
              <div className={styles.listRowMain}>
                <div className={styles.listRowTitle}>本集播完自动关机</div>
                <div className={styles.listRowSub} style={{ fontFamily: 'var(--font-sans)' }}>
                  播完自动保存进度，再给 45 秒缓冲关机
                </div>
              </div>
              <button
                type="button"
                className={`${styles.chipBtn} ${
                  remote.powerStatus?.afterEpisode ? styles.chipBtnSolid : ''
                }`}
                onClick={() =>
                  void remote.sendPowerAction({
                    action: 'after_episode',
                    enabled: !remote.powerStatus?.afterEpisode,
                  })
                }
              >
                {remote.powerStatus?.afterEpisode ? '已开启' : '开启'}
              </button>
            </div>

            <div className={styles.sectionTitle}>定时关机（由电脑端倒计时，锁屏有效）</div>
            <div className={styles.powerGrid}>
              {[15, 30, 45, 60].map((mins) => (
                <button
                  key={mins}
                  type="button"
                  className={styles.powerTile}
                  onClick={() =>
                    void remote.sendPowerAction({
                      action: 'shutdown',
                      delaySec: mins * 60,
                    })
                  }
                >
                  {mins} 分钟
                </button>
              ))}
            </div>

            <div className={styles.sectionTitle}>立即执行（二次确认防误触）</div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <button
                type="button"
                className={`${styles.powerTile} ${
                  confirmPowerAction === 'sleep-now' ? styles.powerTileDanger : ''
                }`}
                onClick={() => {
                  if (confirmPowerAction !== 'sleep-now') {
                    setConfirmPowerAction('sleep-now');
                    return;
                  }
                  setConfirmPowerAction(null);
                  void remote.sendPowerAction({ action: 'sleep' });
                  showToast('已发送睡眠指令');
                }}
              >
                {confirmPowerAction === 'sleep-now' ? '再点确认睡眠' : '立即睡眠电脑'}
              </button>
              <button
                type="button"
                className={`${styles.powerTile} ${styles.powerTileDanger}`}
                onClick={() => {
                  if (confirmPowerAction !== 'shutdown-now') {
                    setConfirmPowerAction('shutdown-now');
                    return;
                  }
                  setConfirmPowerAction(null);
                  void remote.sendPowerAction({ action: 'shutdown', delaySec: 45 });
                }}
              >
                {confirmPowerAction === 'shutdown-now' ? '再点确认关机' : '45 秒后关机'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Discreet Hidden-Folder PIN Unlock Sheet (Session-Only in Memory) */}
      {hiddenPinSheetOpen && (
        <div
          className={styles.sheetBackdrop}
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setHiddenPinSheetOpen(false);
              setHiddenPinInput('');
              setHiddenPinErr(null);
            }
          }}
        >
          <div className={styles.sheetPanel}>
            <div className={styles.sheetHeader}>
              <span className={styles.sheetTitle}>
                <Lock size={16} style={{ color: 'var(--accent)' }} />
                临时解锁隐藏目录
              </span>
              <button
                type="button"
                className={styles.iconBtn}
                onClick={() => setHiddenPinSheetOpen(false)}
              >
                <X size={16} />
              </button>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>
              输入 4 位配对 PIN 码仅在当前页面会话内临时解锁系统隐藏目录，刷新或关闭页面后自动重新锁定。
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <input
                className={styles.pinInput}
                style={{ width: 140, height: 44, fontSize: 20 }}
                type="tel"
                inputMode="numeric"
                maxLength={4}
                placeholder="PIN"
                value={hiddenPinInput}
                onChange={(e) => {
                  setHiddenPinErr(null);
                  setHiddenPinInput(e.target.value.replace(/\D/g, '').slice(0, 4));
                }}
              />
              <button
                type="button"
                className={`${styles.chipBtn} ${styles.chipBtnSolid}`}
                style={{ height: 44, padding: '0 20px' }}
                onClick={async () => {
                  const ok = await remote.unlockRemoteHidden(hiddenPinInput);
                  if (ok) {
                    setHiddenPinSheetOpen(false);
                    setHiddenPinInput('');
                    setHiddenPinErr(null);
                    if (browseDir) void explorer.refreshDir(browseDir);
                    showToast('隐藏目录已临时解锁');
                  } else {
                    setHiddenPinErr('PIN 码不正确');
                  }
                }}
              >
                解锁
              </button>
            </div>
            {hiddenPinErr && (
              <div style={{ fontSize: 12, color: '#e57373' }}>{hiddenPinErr}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
