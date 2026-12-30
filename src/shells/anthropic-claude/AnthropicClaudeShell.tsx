import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookmarkPlus,
  Camera,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clapperboard,
  Clock,
  Copy,
  Download,
  Folder,
  FolderOpen,
  Loader2,
  Maximize2,
  Minimize2,
  Minus,
  Moon,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  RotateCcw,
  Search,
  Settings,
  SkipBack,
  SkipForward,
  Smartphone,
  Square,
  Subtitles,
  Sun,
  Trash2,
  Undo2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { VideoStage } from '@/core/VideoStage';
import {
  isDesktopTauriRuntime,
  useCinemaOverlayHost,
  type CinemaOverlayAction,
  type CinemaOverlayState,
} from '@/core/cinemaOverlayBridge';
import {
  useCompanion,
  useExplorer,
  useLibrary,
  usePlaybackTime,
  usePlayer,
  usePrefs,
  useSubtitles,
} from '@/core/hooks';
import { formatTime } from '@/core/mediaMeta';
import { filterNotesByQuery, saveExportedNotes } from '@/core/notesExport';
import {
  dispatchForwardedOverlayKey,
  displayModeLabel,
  extractFolderLabel,
  formatEpisodeTag,
  furiganaLabel,
  nextFuriganaMode,
  useMediaGestures,
  useResizablePane,
  useTokenSelection,
  useWindowControls,
} from '@/core/shellKit';
import type { SubtitleToken } from '@/core/types';
import { AntigravityMessage } from '@/components/AntigravityMessage';
import { AiSetupCard } from './AiSetupCard';
import { CinemaSubOverlayView } from './CinemaSubOverlay';
import overlayStyles from './cinemaOverlay.module.css';
import {
  formatOffsetLabel,
  InlineAudioPicker,
  InlineSpeedPicker,
  ModelPickerPopover,
  SubSyncBar,
  SubtitleDrawerTray,
} from './CustomPickers';
import { LanCompanionModal } from './LanCompanionModal';
import { LibraryExplorer } from './LibraryExplorer';
import { SettingsModal, type SettingsSection } from './SettingsModal';
import styles from './anthropicClaude.module.css';

type CompanionTab = 'companion' | 'timeline' | 'notes';

const CURSOR_IDLE_MS = 1600;
const TOP_EDGE_TRIGGER_Y = 26;
const BOTTOM_EDGE_TRIGGER_OFFSET = 32;

/** Isolated 15Hz playback-time subscriber so AnthropicClaudeShell avoids re-rendering every 65ms. */
const DesktopScrubberRow: React.FC<{
  durationSec: number;
  onSeek: (sec: number) => void;
}> = React.memo(({ durationSec, onSeek }) => {
  const currentTimeSec = usePlaybackTime();
  const safeMax = Math.max(1, durationSec);
  const clamped = Math.min(currentTimeSec, safeMax);
  const pct = Math.min(100, Math.max(0, (currentTimeSec / safeMax) * 100));
  return (
    <div className={styles.scrubberRow}>
      <span>{formatTime(currentTimeSec)}</span>
      <input
        type="range"
        className={styles.scrubber}
        min={0}
        max={safeMax}
        step={0.1}
        value={clamped}
        style={{ '--pct': `${pct}%` } as React.CSSProperties}
        onChange={(e) => onSeek(Number(e.target.value))}
      />
      <span>{formatTime(durationSec)}</span>
    </div>
  );
});

export const AnthropicClaudeShell: React.FC = () => {
  const player = usePlayer();
  const subs = useSubtitles();
  const ai = useCompanion();
  const library = useLibrary();
  const explorer = useExplorer();
  const { prefs, updatePrefs } = usePrefs();
  const winCtrl = useWindowControls();
  const activeVideoRowRef = useRef<HTMLButtonElement | null>(null);

  // Shared theme (via prefs.json) & workspace pane habits
  const darkMode = prefs.darkMode;
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsInitialSection, setSettingsInitialSection] =
    useState<SettingsSection>('keybindings');
  const openSettingsAt = useCallback((sec: SettingsSection = 'keybindings') => {
    setSettingsInitialSection(sec);
    setSettingsOpen(true);
  }, []);
  const [lanModalOpen, setLanModalOpen] = useState(false);
  const [confirmResetChat, setConfirmResetChat] = useState(false);
  const [copiedMsgId, setCopiedMsgId] = useState<string | null>(null);
  const resetConfirmTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setConfirmResetChat(false);
    if (resetConfirmTimerRef.current) {
      window.clearTimeout(resetConfirmTimerRef.current);
      resetConfirmTimerRef.current = null;
    }
  }, [player.state.media?.filePath, ai.messages.length]);

  const handleResetChatClick = () => {
    if (!confirmResetChat) {
      setConfirmResetChat(true);
      if (resetConfirmTimerRef.current) window.clearTimeout(resetConfirmTimerRef.current);
      resetConfirmTimerRef.current = window.setTimeout(() => {
        setConfirmResetChat(false);
      }, 3000);
      return;
    }
    setConfirmResetChat(false);
    if (resetConfirmTimerRef.current) window.clearTimeout(resetConfirmTimerRef.current);
    void ai.resetEpisodeSession();
  };

  const handleRecallUserMessage = async (msgId: string) => {
    const text = await ai.recallMessage(msgId);
    if (text == null) return;
    setChatInput(text);
    window.requestAnimationFrame(() => {
      const ta = chatTextareaRef.current;
      if (ta) {
        ta.focus();
        ta.setSelectionRange(text.length, text.length);
      }
    });
  };

  const handleCopyUserMessage = (msgId: string, text: string) => {
    void navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedMsgId(msgId);
    window.setTimeout(() => {
      setCopiedMsgId((cur) => (cur === msgId ? null : cur));
    }, 1400);
  };

  // Refresh watch history & notes (and hot-reconnect AI CLI if disconnected) on window focus
  const refreshLibrary = library.refreshLibrary;
  const refreshAiStatus = ai.refreshAiStatus;
  const agyAvailableRef = useRef(ai.agyAvailable);
  agyAvailableRef.current = ai.agyAvailable;
  const lastAiProbeAtRef = useRef(0);
  useEffect(() => {
    const onFocus = () => {
      void refreshLibrary();
      const now = Date.now();
      if (!agyAvailableRef.current && now - lastAiProbeAtRef.current > 8000) {
        lastAiProbeAtRef.current = now;
        void refreshAiStatus();
      }
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshLibrary, refreshAiStatus]);
  const [sidebarOpen, setSidebarOpen] = useState<boolean>(
    () => localStorage.getItem('sublens:anthropic:open-sidebar') !== '0',
  );
  const [companionOpen, setCompanionOpen] = useState<boolean>(
    () => localStorage.getItem('sublens:anthropic:open-companion') !== '0',
  );
  const [cinemaMode, setCinemaMode] = useState(false);
  const [subDrawerOpen, setSubDrawerOpen] = useState(false);
  const [syncBarOpen, setSyncBarOpen] = useState(false);

  // Persisted Cinema Floating Subtitle customization (height, font size, backdrop toggle)
  const [overlayBottomPx, setOverlayBottomPx] = useState<number>(() => {
    const raw = Number(localStorage.getItem('sublens:overlay:bottom'));
    return Number.isFinite(raw) && raw >= 24 && raw <= 340 ? raw : 38;
  });
  const [overlayFontSizePx, setOverlayFontSizePx] = useState<number>(() => {
    const raw = Number(localStorage.getItem('sublens:overlay:font-size'));
    return Number.isFinite(raw) && raw >= 16 && raw <= 40 ? raw : 24;
  });
  const [overlayBackdrop, setOverlayBackdrop] = useState<boolean>(
    () => localStorage.getItem('sublens:overlay:backdrop') !== '0',
  );

  const updateOverlayBottom = useCallback((px: number) => {
    const clamped = Math.max(24, Math.min(340, Math.round(px)));
    setOverlayBottomPx(clamped);
    localStorage.setItem('sublens:overlay:bottom', String(clamped));
  }, []);

  const updateOverlayFontSize = useCallback((px: number) => {
    const clamped = Math.max(16, Math.min(40, Math.round(px)));
    setOverlayFontSizePx(clamped);
    localStorage.setItem('sublens:overlay:font-size', String(clamped));
  }, []);

  const toggleOverlayBackdrop = useCallback(() => {
    setOverlayBackdrop((prev) => {
      const next = !prev;
      localStorage.setItem('sublens:overlay:backdrop', next ? '1' : '0');
      return next;
    });
  }, []);

  // PotPlayer-style independent top/bottom edge reveal in Cinema Mode
  const [topBarShown, setTopBarShown] = useState(false);
  const [bottomBarShown, setBottomBarShown] = useState(false);
  const [cursorHidden, setCursorHidden] = useState(false);
  const [clipInsets, setClipInsets] = useState({ top: 0, bottom: 0 });

  const topOverlayRef = useRef<HTMLDivElement | null>(null);
  const bottomOverlayRef = useRef<HTMLDivElement | null>(null);
  const cursorTimerRef = useRef<number | null>(null);
  const topShownRef = useRef(false);
  const bottomShownRef = useRef(false);
  topShownRef.current = topBarShown;
  bottomShownRef.current = bottomBarShown;

  const preCinemaRef = useRef<{
    sidebar: boolean;
    companion: boolean;
  }>({
    sidebar: true,
    companion: true,
  });

  const setSidebarOpenPersist = useCallback((next: boolean) => {
    setSidebarOpen(next);
    localStorage.setItem('sublens:anthropic:open-sidebar', next ? '1' : '0');
  }, []);

  const setCompanionOpenPersist = useCallback((next: boolean) => {
    setCompanionOpen(next);
    localStorage.setItem('sublens:anthropic:open-companion', next ? '1' : '0');
  }, []);

  const enterCinemaMode = useCallback(() => {
    if (cinemaMode) return;
    preCinemaRef.current = {
      sidebar: sidebarOpen,
      companion: companionOpen,
    };
    setSidebarOpen(false);
    setCompanionOpen(false);
    setSubDrawerOpen(false);
    // PotPlayer behavior: immediately tuck away top & bottom bars on entering Cinema/Fullscreen
    setTopBarShown(false);
    setBottomBarShown(false);
    subs.clearSelection();
    setCinemaMode(true);
  }, [cinemaMode, sidebarOpen, companionOpen, subs]);

  const exitCinemaMode = useCallback(() => {
    if (!cinemaMode) return;
    setSidebarOpen(preCinemaRef.current.sidebar);
    setCompanionOpen(preCinemaRef.current.companion);
    setCinemaMode(false);
    setTopBarShown(false);
    setBottomBarShown(false);
    setCursorHidden(false);
    setClipInsets({ top: 0, bottom: 0 });
  }, [cinemaMode]);

  const toggleCinemaMode = useCallback(() => {
    if (!cinemaMode) enterCinemaMode();
    else exitCinemaMode();
  }, [cinemaMode, enterCinemaMode, exitCinemaMode]);

  // Cinema Mode is strictly in-app immersion; OS Fullscreen (`F` / window control) is fully decoupled!
  const isImmersive = cinemaMode;

  // Auto-scroll left explorer ONCE per newly opened/switched video (never hijack manual folder browsing!)
  const lastScrolledMediaRef = useRef<string | null>(null);
  useEffect(() => {
    const mediaPath = player.state.media?.filePath ?? null;
    const normMedia = mediaPath
      ? mediaPath.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase()
      : null;
    if (!normMedia) {
      lastScrolledMediaRef.current = null;
      return;
    }
    if (!sidebarOpen || lastScrolledMediaRef.current === normMedia) return;
    if (!activeVideoRowRef.current) return;

    // Wait 280ms (> 240ms .folderAccordion transition) so newly expanded folder height has fully settled
    const id = window.setTimeout(() => {
      const el = activeVideoRowRef.current;
      if (!el) return;
      el.scrollIntoView({
        block: 'center',
        behavior: 'smooth',
      });
      lastScrolledMediaRef.current = normMedia;
    }, 280);
    return () => window.clearTimeout(id);
  }, [
    player.state.media?.filePath,
    explorer.expandedDirs,
    explorer.entriesByDir,
    sidebarOpen,
  ]);

  // PotPlayer Edge-Proximity Reveal:
  // - OPEN trigger: tight edge strip (top <= 26px / bottom <= 32px)
  // - STAY-OPEN / CLOSE zone: actual rendered bar height + comfortable buffer so you can freely click & scrub!
  useEffect(() => {
    if (!isImmersive) {
      if (cursorTimerRef.current) window.clearTimeout(cursorTimerRef.current);
      setCursorHidden(false);
      setClipInsets({ top: 0, bottom: 0 });
      return;
    }

    const armCursorHide = (tOpen: boolean, bOpen: boolean) => {
      if (cursorTimerRef.current) window.clearTimeout(cursorTimerRef.current);
      if (tOpen || bOpen || subDrawerOpen || subs.selection) {
        setCursorHidden(false);
        return;
      }
      cursorTimerRef.current = window.setTimeout(() => {
        if (!topShownRef.current && !bottomShownRef.current) {
          setCursorHidden(true);
        }
      }, CURSOR_IDLE_MS);
    };

    const onMouseMove = (e: MouseEvent) => {
      setCursorHidden(false);
      const y = e.clientY;
      const vh = window.innerHeight;
      const isDraggingBtn = (e.buttons & 1) !== 0;

      // Measure actual bar heights dynamically so the close boundary matches the bar's true footprint
      const topBarH = topOverlayRef.current?.offsetHeight || 44;
      const bottomBarH = bottomOverlayRef.current?.offsetHeight || 76;
      const topCloseY = Math.max(topBarH + 22, 68);
      const bottomCloseOffset = Math.max(bottomBarH + 26, 106);

      // Top edge proximity (tight open trigger, generous bar-matched stay-open zone)
      let nextTop = topShownRef.current;
      if (subDrawerOpen || y <= TOP_EDGE_TRIGGER_Y) {
        nextTop = true;
      } else if (y > topCloseY && !isDraggingBtn) {
        nextTop = false;
      }
      if (nextTop !== topShownRef.current) {
        setTopBarShown(nextTop);
      }

      // Bottom edge proximity (tight open trigger, generous bar-matched stay-open zone)
      let nextBottom = bottomShownRef.current;
      if (y >= vh - BOTTOM_EDGE_TRIGGER_OFFSET) {
        nextBottom = true;
      } else if (y < vh - bottomCloseOffset && !isDraggingBtn) {
        nextBottom = false;
      }
      if (nextBottom !== bottomShownRef.current) {
        setBottomBarShown(nextBottom);
      }

      armCursorHide(nextTop, nextBottom);
    };

    // CRITICAL: Only collapse on mouseleave when cursor actually leaves the outer app window edges;
    // moving from main window onto the floating `sub-overlay` window inside the viewport must NOT slam bars shut!
    const onMouseLeave = (e: MouseEvent) => {
      const exitedOuterEdge =
        e.clientX <= 2 ||
        e.clientX >= window.innerWidth - 2 ||
        e.clientY <= 2 ||
        e.clientY >= window.innerHeight - 2;
      if (!exitedOuterEdge) return;
      if (!subDrawerOpen) setTopBarShown(false);
      setBottomBarShown(false);
    };

    armCursorHide(topShownRef.current, bottomShownRef.current);
    window.addEventListener('mousemove', onMouseMove, { passive: true });
    document.documentElement.addEventListener('mouseleave', onMouseLeave);
    return () => {
      if (cursorTimerRef.current) window.clearTimeout(cursorTimerRef.current);
      window.removeEventListener('mousemove', onMouseMove);
      document.documentElement.removeEventListener('mouseleave', onMouseLeave);
    };
  }, [isImmersive, subDrawerOpen, subs.selection]);

  // Keep Win32 mpv clip bands synced at 60fps during overlay slide so video stays 100% motionless
  useEffect(() => {
    if (!isImmersive) {
      setClipInsets({ top: 0, bottom: 0 });
      return;
    }

    let rafId = 0;
    const startMs = performance.now();

    const measure = () => {
      const topEl = topOverlayRef.current;
      const botEl = bottomOverlayRef.current;
      const nextTop =
        topEl && (topBarShown || subDrawerOpen)
          ? Math.max(0, Math.round(topEl.getBoundingClientRect().bottom))
          : topEl
            ? Math.max(0, Math.round(topEl.getBoundingClientRect().bottom))
            : 0;
      const nextBottom = botEl
        ? Math.max(0, Math.round(window.innerHeight - botEl.getBoundingClientRect().top))
        : 0;

      setClipInsets((prev) =>
        prev.top === nextTop && prev.bottom === nextBottom
          ? prev
          : { top: nextTop, bottom: nextBottom },
      );

      if (performance.now() - startMs < 360) {
        rafId = requestAnimationFrame(measure);
      }
    };

    rafId = requestAnimationFrame(measure);
    window.addEventListener('resize', measure);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', measure);
    };
  }, [isImmersive, topBarShown, bottomBarShown, subDrawerOpen]);

  const sidebarPane = useResizablePane({
    storageKey: 'sublens:anthropic:w-sidebar',
    defaultSize: 208,
    min: 170,
    max: 360,
    axis: 'horizontal',
  });
  const companionPane = useResizablePane({
    storageKey: 'sublens:anthropic:w-companion',
    defaultSize: 416,
    min: 330,
    max: 680,
    axis: 'horizontal',
    invert: true,
  });
  const deckPane = useResizablePane({
    storageKey: 'sublens:anthropic:h-deck',
    defaultSize: 126,
    min: 96,
    max: 240,
    axis: 'vertical',
    invert: true,
  });

  const [activeTab, setActiveTab] = useState<CompanionTab>('companion');
  const [timelineQuery, setTimelineQuery] = useState('');
  const [notesQuery, setNotesQuery] = useState('');
  const [exportToast, setExportToast] = useState<string | null>(null);
  const [artifactQuestion, setArtifactQuestion] = useState('');
  const [artifactFrame, setArtifactFrame] = useState(ai.includeFrameByDefault);
  const [chatInput, setChatInput] = useState('');
  const [noteSavedToast, setNoteSavedToast] = useState(false);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);
  const syncNoticeTimerRef = useRef<number | null>(null);
  const [showScrollBottom, setShowScrollBottom] = useState(false);

  const flashSyncNotice = useCallback((msg: string, ms = 3600) => {
    setSyncNotice(msg);
    if (syncNoticeTimerRef.current) window.clearTimeout(syncNoticeTimerRef.current);
    syncNoticeTimerRef.current = window.setTimeout(() => {
      setSyncNotice(null);
      syncNoticeTimerRef.current = null;
    }, ms);
  }, []);

  const filteredNotes = useMemo(
    () => filterNotesByQuery(library.notes, notesQuery),
    [library.notes, notesQuery],
  );

  const handleExportNotes = useCallback(
    async (format: 'markdown' | 'anki-tsv') => {
      const target = filteredNotes.length > 0 ? filteredNotes : library.notes;
      if (target.length === 0) return;
      try {
        const res = await saveExportedNotes(target, format);
        if (res.saved) {
          setExportToast(
            format === 'markdown'
              ? `已导出 ${target.length} 条 Markdown 笔记`
              : `已导出 ${target.length} 条 Anki TSV 表格`,
          );
          window.setTimeout(() => setExportToast(null), 3200);
        }
      } catch (err) {
        setExportToast(err instanceof Error ? err.message : String(err));
        window.setTimeout(() => setExportToast(null), 3600);
      }
    },
    [filteredNotes, library.notes],
  );

  const handleAutoSyncSub = useCallback(async () => {
    try {
      const res = await subs.autoSyncSubtitles();
      flashSyncNotice(res.message, 4200);
    } catch (err) {
      flashSyncNotice(String(err), 4200);
    }
  }, [subs, flashSyncNotice]);

  const handleAlignToCue = useCallback(
    async (cueId: string) => {
      const next = await subs.alignSubToCue(cueId);
      flashSyncNotice(
        `已将该句对齐到当前画面（轴 ${next >= 0 ? `+${next.toFixed(1)}` : next.toFixed(1)}s）`,
        3200,
      );
    },
    [subs, flashSyncNotice],
  );

  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const chatTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  // Auto-grow Composer textarea smoothly from 2 lines up to ~9 lines (200px)
  useLayoutEffect(() => {
    const el = chatTextareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    const nextH = Math.max(44, Math.min(200, el.scrollHeight));
    el.style.height = `${nextH}px`;
  }, [chatInput, activeTab, companionOpen]);

  const handleChatScroll = useCallback(() => {
    const el = chatScrollRef.current;
    if (!el) return;
    const distToBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollBottom(distToBottom > 64);
  }, []);

  // Sliding terracotta underline measurement for Companion / Transcript / Notes tabs
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const tabRefs = useRef<Record<CompanionTab, HTMLButtonElement | null>>({
    companion: null,
    timeline: null,
    notes: null,
  });
  const [tabIndicator, setTabIndicator] = useState<{
    left: number;
    width: number;
    ready: boolean;
  }>({ left: 0, width: 0, ready: false });

  useLayoutEffect(() => {
    const measure = () => {
      const btn = tabRefs.current[activeTab];
      if (!btn) return;
      setTabIndicator({
        left: btn.offsetLeft,
        width: btn.offsetWidth,
        ready: true,
      });
    };
    measure();
    const listEl = tabListRef.current;
    if (!listEl) return;
    const ro = new ResizeObserver(measure);
    ro.observe(listEl);
    return () => ro.disconnect();
  }, [activeTab, companionOpen, subs.cues.length, library.notes.length]);

  const activeCueRowRef = useRef<HTMLDivElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setArtifactFrame(ai.includeFrameByDefault);
  }, [ai.includeFrameByDefault]);

  const toggleDarkMode = () => {
    updatePrefs({ darkMode: !darkMode });
  };

  const { osdHint, stageHandlers } = useMediaGestures({
    onToggleExplorer: () => {
      if (cinemaMode) exitCinemaMode();
      else setSidebarOpenPersist(!sidebarOpen);
    },
    onToggleDrawer: () => {
      if (cinemaMode) exitCinemaMode();
      else setCompanionOpenPersist(!companionOpen);
    },
    onToggleCinema: toggleCinemaMode,
    onExitCinema: exitCinemaMode,
    onToggleHiddenFiles: explorer.toggleShowHiddenFiles,
    onOpenSettings: () => setSettingsOpen((v) => !v),
    disabled: settingsOpen,
  });

  const quickAskDoubleClick = useCallback(() => {
    if (cinemaMode) exitCinemaMode();
    setCompanionOpenPersist(true);
    setActiveTab('companion');
    void ai.askPreset('context-meaning', { includeFrame: artifactFrame });
  }, [ai, artifactFrame, cinemaMode, exitCinemaMode, setCompanionOpenPersist]);

  const {
    handleTokenMouseDown,
    handleTokenMouseEnter,
    handleTokenDoubleClick,
    isTokenSelected,
  } = useTokenSelection(quickAskDoubleClick);

  // In Study Mode only, open right companion pane when a new word/phrase selection is made.
  // In Cinema/Fullscreen Mode (Option A), stay in Cinema Mode and show the floating mini dict card!
  const prevSelectionRef = useRef(subs.selection);
  useEffect(() => {
    const prev = prevSelectionRef.current;
    prevSelectionRef.current = subs.selection;
    if (subs.selection && subs.selection !== prev && !isImmersive) {
      setCompanionOpen(true);
    }
  }, [subs.selection, isImmersive]);

  useEffect(() => {
    if (activeTab === 'timeline' && !timelineQuery && activeCueRowRef.current) {
      activeCueRowRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [subs.activeCueIndex, activeTab, timelineQuery]);

  useEffect(() => {
    if (activeTab === 'companion' && chatEndRef.current) {
      chatEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [ai.messages, activeTab]);

  const renderTokenContent = (tok: SubtitleToken) => {
    if (!tok.ruby || subs.furiganaMode === 'off') return tok.surface;
    const cls =
      subs.furiganaMode === 'hover' ? `${styles.ruby} ${styles.rubyHover}` : styles.ruby;
    return tok.ruby.map((seg, i) =>
      seg.reading ? (
        <ruby key={i} className={cls}>
          {seg.text}
          <rt>{seg.reading}</rt>
        </ruby>
      ) : (
        <React.Fragment key={i}>{seg.text}</React.Fragment>
      ),
    );
  };

  const handleArtifactPreset = (presetId: string) => {
    setCompanionOpenPersist(true);
    setActiveTab('companion');
    void ai.askPreset(presetId, { includeFrame: artifactFrame });
  };

  const handleArtifactAsk = (e: React.FormEvent) => {
    e.preventDefault();
    if (!artifactQuestion.trim()) return;
    setCompanionOpenPersist(true);
    setActiveTab('companion');
    void ai.askCustom(artifactQuestion, { includeFrame: artifactFrame });
    setArtifactQuestion('');
  };

  const handleSaveNote = useCallback(async () => {
    const lastAssistant = [...ai.messages]
      .reverse()
      .find((m) => m.role === 'assistant' && m.content);
    await library.saveNoteFromSelection(lastAssistant?.content.slice(0, 320));
    setNoteSavedToast(true);
    window.setTimeout(() => setNoteSavedToast(false), 1600);
  }, [ai.messages, library]);

  // Transparent Floating Clickable Subtitle + Mini Dict Card in Cinema / Fullscreen Mode
  const showClickableOverlay =
    isImmersive &&
    subs.renderTrack === 'sublens' &&
    subs.displayMode !== 'off' &&
    Boolean(player.state.media);

  const overlayState = useMemo<CinemaOverlayState>(
    () => ({
      activeCue: subs.activeCue,
      displayMode: subs.displayMode,
      furiganaMode: subs.furiganaMode,
      selection: subs.selection,
      dictResult: subs.dictResult,
      dictLoading: subs.dictLoading,
      presets: ai.presets,
      includeFrame: artifactFrame,
      noteSavedToast,
      fontSizePx: overlayFontSizePx,
      showBackdrop: overlayBackdrop,
      baseBottomPx: overlayBottomPx,
    }),
    [
      subs.activeCue,
      subs.displayMode,
      subs.furiganaMode,
      subs.selection,
      subs.dictResult,
      subs.dictLoading,
      ai.presets,
      artifactFrame,
      noteSavedToast,
      overlayFontSizePx,
      overlayBackdrop,
      overlayBottomPx,
    ],
  );

  const escalateOverlayToAi = useCallback(
    (runAsk: () => void) => {
      exitCinemaMode();
      setCompanionOpenPersist(true);
      setActiveTab('companion');
      runAsk();
    },
    [exitCinemaMode, setCompanionOpenPersist],
  );

  const handleOverlayAction = useCallback(
    (action: CinemaOverlayAction) => {
      switch (action.type) {
        case 'selectWord':
          subs.selectWord(action.cueId, action.tokenIndex);
          break;
        case 'selectPhrase':
          subs.selectPhrase(action.cueId, action.startTokenIndex, action.endTokenIndex);
          break;
        case 'selectSentence':
          subs.selectSentence(action.cueId);
          break;
        case 'clearSelection':
          subs.clearSelection();
          break;
        case 'toggleIncludeFrame':
          setArtifactFrame((v) => !v);
          break;
        case 'saveNote':
          void handleSaveNote();
          break;
        case 'setOverlayBottom':
          updateOverlayBottom(action.bottomPx);
          break;
        case 'setOverlayFontSize':
          updateOverlayFontSize(action.fontSizePx);
          break;
        case 'toggleOverlayBackdrop':
          toggleOverlayBackdrop();
          break;
        case 'resetOverlayBottom':
          updateOverlayBottom(38);
          break;
        case 'askPreset':
          escalateOverlayToAi(() => {
            void ai.askPreset(action.presetId, { includeFrame: action.includeFrame });
          });
          break;
        case 'askCustom':
          escalateOverlayToAi(() => {
            void ai.askCustom(action.question, { includeFrame: action.includeFrame });
          });
          break;
        case 'togglePlay':
          void player.togglePlay();
          break;
          case 'toggleFullscreen':
          toggleCinemaMode();
          break;
        case 'adjustVolume': {
          const next = Math.max(
            0,
            Math.min(130, Math.round(player.state.volume + action.delta)),
          );
          void player.setVolume(next);
          break;
        }
        case 'forwardKey': {
          dispatchForwardedOverlayKey(action, { onExitCinema: exitCinemaMode });
          break;
        }
      }
    },
    [subs, ai, player, cinemaMode, exitCinemaMode, handleSaveNote, escalateOverlayToAi],
  );

  // Effective overlay bottom offset: user's dragged base height, automatically lifted above progress bar when open
  const effectiveOverlayBottomPx = Math.max(
    overlayBottomPx,
    clipInsets.bottom > 0 ? clipInsets.bottom + 14 : 0,
  );

  useCinemaOverlayHost({
    visible: showClickableOverlay && !settingsOpen,
    bottomOffsetCss: effectiveOverlayBottomPx,
    state: overlayState,
    onAction: handleOverlayAction,
  });

  const submitChat = () => {
    if (!chatInput.trim() || ai.isStreaming) return;
    void ai.askCustom(chatInput, { includeFrame: ai.includeFrameByDefault });
    setChatInput('');
  };

  const handleChatSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    submitChat();
  };

  const filteredCues = useMemo(() => {
    const q = timelineQuery.trim().toLowerCase();
    if (!q) return subs.cues;
    return subs.cues.filter(
      (c) =>
        c.primaryText.toLowerCase().includes(q) ||
        (c.secondaryText?.toLowerCase().includes(q) ?? false),
    );
  }, [subs.cues, timelineQuery]);

  const media = player.state.media;
  const epTag = media ? formatEpisodeTag(media) : '';
  const hasSubChoices =
    subs.subtitleCandidates.length + subs.embeddedSubTracks.length > 0;
  const activeSubLabel = useMemo(() => {
    if (subs.activeSubtitleLabel) return subs.activeSubtitleLabel;
    if (!subs.activeSubtitlePath) return '选择字幕';
    const found = subs.subtitleCandidates.find(
      (c) => c.filePath === subs.activeSubtitlePath,
    );
    if (found) return found.fileName;
    return subs.activeSubtitlePath.replace(/\\/g, '/').split('/').pop() || '已加载字幕';
  }, [subs.activeSubtitleLabel, subs.activeSubtitlePath, subs.subtitleCandidates]);

  const hideTopOverlay = isImmersive && !topBarShown && !subDrawerOpen;
  const hideBottomOverlay = isImmersive && !bottomBarShown;

  return (
    <div
      className={`${styles.root} ${darkMode ? styles.dark : ''} ${
        isImmersive && cursorHidden ? styles.cursorHidden : ''
      }`}
    >
      {/* Custom Frameless Titlebar + Slide-down Subtitle Drawer (Fixed PotPlayer top edge overlay in Cinema Mode) */}
      <div
        ref={topOverlayRef}
        className={`${styles.topOverlay} ${
          isImmersive ? styles.topOverlayImmersive : ''
        } ${hideTopOverlay ? styles.topOverlayHidden : ''}`}
      >
        <header className={styles.header}>
          <div className={styles.headerLeft}>
            <span className={styles.brandMark} data-tauri-drag-region>
              <svg
                className={styles.brandIcon}
                viewBox="0 0 24 24"
                fill="none"
                aria-hidden="true"
              >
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
                <rect
                  x="7.5"
                  y="14.1"
                  width="6.8"
                  height="1.5"
                  rx="0.75"
                  fill={darkMode ? '#FAF9F5' : '#141413'}
                  fillOpacity={darkMode ? 0.5 : 0.42}
                />
              </svg>
              SubLens
            </span>

            <button
              className={`${styles.ghostBtn} ${sidebarOpen ? styles.ghostBtnActive : ''}`}
              onClick={() => {
                if (cinemaMode) exitCinemaMode();
                else setSidebarOpenPersist(!sidebarOpen);
              }}
              title="展开/收起片库边栏 (Ctrl+B)"
            >
              <PanelLeft size={15} />
            </button>

            <button
              className={styles.ghostBtn}
              onClick={() => void player.openFile()}
              title="打开本地视频"
            >
              <FolderOpen size={14} /> 打开视频
            </button>

            {hasSubChoices ? (
              <button
                className={`${styles.subTriggerBtn} ${
                  subDrawerOpen ? styles.ghostBtnActive : ''
                }`}
                onClick={() => setSubDrawerOpen((v) => !v)}
                title="展开字幕轨选择条（支持外挂与 MKV 内封字幕）"
              >
                <Subtitles size={13} style={{ flexShrink: 0 }} />
                <span className={styles.subTriggerName}>{activeSubLabel}</span>
                <ChevronDown
                  size={12}
                  className={`${styles.chevronAnim} ${
                    subDrawerOpen ? styles.chevronFlipped : ''
                  }`}
                />
              </button>
            ) : (
              <button
                className={styles.ghostBtn}
                onClick={() => void subs.loadExternalSubtitle()}
                title="加载外挂字幕"
              >
                <Subtitles size={14} /> 字幕
              </button>
            )}

            {media && (
              <div className={styles.titleGroup} title={media.fileName}>
                <span className={styles.titleText}>{media.title}</span>
                {epTag && <span className={styles.epBadge}>{epTag}</span>}
              </div>
            )}
          </div>

          {/* Draggable empty titlebar spacer (native Tauri v2 drag & double-click maximize) */}
          <div
            className={styles.dragSpacer}
            data-tauri-drag-region
          />

          <div className={styles.headerRight}>
            <button
              className={styles.chipBtn}
              onClick={subs.cycleDisplayMode}
              title="切换字幕显示：双语 / 仅外语 / 盲听 (C)"
            >
              {displayModeLabel(subs.displayMode)}
            </button>

            <button
              className={styles.chipBtn}
              onClick={() => subs.setFuriganaMode(nextFuriganaMode(subs.furiganaMode))}
              title="切换日语振假名模式"
            >
              {furiganaLabel(subs.furiganaMode)}
            </button>

            <button
              className={`${styles.chipBtn} ${
                subs.renderTrack === 'mpv-native' ? styles.chipBtnAccent : ''
              }`}
              onClick={() =>
                void subs.setRenderTrack(
                  subs.renderTrack === 'sublens' ? 'mpv-native' : 'sublens',
                )
              }
              title="切换 SubLens 可点词字幕 / mpv 原生 ASS 特效字幕"
            >
              {subs.renderTrack === 'sublens' ? '可点字幕' : '原生 ASS'}
            </button>

            <button
              className={`${styles.chipBtn} ${
                subs.autoPauseEnabled ? styles.chipBtnAccent : ''
              }`}
              onClick={subs.toggleAutoPause}
              title="每句播完自动暂停精听 (Q)"
            >
              逐句暂停
            </button>

            {subs.subOffsetSec !== 0 && (
              <button
                className={`${styles.chipBtn} ${styles.chipBtnAccent}`}
                onClick={() => void subs.resetSubOffset()}
                title="点击重置字幕时间轴偏移 (Z / X 微调)"
              >
                轴 {subs.subOffsetSec > 0 ? `+${subs.subOffsetSec}` : subs.subOffsetSec}s
              </button>
            )}

            <button
              className={`${styles.ghostBtn} ${cinemaMode ? styles.ghostBtnActive : ''}`}
              onClick={toggleCinemaMode}
              title="影院模式（应用内全屏）：收起四周面板、悬浮可点字幕、边缘呼出控件（双击视频可快速切换）"
            >
              <Clapperboard size={14} /> 影院
            </button>

            <button
              className={styles.ghostBtn}
              onClick={toggleDarkMode}
              title={darkMode ? '切换暖羊皮纸浅色模式' : '切换暖炭黑深色模式'}
            >
              <span
                className={`${styles.themeIconSpin} ${
                  darkMode ? styles.themeIconDark : ''
                }`}
              >
                {darkMode ? <Sun size={14} /> : <Moon size={14} />}
              </span>
            </button>

            <button
              className={`${styles.ghostBtn} ${lanModalOpen ? styles.ghostBtnActive : ''}`}
              onClick={() => setLanModalOpen(true)}
              title="局域网手机端（扫码在手机上观看电脑片库）"
            >
              <Smartphone size={14} />
            </button>

            <button
              className={`${styles.ghostBtn} ${settingsOpen ? styles.ghostBtnActive : ''}`}
              onClick={() => openSettingsAt('keybindings')}
              title="偏好设置与快捷键 (Ctrl+,)"
            >
              <Settings size={14} />
            </button>

            <button
              className={`${styles.ghostBtn} ${companionOpen ? styles.ghostBtnActive : ''}`}
              onClick={() => {
                if (cinemaMode) exitCinemaMode();
                else setCompanionOpenPersist(!companionOpen);
              }}
              title="展开/收起右侧 AI 对话栏 (Ctrl+\)"
            >
              <PanelRight size={15} />
            </button>

            <span className={styles.headerDivider} />

            {/* Custom Window Controls: OS Fullscreen / Minimize / Maximize / Close */}
            <div className={styles.winControls}>
              <button
                className={`${styles.winBtn} ${
                  player.state.isFullscreen ? styles.winBtnActive : ''
                }`}
                onClick={() => void player.toggleFullscreen()}
                title={
                  player.state.isFullscreen
                    ? '退出窗口全屏 (F)'
                    : '窗口全屏（仅放大整个应用，不改变内部布局，快捷键 F）'
                }
              >
                {player.state.isFullscreen ? (
                  <Minimize2 size={13} />
                ) : (
                  <Maximize2 size={13} />
                )}
              </button>
              <button
                className={styles.winBtn}
                onClick={winCtrl.minimize}
                title="最小化"
              >
                <Minus size={14} />
              </button>
              <button
                className={styles.winBtn}
                onClick={winCtrl.toggleMaximize}
                title={winCtrl.isMaximized ? '向下还原' : '最大化'}
              >
                {winCtrl.isMaximized ? (
                  <Copy size={12} style={{ transform: 'scaleX(-1)' }} />
                ) : (
                  <Square size={12} />
                )}
              </button>
              <button
                className={`${styles.winBtn} ${styles.winCloseBtn}`}
                onClick={winCtrl.close}
                title="关闭 SubLens"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        </header>

        {/* Animated Slide-down Subtitle & Embedded Track Drawer (Zero native <select>, mpv-safe!) */}
        <SubtitleDrawerTray
          open={subDrawerOpen && !hideTopOverlay}
          onClose={() => setSubDrawerOpen(false)}
          candidates={subs.subtitleCandidates}
          embeddedTracks={subs.embeddedSubTracks}
          activeSubtitlePath={subs.activeSubtitlePath}
          mediaPath={media?.filePath}
          onPickExternal={(p) => void subs.loadExternalSubtitle(p)}
          onPickEmbedded={(tn) => void subs.loadEmbeddedSubtitle(tn)}
          onBrowseExternal={() => void subs.loadExternalSubtitle()}
          subOffsetSec={subs.subOffsetSec}
          isSyncingSub={subs.isSyncingSub}
          canAutoSyncSub={Boolean(media && subs.cues.length >= 3)}
          onAutoSyncSub={() => void handleAutoSyncSub()}
          onAdjustSubOffset={(d) => void subs.adjustSubOffset(d)}
          onResetSubOffset={() => void subs.resetSubOffset()}
          overlayFontSize={overlayFontSizePx}
          overlayBackdrop={overlayBackdrop}
          onChangeOverlayFontSize={updateOverlayFontSize}
          onToggleOverlayBackdrop={toggleOverlayBackdrop}
          onResetOverlayBottom={() => updateOverlayBottom(38)}
        />
      </div>

      {/* Main Split Workspace (Always-mounted panes for silky expand/collapse!) */}
      <div className={styles.workspace}>
        {/* Left Sidebar Shell */}
        <aside
          className={`${styles.sidebarShell} ${
            !sidebarOpen ? styles.sidebarShellClosed : ''
          } ${sidebarPane.isDragging ? styles.noTransition : ''}`}
          style={{ width: sidebarOpen ? sidebarPane.size : 0 }}
        >
          <div className={styles.sidebarInner} style={{ width: sidebarPane.size }}>
            <div className={styles.sidebarHead}>
              <span
                className={styles.sidebarLabel}
                title={explorer.rootPath ?? '媒体目录'}
              >
                {extractFolderLabel(explorer.rootPath)}
              </span>
              <div style={{ display: 'flex', gap: 4 }}>
                {explorer.rootPath && (
                  <button
                    className={styles.ghostBtn}
                    style={{ height: 24, padding: '0 6px' }}
                    onClick={() => void explorer.refreshDir(explorer.rootPath!)}
                    title="刷新根目录"
                  >
                    <RefreshCw size={12} />
                  </button>
                )}
                <button
                  className={styles.chipBtn}
                  style={{ height: 24, padding: '0 8px', fontSize: 11.5 }}
                  onClick={() => void explorer.openFolder()}
                >
                  <Folder size={12} /> 目录
                </button>
              </div>
            </div>

            {explorer.error && (
              <div className={styles.errorText} style={{ padding: '4px 10px' }}>
                {explorer.error}
              </div>
            )}
            {explorer.rootPath ? (
              <LibraryExplorer
                rootPath={explorer.rootPath}
                entriesByDir={explorer.entriesByDir}
                expandedDirs={explorer.expandedDirs}
                historyByPath={library.historyByPath}
                sortMode={explorer.sortMode}
                sortDir={explorer.sortDir}
                manualOrderByDir={explorer.manualOrderByDir}
                activeVideoPath={media?.filePath}
                activeSubPath={subs.activeSubtitlePath}
                activeVideoRef={activeVideoRowRef}
                onChangeSort={explorer.setSort}
                onReorderDir={explorer.reorderDir}
                onToggleDir={(p) => void explorer.toggleDir(p)}
                onOpenVideo={(p) => void player.openFile(p)}
                onOpenSub={(p) => void subs.loadExternalSubtitle(p)}
                onRevealInExplorer={explorer.revealInExplorer}
                onRenameEntry={explorer.renameEntry}
                onTrashEntry={explorer.trashEntry}
              />
            ) : (
              <div className={styles.sidebarBody}>
                <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <div className={styles.muted}>
                    打开影视目录后，笔记、截图与对话会随剧集保存在根目录 .sublens/ 下。
                  </div>
                  <button
                    className={`${styles.chipBtn} ${styles.chipBtnAccent}`}
                    onClick={() => void explorer.openFolder()}
                  >
                    <Folder size={12} /> 选择文件夹
                  </button>
                </div>
              </div>
            )}

            {library.storageDataDir && (
              <div
                className={styles.sidebarFoot}
                title={`当前存储目录：${library.storageDataDir}`}
              >
                {library.storageDataDir}
              </div>
            )}
          </div>
        </aside>

        <div
          className={`${styles.resizerV} ${!sidebarOpen ? styles.resizerVHidden : ''}`}
          onMouseDown={sidebarPane.onMouseDown}
          title="拖动调整边栏宽度"
        />

        {/* Center Column: Framed Cinema Stage + Collapsible Subtitle Deck + Auto-Hide Transport */}
        <main className={styles.stageColumn}>
          <div
            className={`${styles.stageFrame} ${
              isImmersive ? styles.stageFrameCinema : ''
            }`}
          >
            <VideoStage
              className={styles.videoStage}
              clipTop={isImmersive ? clipInsets.top : 0}
              clipBottom={isImmersive ? clipInsets.bottom : 0}
              occluded={settingsOpen || lanModalOpen}
              onClick={stageHandlers.onClick}
              onDoubleClick={stageHandlers.onDoubleClick}
              onWheel={stageHandlers.onWheel}
            >
              {!media && (
                <div className={styles.emptyStage}>
                  <div className={styles.emptyHeading}>
                    今天想看哪一集，慢慢精读？
                  </div>
                  <div className={styles.emptySub}>
                    拖入 MKV / MP4 视频，或从左侧片库直接点开。双击画面或点「影院」秒切纯观影全屏，单击字幕词条在右侧展开释义与 AI 对话。
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button
                      className={`${styles.chipBtn} ${styles.chipBtnAccent}`}
                      style={{ height: 34, padding: '0 16px' }}
                      onClick={() => void player.openFile()}
                    >
                      <FolderOpen size={14} /> 选择本地视频
                    </button>
                    <button
                      className={styles.chipBtn}
                      style={{ height: 34, padding: '0 14px' }}
                      onClick={() => {
                        if (cinemaMode) exitCinemaMode();
                        setSidebarOpenPersist(true);
                        void explorer.openFolder();
                      }}
                    >
                      <Folder size={14} /> 打开片库目录
                    </button>
                  </div>
                  {player.state.error && (
                    <div className={styles.errorText}>{player.state.error}</div>
                  )}
                  {library.recentHistory.length > 0 && (
                    <div className={styles.recentWrap}>
                      {library.recentHistory.slice(0, 5).map((h) => (
                        <button
                          key={h.mediaPath}
                          className={styles.recentCard}
                          onClick={() => void player.openFile(h.mediaPath)}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {h.title} {formatEpisodeTag(h)}
                          </span>
                          <span className={styles.muted} style={{ flexShrink: 0, fontFamily: 'var(--font-mono)' }}>
                            {formatTime(h.lastPositionSec)} / {formatTime(h.durationSec)}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </VideoStage>
          </div>

          <div
            className={`${styles.resizerH} ${isImmersive ? styles.resizerHHidden : ''}`}
            onMouseDown={deckPane.onMouseDown}
            title="拖动调整字幕区高度"
          />

          {/* Smooth Collapsible Subtitle Deck (hides smoothly in Cinema Mode while mpv native subs take over) */}
          <div
            className={`${styles.deckShell} ${isImmersive ? styles.deckShellHidden : ''} ${
              deckPane.isDragging ? styles.noTransition : ''
            }`}
            style={{ height: isImmersive ? 0 : deckPane.size }}
          >
            <section className={styles.subtitleDeck}>
              {subs.displayMode === 'off' ? (
                <div className={styles.muted}>
                  盲听模式 · 按 C 切回双语字幕，A / S / D 上一句 / 重播 / 下一句
                </div>
              ) : subs.activeCue ? (
                <div key={subs.activeCue.id} className={styles.cueAnimate}>
                  <div
                    className={styles.subPrimary}
                    onClick={(e) => {
                      if (e.target === e.currentTarget && subs.activeCue) {
                        subs.selectSentence(subs.activeCue.id);
                      }
                    }}
                    title="单击单词在右侧展开词典卡 · 拖选或 Shift+点击选短语 · 双击直问 AI · 点击空白选整句"
                  >
                    {subs.activeCue.tokens.map((tok) => (
                      <span
                        key={tok.id}
                        className={`${styles.token} ${
                          tok.selectable ? styles.tokenSelectable : ''
                        } ${
                          isTokenSelected(subs.activeCue!.id, tok.index)
                            ? styles.tokenSelected
                            : ''
                        }`}
                        onClick={(e) => {
                          if (tok.selectable) e.stopPropagation();
                        }}
                        onMouseDown={(e) =>
                          handleTokenMouseDown(e, subs.activeCue!.id, tok)
                        }
                        onMouseEnter={() =>
                          handleTokenMouseEnter(subs.activeCue!.id, tok)
                        }
                        onDoubleClick={(e) =>
                          handleTokenDoubleClick(e, subs.activeCue!.id, tok)
                        }
                      >
                        {renderTokenContent(tok)}
                      </span>
                    ))}
                  </div>
                  {subs.displayMode === 'bilingual' && subs.activeCue.secondaryText && (
                    <div className={styles.subSecondary}>
                      {subs.activeCue.secondaryText}
                    </div>
                  )}
                </div>
              ) : (
                <div className={styles.muted}>
                  {subs.isExtractingMkvSub
                    ? '正在提取 MKV 内封软字幕…'
                    : subs.isTokenizingJa
                      ? '正在离线生成日语振假名…'
                      : subs.cues.length > 0
                        ? '…'
                        : media
                          ? '尚未加载文本字幕，可从顶栏选择 .ass / .srt'
                          : '等待视频加载'}
                </div>
              )}
            </section>
          </div>

          {/* Browser Preview Inline Floating Subtitle Overlay (In Tauri desktop, rendered by native transparent `sub-overlay` window) */}
          {showClickableOverlay && !isDesktopTauriRuntime() && (
            <div
              className={overlayStyles.inlinePreviewAnchor}
              style={{ bottom: effectiveOverlayBottomPx }}
            >
              <CinemaSubOverlayView
                state={overlayState}
                onAction={handleOverlayAction}
              />
            </div>
          )}

          {/* Bottom Transport Bar (Fixed PotPlayer bottom edge overlay in Cinema/Fullscreen — zero video squirm!) */}
          <div
            ref={bottomOverlayRef}
            className={`${styles.bottomOverlay} ${
              isImmersive ? styles.bottomOverlayImmersive : ''
            } ${hideBottomOverlay ? styles.bottomOverlayHidden : ''}`}
          >
            <footer className={styles.transport}>
                <DesktopScrubberRow
                  durationSec={player.state.durationSec}
                  onSeek={(sec) => void player.seek(sec)}
                />

                <SubSyncBar
                  open={syncBarOpen}
                  offsetSec={subs.subOffsetSec}
                  isSyncing={subs.isSyncingSub}
                  canAutoSync={Boolean(media && subs.cues.length >= 3)}
                  onAutoSync={() => void handleAutoSyncSub()}
                  onAdjust={(d) => void subs.adjustSubOffset(d)}
                  onReset={() => void subs.resetSubOffset()}
                  onClose={() => setSyncBarOpen(false)}
                />

                <div className={styles.controlRow}>
                  <div className={styles.controlGroup}>
                    <button
                      className={styles.ghostBtn}
                      onClick={() => void player.openPrevEpisode()}
                      disabled={player.siblingVideos.length < 2}
                      title="上一集 ([)"
                    >
                      <SkipBack size={14} />
                    </button>
                    <button
                      className={styles.playBtn}
                      onClick={() => void player.togglePlay()}
                      title="播放 / 暂停 (Space)"
                    >
                      {player.state.isPlaying ? (
                        <Pause size={14} />
                      ) : (
                        <Play size={14} style={{ marginLeft: 1.5 }} />
                      )}
                    </button>
                    <button
                      className={styles.ghostBtn}
                      onClick={() => void player.openNextEpisode()}
                      disabled={player.siblingVideos.length < 2}
                      title="下一集 (])"
                    >
                      <SkipForward size={14} />
                    </button>

                    <button
                      className={styles.ghostBtn}
                      onClick={() => void subs.jumpPrevCue()}
                      title="上一句 (A)"
                    >
                      <ChevronLeft size={14} /> 上句
                    </button>
                    <button
                      className={styles.ghostBtn}
                      onClick={() => void subs.jumpNextCue()}
                      title="下一句 (D)"
                    >
                      下句 <ChevronRight size={14} />
                    </button>
                    <button
                      className={`${styles.ghostBtn} ${
                        subs.isLoopingCue ? styles.ghostBtnActive : ''
                      }`}
                      onClick={subs.toggleLoopCurrentCue}
                      title="单句循环复读 (R)"
                    >
                      <Repeat size={13} /> {subs.isLoopingCue ? '复读中' : '复读'}
                    </button>

                    {(syncNotice || osdHint) && (
                      <span className={styles.osdPill}>{syncNotice || osdHint}</span>
                    )}
                  </div>

                  <div className={styles.controlGroup}>
                    <button
                      type="button"
                      className={`${styles.chipBtn} ${
                        syncBarOpen || Math.abs(subs.subOffsetSec) >= 0.01 || subs.isSyncingSub
                          ? styles.ghostBtnActive
                          : ''
                      }`}
                      style={{
                        height: 26,
                        minWidth: 66,
                        justifyContent: 'center',
                        padding: '0 8px',
                        fontFamily:
                          Math.abs(subs.subOffsetSec) >= 0.01
                            ? 'var(--font-mono)'
                            : 'var(--font-sans)',
                        fontSize: 11.5,
                        fontVariantNumeric: 'tabular-nums',
                      }}
                      onClick={() => setSyncBarOpen((v) => !v)}
                      title="展开字幕对齐与微调条（优先自动对齐，下方零移位微调保底）"
                    >
                      {subs.isSyncingSub ? (
                        <Loader2 size={12} className={styles.stepStateSpin} />
                      ) : (
                        <Clock size={12} />
                      )}
                      <span>
                        {subs.isSyncingSub
                          ? '对齐中'
                          : Math.abs(subs.subOffsetSec) >= 0.01
                            ? formatOffsetLabel(subs.subOffsetSec)
                            : '字幕轴'}
                      </span>
                    </button>

                    <InlineSpeedPicker
                      rate={player.state.playbackRate}
                      onChange={(r) => void player.setPlaybackRate(r)}
                    />

                    <InlineAudioPicker
                      tracks={player.state.audioTracks}
                      onSelect={(id) => void player.selectAudioTrack(id)}
                    />

                    <button
                      className={styles.ghostBtn}
                      onClick={() => void player.toggleMute()}
                      title="静音 (M)"
                    >
                      {player.state.muted ? <VolumeX size={14} /> : <Volume2 size={14} />}
                    </button>
                    <input
                      type="range"
                      className={styles.volSlider}
                      min={0}
                      max={130}
                      value={player.state.muted ? 0 : Math.round(player.state.volume)}
                      style={
                        {
                          '--pct': `${Math.min(
                            100,
                            Math.max(
                              0,
                              ((player.state.muted ? 0 : player.state.volume) / 130) * 100,
                            ),
                          )}%`,
                        } as React.CSSProperties
                      }
                      onChange={(e) => void player.setVolume(Number(e.target.value))}
                    />
                    <button
                      className={`${styles.ghostBtn} ${
                        cinemaMode ? styles.ghostBtnActive : ''
                      }`}
                      onClick={toggleCinemaMode}
                      title={
                        cinemaMode
                          ? '退出影院模式（恢复学习面板，Esc / 双击画面）'
                          : '影院模式（应用内全屏看番，双击画面亦可切换）'
                      }
                    >
                      <Clapperboard size={14} />
                    </button>
                  </div>
                </div>
              </footer>
          </div>
        </main>

        {/* Right Companion & Artifacts Shell */}
        <div
          className={`${styles.resizerV} ${
            !companionOpen ? styles.resizerVHidden : ''
          }`}
          onMouseDown={companionPane.onMouseDown}
          title="拖动调整右侧栏宽度"
        />

        <aside
          className={`${styles.companionShell} ${
            !companionOpen ? styles.companionShellClosed : ''
          } ${companionPane.isDragging ? styles.noTransition : ''}`}
          style={{ width: companionOpen ? companionPane.size : 0 }}
        >
          <div className={styles.companionInner} style={{ width: companionPane.size }}>
            {/* Quiet Editorial Tabs with Spring Sliding Terracotta Indicator */}
            <div className={styles.paneTabs}>
              <div ref={tabListRef} className={styles.tabList}>
                <button
                  ref={(el) => {
                    tabRefs.current.companion = el;
                  }}
                  className={`${styles.tabBtn} ${
                    activeTab === 'companion' ? styles.tabBtnActive : ''
                  }`}
                  onClick={() => setActiveTab('companion')}
                >
                  对话
                </button>
                <button
                  ref={(el) => {
                    tabRefs.current.timeline = el;
                  }}
                  className={`${styles.tabBtn} ${
                    activeTab === 'timeline' ? styles.tabBtnActive : ''
                  }`}
                  onClick={() => setActiveTab('timeline')}
                >
                  字幕 ({subs.cues.length})
                </button>
                <button
                  ref={(el) => {
                    tabRefs.current.notes = el;
                  }}
                  className={`${styles.tabBtn} ${
                    activeTab === 'notes' ? styles.tabBtnActive : ''
                  }`}
                  onClick={() => setActiveTab('notes')}
                >
                  笔记 ({library.notes.length})
                </button>
                <span
                  className={styles.tabIndicator}
                  style={{
                    transform: `translateX(${tabIndicator.left}px)`,
                    width: `${tabIndicator.width}px`,
                    opacity: tabIndicator.ready ? 1 : 0,
                  }}
                />
              </div>

              {activeTab === 'companion' && ai.messages.length > 0 && (
                <button
                  type="button"
                  className={`${styles.ghostBtn} ${
                    confirmResetChat ? styles.resetConfirmBtn : ''
                  }`}
                  style={{ height: 24, fontSize: 11.5 }}
                  onClick={handleResetChatClick}
                  title={confirmResetChat ? '再次点击清空本集对话' : '开启本集新对话'}
                >
                  <RotateCcw size={12} /> {confirmResetChat ? '确认清空？' : '新会话'}
                </button>
              )}
            </div>

            {/* Smooth Bidirectional Artifact Dictionary Card (Zero Video Layout Shift!) */}
            <div
              className={`${styles.artifactAccordion} ${
                subs.selection ? styles.artifactAccordionOpen : ''
              }`}
            >
              <div className={styles.artifactAccordionInner}>
                {subs.selection && (
                  <div className={styles.artifactCard}>
                    <div className={styles.artifactTop}>
                      <div className={styles.artifactHeadRow}>
                        <span className={styles.artifactHeadword}>
                          {subs.dictResult?.headword ?? subs.selection.selectedText}
                        </span>
                        {subs.dictResult?.reading && (
                          <span className={styles.artifactReading}>
                            {subs.dictResult.reading}
                          </span>
                        )}
                        {subs.dictResult?.phonetic && (
                          <span className={styles.artifactReading}>
                            /{subs.dictResult.phonetic}/
                          </span>
                        )}
                        {subs.dictResult?.pos && (
                          <span className={styles.muted}>{subs.dictResult.pos}</span>
                        )}
                        {subs.dictResult?.source && (
                          <span className={styles.artifactSource}>
                            {subs.dictResult.source} 离线秒查
                          </span>
                        )}
                      </div>
                      <button
                        className={styles.ghostBtn}
                        style={{ height: 24, padding: '0 5px' }}
                        onClick={subs.clearSelection}
                        title="收起词卡 (Esc)"
                      >
                        <X size={13} />
                      </button>
                    </div>

                    {subs.selection.mode === 'word' && (
                      <div className={styles.artifactMeaning}>
                        {subs.dictLoading
                          ? '正在检索本地词库…'
                          : subs.dictResult
                            ? subs.dictResult.meaning
                            : '本地词典暂未收录此词（可能是人名、俚语或作品专有梗），可直接点下方问 AI。'}
                      </div>
                    )}

                    <div className={styles.artifactActions}>
                      {ai.presets.map((preset) => (
                        <button
                          key={preset.id}
                          className={styles.chipBtn}
                          onClick={() => handleArtifactPreset(preset.id)}
                          title={preset.description}
                        >
                          {preset.label}
                        </button>
                      ))}
                      <button
                        className={`${styles.chipBtn} ${
                          artifactFrame ? styles.chipBtnAccent : ''
                        }`}
                        onClick={() => setArtifactFrame((v) => !v)}
                        title="附带当前画面截图发送给 AI"
                      >
                        <Camera size={12} /> 带画面
                      </button>
                      <button
                        className={styles.chipBtn}
                        onClick={() => void handleSaveNote()}
                        title="收藏到生词笔记"
                      >
                        <BookmarkPlus size={12} /> {noteSavedToast ? '已收藏' : '收藏'}
                      </button>

                      <form className={styles.artifactForm} onSubmit={handleArtifactAsk}>
                        <input
                          className={styles.artifactInput}
                          value={artifactQuestion}
                          onChange={(e) => setArtifactQuestion(e.target.value)}
                          placeholder="围绕此词或句追问一点细节…"
                        />
                        <button
                          type="submit"
                          className={`${styles.chipBtn} ${styles.chipBtnAccent}`}
                          style={{ height: 30 }}
                        >
                          问 AI
                        </button>
                      </form>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Tab 1: Authentic Claude Conversation Canvas + Soft Bottom Fade + Auto-Growing Composer */}
            {activeTab === 'companion' && (
              <>
                <div className={styles.chatStage}>
                  <div
                    key="tab-companion"
                    ref={chatScrollRef}
                    className={styles.streamBody}
                    onScroll={handleChatScroll}
                  >
                  {ai.messages.length === 0 ? (
                    !ai.agyAvailable && isDesktopTauriRuntime() ? (
                      <AiSetupCard onOpenSettings={() => openSettingsAt('companion')} />
                    ) : (
                      <div
                        style={{
                          padding: '18px 4px',
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 8,
                        }}
                      >
                        <div
                          style={{
                            fontFamily: 'var(--font-serif)',
                            fontSize: 16,
                            color: 'var(--text-primary)',
                          }}
                        >
                          <span className={styles.claudeSpark}>✦</span> 边看边聊，随时停下来细读一句
                        </div>
                        <div className={styles.muted}>
                          单击左侧字幕单词会在上方展开 0ms 离线词典卡；也可以直接在下方输入框讨论剧情、语气、文化背景或附带当前帧画面提问。
                        </div>
                      </div>
                    )
                  ) : (
                    <>
                      {!ai.agyAvailable && isDesktopTauriRuntime() && (
                        <div className={styles.aiReconnectBanner}>
                          <span>当前未检测到可用 AI 引擎，暂无法继续提问</span>
                          <button
                            type="button"
                            className={`${styles.chipBtn} ${styles.chipBtnAccent}`}
                            style={{ height: 24, fontSize: 11, padding: '0 8px' }}
                            onClick={() => openSettingsAt('companion')}
                          >
                            配置 / 重连
                          </button>
                        </div>
                      )}
                      {ai.messages.map((msg) =>
                      msg.role === 'user' ? (
                        <div key={msg.id} className={styles.userTurnGroup}>
                          <div className={styles.userTurn}>
                            <div>{msg.content}</div>
                            {msg.attachedFrameUrl && (
                              <img
                                src={msg.attachedFrameUrl}
                                alt="附带画面"
                                className={styles.frameThumb}
                              />
                            )}
                          </div>
                          <div className={styles.userTurnActions}>
                            <button
                              type="button"
                              className={styles.msgActionBtn}
                              onClick={() => void handleRecallUserMessage(msg.id)}
                              title="撤回此消息及后续回复，回填输入框重新编辑"
                            >
                              <Undo2 size={12} /> 撤回编辑
                            </button>
                            <button
                              type="button"
                              className={styles.msgActionBtn}
                              onClick={() => handleCopyUserMessage(msg.id, msg.content)}
                              title="复制消息文本"
                            >
                              {copiedMsgId === msg.id ? (
                                <Check size={12} />
                              ) : (
                                <Copy size={12} />
                              )}
                            </button>
                          </div>
                        </div>
                      ) : (
                        <AntigravityMessage
                          key={msg.id}
                          msg={msg}
                          models={ai.models}
                          showSessionResumeTag={Boolean(ai.agyAvailable && ai.sessionId)}
                        />
                      ),
                    )}
                    </>
                  )}
                  <div ref={chatEndRef} />
                  </div>
                  <div className={styles.streamBottomFade} aria-hidden="true" />
                  <button
                    type="button"
                    className={`${styles.scrollBottomBtn} ${
                      showScrollBottom ? styles.scrollBottomBtnVisible : ''
                    }`}
                    onClick={() =>
                      chatEndRef.current?.scrollIntoView({ behavior: 'smooth' })
                    }
                    title="回到底部最新消息"
                  >
                    <ArrowDown size={14} />
                  </button>
                </div>

                {/* Iconic Claude Elevated Composer Card + Multi-Engine Grouped Model Picker */}
                {(!isDesktopTauriRuntime() || ai.agyAvailable || ai.messages.length > 0) && (
                <form className={styles.composerWrap} onSubmit={handleChatSubmit}>
                  <div className={styles.composerCard}>
                    <textarea
                      ref={chatTextareaRef}
                      className={styles.composerInput}
                      rows={2}
                      value={chatInput}
                      onChange={(e) => setChatInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !e.shiftKey) {
                          e.preventDefault();
                          submitChat();
                        }
                      }}
                      placeholder="聊这句台词的语气、文化梗，或结合当前画面一起看…"
                      disabled={ai.isStreaming}
                    />

                    <div className={styles.composerFooter}>
                      <div className={styles.composerLeft}>
                        <ModelPickerPopover
                          models={ai.models}
                          selectedModel={ai.selectedModel}
                          onSelect={ai.setSelectedModel}
                          providerLabel={ai.aiStatus?.activeLabel}
                          onOpenSettings={() => openSettingsAt('companion')}
                        />

                        <button
                          type="button"
                          className={`${styles.ghostBtn} ${
                            ai.includeFrameByDefault ? styles.ghostBtnActive : ''
                          }`}
                          style={{ height: 25, fontSize: 11.5 }}
                          onClick={() =>
                            ai.setIncludeFrameByDefault(!ai.includeFrameByDefault)
                          }
                          title="发送消息时是否附带当前视频帧截图"
                        >
                          <Camera size={12} />
                          <span>{ai.includeFrameByDefault ? '带画面' : '纯文本'}</span>
                        </button>
                      </div>

                      {ai.isStreaming ? (
                        <button
                          type="button"
                          className={styles.sendCircle}
                          onClick={() => void ai.abort()}
                          title="停止生成"
                        >
                          <Square size={12} fill="currentColor" />
                        </button>
                      ) : (
                        <button
                          type="submit"
                          className={styles.sendCircle}
                          disabled={!chatInput.trim()}
                          title="发送 (Enter)"
                        >
                          <ArrowUp size={15} />
                        </button>
                      )}
                    </div>
                  </div>
                </form>
                )}
              </>
            )}

            {/* Tab 2: Editorial Script Transcript */}
            {activeTab === 'timeline' && (
              <>
                <div className={styles.searchRow}>
                  <div className={styles.searchWrap}>
                    <Search
                      size={13}
                      style={{ color: 'var(--text-muted)', flexShrink: 0 }}
                    />
                    <input
                      className={styles.searchInput}
                      value={timelineQuery}
                      onChange={(e) => setTimelineQuery(e.target.value)}
                      placeholder="在当前字幕中搜索关键词…"
                    />
                  </div>
                </div>
                <div key="tab-timeline" className={styles.streamBody} style={{ gap: 6 }}>
                  {filteredCues.length === 0 ? (
                    <div className={styles.muted}>
                      {subs.cues.length === 0 ? '暂无已加载的文本字幕。' : '未找到匹配台词。'}
                    </div>
                  ) : (
                    filteredCues.map((cue) => {
                      const isActive = cue.index === subs.activeCueIndex;
                      return (
                        <div
                          key={cue.id}
                          ref={isActive ? activeCueRowRef : undefined}
                          className={`${styles.scriptRow} ${
                            isActive ? styles.scriptRowActive : ''
                          }`}
                          onClick={() => void subs.jumpToCue(cue.id)}
                        >
                          <div className={styles.scriptTopRow}>
                            <span className={styles.scriptTime}>
                              {formatTime(cue.startSec)}
                            </span>
                            {media && (
                              <button
                                type="button"
                                className={styles.scriptAlignBtn}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  void handleAlignToCue(cue.id);
                                }}
                                title="将整条字幕时间轴拉齐，使本句刚好对准当前播放画面"
                              >
                                对齐到此
                              </button>
                            )}
                          </div>
                          <div className={styles.scriptPrimary}>
                            {cue.tokens.map((tok) => (
                              <span
                                key={tok.id}
                                className={`${styles.token} ${
                                  tok.selectable ? styles.tokenSelectable : ''
                                } ${
                                  isTokenSelected(cue.id, tok.index)
                                    ? styles.tokenSelected
                                    : ''
                                }`}
                                onClick={(e) => {
                                  if (tok.selectable) e.stopPropagation();
                                }}
                                onMouseDown={(e) => {
                                  if (!tok.selectable) return;
                                  e.stopPropagation();
                                  subs.selectWord(cue.id, tok.index);
                                }}
                              >
                                {renderTokenContent(tok)}
                              </span>
                            ))}
                          </div>
                          {cue.secondaryText && (
                            <div className={styles.scriptSecondary}>
                              {cue.secondaryText}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </>
            )}

            {/* Tab 3: Editorial Notes Archive + Search & Markdown / Anki TSV Export */}
            {activeTab === 'notes' && (
              <>
                {library.notes.length > 0 && (
                  <div className={styles.searchRow} style={{ flexDirection: 'column', gap: 6 }}>
                    <div className={styles.searchWrap}>
                      <Search
                        size={13}
                        style={{ color: 'var(--text-muted)', flexShrink: 0 }}
                      />
                      <input
                        className={styles.searchInput}
                        value={notesQuery}
                        onChange={(e) => setNotesQuery(e.target.value)}
                        placeholder="搜索生词、原句、释义或剧名…"
                      />
                    </div>
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 6,
                      }}
                    >
                      <span className={styles.muted} style={{ fontSize: 11 }}>
                        {exportToast
                          ? exportToast
                          : notesQuery.trim()
                            ? `匹配 ${filteredNotes.length} / ${library.notes.length} 条`
                            : `共 ${library.notes.length} 条笔记`}
                      </span>
                      <div style={{ display: 'flex', gap: 5 }}>
                        <button
                          type="button"
                          className={styles.chipBtn}
                          style={{ height: 23, fontSize: 11, padding: '0 8px' }}
                          onClick={() => void handleExportNotes('markdown')}
                          title="导出为 Markdown 精读复盘笔记"
                        >
                          <Download size={11} /> Markdown
                        </button>
                        <button
                          type="button"
                          className={styles.chipBtn}
                          style={{ height: 23, fontSize: 11, padding: '0 8px' }}
                          onClick={() => void handleExportNotes('anki-tsv')}
                          title="导出为标准 Anki 表格 (.tsv)，可在 Anki 导入时自由映射任意个人卡片模板"
                        >
                          <Download size={11} /> Anki TSV
                        </button>
                      </div>
                    </div>
                  </div>
                )}
                <div key="tab-notes" className={styles.streamBody} style={{ gap: 10 }}>
                  {library.notes.length === 0 ? (
                    <div className={styles.muted}>
                      点选字幕词条后点击「收藏」，就会把原句、释义、时间点和当前帧画面归档到本地 .sublens/。
                    </div>
                  ) : filteredNotes.length === 0 ? (
                    <div className={styles.muted}>未找到匹配的生词或笔记。</div>
                  ) : (
                    filteredNotes.map((n) => (
                    <div key={n.id} className={styles.noteCard}>
                      <div className={styles.noteTop}>
                        <span className={styles.noteWord}>
                          {n.selectedText}
                          {n.lemma && n.lemma !== n.selectedText ? ` (${n.lemma})` : ''}
                        </span>
                        <div style={{ display: 'flex', gap: 5 }}>
                          <button
                            className={styles.chipBtn}
                            style={{
                              height: 24,
                              fontFamily: 'var(--font-mono)',
                              fontSize: 11,
                            }}
                            onClick={() => void library.jumpToNote(n)}
                          >
                            {formatTime(n.timestampSec)}
                          </button>
                          <button
                            className={styles.ghostBtn}
                            style={{ height: 24, padding: '0 6px' }}
                            onClick={() => void library.deleteNote(n.id)}
                            title="删除这条笔记"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </div>
                      <div
                        style={{
                          fontFamily: 'var(--font-serif)',
                          fontSize: 13.5,
                          lineHeight: 1.6,
                        }}
                      >
                        {n.sentencePrimary}
                      </div>
                      {n.sentenceSecondary && (
                        <div className={styles.muted}>{n.sentenceSecondary}</div>
                      )}
                      {n.aiSummary && (
                        <div className={styles.muted}>{n.aiSummary}</div>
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
              </>
            )}
          </div>
        </aside>
      </div>

      {settingsOpen && (
        <SettingsModal
          open={settingsOpen}
          initialSection={settingsInitialSection}
          onClose={() => setSettingsOpen(false)}
        />
      )}
      {lanModalOpen && (
        <LanCompanionModal
          open={lanModalOpen}
          onClose={() => setLanModalOpen(false)}
        />
      )}
    </div>
  );
};
