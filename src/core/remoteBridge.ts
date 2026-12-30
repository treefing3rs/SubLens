import type {
  AgyModelInfo,
  DictEntry,
  DirEntryItem,
  EmbeddedSubTrack,
  HistoryEntry,
  SavedNote,
  SubtitleCandidate,
} from './types';
import type {
  AgyStatusDto,
  AiChunkEventDto,
  AiDoneEventDto,
  AiErrorEventDto,
  AiToolEventDto,
  AutoSyncResultDto,
  ExtractedSubtitleDto,
  PowerStatusDto,
  RawTokenDto,
  StoredChatMessageDto,
} from './tauriBridge';

export interface HlsAudioTrackDto {
  audioIdx: number;
  streamIndex: number;
  lang: string;
  title: string;
  codec: string;
  channels: number;
}

export interface MediaProbeInfoDto {
  durationSec: number;
  videoCodec: string;
  pixFmt: string;
  width: number;
  height: number;
  transcodeMode: 'direct' | 'remux' | 'nvenc' | 'x264';
  audioTracks: HlsAudioTrackDto[];
}

export interface StreamStartResponseDto {
  sessionId: string;
  playlistUrl: string;
  startSec: number;
  probe: MediaProbeInfoDto;
}

export interface RemoteBootstrapDto {
  mediaRoot: string | null;
  hostname: string;
  prefs: Record<string, unknown>;
  history: HistoryEntry[];
  notes: SavedNote[];
  agyStatus: AgyStatusDto;
  models: AgyModelInfo[];
  powerStatus: PowerStatusDto;
}

const TOKEN_STORAGE_KEY = 'sublens:lan-token';

let remoteServerDetected = false;
let memoryHiddenPin: string | null = null;
let sseSource: EventSource | null = null;

export class RemoteAuthError extends Error {
  constructor(message = '需要输入 4 位配对 PIN 码') {
    super(message);
    this.name = 'RemoteAuthError';
  }
}

export function isRemoteLanActive(): boolean {
  return remoteServerDetected;
}

export function getSavedRemoteToken(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function saveRemoteToken(token: string | null): void {
  if (typeof window === 'undefined') return;
  try {
    if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
    else localStorage.removeItem(TOKEN_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

/** Captures `?token=...` from scanned QR URL, persists to localStorage, and strips from address bar. */
export function absorbTokenFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const url = new URL(window.location.href);
    const token = url.searchParams.get('token');
    if (token && token.trim()) {
      saveRemoteToken(token.trim());
      url.searchParams.delete('token');
      window.history.replaceState({}, '', url.pathname + url.search + url.hash);
      return token.trim();
    }
  } catch {
    // Ignore URL parse issues
  }
  return getSavedRemoteToken();
}

/** Session-only in-memory hidden folder unlock (auto-locks on page reload/close). */
export function isRemoteHiddenUnlocked(): boolean {
  return memoryHiddenPin !== null;
}

export function lockRemoteHidden(): void {
  memoryHiddenPin = null;
}

export async function unlockRemoteHiddenWithPin(pin: string): Promise<boolean> {
  const clean = pin.trim();
  if (!clean) return false;
  const res = await fetch('/api/auth/verify', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pin: clean }),
  });
  if (!res.ok) return false;
  memoryHiddenPin = clean;
  return true;
}

export async function probeRemoteLanServer(): Promise<{
  detected: boolean;
  hostname?: string;
}> {
  if (typeof window === 'undefined') return { detected: false };
  absorbTokenFromUrl();
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 1600);
  try {
    const res = await fetch('/api/health', {
      method: 'GET',
      cache: 'no-store',
      signal: controller.signal,
    });
    if (!res.ok) return { detected: false };
    const data = (await res.json()) as { ok?: boolean; app?: string; hostname?: string };
    if (data?.ok && data?.app === 'SubLens') {
      remoteServerDetected = true;
      return { detected: true, hostname: data.hostname };
    }
  } catch {
    // Not served by SubLens LAN backend (e.g. pure Vite preview)
  } finally {
    window.clearTimeout(timer);
  }
  return { detected: false };
}

function buildHeaders(extra?: Record<string, string>): Record<string, string> {
  const headers: Record<string, string> = { ...(extra ?? {}) };
  const token = getSavedRemoteToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  if (memoryHiddenPin) {
    headers['X-SubLens-Hidden-Pin'] = memoryHiddenPin;
  }
  return headers;
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
): Promise<T> {
  const headers = buildHeaders(
    options.body ? { 'Content-Type': 'application/json' } : undefined,
  );
  const res = await fetch(path, {
    ...options,
    headers: { ...headers, ...(options.headers as Record<string, string> | undefined) },
  });
  if (res.status === 401) {
    throw new RemoteAuthError('配对凭证无效或已过期，请输入电脑端显示的 4 位 PIN 码');
  }
  if (!res.ok) {
    let errText = `请求失败 (${res.status})`;
    try {
      const parsed = (await res.json()) as { error?: string };
      if (parsed?.error) errText = parsed.error;
    } catch {
      // Ignore parse failure
    }
    throw new Error(errText);
  }
  return (await res.json()) as T;
}

export function withRemoteTokenQuery(url: string): string {
  const token = getSavedRemoteToken();
  if (!token) return url;
  const sep = url.includes('?') ? '&' : '?';
  return `${url}${sep}token=${encodeURIComponent(token)}`;
}

/** Converts a local PC frame path saved in SQLite into a LAN-accessible `/api/frames/<name>` URL. */
export function toRemoteFrameUrl(localPath?: string | null): string | null {
  if (!localPath) return null;
  if (localPath.startsWith('http://') || localPath.startsWith('https://') || localPath.startsWith('/api/')) {
    return withRemoteTokenQuery(localPath);
  }
  const fileName = localPath.replace(/\\/g, '/').split('/').pop();
  if (!fileName) return null;
  return withRemoteTokenQuery(`/api/frames/${encodeURIComponent(fileName)}`);
}

export const remoteApi = {
  verifyPin: async (pin: string) => {
    const res = await fetch('/api/auth/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: pin.trim() }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      throw new Error(data.error || 'PIN 码不正确');
    }
    const data = (await res.json()) as {
      ok: boolean;
      token: string;
      mediaRoot: string | null;
      hostname: string;
    };
    saveRemoteToken(data.token);
    return data;
  },

  bootstrap: () => apiFetch<RemoteBootstrapDto>('/api/bootstrap'),

  prefsUpdate: (patch: Record<string, unknown>) =>
    apiFetch<{ ok: boolean }>('/api/prefs', {
      method: 'POST',
      body: JSON.stringify(patch),
    }),

  fsListDir: async (dirPath: string) => {
    const q = new URLSearchParams({ dir: dirPath });
    const res = await apiFetch<{ items: DirEntryItem[]; hiddenUnlocked: boolean }>(
      `/api/fs/list?${q.toString()}`,
    );
    return res.items;
  },

  mediaResolvePath: async (
    filePath: string,
    rootDir?: string | null,
    episodeKey?: string | null,
  ) => {
    const res = await apiFetch<{ path: string }>('/api/media/resolve', {
      method: 'POST',
      body: JSON.stringify({
        filePath,
        rootDir: rootDir ?? null,
        episodeKey: episodeKey ?? null,
      }),
    });
    return res.path;
  },

  streamStart: (filePath: string, startSec = 0, audioIdx = 0) =>
    apiFetch<StreamStartResponseDto>('/api/stream/start', {
      method: 'POST',
      body: JSON.stringify({ filePath, startSec, audioIdx }),
    }),

  streamStop: (sessionId?: string | null) =>
    apiFetch<{ ok: boolean }>('/api/stream/stop', {
      method: 'POST',
      body: JSON.stringify({ sessionId: sessionId ?? null }),
    }),

  captureFrame: (filePath: string, timeSec: number) =>
    apiFetch<{ framePath: string; frameUrl: string }>('/api/stream/capture-frame', {
      method: 'POST',
      body: JSON.stringify({ filePath, timeSec }),
    }),

  mediaScanSubtitles: (videoPath: string) =>
    apiFetch<SubtitleCandidate[]>('/api/sub/scan', {
      method: 'POST',
      body: JSON.stringify({ videoPath }),
    }),

  subtitleReadFile: async (filePath: string) => {
    const res = await apiFetch<{ content: string }>('/api/sub/read', {
      method: 'POST',
      body: JSON.stringify({ filePath }),
    });
    return res.content;
  },

  mkvListEmbeddedSubs: (videoPath: string) =>
    apiFetch<EmbeddedSubTrack[]>('/api/sub/mkv-list', {
      method: 'POST',
      body: JSON.stringify({ videoPath }),
    }),

  mkvExtractEmbeddedSub: (videoPath: string, trackNumber?: number | null) =>
    apiFetch<ExtractedSubtitleDto | null>('/api/sub/mkv-extract', {
      method: 'POST',
      body: JSON.stringify({ videoPath, trackNumber: trackNumber ?? null }),
    }),

  subtitleTokenizeJa: (lines: string[]) =>
    apiFetch<RawTokenDto[][]>('/api/sub/tokenize-ja', {
      method: 'POST',
      body: JSON.stringify({ lines }),
    }),

  subtitleAutoSync: (
    videoPath: string,
    anchorSec: number,
    cues: { startSec: number; endSec: number }[],
    audioStreamIndex?: number | null,
  ) =>
    apiFetch<AutoSyncResultDto>('/api/sub/auto-sync', {
      method: 'POST',
      body: JSON.stringify({
        videoPath,
        anchorSec,
        cues,
        audioStreamIndex: audioStreamIndex ?? null,
      }),
    }),

  dictLookup: (word: string, lemma: string | null, lang: string) =>
    apiFetch<DictEntry | null>('/api/dict/lookup', {
      method: 'POST',
      body: JSON.stringify({ word, lemma, lang }),
    }),

  storageGetHistory: (limit = 200) =>
    apiFetch<HistoryEntry[]>(`/api/storage/history?limit=${limit}`),

  storageSaveProgress: (entry: HistoryEntry) =>
    apiFetch<{ ok: boolean }>('/api/storage/progress', {
      method: 'POST',
      body: JSON.stringify(entry),
    }),

  storageSaveSubOffset: (payload: {
    mediaPath: string;
    title: string;
    season?: number | null;
    episode?: number | null;
    offsetSec: number;
  }) =>
    apiFetch<{ ok: boolean }>('/api/storage/sub-offset', {
      method: 'POST',
      body: JSON.stringify({
        mediaPath: payload.mediaPath,
        title: payload.title,
        season: payload.season ?? null,
        episode: payload.episode ?? null,
        offsetSec: payload.offsetSec,
      }),
    }),

  storageListChat: (episodeKey: string) =>
    apiFetch<StoredChatMessageDto[]>(
      `/api/storage/chat?episodeKey=${encodeURIComponent(episodeKey)}`,
    ),

  storageSaveChat: (message: StoredChatMessageDto) =>
    apiFetch<{ ok: boolean }>('/api/storage/chat', {
      method: 'POST',
      body: JSON.stringify(message),
    }),

  storageTruncateChat: (episodeKey: string, fromCreatedAt: number) =>
    apiFetch<{ ok: boolean }>('/api/storage/chat/truncate', {
      method: 'POST',
      body: JSON.stringify({ episodeKey, fromCreatedAt }),
    }),

  storageListNotes: (mediaPath?: string | null) => {
    const q = mediaPath ? `?mediaPath=${encodeURIComponent(mediaPath)}` : '';
    return apiFetch<SavedNote[]>(`/api/storage/notes${q}`);
  },

  storageSaveNote: (note: SavedNote) =>
    apiFetch<{ ok: boolean }>('/api/storage/notes', {
      method: 'POST',
      body: JSON.stringify(note),
    }),

  storageDeleteNote: (noteId: string) =>
    apiFetch<{ ok: boolean }>(`/api/storage/notes/${encodeURIComponent(noteId)}`, {
      method: 'DELETE',
    }),

  aiGetSession: async (episodeKey: string) => {
    const res = await apiFetch<{ sessionId: string | null }>(
      `/api/ai/session?episodeKey=${encodeURIComponent(episodeKey)}`,
    );
    return res.sessionId;
  },

  aiResetSession: (episodeKey: string) =>
    apiFetch<{ ok: boolean }>(
      `/api/ai/session?episodeKey=${encodeURIComponent(episodeKey)}`,
      { method: 'DELETE' },
    ),

  aiAskStream: (request: {
    messageId: string;
    episodeKey: string;
    prompt: string;
    framePath?: string | null;
    model?: string | null;
  }) =>
    apiFetch<{ ok: boolean }>('/api/ai/ask', {
      method: 'POST',
      body: JSON.stringify(request),
    }),

  aiAbort: () =>
    apiFetch<{ ok: boolean }>('/api/ai/abort', {
      method: 'POST',
    }),

  powerGetStatus: () => apiFetch<PowerStatusDto>('/api/power/status'),

  powerAction: (payload: {
    action: 'shutdown' | 'sleep' | 'cancel' | 'after_episode' | 'episode_ended';
    delaySec?: number;
    enabled?: boolean;
  }) =>
    apiFetch<PowerStatusDto>('/api/power/action', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  diagLogWrite: (level: string, scope: string, message: string) =>
    apiFetch<{ ok: boolean }>('/api/diag/log', {
      method: 'POST',
      body: JSON.stringify({ level, scope, message }),
    }),
};

/** Connects (or reconnects) the SSE stream for live AI Companion tokens & tool calls. */
export function connectRemoteAiEvents(handlers: {
  onChunk: (e: AiChunkEventDto) => void;
  onTool: (e: AiToolEventDto) => void;
  onDone: (e: AiDoneEventDto) => void;
  onError: (e: AiErrorEventDto) => void;
}): () => void {
  if (sseSource) {
    sseSource.close();
    sseSource = null;
  }
  const url = withRemoteTokenQuery('/api/ai/events');
  const es = new EventSource(url);
  sseSource = es;

  es.addEventListener('ai:chunk', (ev) => {
    try {
      handlers.onChunk(JSON.parse((ev as MessageEvent).data) as AiChunkEventDto);
    } catch {
      // Ignore malformed SSE frames
    }
  });
  es.addEventListener('ai:tool', (ev) => {
    try {
      handlers.onTool(JSON.parse((ev as MessageEvent).data) as AiToolEventDto);
    } catch {
      // Ignore
    }
  });
  es.addEventListener('ai:done', (ev) => {
    try {
      handlers.onDone(JSON.parse((ev as MessageEvent).data) as AiDoneEventDto);
    } catch {
      // Ignore
    }
  });
  es.addEventListener('ai:error', (ev) => {
    try {
      handlers.onError(JSON.parse((ev as MessageEvent).data) as AiErrorEventDto);
    } catch {
      // Ignore
    }
  });

  return () => {
    es.close();
    if (sseSource === es) sseSource = null;
  };
}
