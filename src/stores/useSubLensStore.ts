import { create } from 'zustand';
import { getCurrentWindow } from '@tauri-apps/api/window';
import {
  buildCompanionPrompt,
  DEFAULT_ASK_PRESETS,
} from '@/core/contextBuilder';
import { logDiag } from '@/core/diagLog';
import { parseMediaMeta } from '@/core/mediaMeta';
import {
  cloneDefaultKeybindings,
  DEFAULT_KEYBINDINGS,
  DEFAULT_PREFS,
  KEYBINDING_PRESETS,
  mergePrefs,
  readLegacyLocalStoragePrefs,
  type ExplorerSortDir,
  type ExplorerSortMode,
  type KeybindingActionId,
  type UserPrefs,
} from '@/core/prefs';
import {
  findActiveCueIndex,
  parseSubtitleContent,
} from '@/core/subtitleParser';
import {
  connectRemoteAiEvents,
  isRemoteLanActive,
  lockRemoteHidden as lockRemoteHiddenSession,
  probeRemoteLanServer,
  remoteApi,
  RemoteAuthError,
  toRemoteFrameUrl,
  unlockRemoteHiddenWithPin,
} from '@/core/remoteBridge';
import { remotePlayerHost } from '@/core/remotePlayerHost';
import {
  isTauriRuntime,
  pickFolder,
  pickSubtitleFile,
  pickVideoFile,
  tauriApi,
  toAssetUrl,
  type AgyStatusDto,
  type AiChunkEventDto,
  type AiDoneEventDto,
  type AiErrorEventDto,
  type AiTestResultDto,
  type AiToolEventDto,
  type MpvRuntimeStateDto,
  type PowerStatusDto,
  type StoredChatMessageDto,
} from '@/core/tauriBridge';
import type {
  AgyModelInfo,
  AskPreset,
  CompanionMessage,
  DictEntry,
  DirEntryItem,
  EmbeddedSubTrack,
  FuriganaMode,
  HistoryEntry,
  MediaInfo,
  MessageBlock,
  PlayerState,
  SavedNote,
  SubtitleCandidate,
  SubtitleCue,
  SubtitleDisplayMode,
  SubtitleRenderTrack,
  SubtitleSelection,
  ToolStep,
} from '@/core/types';

function normPathKey(p: string): string {
  return p
    .replace(/^\\\\\?\\/, '')
    .replace(/\//g, '\\')
    .replace(/\\+$/, '')
    .toLowerCase();
}

function stripVerbatimPrefix(p: string): string {
  if (p.startsWith('\\\\?\\UNC\\')) return `\\\\${p.slice(8)}`;
  if (p.startsWith('\\\\?\\')) return p.slice(4);
  return p;
}

interface SubLensStoreState {
  // Lifecycle & Shared Preferences (prefs.json, shared across dev & Release)
  initialized: boolean;
  runtimeMode: 'tauri' | 'remote' | 'preview';
  remoteHostname: string | null;
  remoteAuthRequired: boolean;
  remoteAuthError: string | null;
  remoteHiddenUnlocked: boolean;
  powerStatus: PowerStatusDto | null;
  agyAvailable: boolean;
  agyVersion: string | null;
  aiStatus: AgyStatusDto | null;
  aiChecking: boolean;
  storageDataDir: string | null;
  prefs: UserPrefs;

  // Player
  player: PlayerState;
  /** High-frequency 65ms playback timestamp decoupled from `player` so full shells don't re-render 15x/sec */
  playbackTimeSec: number;
  lastSavedProgressAt: number;
  siblingVideos: DirEntryItem[];

  // Subtitles & Offline Dictionary
  subtitleCandidates: SubtitleCandidate[];
  embeddedSubTracks: EmbeddedSubTrack[];
  activeSubtitlePath: string | null;
  activeSubtitleLabel: string | null;
  cues: SubtitleCue[];
  activeCueIndex: number;
  displayMode: SubtitleDisplayMode;
  furiganaMode: FuriganaMode;
  renderTrack: SubtitleRenderTrack;
  subOffsetSec: number;
  isLoopingCue: boolean;
  loopCueId: string | null;
  autoPauseEnabled: boolean;
  lastAutoPausedCueId: string | null;
  selection: SubtitleSelection | null;
  dictResult: DictEntry | null;
  dictLoading: boolean;
  isTokenizingJa: boolean;
  isExtractingMkvSub: boolean;
  isSyncingSub: boolean;

  // Companion (Antigravity-native experience)
  models: AgyModelInfo[];
  selectedModel: string;
  messages: CompanionMessage[];
  isStreaming: boolean;
  presets: AskPreset[];
  includeFrameByDefault: boolean;
  sessionId: string | null;

  // Library & Explorer
  recentHistory: HistoryEntry[];
  historyByPath: Record<string, HistoryEntry>;
  notes: SavedNote[];
  explorerRoot: string | null;
  explorerCache: Record<string, DirEntryItem[]>;
  expandedDirs: Record<string, boolean>;
  showHiddenFiles: boolean;
  explorerError: string | null;

  // Internal
  init: () => Promise<void>;
  applyMpvState: (s: MpvRuntimeStateDto) => void;
  hydrateParsedSubtitle: (
    rawText: string,
    fileName: string,
    sourceKey: string,
    attachToMpvPath?: string,
  ) => Promise<void>;

  // Player actions
  openFile: (filePath?: string) => Promise<void>;
  openPrevEpisode: () => Promise<void>;
  openNextEpisode: () => Promise<void>;
  togglePlay: () => Promise<void>;
  play: () => Promise<void>;
  pause: () => Promise<void>;
  seek: (timeSec: number) => Promise<void>;
  seekRelative: (deltaSec: number) => Promise<void>;
  setVolume: (volume: number) => Promise<void>;
  toggleMute: () => Promise<void>;
  setPlaybackRate: (rate: number) => Promise<void>;
  selectAudioTrack: (trackId: number) => Promise<void>;
  selectSubtitleTrack: (trackId: number | null) => Promise<void>;
  toggleFullscreen: () => Promise<void>;
  captureCurrentFrame: () => Promise<string>;
  flushProgress: () => Promise<void>;

  // Subtitle & Dict actions
  loadExternalSubtitle: (filePath?: string) => Promise<void>;
  loadEmbeddedSubtitle: (trackNumber: number) => Promise<void>;
  cycleDisplayMode: () => void;
  setDisplayMode: (mode: SubtitleDisplayMode) => void;
  setFuriganaMode: (mode: FuriganaMode) => void;
  setRenderTrack: (track: SubtitleRenderTrack) => Promise<void>;
  adjustSubOffset: (deltaSec: number) => Promise<void>;
  setSubOffset: (offsetSec: number) => Promise<void>;
  resetSubOffset: () => Promise<void>;
  autoSyncSubtitles: () => Promise<{ offsetSec: number; confidence: number; message: string }>;
  alignSubToCue: (cueId: string) => Promise<number>;
  toggleAutoPause: () => void;
  jumpToCue: (cueId: string) => Promise<void>;
  jumpPrevCue: () => Promise<void>;
  jumpNextCue: () => Promise<void>;
  replayCurrentCue: () => Promise<void>;
  toggleLoopCurrentCue: () => void;
  selectWord: (cueId: string, tokenIndex: number) => void;
  selectPhrase: (cueId: string, startTokenIndex: number, endTokenIndex: number) => void;
  selectSentence: (cueId: string) => void;
  clearSelection: () => void;

  // Companion actions
  setSelectedModel: (modelId: string) => void;
  setIncludeFrameByDefault: (v: boolean) => void;
  refreshAiStatus: () => Promise<AgyStatusDto | null>;
  saveAiConfig: (
    patch: Pick<
      Partial<UserPrefs>,
      'aiProvider' | 'aiApiBaseUrl' | 'aiApiKey' | 'aiApiModel'
    >,
  ) => Promise<AgyStatusDto | null>;
  testAiConnection: () => Promise<AiTestResultDto>;
  askPreset: (
    presetId: string,
    opts?: { selection?: SubtitleSelection | null; includeFrame?: boolean },
  ) => Promise<void>;
  askCustom: (
    question: string,
    opts?: { selection?: SubtitleSelection | null; includeFrame?: boolean },
  ) => Promise<void>;
  abortAi: () => Promise<void>;
  resetEpisodeSession: () => Promise<void>;
  recallMessage: (messageId: string) => Promise<string | null>;

  // Library & Explorer actions
  refreshLibrary: () => Promise<void>;
  saveNoteFromSelection: (aiSummary?: string) => Promise<SavedNote>;
  deleteNote: (noteId: string) => Promise<void>;
  jumpToNote: (note: SavedNote) => Promise<void>;
  openFolder: (dirPath?: string) => Promise<void>;
  toggleDir: (dirPath: string) => Promise<void>;
  refreshDir: (dirPath: string) => Promise<void>;
  toggleShowHiddenFiles: () => Promise<boolean>;
  revealPathInExplorer: (filePath: string) => Promise<void>;
  setExplorerSort: (mode: ExplorerSortMode, dir?: ExplorerSortDir) => void;
  reorderDirEntries: (dirPath: string, orderedNames: string[]) => void;
  revealInExplorer: (path: string) => Promise<void>;
  renameEntry: (oldPath: string, newName: string) => Promise<string>;
  trashEntry: (path: string) => Promise<void>;
  openSystemPath: (path: string) => Promise<void>;

  // Preferences actions
  updatePrefs: (patch: Partial<UserPrefs>) => void;
  resetPrefKey: <K extends keyof UserPrefs>(key: K) => void;
  setKeybinding: (action: KeybindingActionId, combos: string[]) => void;
  resetKeybinding: (action: KeybindingActionId) => void;
  applyKeybindingPreset: (presetId: 'standard' | 'subtitle-first') => void;
  resetAllPrefs: () => void;

  // Remote LAN & Bedtime Power actions
  submitRemotePin: (pin: string) => Promise<boolean>;
  unlockRemoteHidden: (pin: string) => Promise<boolean>;
  lockRemoteHidden: () => Promise<void>;
  refreshPowerStatus: () => Promise<void>;
  sendPowerAction: (payload: {
    action: 'shutdown' | 'sleep' | 'cancel' | 'after_episode';
    delaySec?: number;
    enabled?: boolean;
  }) => Promise<void>;
}

const initialPlayer: PlayerState = {
  media: null,
  isPlaying: false,
  currentTimeSec: 0,
  durationSec: 0,
  volume: 100,
  muted: false,
  playbackRate: 1.0,
  isFullscreen: false,
  pausedFrameUrl: null,
  audioTracks: [],
  subtitleTracks: [],
  error: null,
};

let listenersRegistered = false;
let prefsSaveTimer: number | null = null;
let remoteSseCleanup: (() => void) | null = null;
let remoteVisRegistered = false;
let aiRefreshSeq = 0;
let openFileSeq = 0;

function safeGetLocal(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

function tracksEqual(a: PlayerState['audioTracks'], b: PlayerState['audioTracks']): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].id !== b[i].id || a[i].selected !== b[i].selected || a[i].title !== b[i].title) {
      return false;
    }
  }
  return true;
}

function resolveFrameDisplayUrl(localPath?: string | null): string | undefined {
  if (!localPath) return undefined;
  if (isTauriRuntime()) return toAssetUrl(localPath) ?? undefined;
  if (isRemoteLanActive()) return toRemoteFrameUrl(localPath) ?? undefined;
  return localPath;
}

function scheduleSavePrefs(prefs: UserPrefs) {
  if (!isTauriRuntime() && !isRemoteLanActive()) {
    try {
      localStorage.setItem('sublens:preview-prefs', JSON.stringify(prefs));
    } catch {
      // Ignore
    }
    return;
  }
  if (prefsSaveTimer) window.clearTimeout(prefsSaveTimer);
  prefsSaveTimer = window.setTimeout(() => {
    prefsSaveTimer = null;
    if (isTauriRuntime()) {
      void tauriApi.prefsSave(prefs).catch((err) => {
        logDiag('WARN', 'prefs', `failed to save prefs.json: ${String(err)}`);
      });
    } else if (isRemoteLanActive()) {
      void remoteApi
        .prefsUpdate(prefs as unknown as Record<string, unknown>)
        .catch(() => {});
    }
  }, 150);
}

function readSavedSubOffset(prefs: UserPrefs, mediaPath?: string | null): number {
  if (!mediaPath) return 0;
  const val = prefs.subOffsets[mediaPath];
  return typeof val === 'number' && Number.isFinite(val)
    ? Math.round(val * 10) / 10
    : 0;
}

function persistChatMessage(episodeKey: string, msg: CompanionMessage) {
  if (!isTauriRuntime() && !isRemoteLanActive()) return;
  const dto: StoredChatMessageDto = {
    id: msg.id,
    episodeKey,
    role: msg.role,
    content: msg.content,
    model: msg.model,
    durationSec: msg.durationSec,
    thinkingTokens: msg.thinkingTokens,
    toolStepsJson: msg.blocks
      ? JSON.stringify(msg.blocks)
      : msg.toolSteps
        ? JSON.stringify(msg.toolSteps)
        : undefined,
    attachedFramePath: msg.attachedFramePath,
    cueId: msg.cueId,
    timestampSec: msg.timestampSec,
    selectedText: msg.selectedText,
    createdAt: msg.createdAt,
  };
  if (isTauriRuntime()) {
    void tauriApi.storageSaveChat(dto).catch(() => {});
  } else if (isRemoteLanActive()) {
    void remoteApi.storageSaveChat(dto).catch(() => {});
  }
}

export const useSubLensStore = create<SubLensStoreState>((set, get) => {
  const handleAiChunk = (ev: AiChunkEventDto) => {
    set((state) => ({
      sessionId: ev.conversationId ?? state.sessionId,
      messages: state.messages.map((m) => {
        if (m.id !== ev.messageId) return m;
        const prevBlocks = m.blocks ? [...m.blocks] : [];
        const idx = prevBlocks.findIndex(
          (b) => b.type === 'text' && b.stepIndex === ev.stepIndex,
        );
        if (idx >= 0 && prevBlocks[idx].type === 'text') {
          prevBlocks[idx] = {
            ...prevBlocks[idx],
            content: prevBlocks[idx].content + ev.delta,
          };
        } else {
          prevBlocks.push({
            type: 'text',
            stepIndex: ev.stepIndex,
            content: ev.delta,
          });
          prevBlocks.sort((a, b) => a.stepIndex - b.stepIndex);
        }
        return {
          ...m,
          content: m.content + ev.delta,
          blocks: prevBlocks,
          model: ev.model ?? m.model,
          isStreaming: true,
        };
      }),
    }));
  };

  const handleAiTool = (ev: AiToolEventDto) => {
    set((state) => ({
      messages: state.messages.map((m) => {
        if (m.id !== ev.messageId) return m;
        const prevSteps = m.toolSteps ? [...m.toolSteps] : [];
        const sIdx = prevSteps.findIndex((s) => s.stepIndex === ev.stepIndex);
        const nextStep: ToolStep = {
          stepIndex: ev.stepIndex,
          stepKind: ev.stepKind ?? 'tool',
          state: ev.state,
          toolName: ev.toolName,
          summary: ev.summary,
          detail: ev.detail,
          durationSec: ev.durationSec,
        };
        if (sIdx >= 0) prevSteps[sIdx] = nextStep;
        else prevSteps.push(nextStep);

        const prevBlocks = m.blocks ? [...m.blocks] : [];
        const bIdx = prevBlocks.findIndex(
          (b) => b.type === 'tool' && b.stepIndex === ev.stepIndex,
        );
        const nextBlock: MessageBlock = {
          type: 'tool',
          stepIndex: ev.stepIndex,
          stepKind: ev.stepKind ?? 'tool',
          state: ev.state,
          toolName: ev.toolName,
          summary: ev.summary,
          detail: ev.detail,
          durationSec: ev.durationSec,
        };
        if (bIdx >= 0) prevBlocks[bIdx] = nextBlock;
        else {
          prevBlocks.push(nextBlock);
          prevBlocks.sort((a, b) => a.stepIndex - b.stepIndex);
        }
        return { ...m, toolSteps: prevSteps, blocks: prevBlocks };
      }),
    }));
  };

  const handleAiDone = (ev: AiDoneEventDto) => {
    const episodeKey = get().player.media?.episodeKey ?? 'scratch-session';
    set((state) => {
      const updated = state.messages.map((m) => {
        if (m.id !== ev.messageId) return m;
        const rawBlocks =
          m.blocks && m.blocks.length > 0
            ? m.blocks.map((b) =>
                b.type === 'tool' && b.state === 'active'
                  ? { ...b, state: 'done' as const }
                  : b,
              )
            : ev.fullText
              ? [{ type: 'text' as const, stepIndex: 1, content: ev.fullText }]
              : m.blocks;
        const finalizedSteps = m.toolSteps?.map((s) =>
          s.state === 'active' ? { ...s, state: 'done' as const } : s,
        );
        const finished: CompanionMessage = {
          ...m,
          content: ev.fullText ? ev.fullText : m.content,
          blocks: rawBlocks,
          toolSteps: finalizedSteps,
          model: ev.model ?? m.model,
          durationSec: ev.durationSec ?? m.durationSec,
          thinkingTokens: ev.thinkingTokens ?? m.thinkingTokens,
          isStreaming: false,
        };
        persistChatMessage(episodeKey, finished);
        return finished;
      });
      return {
        isStreaming: false,
        sessionId: ev.conversationId ?? state.sessionId,
        messages: updated,
      };
    });
  };

  const handleAiError = (ev: AiErrorEventDto) => {
    logDiag('ERROR', 'store:ai', `msg=${ev.messageId} err=${ev.error}`);
    const episodeKey = get().player.media?.episodeKey ?? 'scratch-session';
    set((state) => {
      const updated = state.messages.map((m) => {
        if (m.id !== ev.messageId) return m;
        const settledBlocks = m.blocks?.map((b) =>
          b.type === 'tool' && b.state === 'active'
            ? { ...b, state: 'error' as const }
            : b,
        );
        const failed: CompanionMessage = {
          ...m,
          blocks: settledBlocks,
          error: ev.error,
          isStreaming: false,
        };
        persistChatMessage(episodeKey, failed);
        return failed;
      });
      return {
        isStreaming: false,
        messages: updated,
      };
    });
  };

  const bootstrapRemoteSession = async () => {
    try {
      const data = await remoteApi.bootstrap();
      const loadedPrefs = mergePrefs(data.prefs);
      const historyMap: Record<string, HistoryEntry> = {};
      for (const h of data.history) historyMap[h.mediaPath] = h;
      const hydratedNotes = data.notes.map((n) => ({
        ...n,
        frameImageUrl: resolveFrameDisplayUrl(n.frameImagePath),
      }));

      const models = data.models ?? [];
      const validModel = models.some((m) => m.id === loadedPrefs.selectedModel);
      const fallbackModel = models[0]?.id ?? loadedPrefs.selectedModel;

      set({
        runtimeMode: 'remote',
        remoteHostname: data.hostname,
        remoteAuthRequired: false,
        remoteAuthError: null,
        prefs: loadedPrefs,
        selectedModel: validModel ? loadedPrefs.selectedModel : fallbackModel,
        includeFrameByDefault: loadedPrefs.includeFrameByDefault,
        agyAvailable: Boolean(data.agyStatus?.available),
        agyVersion: data.agyStatus?.version ?? null,
        aiStatus: data.agyStatus ?? null,
        models,
        explorerRoot: data.mediaRoot,
        recentHistory: data.history,
        historyByPath: historyMap,
        notes: hydratedNotes,
        powerStatus: data.powerStatus,
      });

      if (data.mediaRoot) {
        const items = await remoteApi.fsListDir(data.mediaRoot).catch(() => []);
        set((s) => ({
          explorerCache: { ...s.explorerCache, [data.mediaRoot!]: items },
          expandedDirs: { ...s.expandedDirs, [data.mediaRoot!]: true },
        }));
      }

      remotePlayerHost.setCallbacks(
        (s) => get().applyMpvState(s),
        () => {
          const afterEpShutdown = Boolean(get().powerStatus?.afterEpisode);
          void get()
            .flushProgress()
            .finally(() => {
              if (afterEpShutdown) {
                void remoteApi
                  .powerAction({ action: 'episode_ended' })
                  .then((st) => set({ powerStatus: st }))
                  .catch(() => {});
              } else {
                // Auto-advance to next sibling episode when not scheduled for bedtime shutdown
                void get().openNextEpisode();
              }
            });
        },
      );

      if (remoteSseCleanup) remoteSseCleanup();
      remoteSseCleanup = connectRemoteAiEvents({
        onChunk: handleAiChunk,
        onTool: handleAiTool,
        onDone: handleAiDone,
        onError: handleAiError,
      });

      if (!remoteVisRegistered && typeof document !== 'undefined') {
        remoteVisRegistered = true;
        document.addEventListener('visibilitychange', () => {
          if (document.visibilityState === 'visible' && isRemoteLanActive() && !get().remoteAuthRequired) {
            if (remoteSseCleanup) remoteSseCleanup();
            remoteSseCleanup = connectRemoteAiEvents({
              onChunk: handleAiChunk,
              onTool: handleAiTool,
              onDone: handleAiDone,
              onError: handleAiError,
            });
            void get().refreshPowerStatus();
            void get().refreshLibrary();
          }
        });
      }
    } catch (err) {
      if (err instanceof RemoteAuthError) {
        set({
          runtimeMode: 'remote',
          remoteAuthRequired: true,
          remoteAuthError: null,
        });
        return;
      }
      logDiag('ERROR', 'remote:bootstrap', String(err));
      set({
        runtimeMode: 'remote',
        remoteAuthRequired: true,
        remoteAuthError: err instanceof Error ? err.message : String(err),
      });
    }
  };

  return {
  initialized: false,
  runtimeMode: isTauriRuntime() ? 'tauri' : 'preview',
  remoteHostname: null,
  remoteAuthRequired: false,
  remoteAuthError: null,
  remoteHiddenUnlocked: false,
  powerStatus: null,
  agyAvailable: false,
  agyVersion: null,
  aiStatus: null,
  aiChecking: false,
  storageDataDir: null,
  prefs: DEFAULT_PREFS,

  player: initialPlayer,
  playbackTimeSec: 0,
  lastSavedProgressAt: 0,
  siblingVideos: [],

  subtitleCandidates: [],
  embeddedSubTracks: [],
  activeSubtitlePath: null,
  activeSubtitleLabel: null,
  cues: [],
  activeCueIndex: -1,
  displayMode: 'bilingual',
  furiganaMode: 'on',
  renderTrack: 'sublens',
  subOffsetSec: 0,
  isLoopingCue: false,
  loopCueId: null,
  autoPauseEnabled: false,
  lastAutoPausedCueId: null,
  selection: null,
  dictResult: null,
  dictLoading: false,
  isTokenizingJa: false,
  isExtractingMkvSub: false,
  isSyncingSub: false,

  models: [],
  selectedModel: safeGetLocal('sublens:selected-model') || '',
  messages: [],
  isStreaming: false,
  presets: DEFAULT_ASK_PRESETS,
  includeFrameByDefault: false,
  sessionId: null,

  recentHistory: [],
  historyByPath: {},
  notes: [],
  explorerRoot: null,
  explorerCache: {},
  expandedDirs: {},
  showHiddenFiles: false,
  explorerError: null,

  init: async () => {
    if (get().initialized) return;
    set({ initialized: true });

    // Non-Tauri browser: probe if served by SubLens PC LAN Companion server!
    if (!isTauriRuntime()) {
      const probe = await probeRemoteLanServer();
      if (probe.detected) {
        set({
          runtimeMode: 'remote',
          remoteHostname: probe.hostname ?? null,
        });
        await bootstrapRemoteSession();
        return;
      }

      // Pure browser preview mode (http://localhost:1420/) — dynamically imported so production bundle stays slim!
      const fx = await import('@/core/previewFixture');
      const historyMap: Record<string, HistoryEntry> = {};
      for (const h of fx.PREVIEW_HISTORY) historyMap[h.mediaPath] = h;
      set({
        runtimeMode: 'preview',
        agyAvailable: true,
        agyVersion: '1.0 (preview)',
        storageDataDir: `${fx.PREVIEW_EXPLORER_ROOT}\\.sublens`,
        playbackTimeSec: 245,
        player: {
          ...initialPlayer,
          media: fx.PREVIEW_MEDIA,
          isPlaying: false,
          currentTimeSec: 245,
          durationSec: 1420,
          pausedFrameUrl: fx.PREVIEW_FRAME_URL,
        },
        cues: fx.PREVIEW_CUES,
        activeCueIndex: 1,
        activeSubtitlePath: `${fx.PREVIEW_EXPLORER_ROOT}\\SampleAnime\\[SampleGroup][Sample Anime][01].scjp.ass`,
        activeSubtitleLabel: '[SampleGroup][Sample Anime][01].scjp.ass',
        models: fx.PREVIEW_MODELS,
        selectedModel: fx.PREVIEW_MODELS[0]?.id ?? '',
        messages: fx.PREVIEW_MESSAGES,
        sessionId: 'preview-session-ep01',
        recentHistory: fx.PREVIEW_HISTORY,
        historyByPath: historyMap,
        notes: fx.PREVIEW_NOTES,
        explorerRoot: fx.PREVIEW_EXPLORER_ROOT,
        explorerCache: fx.PREVIEW_EXPLORER_CACHE,
        expandedDirs: {
          [fx.PREVIEW_EXPLORER_ROOT]: true,
          [`${fx.PREVIEW_EXPLORER_ROOT}\\SampleAnime`]: true,
        },
        powerStatus: {
          afterEpisode: false,
          keepAwakeActive: true,
        },
      });
      return;
    }

    if (!listenersRegistered) {
      listenersRegistered = true;

      await tauriApi.onPlayerState((s) => {
        get().applyMpvState(s);
      });

      await tauriApi.onAiChunk(handleAiChunk);
      await tauriApi.onAiTool(handleAiTool);
      await tauriApi.onAiDone(handleAiDone);
      await tauriApi.onAiError(handleAiError);

      try {
        const win = getCurrentWindow();
        await win.onDragDropEvent((event) => {
          if (event.payload.type === 'drop') {
            const paths = event.payload.paths;
            if (!paths || paths.length === 0) return;
            const first = paths[0];
            const lower = first.toLowerCase();
            if (/\.(ass|srt|ssa|vtt)$/.test(lower)) {
              void get().loadExternalSubtitle(first);
            } else if (/\.(mkv|mp4|mov|webm|avi|m4v|ts|wmv)$/.test(lower)) {
              void get().openFile(first);
            }
          }
        });
      } catch {
        // Ignore if drag-drop listener unavailable
      }
    }

    // Load shared Rust prefs.json FIRST (migrating from legacy localStorage if empty)
    let loadedPrefs = DEFAULT_PREFS;
    try {
      const raw = await tauriApi.prefsLoad();
      const hasSavedKeys = raw && typeof raw === 'object' && Object.keys(raw).length > 0;
      if (hasSavedKeys) {
        loadedPrefs = mergePrefs(raw);
      } else {
        const legacy = readLegacyLocalStoragePrefs();
        loadedPrefs = mergePrefs({ ...DEFAULT_PREFS, ...legacy });
        scheduleSavePrefs(loadedPrefs);
      }
    } catch {
      loadedPrefs = mergePrefs({ ...DEFAULT_PREFS, ...readLegacyLocalStoragePrefs() });
    }
    set({
      prefs: loadedPrefs,
      selectedModel: loadedPrefs.selectedModel,
      includeFrameByDefault: loadedPrefs.includeFrameByDefault,
    });

    // Restore last opened media folder FIRST so storage switches to <root>\.sublens before reading history/notes
    const savedRoot =
      loadedPrefs.explorerRoot ?? safeGetLocal('sublens:explorer-root');
    if (savedRoot) {
      await get().openFolder(savedRoot);
    } else {
      const dir = await tauriApi.storageGetDataDir().catch(() => null);
      set({ storageDataDir: dir });
      await get().refreshLibrary();
    }

    await get().refreshAiStatus();
  },

  applyMpvState: (s) => {
    const prev = get();
    const cues = prev.cues;
    const adjustedTime = s.currentTimeSec - prev.subOffsetSec;
    const nextActiveIdx =
      cues.length > 0 ? findActiveCueIndex(cues, adjustedTime) : -1;

    // Single-cue loop check
    if (prev.isLoopingCue && prev.loopCueId && s.isPlaying) {
      const loopCue = cues.find((c) => c.id === prev.loopCueId);
      if (loopCue && adjustedTime >= loopCue.endSec - 0.04) {
        const target = Math.max(0, loopCue.startSec + prev.subOffsetSec);
        if (isTauriRuntime()) {
          void tauriApi.playerCmd(['seek', target, 'absolute', 'exact']);
        } else if (isRemoteLanActive()) {
          void remotePlayerHost.seekTo(target);
        }
      }
    }

    // Language Reactor-style Auto-Pause at the end of each subtitle cue
    let nextAutoPausedId = prev.lastAutoPausedCueId;
    if (prev.autoPauseEnabled && s.isPlaying && nextActiveIdx >= 0) {
      const cue = cues[nextActiveIdx];
      if (
        cue &&
        cue.id !== prev.lastAutoPausedCueId &&
        adjustedTime >= cue.endSec - 0.08 &&
        adjustedTime <= cue.endSec + 0.25
      ) {
        nextAutoPausedId = cue.id;
        if (isTauriRuntime()) {
          void tauriApi.playerCmd(['set_property', 'pause', true]);
        } else if (isRemoteLanActive()) {
          remotePlayerHost.pause();
        }
      }
    } else if (nextActiveIdx >= 0 && cues[nextActiveIdx]?.id !== prev.lastAutoPausedCueId) {
      if (adjustedTime < (cues[nextActiveIdx]?.endSec ?? 0) - 0.25) {
        nextAutoPausedId = null;
      }
    }

    const prevP = prev.player;
    const nextDuration = s.durationSec || prevP.media?.durationSec || 0;
    const nextW = s.videoWidth ?? prevP.media?.videoWidth;
    const nextH = s.videoHeight ?? prevP.media?.videoHeight;
    const mediaChanged =
      Boolean(prevP.media) &&
      (prevP.media!.durationSec !== nextDuration ||
        prevP.media!.videoWidth !== nextW ||
        prevP.media!.videoHeight !== nextH);
    const updatedMedia: MediaInfo | null = prevP.media
      ? mediaChanged
        ? {
            ...prevP.media,
            durationSec: nextDuration,
            videoWidth: nextW,
            videoHeight: nextH,
          }
        : prevP.media
      : null;

    const nextPausedFrame = s.isPlaying ? null : prevP.pausedFrameUrl;
    const playerStructuralChanged =
      mediaChanged ||
      prevP.isPlaying !== s.isPlaying ||
      prevP.durationSec !== s.durationSec ||
      prevP.volume !== s.volume ||
      prevP.muted !== s.muted ||
      prevP.playbackRate !== s.playbackRate ||
      prevP.pausedFrameUrl !== nextPausedFrame ||
      !tracksEqual(prevP.audioTracks, s.audioTracks) ||
      !tracksEqual(prevP.subtitleTracks, s.subtitleTracks);

    // CRITICAL PERF: Only allocate a new `player` object when non-time fields change!
    // Scrubber components subscribe to `playbackTimeSec` (65ms ticks) without re-rendering 2000-line shells 15x/sec!
    const patch: Partial<SubLensStoreState> = {
      playbackTimeSec: s.currentTimeSec,
    };
    if (playerStructuralChanged) {
      patch.player = {
        ...prevP,
        media: updatedMedia,
        isPlaying: s.isPlaying,
        currentTimeSec: s.currentTimeSec,
        durationSec: s.durationSec,
        volume: s.volume,
        muted: s.muted,
        playbackRate: s.playbackRate,
        audioTracks: s.audioTracks,
        subtitleTracks: s.subtitleTracks,
        pausedFrameUrl: nextPausedFrame,
      };
    }
    if (nextActiveIdx !== prev.activeCueIndex) {
      patch.activeCueIndex = nextActiveIdx;
    }
    if (nextAutoPausedId !== prev.lastAutoPausedCueId) {
      patch.lastAutoPausedCueId = nextAutoPausedId;
    }
    set(patch);

    const now = Date.now();
    if (
      updatedMedia &&
      s.durationSec > 10 &&
      now - prev.lastSavedProgressAt > 5000
    ) {
      set({ lastSavedProgressAt: now });
      void get().flushProgress();
    }
  },

  flushProgress: async () => {
    if (!isTauriRuntime() && !isRemoteLanActive()) return;
    const { player, playbackTimeSec } = get();
    if (!player.media || player.durationSec <= 0) return;
    const entry: HistoryEntry = {
      mediaPath: player.media.filePath,
      title: player.media.title,
      season: player.media.season,
      episode: player.media.episode,
      lastPositionSec: playbackTimeSec,
      durationSec: player.durationSec,
      updatedAt: Date.now(),
    };
    try {
      if (isTauriRuntime()) {
        await tauriApi.storageSaveProgress(entry);
      } else {
        await remoteApi.storageSaveProgress(entry);
      }
      set((s) => ({
        historyByPath: { ...s.historyByPath, [entry.mediaPath]: entry },
      }));
    } catch {
      // Non-fatal
    }
  },

  hydrateParsedSubtitle: async (rawText, fileName, sourceKey, attachToMpvPath) => {
    const parsedCues = parseSubtitleContent(rawText, fileName);
    const curTime = get().playbackTimeSec - get().subOffsetSec;

    set({
      activeSubtitlePath: sourceKey,
      activeSubtitleLabel: fileName,
      cues: parsedCues,
      activeCueIndex: findActiveCueIndex(parsedCues, curTime),
      selection: null,
      dictResult: null,
    });

    if (attachToMpvPath && isTauriRuntime()) {
      try {
        await tauriApi.playerCmd(['sub-add', attachToMpvPath, 'select']);
        await tauriApi.playerCmd([
          'set_property',
          'sub-visibility',
          get().renderTrack === 'mpv-native',
        ]);
      } catch {
        // Ignore if mpv idle
      }
    }

    const jaIndices: number[] = [];
    const jaLines: string[] = [];
    parsedCues.forEach((cue, idx) => {
      if (cue.lang === 'ja') {
        jaIndices.push(idx);
        jaLines.push(cue.primaryText);
      }
    });

    if (jaLines.length > 0 && (isTauriRuntime() || isRemoteLanActive())) {
      set({ isTokenizingJa: true });
      try {
        const tokenized = isTauriRuntime()
          ? await tauriApi.subtitleTokenizeJa(jaLines)
          : await remoteApi.subtitleTokenizeJa(jaLines);
        if (get().activeSubtitlePath === sourceKey) {
          const nextCues = [...get().cues];
          jaIndices.forEach((cueIdx, i) => {
            const cue = nextCues[cueIdx];
            const rawTokens = tokenized[i];
            if (!cue || !rawTokens) return;
            nextCues[cueIdx] = {
              ...cue,
              tokens: rawTokens.map((t, tIdx) => ({
                id: `${cue.id}-t${tIdx}`,
                index: tIdx,
                surface: t.surface,
                lemma: t.lemma,
                pos: t.pos,
                ruby: t.ruby,
                selectable: t.selectable,
              })),
            };
          });
          set({ cues: nextCues });
        }
      } catch (err) {
        console.error('Japanese tokenization failed:', err);
      } finally {
        set({ isTokenizingJa: false });
      }
    }
  },

  openFile: async (filePath) => {
    const rawTarget = filePath ?? (await pickVideoFile());
    if (!rawTarget) return;
    const seq = ++openFileSeq;

    await get().flushProgress();
    if (seq !== openFileSeq) return;
    if (isRemoteLanActive()) {
      remotePlayerHost.resetForNewFile();
    }

    // Unified content-hash self-healing (history + subOffsetSec + notes + AI chat/session):
    // If the video was moved/renamed by Windows or an external Library Agent, reconcile all 4 records BEFORE loading!
    const cleanRaw = stripVerbatimPrefix(rawTarget);
    const initialEpKey = parseMediaMeta(cleanRaw).episodeKey;
    let targetPath = cleanRaw;
    if (isTauriRuntime()) {
      try {
        targetPath = stripVerbatimPrefix(
          await tauriApi.mediaResolvePath(cleanRaw, get().explorerRoot, initialEpKey),
        );
        if (normPathKey(targetPath) !== normPathKey(cleanRaw)) {
          await tauriApi
            .mediaResolvePath(targetPath, get().explorerRoot, parseMediaMeta(targetPath).episodeKey)
            .catch(() => {});
        }
      } catch {
        targetPath = cleanRaw;
      }
    } else if (isRemoteLanActive()) {
      try {
        targetPath = stripVerbatimPrefix(
          await remoteApi.mediaResolvePath(cleanRaw, get().explorerRoot, initialEpKey),
        );
        if (normPathKey(targetPath) !== normPathKey(cleanRaw)) {
          await remoteApi
            .mediaResolvePath(targetPath, get().explorerRoot, parseMediaMeta(targetPath).episodeKey)
            .catch(() => {});
        }
      } catch {
        targetPath = cleanRaw;
      }
    }

    const meta = parseMediaMeta(targetPath);
    const normTarget = normPathKey(targetPath);
    const hasInMemoryHist = Object.keys(get().historyByPath).some(
      (k) => normPathKey(k) === normTarget,
    );
    // If this path was newly reconciled in SQLite (renamed/moved), pull fresh history BEFORE reading resumePos/subOffsetSec!
    if (!hasInMemoryHist && (isTauriRuntime() || isRemoteLanActive())) {
      await get().refreshLibrary();
    }

    const matchedHistKey = Object.keys(get().historyByPath).find(
      (k) => normPathKey(k) === normTarget,
    );
    const matchedHist = matchedHistKey ? get().historyByPath[matchedHistKey] : undefined;
    const savedOffset =
      typeof matchedHist?.subOffsetSec === 'number' && Number.isFinite(matchedHist.subOffsetSec)
        ? Math.round(matchedHist.subOffsetSec * 10) / 10
        : readSavedSubOffset(get().prefs, targetPath);
    const nowTs = Date.now();

    set((state) => {
      // Optimistically bump updatedAt (preserving saved position/duration/subOffsetSec) so
      // 'recent-watch' explorer sorting settles BEFORE auto-scroll fires — zero 5s teleport!
      const existingKey = Object.keys(state.historyByPath).find(
        (k) => normPathKey(k) === normTarget,
      );
      const prevHist = existingKey ? state.historyByPath[existingKey] : undefined;
      const bumpedHist: HistoryEntry = prevHist
        ? { ...prevHist, mediaPath: targetPath, updatedAt: nowTs }
        : {
            mediaPath: targetPath,
            title: meta.title,
            season: meta.season,
            episode: meta.episode,
            lastPositionSec: 0,
            durationSec: 0,
            updatedAt: nowTs,
            subOffsetSec: Math.abs(savedOffset) >= 0.01 ? savedOffset : undefined,
          };
      const nextHistoryByPath = {
        ...state.historyByPath,
        [targetPath]: bumpedHist,
      };
      const nextRecentHistory = [
        bumpedHist,
        ...state.recentHistory.filter((h) => normPathKey(h.mediaPath) !== normTarget),
      ].slice(0, 60);

      return {
        playbackTimeSec: 0,
        player: {
          ...state.player,
          media: meta,
          currentTimeSec: 0,
          durationSec: 0,
          pausedFrameUrl: null,
          error: null,
        },
        historyByPath: nextHistoryByPath,
        recentHistory: nextRecentHistory,
        cues: [],
        activeCueIndex: -1,
        activeSubtitlePath: null,
        activeSubtitleLabel: null,
        subtitleCandidates: [],
        embeddedSubTracks: [],
        subOffsetSec: savedOffset,
        selection: null,
        dictResult: null,
        isLoopingCue: false,
        loopCueId: null,
        lastAutoPausedCueId: null,
        messages: [],
        sessionId: null,
      };
    });

    if (!isTauriRuntime() && !isRemoteLanActive()) return;

    // Kick off explorer auto-reveal immediately in parallel with player startup
    void get().revealPathInExplorer(targetPath);

    try {
      if (isTauriRuntime()) {
        const showNative = get().renderTrack === 'mpv-native';
        await tauriApi.playerOpen(targetPath, null, showNative);
        await tauriApi.playerCmd(['set_property', 'sub-delay', savedOffset]).catch(() => {});
      } else {
        const savedHist = get().historyByPath[targetPath];
        const resumePos =
          savedHist &&
          savedHist.lastPositionSec > 3 &&
          savedHist.durationSec > 0 &&
          savedHist.lastPositionSec < savedHist.durationSec - 15
            ? savedHist.lastPositionSec
            : 0;
        await remotePlayerHost.openStream(targetPath, resumePos, 0, true);
      }

      // List sibling videos in same folder for Prev/Next episode switching ([ / ])
      const parentDir = targetPath.replace(/[\\/][^\\/]+$/, '');
      if (parentDir) {
        const listPromise = isTauriRuntime()
          ? tauriApi.fsListDir(parentDir, get().showHiddenFiles)
          : remoteApi.fsListDir(parentDir);
        listPromise
          .then((entries) => {
            if (seq !== openFileSeq) return;
            const vids = entries.filter((e) => e.kind === 'video');
            set({ siblingVideos: vids });
          })
          .catch(() => {});
      }

      // Restore episode AI session ID and persisted chat history from .sublens/
      const [existingSession, storedChats] = isTauriRuntime()
        ? await Promise.all([
            tauriApi.aiGetSession(meta.episodeKey),
            tauriApi.storageListChat(meta.episodeKey),
          ])
        : await Promise.all([
            remoteApi.aiGetSession(meta.episodeKey),
            remoteApi.storageListChat(meta.episodeKey),
          ]);
      if (seq !== openFileSeq) return;
      const hydratedChats: CompanionMessage[] = storedChats.map((m) => {
        let blocks: MessageBlock[] | undefined;
        let toolSteps: ToolStep[] | undefined;
        if (m.toolStepsJson) {
          try {
            const parsed = JSON.parse(m.toolStepsJson) as unknown[];
            if (Array.isArray(parsed) && parsed.length > 0) {
              const first = parsed[0] as Record<string, unknown>;
              if (first && typeof first.type === 'string') {
                // Sanitize any legacy persisted 'active' tool blocks from earlier versions
                blocks = (parsed as MessageBlock[]).map((b) =>
                  b.type === 'tool' && b.state === 'active'
                    ? { ...b, state: 'error' as const }
                    : b,
                );
              } else {
                toolSteps = (parsed as ToolStep[]).map((s) =>
                  s.state === 'active' ? { ...s, state: 'error' as const } : s,
                );
              }
            }
          } catch {
            // Ignore malformed legacy json
          }
        }
        return {
          id: m.id,
          role: m.role === 'user' ? 'user' : 'assistant',
          content: m.content,
          blocks,
          createdAt: m.createdAt,
          model: m.model,
          durationSec: m.durationSec,
          thinkingTokens: m.thinkingTokens,
          toolSteps,
          attachedFramePath: m.attachedFramePath,
          attachedFrameUrl: resolveFrameDisplayUrl(m.attachedFramePath),
          cueId: m.cueId,
          timestampSec: m.timestampSec,
          selectedText: m.selectedText,
        };
      });
      if (seq !== openFileSeq) return;
      set({ sessionId: existingSession, messages: hydratedChats });

      // Scan external subtitles AND embedded MKV text subtitle tracks
      const [candidates, embedded] = isTauriRuntime()
        ? await Promise.all([
            tauriApi.mediaScanSubtitles(targetPath),
            tauriApi.mkvListEmbeddedSubs(targetPath).catch(() => []),
          ])
        : await Promise.all([
            remoteApi.mediaScanSubtitles(targetPath),
            remoteApi.mkvListEmbeddedSubs(targetPath).catch(() => []),
          ]);
      if (seq !== openFileSeq) return;
      set({ subtitleCandidates: candidates, embeddedSubTracks: embedded });

      if (candidates.length > 0) {
        await get().loadExternalSubtitle(candidates[0].filePath);
      } else if (embedded.length > 0) {
        // Auto-extract best embedded MKV text subtitle track!
        await get().loadEmbeddedSubtitle(embedded[0].trackNumber);
      }
      if (seq !== openFileSeq) return;

      await get().refreshLibrary();
    } catch (err) {
      set((state) => ({
        player: { ...state.player, error: String(err) },
      }));
    }
  },

  openPrevEpisode: async () => {
    const { siblingVideos, player } = get();
    if (!player.media || siblingVideos.length < 2) return;
    const curKey = normPathKey(player.media.filePath);
    const idx = siblingVideos.findIndex((v) => normPathKey(v.path) === curKey);
    if (idx > 0) {
      await get().openFile(siblingVideos[idx - 1].path);
    }
  },

  openNextEpisode: async () => {
    const { siblingVideos, player } = get();
    if (!player.media || siblingVideos.length < 2) return;
    const curKey = normPathKey(player.media.filePath);
    const idx = siblingVideos.findIndex((v) => normPathKey(v.path) === curKey);
    if (idx >= 0 && idx < siblingVideos.length - 1) {
      await get().openFile(siblingVideos[idx + 1].path);
    }
  },

  togglePlay: async () => {
    if (isRemoteLanActive()) {
      const playing = await remotePlayerHost.togglePlay();
      if (!playing) await get().flushProgress();
      return;
    }
    if (!isTauriRuntime()) {
      set((s) => ({ player: { ...s.player, isPlaying: !s.player.isPlaying } }));
      return;
    }
    const willPause = get().player.isPlaying;
    await tauriApi.playerCmd(['cycle', 'pause']);
    if (willPause) {
      await get().flushProgress();
    }
  },

  play: async () => {
    if (isRemoteLanActive()) {
      await remotePlayerHost.play();
      return;
    }
    if (!isTauriRuntime()) return;
    await tauriApi.playerCmd(['set_property', 'pause', false]);
  },

  pause: async () => {
    if (isRemoteLanActive()) {
      remotePlayerHost.pause();
      await get().flushProgress();
      return;
    }
    if (!isTauriRuntime()) return;
    await tauriApi.playerCmd(['set_property', 'pause', true]);
    await get().flushProgress();
  },

  seek: async (timeSec) => {
    const clamped = Math.max(0, timeSec);
    set({ lastAutoPausedCueId: null, playbackTimeSec: clamped });
    if (isRemoteLanActive()) {
      await remotePlayerHost.seekTo(clamped);
      return;
    }
    if (!isTauriRuntime()) {
      set((s) => ({ player: { ...s.player, currentTimeSec: clamped } }));
      return;
    }
    await tauriApi.playerCmd(['seek', clamped, 'absolute', 'exact']);
  },

  seekRelative: async (deltaSec) => {
    set({ lastAutoPausedCueId: null });
    if (isRemoteLanActive()) {
      await remotePlayerHost.seekRelative(deltaSec);
      return;
    }
    if (!isTauriRuntime()) {
      set((s) => {
        const next = Math.max(0, s.playbackTimeSec + deltaSec);
        return {
          playbackTimeSec: next,
          player: { ...s.player, currentTimeSec: next },
        };
      });
      return;
    }
    await tauriApi.playerCmd(['seek', deltaSec, 'relative']);
  },

  setVolume: async (volume) => {
    const v = Math.max(0, Math.min(130, Math.round(volume)));
    set((s) => ({ player: { ...s.player, volume: v, muted: v === 0 ? true : false } }));
    if (isTauriRuntime()) {
      await tauriApi.playerCmd(['set_property', 'mute', false]);
      await tauriApi.playerCmd(['set_property', 'volume', v]);
    }
  },

  toggleMute: async () => {
    if (!isTauriRuntime()) return;
    await tauriApi.playerCmd(['cycle', 'mute']);
  },

  setPlaybackRate: async (rate) => {
    const r = Math.max(0.5, Math.min(4.0, rate));
    set((s) => ({ player: { ...s.player, playbackRate: r } }));
    if (isRemoteLanActive()) {
      remotePlayerHost.setPlaybackRate(r);
      return;
    }
    if (isTauriRuntime()) {
      await tauriApi.playerCmd(['set_property', 'speed', r]);
    }
  },

  selectAudioTrack: async (trackId) => {
    if (isRemoteLanActive()) {
      await remotePlayerHost.selectAudioTrack(trackId);
      return;
    }
    if (!isTauriRuntime()) return;
    await tauriApi.playerCmd(['set_property', 'aid', trackId]);
  },

  selectSubtitleTrack: async (trackId) => {
    if (!isTauriRuntime()) return;
    await tauriApi.playerCmd([
      'set_property',
      'sid',
      trackId === null ? 'no' : trackId,
    ]);
  },

  toggleFullscreen: async () => {
    if (!isTauriRuntime()) return;
    const win = getCurrentWindow();
    const cur = await win.isFullscreen();
    await win.setFullscreen(!cur);
    set((s) => ({ player: { ...s.player, isFullscreen: !cur } }));
  },

  captureCurrentFrame: async () => {
    if (isRemoteLanActive()) {
      const mediaPath = get().player.media?.filePath;
      if (!mediaPath) return '';
      const timeSec = remotePlayerHost.getActualCurrentTimeSec();
      const res = await remoteApi.captureFrame(mediaPath, timeSec);
      set((s) => ({
        player: {
          ...s.player,
          pausedFrameUrl: resolveFrameDisplayUrl(res.framePath) ?? null,
        },
      }));
      return res.framePath;
    }
    if (!isTauriRuntime()) return '';
    const localPath = await tauriApi.playerCaptureFrame();
    const assetUrl = toAssetUrl(localPath);
    set((s) => ({ player: { ...s.player, pausedFrameUrl: assetUrl } }));
    return localPath;
  },

  loadExternalSubtitle: async (filePath) => {
    const targetPath = filePath ?? (await pickSubtitleFile());
    if (!targetPath || (!isTauriRuntime() && !isRemoteLanActive())) return;

    const rawText = isTauriRuntime()
      ? await tauriApi.subtitleReadFile(targetPath)
      : await remoteApi.subtitleReadFile(targetPath);
    const fileName = targetPath.replace(/\\/g, '/').split('/').pop() || targetPath;
    await get().hydrateParsedSubtitle(rawText, fileName, targetPath, targetPath);
  },

  loadEmbeddedSubtitle: async (trackNumber) => {
    const mediaPath = get().player.media?.filePath;
    if (!mediaPath || (!isTauriRuntime() && !isRemoteLanActive())) return;
    set({ isExtractingMkvSub: true });
    try {
      const extracted = isTauriRuntime()
        ? await tauriApi.mkvExtractEmbeddedSub(mediaPath, trackNumber)
        : await remoteApi.mkvExtractEmbeddedSub(mediaPath, trackNumber);
      if (extracted && get().player.media?.filePath === mediaPath) {
        const key = `embedded://${mediaPath}#${trackNumber}`;
        await get().hydrateParsedSubtitle(
          extracted.content,
          `[内封] ${extracted.fileName}`,
          key,
        );
      }
    } catch (err) {
      console.error('MKV embedded subtitle extraction failed:', err);
    } finally {
      set({ isExtractingMkvSub: false });
    }
  },

  cycleDisplayMode: () => {
    const order: SubtitleDisplayMode[] = ['bilingual', 'target', 'off'];
    const cur = get().displayMode;
    const next = order[(order.indexOf(cur) + 1) % order.length];
    set({ displayMode: next });
  },

  setDisplayMode: (mode) => set({ displayMode: mode }),

  setFuriganaMode: (mode) => set({ furiganaMode: mode }),

  setRenderTrack: async (track) => {
    set({ renderTrack: track });
    if (isTauriRuntime()) {
      try {
        await tauriApi.playerCmd([
          'set_property',
          'sub-visibility',
          track === 'mpv-native',
        ]);
      } catch {
        // Ignore when mpv idle
      }
    }
  },

  setSubOffset: async (offsetSec) => {
    const next = Math.round(offsetSec * 10) / 10;
    const { cues, player, playbackTimeSec, prefs, historyByPath } = get();
    const nextActiveIdx =
      cues.length > 0
        ? findActiveCueIndex(cues, playbackTimeSec - next)
        : -1;
    const media = player.media;
    const mediaPath = media?.filePath;
    let nextPrefs = prefs;
    const nextHistoryByPath = { ...historyByPath };

    if (media && mediaPath) {
      // Persist into SQLite `history.sub_offset_sec` (content-hashed -> survives ANY rename/move!)
      const existing = nextHistoryByPath[mediaPath];
      if (existing) {
        nextHistoryByPath[mediaPath] = {
          ...existing,
          subOffsetSec: Math.abs(next) >= 0.01 ? next : undefined,
        };
      }
      if (isTauriRuntime()) {
        void tauriApi
          .storageSaveSubOffset({
            mediaPath,
            title: media.title,
            season: media.season ?? null,
            episode: media.episode ?? null,
            offsetSec: next,
          })
          .catch(() => {});
      } else if (isRemoteLanActive()) {
        void remoteApi
          .storageSaveSubOffset({
            mediaPath,
            title: media.title,
            season: media.season ?? null,
            episode: media.episode ?? null,
            offsetSec: next,
          })
          .catch(() => {});
      }

      // Keep legacy prefs.subOffsets cleaned up so prefs.json stays lean
      if (mediaPath in prefs.subOffsets) {
        const nextOffsets = { ...prefs.subOffsets };
        delete nextOffsets[mediaPath];
        nextPrefs = { ...prefs, subOffsets: nextOffsets };
        scheduleSavePrefs(nextPrefs);
      }
    }
    set({
      subOffsetSec: next,
      activeCueIndex: nextActiveIdx,
      lastAutoPausedCueId: null,
      prefs: nextPrefs,
      historyByPath: nextHistoryByPath,
    });
    if (isTauriRuntime()) {
      await tauriApi.playerCmd(['set_property', 'sub-delay', next]).catch(() => {});
    }
  },

  adjustSubOffset: async (deltaSec) => {
    await get().setSubOffset(get().subOffsetSec + deltaSec);
  },

  resetSubOffset: async () => {
    await get().setSubOffset(0);
  },

  autoSyncSubtitles: async () => {
    const { player, cues, isSyncingSub } = get();
    if (isSyncingSub) {
      throw new Error('正在对齐中，请稍候…');
    }
    const mediaPath = player.media?.filePath;
    if (!mediaPath || cues.length === 0) {
      throw new Error('请先打开视频并加载文本字幕');
    }
    if (!isTauriRuntime() && !isRemoteLanActive()) {
      await get().setSubOffset(-1.2);
      return {
        offsetSec: -1.2,
        confidence: 94,
        message: '预览模式：已模拟自动对齐 -1.2s（置信度 94%）',
      };
    }

    set({ isSyncingSub: true });
    try {
      const selectedIdx = player.audioTracks.findIndex((t) => t.selected);
      const spans = cues.map((c) => ({ startSec: c.startSec, endSec: c.endSec }));
      const res = isTauriRuntime()
        ? await tauriApi.subtitleAutoSync(
            mediaPath,
            get().playbackTimeSec,
            spans,
            selectedIdx >= 0 ? selectedIdx : 0,
          )
        : await remoteApi.subtitleAutoSync(
            mediaPath,
            get().playbackTimeSec,
            spans,
            selectedIdx >= 0 ? selectedIdx : 0,
          );
      if (res.applied) {
        await get().setSubOffset(res.offsetSec);
      }
      return {
        offsetSec: res.offsetSec,
        confidence: res.confidence,
        message: res.message,
      };
    } finally {
      set({ isSyncingSub: false });
    }
  },

  alignSubToCue: async (cueId) => {
    const { cues, playbackTimeSec } = get();
    const cue = cues.find((c) => c.id === cueId);
    if (!cue) return get().subOffsetSec;
    // Align selected cue's start directly to the current video playback timestamp
    const targetOffset = Math.round((playbackTimeSec - cue.startSec) * 10) / 10;
    await get().setSubOffset(targetOffset);
    return targetOffset;
  },

  toggleAutoPause: () =>
    set((s) => ({
      autoPauseEnabled: !s.autoPauseEnabled,
      lastAutoPausedCueId: null,
    })),

  jumpToCue: async (cueId) => {
    const cue = get().cues.find((c) => c.id === cueId);
    if (!cue) return;
    await get().seek(Math.max(0, cue.startSec + get().subOffsetSec + 0.02));
  },

  jumpPrevCue: async () => {
    const { cues, activeCueIndex, player, playbackTimeSec, subOffsetSec } = get();
    if (cues.length === 0) return;
    const adjTime = playbackTimeSec - subOffsetSec;
    let targetIdx = activeCueIndex - 1;
    if (activeCueIndex === -1) {
      targetIdx = cues.findLastIndex((c) => c.startSec < adjTime - 0.3);
    }
    if (targetIdx < 0) targetIdx = 0;
    await get().seek(Math.max(0, cues[targetIdx].startSec + subOffsetSec + 0.02));
    if (!player.isPlaying && get().autoPauseEnabled) {
      await get().play();
    }
  },

  jumpNextCue: async () => {
    const { cues, activeCueIndex, player, playbackTimeSec, subOffsetSec } = get();
    if (cues.length === 0) return;
    const adjTime = playbackTimeSec - subOffsetSec;
    let targetIdx = activeCueIndex + 1;
    if (activeCueIndex === -1) {
      targetIdx = cues.findIndex((c) => c.startSec > adjTime);
    }
    if (targetIdx < 0 || targetIdx >= cues.length) targetIdx = cues.length - 1;
    await get().seek(Math.max(0, cues[targetIdx].startSec + subOffsetSec + 0.02));
    if (!player.isPlaying && get().autoPauseEnabled) {
      await get().play();
    }
  },

  replayCurrentCue: async () => {
    const { cues, activeCueIndex, subOffsetSec } = get();
    const cue = cues[activeCueIndex];
    if (!cue) return;
    await get().seek(Math.max(0, cue.startSec + subOffsetSec + 0.02));
    await get().play();
  },

  toggleLoopCurrentCue: () => {
    const { isLoopingCue, cues, activeCueIndex } = get();
    if (isLoopingCue) {
      set({ isLoopingCue: false, loopCueId: null });
      return;
    }
    const cue = cues[activeCueIndex];
    if (!cue) return;
    set({ isLoopingCue: true, loopCueId: cue.id });
  },

  selectWord: (cueId, tokenIndex) => {
    const cue = get().cues.find((c) => c.id === cueId);
    const token = cue?.tokens[tokenIndex];
    if (!cue || !token || !token.selectable) return;
    if (get().player.isPlaying && get().prefs.autoPauseOnSelect) {
      void get().pause();
    }
    const sel: SubtitleSelection = {
      cueId,
      mode: 'word',
      startTokenIndex: tokenIndex,
      endTokenIndex: tokenIndex,
      selectedText: token.surface,
      lemma: token.lemma,
      lang: cue.lang,
    };
    set({ selection: sel, dictResult: null, dictLoading: true });

    // Tier 1: 0ms offline local dictionary lookup (no AI cost!)
    if (isTauriRuntime() || isRemoteLanActive()) {
      const lookupPromise = isTauriRuntime()
        ? tauriApi.dictLookup(token.surface, token.lemma ?? null, cue.lang)
        : remoteApi.dictLookup(token.surface, token.lemma ?? null, cue.lang);
      lookupPromise
        .then((entry) => {
          if (
            get().selection?.cueId === cueId &&
            get().selection?.startTokenIndex === tokenIndex &&
            get().selection?.mode === 'word'
          ) {
            set({ dictResult: entry, dictLoading: false });
          }
        })
        .catch(() => {
          set({ dictLoading: false });
        });
    } else {
      void import('@/core/previewFixture')
        .then((fx) => {
          const mockHit =
            fx.PREVIEW_DICT[token.lemma ?? ''] ??
            fx.PREVIEW_DICT[token.surface] ??
            fx.PREVIEW_DICT[token.surface.toLowerCase()] ??
            null;
          set({ dictResult: mockHit, dictLoading: false });
        })
        .catch(() => set({ dictLoading: false }));
    }
  },

  selectPhrase: (cueId, startIdx, endIdx) => {
    const cue = get().cues.find((c) => c.id === cueId);
    if (!cue) return;
    const lo = Math.max(0, Math.min(startIdx, endIdx));
    const hi = Math.min(cue.tokens.length - 1, Math.max(startIdx, endIdx));
    if (lo === hi) {
      get().selectWord(cueId, lo);
      return;
    }
    const slice = cue.tokens.slice(lo, hi + 1);
    const selectedText = slice.map((t) => t.surface).join('').trim();
    if (!selectedText) return;
    if (get().player.isPlaying) {
      void get().pause();
    }
    set({
      selection: {
        cueId,
        mode: 'phrase',
        startTokenIndex: lo,
        endTokenIndex: hi,
        selectedText,
        lang: cue.lang,
      },
      dictResult: null,
      dictLoading: false,
    });
  },

  selectSentence: (cueId) => {
    const cue = get().cues.find((c) => c.id === cueId);
    if (!cue) return;
    if (get().player.isPlaying) {
      void get().pause();
    }
    set({
      selection: {
        cueId,
        mode: 'sentence',
        startTokenIndex: 0,
        endTokenIndex: Math.max(0, cue.tokens.length - 1),
        selectedText: cue.primaryText,
        lang: cue.lang,
      },
      dictResult: null,
      dictLoading: false,
    });
  },

  clearSelection: () => set({ selection: null, dictResult: null, dictLoading: false }),

  setSelectedModel: (modelId) => {
    const nextPrefs = { ...get().prefs, selectedModel: modelId };
    set({ selectedModel: modelId, prefs: nextPrefs });
    scheduleSavePrefs(nextPrefs);
  },

  setIncludeFrameByDefault: (v) => {
    const nextPrefs = { ...get().prefs, includeFrameByDefault: v };
    set({ includeFrameByDefault: v, prefs: nextPrefs });
    scheduleSavePrefs(nextPrefs);
  },

  refreshAiStatus: async () => {
    if (!isTauriRuntime()) {
      return get().aiStatus;
    }
    const seq = ++aiRefreshSeq;
    set({ aiChecking: true });
    try {
      const status = await tauriApi.aiCheckCli();
      if (seq !== aiRefreshSeq) return null;
      set({
        aiStatus: status,
        agyAvailable: status.available,
        agyVersion: status.version ?? null,
      });
      if (status.available) {
        const models = await tauriApi.aiListModels().catch(() => [] as AgyModelInfo[]);
        if (seq !== aiRefreshSeq) return null;
        set((state) => {
          const valid = models.some((m) => m.id === state.selectedModel);
          const fallback = models[0]?.id ?? state.selectedModel;
          return {
            models,
            selectedModel: valid ? state.selectedModel : fallback,
          };
        });
      } else {
        set({ models: [] });
      }
      return status;
    } catch {
      if (seq === aiRefreshSeq) {
        set({ agyAvailable: false });
      }
      return null;
    } finally {
      if (seq === aiRefreshSeq) {
        set({ aiChecking: false });
      }
    }
  },

  saveAiConfig: async (patch) => {
    const nextPrefs: UserPrefs = { ...get().prefs, ...patch };
    set({ prefs: nextPrefs });
    if (isTauriRuntime()) {
      if (prefsSaveTimer) {
        window.clearTimeout(prefsSaveTimer);
        prefsSaveTimer = null;
      }
      await tauriApi.prefsSave(nextPrefs);
      return await get().refreshAiStatus();
    }
    scheduleSavePrefs(nextPrefs);
    return get().aiStatus;
  },

  testAiConnection: async () => {
    if (!isTauriRuntime()) {
      return {
        ok: true,
        provider: 'preview',
        message: '预览模式已就绪',
        latencyMs: 12,
        discoveredModels: [],
      };
    }
    // Flush latest prefs before testing so unsaved API changes are picked up immediately
    if (prefsSaveTimer) {
      window.clearTimeout(prefsSaveTimer);
      prefsSaveTimer = null;
      await tauriApi.prefsSave(get().prefs).catch(() => {});
    }
    const res = await tauriApi.aiTestConnection();
    await get().refreshAiStatus();
    return res;
  },

  askPreset: async (presetId, opts) => {
    const state = get();
    const preset = state.presets.find((p) => p.id === presetId);
    const selection = opts?.selection !== undefined ? opts.selection : state.selection;
    const includeFrame =
      opts?.includeFrame !== undefined ? opts.includeFrame : state.includeFrameByDefault;

    const displayLabel = selection
      ? `${preset?.label ?? '语境释义'}：「${selection.selectedText}」`
      : preset?.label ?? '当前语境解读';

    await sendCompanionTurn(get, set, {
      userVisibleText: displayLabel,
      selection,
      presetId,
      includeFrame,
    });
  },

  askCustom: async (question, opts) => {
    const trimmed = question.trim();
    if (!trimmed) return;
    const state = get();
    const selection = opts?.selection !== undefined ? opts.selection : state.selection;
    const includeFrame =
      opts?.includeFrame !== undefined ? opts.includeFrame : state.includeFrameByDefault;

    await sendCompanionTurn(get, set, {
      userVisibleText: trimmed,
      selection,
      customQuestion: trimmed,
      includeFrame,
    });
  },

  abortAi: async () => {
    if (isTauriRuntime()) {
      await tauriApi.aiAbort();
    } else if (isRemoteLanActive()) {
      await remoteApi.aiAbort().catch(() => {});
    }
    set((state) => ({
      isStreaming: false,
      messages: state.messages.map((m) =>
        m.isStreaming ? { ...m, isStreaming: false } : m,
      ),
    }));
  },

  resetEpisodeSession: async () => {
    const media = get().player.media;
    if (media) {
      if (isTauriRuntime()) {
        await tauriApi.aiResetSession(media.episodeKey);
      } else if (isRemoteLanActive()) {
        await remoteApi.aiResetSession(media.episodeKey).catch(() => {});
      }
    }
    set({ sessionId: null, messages: [] });
  },

  recallMessage: async (messageId) => {
    if (get().isStreaming) {
      await get().abortAi();
    }
    const { messages, player } = get();
    const idx = messages.findIndex(
      (m) => m.id === messageId && m.role === 'user',
    );
    if (idx < 0) return null;

    const target = messages[idx];
    const kept = messages.slice(0, idx);
    set({ messages: kept, sessionId: null, isStreaming: false });

    const episodeKey = player.media?.episodeKey ?? 'scratch-session';
    if (isTauriRuntime()) {
      await tauriApi.storageTruncateChat(episodeKey, target.createdAt).catch(() => {});
    } else if (isRemoteLanActive()) {
      await remoteApi.storageTruncateChat(episodeKey, target.createdAt).catch(() => {});
    }
    return target.content;
  },

  refreshLibrary: async () => {
    if (!isTauriRuntime() && !isRemoteLanActive()) return;
    try {
      const includeHidden = get().showHiddenFiles;
      const [history, notes] = isTauriRuntime()
        ? await Promise.all([
            tauriApi.storageGetHistory(200, includeHidden),
            tauriApi.storageListNotes(null, includeHidden),
          ])
        : await Promise.all([
            remoteApi.storageGetHistory(200),
            remoteApi.storageListNotes(null),
          ]);
      const byPath: Record<string, HistoryEntry> = {};
      for (const h of history) {
        byPath[h.mediaPath] = h;
      }
      const hydratedNotes = notes.map((n) => ({
        ...n,
        frameImageUrl: resolveFrameDisplayUrl(n.frameImagePath),
      }));
      set({ recentHistory: history, historyByPath: byPath, notes: hydratedNotes });
    } catch {
      // Ignore during initial startup
    }
  },

  saveNoteFromSelection: async (aiSummary) => {
    const { player, cues, activeCueIndex, selection, dictResult } = get();
    const cue =
      (selection ? cues.find((c) => c.id === selection.cueId) : null) ??
      cues[activeCueIndex];
    const media = player.media;

    let framePath: string | undefined;
    if ((isTauriRuntime() || isRemoteLanActive()) && media) {
      try {
        framePath = await get().captureCurrentFrame();
      } catch {
        // Optional
      }
    }

    const summaryText =
      aiSummary ||
      (dictResult ? `[${dictResult.source}] ${dictResult.meaning}` : undefined);

    const note: SavedNote = {
      id: `note-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      mediaPath: media?.filePath ?? '',
      mediaTitle: media?.title ?? '未命名视频',
      season: media?.season,
      episode: media?.episode,
      timestampSec: cue ? cue.startSec : get().playbackTimeSec,
      selectedText: selection?.selectedText ?? cue?.primaryText ?? '',
      lemma: selection?.lemma ?? dictResult?.headword,
      sentencePrimary: cue?.primaryText ?? '',
      sentenceSecondary: cue?.secondaryText,
      aiSummary: summaryText,
      frameImagePath: framePath,
      frameImageUrl: resolveFrameDisplayUrl(framePath),
      createdAt: Date.now(),
    };

    if (isTauriRuntime()) {
      await tauriApi.storageSaveNote(note);
    } else if (isRemoteLanActive()) {
      await remoteApi.storageSaveNote(note);
    }
    set((s) => ({ notes: [note, ...s.notes] }));
    return note;
  },

  deleteNote: async (noteId) => {
    if (isTauriRuntime()) {
      await tauriApi.storageDeleteNote(noteId);
    } else if (isRemoteLanActive()) {
      await remoteApi.storageDeleteNote(noteId);
    }
    set((s) => ({ notes: s.notes.filter((n) => n.id !== noteId) }));
  },

  jumpToNote: async (note) => {
    const currentPath = get().player.media?.filePath;
    if (note.mediaPath && note.mediaPath !== currentPath) {
      await get().openFile(note.mediaPath);
    }
    await get().seek(note.timestampSec);
  },

  openFolder: async (dirPath) => {
    const target = dirPath ?? (await pickFolder());
    if (!target) return;
    if (!isTauriRuntime()) {
      set({ explorerRoot: target, explorerError: null });
      return;
    }
    try {
      // Switch SubLens data storage to <root>\.sublens so C: drive stays clean!
      const dataDir = await tauriApi.storageSwitchRoot(target);
      const items = await tauriApi.fsListDir(target, get().showHiddenFiles);
      localStorage.setItem('sublens:explorer-root', target);
      const nextPrefs = { ...get().prefs, explorerRoot: target };
      scheduleSavePrefs(nextPrefs);
      set((s) => ({
        storageDataDir: dataDir,
        explorerRoot: target,
        explorerError: null,
        explorerCache: { ...s.explorerCache, [target]: items },
        expandedDirs: { ...s.expandedDirs, [target]: true },
        prefs: nextPrefs,
      }));
      const playingPath = get().player.media?.filePath;
      if (playingPath) {
        void get().revealPathInExplorer(playingPath);
      }
      await get().refreshLibrary();
    } catch (err) {
      logDiag('ERROR', 'explorer', `openFolder failed: ${String(err)}`);
      set({ explorerError: String(err) });
    }
  },

  toggleDir: async (dirPath) => {
    const currentlyExpanded = Boolean(get().expandedDirs[dirPath]);
    if (currentlyExpanded) {
      set((s) => ({
        expandedDirs: { ...s.expandedDirs, [dirPath]: false },
      }));
      return;
    }
    set((s) => ({
      expandedDirs: { ...s.expandedDirs, [dirPath]: true },
    }));
    if (!get().explorerCache[dirPath] && (isTauriRuntime() || isRemoteLanActive())) {
      await get().refreshDir(dirPath);
    }
  },

  refreshDir: async (dirPath) => {
    if (!isTauriRuntime() && !isRemoteLanActive()) return;
    try {
      const items = isTauriRuntime()
        ? await tauriApi.fsListDir(dirPath, get().showHiddenFiles)
        : await remoteApi.fsListDir(dirPath);
      set((s) => ({
        explorerError: null,
        explorerCache: { ...s.explorerCache, [dirPath]: items },
      }));
    } catch (err) {
      logDiag('ERROR', 'explorer', `refreshDir failed (${dirPath}): ${String(err)}`);
      set({ explorerError: String(err) });
    }
  },

  toggleShowHiddenFiles: async () => {
    const next = !get().showHiddenFiles;
    set({ showHiddenFiles: next, explorerCache: {} });
    if (!isTauriRuntime()) return next;
    const { explorerRoot, expandedDirs } = get();
    const dirsToReload = new Set<string>();
    if (explorerRoot) dirsToReload.add(explorerRoot);
    for (const [d, open] of Object.entries(expandedDirs)) {
      if (open) dirsToReload.add(d);
    }
    await Promise.all(
      Array.from(dirsToReload).map((dir) => get().refreshDir(dir)),
    );
    await get().refreshLibrary();
    return next;
  },

  revealPathInExplorer: async (filePath) => {
    const root = get().explorerRoot;
    if (!root || !filePath) return;
    const cleanRoot = root.replace(/\//g, '\\').replace(/\\+$/, '');
    const cleanFile = filePath.replace(/\//g, '\\');
    if (!cleanFile.toLowerCase().startsWith(`${cleanRoot.toLowerCase()}\\`)) {
      return;
    }

    const rel = cleanFile.slice(cleanRoot.length + 1);
    const parts = rel.split('\\').filter(Boolean);
    parts.pop(); // drop filename, expand ancestor folders down to the video's parent folder

    let curDir = root;
    const toExpand: Record<string, boolean> = { [curDir]: true };

    for (const seg of parts) {
      let entries = get().explorerCache[curDir];
      if (!entries && (isTauriRuntime() || isRemoteLanActive())) {
        await get().refreshDir(curDir);
        entries = get().explorerCache[curDir];
      }
      const match = entries?.find(
        (e) => e.kind === 'dir' && e.name.toLowerCase() === seg.toLowerCase(),
      );
      const nextDir = match ? match.path : `${curDir.replace(/\\+$/, '')}\\${seg}`;
      toExpand[nextDir] = true;
      curDir = nextDir;
    }

    if (!get().explorerCache[curDir] && (isTauriRuntime() || isRemoteLanActive())) {
      await get().refreshDir(curDir);
    }

    set((s) => ({
      expandedDirs: { ...s.expandedDirs, ...toExpand },
    }));
  },

  setExplorerSort: (mode, dir) => {
    const cur = get().prefs;
    const nextDir: ExplorerSortDir =
      dir ??
      (mode === cur.explorerSortMode
        ? cur.explorerSortDir === 'asc'
          ? 'desc'
          : 'asc'
        : mode === 'recent-watch' || mode === 'modified' || mode === 'progress'
          ? 'desc'
          : 'asc');
    const nextPrefs: UserPrefs = {
      ...cur,
      explorerSortMode: mode,
      explorerSortDir: nextDir,
    };
    set({ prefs: nextPrefs });
    scheduleSavePrefs(nextPrefs);
  },

  reorderDirEntries: (dirPath, orderedNames) => {
    const cur = get().prefs;
    const nextManual = { ...cur.manualOrderByDir, [dirPath]: orderedNames };
    const nextPrefs: UserPrefs = {
      ...cur,
      explorerSortMode: 'manual',
      manualOrderByDir: nextManual,
    };
    set({ prefs: nextPrefs });
    scheduleSavePrefs(nextPrefs);
  },

  revealInExplorer: async (path) => {
    if (!isTauriRuntime()) return;
    await tauriApi.fsRevealInExplorer(path);
  },

  openSystemPath: async (path) => {
    if (!isTauriRuntime()) return;
    await tauriApi.fsOpenPath(path);
  },

  renameEntry: async (oldPath, newName) => {
    if (!isTauriRuntime()) return oldPath;
    const newPath = await tauriApi.fsRenameEntry(oldPath, newName);
    const parentDir = oldPath.replace(/[\\/][^\\/]+$/, '');
    if (parentDir) {
      await get().refreshDir(parentDir);
    }
    // Sync manualOrderByDir if present for parentDir
    const oldName = oldPath.replace(/\\/g, '/').split('/').pop() ?? '';
    const manual = get().prefs.manualOrderByDir[parentDir];
    if (manual && oldName) {
      const updated = manual.map((n) => (n === oldName ? newName.trim() : n));
      const nextPrefs: UserPrefs = {
        ...get().prefs,
        manualOrderByDir: { ...get().prefs.manualOrderByDir, [parentDir]: updated },
      };
      set({ prefs: nextPrefs });
      scheduleSavePrefs(nextPrefs);
    }
    await get().refreshLibrary();
    return newPath;
  },

  trashEntry: async (path) => {
    if (!isTauriRuntime()) return;
    await tauriApi.fsTrashEntry(path);
    const parentDir = path.replace(/[\\/][^\\/]+$/, '');
    if (parentDir) {
      await get().refreshDir(parentDir);
    }
    await get().refreshLibrary();
  },

  updatePrefs: (patch) => {
    const nextPrefs: UserPrefs = { ...get().prefs, ...patch };
    const extra: Partial<SubLensStoreState> = { prefs: nextPrefs };
    if (patch.selectedModel !== undefined) extra.selectedModel = patch.selectedModel;
    if (patch.includeFrameByDefault !== undefined) {
      extra.includeFrameByDefault = patch.includeFrameByDefault;
    }
    set(extra);
    scheduleSavePrefs(nextPrefs);
  },

  resetPrefKey: (key) => {
    const defVal =
      key === 'keybindings' ? cloneDefaultKeybindings() : DEFAULT_PREFS[key];
    get().updatePrefs({ [key]: defVal } as Partial<UserPrefs>);
  },

  setKeybinding: (action, combos) => {
    const cur = get().prefs;
    const nextKb = { ...cur.keybindings, [action]: combos };
    const nextPrefs: UserPrefs = { ...cur, keybindings: nextKb };
    set({ prefs: nextPrefs });
    scheduleSavePrefs(nextPrefs);
  },

  resetKeybinding: (action) => {
    const cur = get().prefs;
    const nextKb = { ...cur.keybindings, [action]: [...DEFAULT_KEYBINDINGS[action]] };
    const nextPrefs: UserPrefs = { ...cur, keybindings: nextKb };
    set({ prefs: nextPrefs });
    scheduleSavePrefs(nextPrefs);
  },

  applyKeybindingPreset: (presetId) => {
    const preset = KEYBINDING_PRESETS[presetId];
    const base = cloneDefaultKeybindings();
    for (const [k, v] of Object.entries(preset.overrides)) {
      if (v) base[k as KeybindingActionId] = [...v];
    }
    const nextPrefs: UserPrefs = { ...get().prefs, keybindings: base };
    set({ prefs: nextPrefs });
    scheduleSavePrefs(nextPrefs);
  },

  resetAllPrefs: () => {
    const cur = get().prefs;
    const reset: UserPrefs = {
      ...DEFAULT_PREFS,
      // Preserve media root, subOffsets, manual folder order, AND AI engine config when resetting UI/shortcuts
      explorerRoot: cur.explorerRoot,
      subOffsets: cur.subOffsets,
      manualOrderByDir: cur.manualOrderByDir,
      aiProvider: cur.aiProvider,
      aiApiBaseUrl: cur.aiApiBaseUrl,
      aiApiKey: cur.aiApiKey,
      aiApiModel: cur.aiApiModel,
      keybindings: cloneDefaultKeybindings(),
    };
    set({
      prefs: reset,
      selectedModel: reset.selectedModel,
      includeFrameByDefault: reset.includeFrameByDefault,
    });
    scheduleSavePrefs(reset);
  },

  submitRemotePin: async (pin) => {
    set({ remoteAuthError: null });
    try {
      await remoteApi.verifyPin(pin);
      await bootstrapRemoteSession();
      return true;
    } catch (err) {
      set({
        remoteAuthError: err instanceof Error ? err.message : 'PIN 码不正确',
      });
      return false;
    }
  },

  unlockRemoteHidden: async (pin) => {
    if (!isRemoteLanActive()) {
      set({ remoteHiddenUnlocked: true });
      return true;
    }
    const ok = await unlockRemoteHiddenWithPin(pin);
    if (!ok) return false;
    set({ remoteHiddenUnlocked: true, explorerCache: {} });
    const root = get().explorerRoot;
    if (root) {
      await get().refreshDir(root);
    }
    await get().refreshLibrary();
    return true;
  },

  lockRemoteHidden: async () => {
    lockRemoteHiddenSession();
    set({ remoteHiddenUnlocked: false, explorerCache: {} });
    const root = get().explorerRoot;
    if (root && isRemoteLanActive()) {
      await get().refreshDir(root);
    }
    await get().refreshLibrary();
  },

  refreshPowerStatus: async () => {
    if (!isRemoteLanActive()) return;
    try {
      const st = await remoteApi.powerGetStatus();
      set({ powerStatus: st });
    } catch {
      // Ignore transient offline polls
    }
  },

  sendPowerAction: async (payload) => {
    if (!isRemoteLanActive()) {
      // Preview simulation
      if (payload.action === 'cancel') {
        set({ powerStatus: { afterEpisode: false, keepAwakeActive: true } });
      } else if (payload.action === 'after_episode') {
        set({
          powerStatus: {
            afterEpisode: Boolean(payload.enabled),
            keepAwakeActive: true,
          },
        });
      } else if (payload.action === 'shutdown') {
        const d = payload.delaySec ?? 45;
        set({
          powerStatus: {
            scheduledAction: 'shutdown',
            remainingSec: d,
            executeAtMs: Date.now() + d * 1000,
            afterEpisode: false,
            keepAwakeActive: false,
          },
        });
      }
      return;
    }
    const st = await remoteApi.powerAction(payload);
    set({ powerStatus: st });
  },
  };
});

async function sendCompanionTurn(
  get: () => SubLensStoreState,
  set: (
    partial:
      | Partial<SubLensStoreState>
      | ((state: SubLensStoreState) => Partial<SubLensStoreState>),
  ) => void,
  params: {
    userVisibleText: string;
    selection?: SubtitleSelection | null;
    presetId?: string;
    customQuestion?: string;
    includeFrame: boolean;
  },
) {
  const state = get();
  if (state.player.isPlaying) {
    await get().pause();
  }

  let framePath: string | null = null;
  let frameUrl: string | undefined;
  if (params.includeFrame && (isTauriRuntime() || isRemoteLanActive()) && state.player.media) {
    try {
      framePath = await get().captureCurrentFrame();
      frameUrl = resolveFrameDisplayUrl(framePath);
    } catch {
      // Proceed without frame
    }
  }

  const activeProvider = state.aiStatus?.activeProvider ?? 'agy';
  const basePrompt = buildCompanionPrompt({
    media: state.player.media,
    currentTimeSec: state.playbackTimeSec,
    cues: state.cues,
    activeCueIndex: state.activeCueIndex,
    selection: params.selection,
    presetId: params.presetId,
    customQuestion: params.customQuestion,
    framePath,
    frameAttachedDirectly:
      activeProvider === 'codex' || activeProvider === 'openai-compat',
  });

  // If the user recalled a mid-conversation message, `sessionId` was cleared so the new
  // `agy` session won't remember the retracted message; concisely carry over the last 2
  // kept Q&A turns so prior intact context is seamlessly preserved without extra DB rows.
  let prompt = basePrompt;
  if (!state.sessionId && state.messages.length > 0) {
    const prior = state.messages
      .filter((m) => m.content.trim().length > 0)
      .slice(-4)
      .map(
        (m) =>
          `${m.role === 'user' ? '用户' : '助手'}：${m.content.trim().slice(0, 320)}`,
      )
      .join('\n');
    if (prior) {
      prompt = `【本集前文保留对话（供延续语境，勿提及已撤回内容）】\n${prior}\n\n${basePrompt}`;
    }
  }

  const episodeKey = state.player.media?.episodeKey ?? 'scratch-session';
  const now = Date.now();
  const userMsg: CompanionMessage = {
    id: `u-${now}`,
    role: 'user',
    content: params.userVisibleText,
    createdAt: now,
    cueId: params.selection?.cueId,
    timestampSec: state.player.currentTimeSec,
    selectedText: params.selection?.selectedText,
    attachedFramePath: framePath ?? undefined,
    attachedFrameUrl: frameUrl,
  };
  persistChatMessage(episodeKey, userMsg);

  const assistantId = `a-${now + 1}`;
  const assistantMsg: CompanionMessage = {
    id: assistantId,
    role: 'assistant',
    content: '',
    blocks: [],
    createdAt: now + 1,
    startedAt: now + 1,
    model: state.selectedModel,
    toolSteps: [],
    isStreaming: true,
  };

  set((s) => ({
    messages: [...s.messages, userMsg, assistantMsg],
    isStreaming: true,
  }));

  if (!isTauriRuntime() && !isRemoteLanActive()) {
    set((s) => ({
      isStreaming: false,
      messages: s.messages.map((m) =>
        m.id === assistantId
          ? {
              ...m,
              content: '（浏览器预览模式：请在 Tauri 桌面端或局域网连接中调用本机 AI 引擎。）',
              isStreaming: false,
            }
          : m,
      ),
    }));
    return;
  }

  try {
    if (isTauriRuntime()) {
      await tauriApi.aiAskStream({
        messageId: assistantId,
        episodeKey,
        prompt,
        framePath,
        model: state.selectedModel || null,
      });
    } else {
      await remoteApi.aiAskStream({
        messageId: assistantId,
        episodeKey,
        prompt,
        framePath,
        model: state.selectedModel || null,
      });
    }
  } catch (err) {
    set((s) => ({
      isStreaming: false,
      messages: s.messages.map((m) =>
        m.id === assistantId
          ? { ...m, error: String(err), isStreaming: false }
          : m,
      ),
    }));
  }
}
