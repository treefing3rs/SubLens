import { convertFileSrc, invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { open as openDialog, save as saveDialog } from '@tauri-apps/plugin-dialog';
import type {
  AgyModelInfo,
  DictEntry,
  DirEntryItem,
  EmbeddedSubTrack,
  HistoryEntry,
  MediaTrack,
  RubySegment,
  SavedNote,
  SubtitleCandidate,
} from './types';

export interface MpvRuntimeStateDto {
  isPlaying: boolean;
  currentTimeSec: number;
  durationSec: number;
  volume: number;
  muted: boolean;
  playbackRate: number;
  videoWidth?: number;
  videoHeight?: number;
  audioTracks: MediaTrack[];
  subtitleTracks: MediaTrack[];
}

export interface RawTokenDto {
  surface: string;
  lemma?: string;
  pos?: string;
  ruby?: RubySegment[];
  selectable: boolean;
}

export interface ExtractedSubtitleDto {
  fileName: string;
  content: string;
}

export interface AutoSyncResultDto {
  offsetSec: number;
  confidence: number;
  applied: boolean;
  windowSec: number;
  message: string;
}

export interface PowerStatusDto {
  scheduledAction?: 'shutdown' | 'sleep';
  executeAtMs?: number;
  remainingSec?: number;
  afterEpisode: boolean;
  keepAwakeActive: boolean;
}

export interface LanServerInfoDto {
  running: boolean;
  port: number;
  lanIp: string;
  hostname: string;
  ipUrl: string;
  mdnsUrl: string;
  pairUrl: string;
  pin: string;
  qrSvg: string;
  error?: string;
  powerStatus: PowerStatusDto;
}

export interface AiProviderProbeDto {
  id: 'agy' | 'codex' | 'claude' | 'openai-compat';
  label: string;
  available: boolean;
  path?: string;
  version?: string;
  detail?: string;
}

export interface AgyStatusDto {
  available: boolean;
  activeProvider?: string;
  configuredProvider?: string;
  activeLabel?: string;
  hasApiKey?: boolean;
  path?: string;
  version?: string;
  providers?: AiProviderProbeDto[];
}

export interface AiTestResultDto {
  ok: boolean;
  provider: string;
  message: string;
  latencyMs: number;
  discoveredModels?: string[];
}

export interface AiChunkEventDto {
  messageId: string;
  stepIndex: number;
  delta: string;
  conversationId?: string;
  model?: string;
}

export interface AiToolEventDto {
  messageId: string;
  stepIndex: number;
  stepKind?: 'tool' | 'subagent' | 'checkpoint' | 'system';
  state: 'active' | 'done' | 'error';
  toolName: string;
  summary: string;
  detail?: string;
  durationSec?: number;
}

export interface AiDoneEventDto {
  messageId: string;
  conversationId?: string;
  fullText?: string;
  model?: string;
  durationSec?: number;
  thinkingTokens?: number;
  outputTokens?: number;
}

export interface AiErrorEventDto {
  messageId: string;
  error: string;
}

export interface StoredChatMessageDto {
  id: string;
  episodeKey: string;
  role: string;
  content: string;
  model?: string;
  durationSec?: number;
  thinkingTokens?: number;
  toolStepsJson?: string;
  attachedFramePath?: string;
  cueId?: string;
  timestampSec?: number;
  selectedText?: string;
  createdAt: number;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

export function toAssetUrl(localPath?: string | null): string | null {
  if (!localPath) return null;
  if (!isTauriRuntime()) return localPath;
  try {
    return convertFileSrc(localPath);
  } catch {
    return null;
  }
}

export async function pickVideoFile(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const res = await openDialog({
    multiple: false,
    title: '选择视频文件',
    filters: [
      {
        name: '视频文件',
        extensions: ['mkv', 'mp4', 'mov', 'webm', 'avi', 'm4v', 'ts', 'wmv'],
      },
    ],
  });
  return typeof res === 'string' ? res : null;
}

export async function pickSubtitleFile(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const res = await openDialog({
    multiple: false,
    title: '选择外挂字幕文件',
    filters: [
      {
        name: '字幕文件',
        extensions: ['ass', 'srt', 'ssa', 'vtt'],
      },
    ],
  });
  return typeof res === 'string' ? res : null;
}

export async function pickFolder(): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const res = await openDialog({
    directory: true,
    multiple: false,
    title: '打开影视文件夹',
  });
  return typeof res === 'string' ? res : null;
}

export async function pickSaveExportFile(
  defaultPath: string,
  filterName: string,
  extension: string,
): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const res = await saveDialog({
    title: '导出 SubLens 生词笔记',
    defaultPath,
    filters: [{ name: filterName, extensions: [extension] }],
  });
  return typeof res === 'string' ? res : null;
}

export const tauriApi = {
  playerOpen: (
    filePath: string,
    startPosSec: number | null,
    showNativeSubs: boolean,
  ) =>
    invoke<number | null>('player_open', {
      filePath,
      startPosSec,
      showNativeSubs,
    }),

  playerCmd: (command: unknown[]) => invoke<void>('player_cmd', { command }),

  playerSetBounds: (
    x: number,
    y: number,
    width: number,
    height: number,
    visible: boolean,
    clipTop = 0,
    clipBottom = 0,
  ) =>
    invoke<void>('player_set_bounds', {
      x,
      y,
      width,
      height,
      visible,
      clipTop,
      clipBottom,
    }),

  playerCaptureFrame: () => invoke<string>('player_capture_frame'),

  overlaySyncBounds: (
    visible: boolean,
    bottomOffsetCss: number,
    expanded: boolean,
  ) =>
    invoke<void>('overlay_sync_bounds', {
      visible,
      bottomOffsetCss,
      expanded,
    }),

  overlaySyncState: (payload: unknown) =>
    invoke<void>('overlay_sync_state', { payload }),

  overlayRequestState: () => invoke<void>('overlay_request_state'),

  overlayEmitAction: (payload: unknown) =>
    invoke<void>('overlay_emit_action', { payload }),

  mediaScanSubtitles: (videoPath: string) =>
    invoke<SubtitleCandidate[]>('media_scan_subtitles', { videoPath }),

  mkvListEmbeddedSubs: (videoPath: string) =>
    invoke<EmbeddedSubTrack[]>('mkv_list_embedded_subs', { videoPath }),

  mkvExtractEmbeddedSub: (videoPath: string, trackNumber?: number | null) =>
    invoke<ExtractedSubtitleDto | null>('mkv_extract_embedded_sub', {
      videoPath,
      trackNumber: trackNumber ?? null,
    }),

  fsListDir: (dirPath: string, includeHidden = false) =>
    invoke<DirEntryItem[]>('fs_list_dir', { dirPath, includeHidden }),

  fsRevealInExplorer: (path: string) =>
    invoke<void>('fs_reveal_in_explorer', { path }),

  fsOpenPath: (path: string) => invoke<void>('fs_open_path', { path }),

  fsRenameEntry: (oldPath: string, newName: string) =>
    invoke<string>('fs_rename_entry', { oldPath, newName }),

  fsTrashEntry: (path: string) => invoke<void>('fs_trash_entry', { path }),

  fsWriteTextExport: (path: string, content: string) =>
    invoke<void>('fs_write_text_export', { path, content }),

  prefsLoad: () => invoke<Record<string, unknown>>('prefs_load'),

  prefsSave: (prefs: unknown) => invoke<void>('prefs_save', { prefs }),

  lanGetStatus: () => invoke<LanServerInfoDto>('lan_get_status'),

  lanStart: (port?: number | null) =>
    invoke<LanServerInfoDto>('lan_start', { port: port ?? null }),

  lanStop: () => invoke<LanServerInfoDto>('lan_stop'),

  lanRegeneratePin: () => invoke<LanServerInfoDto>('lan_regenerate_pin'),

  powerGetStatus: () => invoke<PowerStatusDto>('power_get_status'),

  powerCancel: () => invoke<PowerStatusDto>('power_cancel'),

  mediaResolvePath: (
    filePath: string,
    rootDir?: string | null,
    episodeKey?: string | null,
  ) =>
    invoke<string>('media_resolve_path', {
      filePath,
      rootDir: rootDir ?? null,
      episodeKey: episodeKey ?? null,
    }),

  diagLogWrite: (level: string, scope: string, message: string) =>
    invoke<void>('diag_log_write', { level, scope, message }),

  diagGetLogPath: () => invoke<string>('diag_get_log_path'),

  subtitleReadFile: (filePath: string) =>
    invoke<string>('subtitle_read_file', { filePath }),

  subtitleTokenizeJa: (lines: string[]) =>
    invoke<RawTokenDto[][]>('subtitle_tokenize_ja', { lines }),

  subtitleAutoSync: (
    videoPath: string,
    anchorSec: number,
    cues: { startSec: number; endSec: number }[],
    audioStreamIndex?: number | null,
  ) =>
    invoke<AutoSyncResultDto>('subtitle_auto_sync', {
      videoPath,
      anchorSec,
      cues,
      audioStreamIndex: audioStreamIndex ?? null,
    }),

  dictLookup: (word: string, lemma: string | null, lang: string) =>
    invoke<DictEntry | null>('dict_lookup', { word, lemma, lang }),

  aiCheckCli: () => invoke<AgyStatusDto>('ai_check_cli'),

  aiListModels: () => invoke<AgyModelInfo[]>('ai_list_models'),

  aiTestConnection: () => invoke<AiTestResultDto>('ai_test_connection'),

  aiAskStream: (request: {
    messageId: string;
    episodeKey: string;
    prompt: string;
    framePath?: string | null;
    model?: string | null;
  }) => invoke<void>('ai_ask_stream', { request }),

  aiAbort: () => invoke<void>('ai_abort'),

  aiGetSession: (episodeKey: string) =>
    invoke<string | null>('ai_get_session', { episodeKey }),

  aiResetSession: (episodeKey: string) =>
    invoke<void>('ai_reset_session', { episodeKey }),

  storageSwitchRoot: (mediaRoot: string) =>
    invoke<string>('storage_switch_root', { mediaRoot }),

  storageGetDataDir: () => invoke<string>('storage_get_data_dir'),

  storageGetHistory: (limit = 200, includeHidden = false) =>
    invoke<HistoryEntry[]>('storage_get_history', { limit, includeHidden }),

  storageSaveProgress: (entry: HistoryEntry) =>
    invoke<void>('storage_save_progress', { entry }),

  storageSaveSubOffset: (payload: {
    mediaPath: string;
    title: string;
    season?: number | null;
    episode?: number | null;
    offsetSec: number;
  }) =>
    invoke<void>('storage_save_sub_offset', {
      mediaPath: payload.mediaPath,
      title: payload.title,
      season: payload.season ?? null,
      episode: payload.episode ?? null,
      offsetSec: payload.offsetSec,
    }),

  storageListChat: (episodeKey: string) =>
    invoke<StoredChatMessageDto[]>('storage_list_chat', { episodeKey }),

  storageSaveChat: (message: StoredChatMessageDto) =>
    invoke<void>('storage_save_chat', { message }),

  storageTruncateChat: (episodeKey: string, fromCreatedAt: number) =>
    invoke<void>('storage_truncate_chat', { episodeKey, fromCreatedAt }),

  storageListNotes: (mediaPath?: string | null, includeHidden = false) =>
    invoke<SavedNote[]>('storage_list_notes', {
      mediaPath: mediaPath ?? null,
      includeHidden,
    }),

  storageSaveNote: (note: SavedNote) =>
    invoke<void>('storage_save_note', { note }),

  storageDeleteNote: (noteId: string) =>
    invoke<void>('storage_delete_note', { noteId }),

  onPlayerState: (cb: (s: MpvRuntimeStateDto) => void): Promise<UnlistenFn> =>
    listen<MpvRuntimeStateDto>('player:state', (e) => cb(e.payload)),

  onAiChunk: (cb: (e: AiChunkEventDto) => void): Promise<UnlistenFn> =>
    listen<AiChunkEventDto>('ai:chunk', (e) => cb(e.payload)),

  onAiTool: (cb: (e: AiToolEventDto) => void): Promise<UnlistenFn> =>
    listen<AiToolEventDto>('ai:tool', (e) => cb(e.payload)),

  onAiDone: (cb: (e: AiDoneEventDto) => void): Promise<UnlistenFn> =>
    listen<AiDoneEventDto>('ai:done', (e) => cb(e.payload)),

  onAiError: (cb: (e: AiErrorEventDto) => void): Promise<UnlistenFn> =>
    listen<AiErrorEventDto>('ai:error', (e) => cb(e.payload)),

  onOverlayState: (cb: (payload: unknown) => void): Promise<UnlistenFn> =>
    listen<unknown>('overlay:state', (e) => cb(e.payload)),

  onOverlayAction: (cb: (payload: unknown) => void): Promise<UnlistenFn> =>
    listen<unknown>('overlay:action', (e) => cb(e.payload)),

  windowMinimize: async () => {
    if (!isTauriRuntime()) return;
    await getCurrentWindow().minimize();
  },

  windowToggleMaximize: async () => {
    if (!isTauriRuntime()) return;
    await getCurrentWindow().toggleMaximize();
  },

  windowIsMaximized: async (): Promise<boolean> => {
    if (!isTauriRuntime()) return false;
    return getCurrentWindow().isMaximized();
  },

  windowClose: async () => {
    if (!isTauriRuntime()) return;
    await getCurrentWindow().close();
  },

  windowStartDragging: async () => {
    if (!isTauriRuntime()) return;
    await getCurrentWindow().startDragging();
  },

  windowOnResized: (cb: () => void): Promise<UnlistenFn> => {
    if (!isTauriRuntime()) return Promise.resolve(() => {});
    return getCurrentWindow().onResized(() => cb());
  },
};
