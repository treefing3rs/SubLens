export type ExplorerSortMode =
  | 'name'
  | 'recent-watch'
  | 'modified'
  | 'progress'
  | 'manual';

export type ExplorerSortDir = 'asc' | 'desc';

export type AiProviderId = 'auto' | 'agy' | 'codex' | 'claude' | 'openai-compat';

export interface AiApiPreset {
  id: string;
  label: string;
  baseUrl: string;
  defaultModel: string;
  keyPlaceholder: string;
  needsKey: boolean;
}

export const AI_API_PRESETS: AiApiPreset[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    keyPlaceholder: 'sk-...',
    needsKey: true,
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    defaultModel: 'gemini-2.5-flash',
    keyPlaceholder: 'AIza...',
    needsKey: true,
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'google/gemini-2.5-flash',
    keyPlaceholder: 'sk-or-v1-...',
    needsKey: true,
  },
  {
    id: 'qwen',
    label: '通义千问',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    defaultModel: 'qwen-plus',
    keyPlaceholder: 'sk-...',
    needsKey: true,
  },
  {
    id: 'ollama',
    label: 'Ollama 本地',
    baseUrl: 'http://localhost:11434/v1',
    defaultModel: 'qwen2.5:14b',
    keyPlaceholder: '本地模型无需填写 Key',
    needsKey: false,
  },
  {
    id: 'custom',
    label: '自定义兼容',
    baseUrl: '',
    defaultModel: '',
    keyPlaceholder: 'sk-...（本地可留空）',
    needsKey: false,
  },
];

export type KeybindingActionId =
  | 'playPause'
  | 'seekBack'
  | 'seekForward'
  | 'prevCue'
  | 'nextCue'
  | 'replayCue'
  | 'loopCue'
  | 'autoPause'
  | 'cycleSubMode'
  | 'subOffsetMinus'
  | 'subOffsetPlus'
  | 'prevEpisode'
  | 'nextEpisode'
  | 'volumeUp'
  | 'volumeDown'
  | 'mute'
  | 'fullscreen'
  | 'toggleExplorer'
  | 'toggleCompanion'
  | 'openSettings'
  | 'toggleHiddenFiles';

export type KeybindingsMap = Record<KeybindingActionId, string[]>;

export interface KeybindingMeta {
  id: KeybindingActionId;
  label: string;
  description: string;
  group: 'subtitle' | 'playback' | 'workspace';
}

export const KEYBINDING_META: KeybindingMeta[] = [
  {
    id: 'prevCue',
    label: '上一句台词',
    description: '精准跳回上一句字幕起点，适合没听清快速回听',
    group: 'subtitle',
  },
  {
    id: 'nextCue',
    label: '下一句台词',
    description: '跳转到下一句字幕起点',
    group: 'subtitle',
  },
  {
    id: 'replayCue',
    label: '重播当前句',
    description: '从当前台词开头重新播放一遍',
    group: 'subtitle',
  },
  {
    id: 'loopCue',
    label: '单句循环复读',
    description: '开启或关闭当前句子的循环精听',
    group: 'subtitle',
  },
  {
    id: 'autoPause',
    label: '逐句自动暂停',
    description: '每句台词播完自动暂停，方便逐句精读',
    group: 'subtitle',
  },
  {
    id: 'cycleSubMode',
    label: '切换字幕显示模式',
    description: '在「双语 / 仅外语 / 盲听」之间切换',
    group: 'subtitle',
  },
  {
    id: 'subOffsetMinus',
    label: '字幕提前微调',
    description: '将字幕时间轴提前一个微调步长（配合 Shift 为 0.1s）',
    group: 'subtitle',
  },
  {
    id: 'subOffsetPlus',
    label: '字幕延后微调',
    description: '将字幕时间轴延后一个微调步长（配合 Shift 为 0.1s）',
    group: 'subtitle',
  },
  {
    id: 'playPause',
    label: '播放 / 暂停',
    description: '切换视频播放或暂停状态',
    group: 'playback',
  },
  {
    id: 'seekBack',
    label: '按秒后退',
    description: '按设定的步长秒数快退',
    group: 'playback',
  },
  {
    id: 'seekForward',
    label: '按秒快进（长按倍速）',
    description: '短按快进指定秒数，长按触发临时倍速快进',
    group: 'playback',
  },
  {
    id: 'prevEpisode',
    label: '上一集',
    description: '切换到同目录中的上一集视频',
    group: 'playback',
  },
  {
    id: 'nextEpisode',
    label: '下一集',
    description: '切换到同目录中的下一集视频',
    group: 'playback',
  },
  {
    id: 'volumeUp',
    label: '增大音量',
    description: '音量 +10%',
    group: 'playback',
  },
  {
    id: 'volumeDown',
    label: '降低音量',
    description: '音量 -10%',
    group: 'playback',
  },
  {
    id: 'mute',
    label: '静音开关',
    description: '静音或恢复声音',
    group: 'playback',
  },
  {
    id: 'fullscreen',
    label: '系统全屏',
    description: '切换窗口全屏状态',
    group: 'workspace',
  },
  {
    id: 'toggleExplorer',
    label: '展开 / 收起片库边栏',
    description: '切换左侧文件浏览栏显示',
    group: 'workspace',
  },
  {
    id: 'toggleCompanion',
    label: '展开 / 收起右侧 AI 对话栏',
    description: '切换右侧对话、字幕与生词笔记面板',
    group: 'workspace',
  },
  {
    id: 'openSettings',
    label: '打开设置面板',
    description: '打开 SubLens 偏好设置',
    group: 'workspace',
  },
  {
    id: 'toggleHiddenFiles',
    label: '临时显示 / 隐藏系统隐藏目录',
    description: '仅本次会话生效，同步切换片库、最近观看与笔记中的隐藏目录条目',
    group: 'workspace',
  },
];

export const DEFAULT_KEYBINDINGS: KeybindingsMap = {
  playPause: ['Space'],
  seekBack: ['ArrowLeft'],
  seekForward: ['ArrowRight'],
  prevCue: ['KeyA', 'Comma'],
  nextCue: ['KeyD', 'Period'],
  replayCue: ['KeyS'],
  loopCue: ['KeyR'],
  autoPause: ['KeyQ'],
  cycleSubMode: ['KeyC'],
  subOffsetMinus: ['KeyZ'],
  subOffsetPlus: ['KeyX'],
  prevEpisode: ['BracketLeft'],
  nextEpisode: ['BracketRight'],
  volumeUp: ['ArrowUp'],
  volumeDown: ['ArrowDown'],
  mute: ['KeyM'],
  fullscreen: ['KeyF'],
  toggleExplorer: ['Ctrl+KeyB'],
  toggleCompanion: ['Ctrl+Backslash'],
  openSettings: ['Ctrl+Comma'],
  toggleHiddenFiles: ['Ctrl+Shift+KeyH'],
};

export const KEYBINDING_PRESETS: Record<
  'standard' | 'subtitle-first',
  {
    id: 'standard' | 'subtitle-first';
    name: string;
    description: string;
    overrides: Partial<KeybindingsMap>;
  }
> = {
  standard: {
    id: 'standard',
    name: '常规播放器（推荐）',
    description: '← / → 按秒进退（长按倍速），A / D 或 < / > 精准切上下句台词',
    overrides: {
      seekBack: ['ArrowLeft'],
      seekForward: ['ArrowRight'],
      prevCue: ['KeyA', 'Comma'],
      nextCue: ['KeyD', 'Period'],
    },
  },
  'subtitle-first': {
    id: 'subtitle-first',
    name: '精听台词优先',
    description: '← / → 直接跳上一句 / 下一句台词，< / > 按秒快退快进',
    overrides: {
      prevCue: ['ArrowLeft', 'KeyA'],
      nextCue: ['ArrowRight', 'KeyD'],
      seekBack: ['Comma'],
      seekForward: ['Period'],
    },
  },
};

export interface UserPrefs {
  darkMode: boolean;
  explorerRoot: string | null;
  selectedModel: string;
  includeFrameByDefault: boolean;
  seekStepSec: number;
  holdSpeedRate: number;
  subOffsetStepSec: number;
  autoPauseOnSelect: boolean;
  explorerSortMode: ExplorerSortMode;
  explorerSortDir: ExplorerSortDir;
  /** Per-directory manual ordering stored as ordered entry names */
  manualOrderByDir: Record<string, string[]>;
  keybindings: KeybindingsMap;
  /** Per-video subtitle timing offset (seconds) */
  subOffsets: Record<string, number>;
  /** Auto-start embedded LAN companion server when SubLens desktop launches */
  lanAutoStart: boolean;
  /** Persistent TCP port for LAN companion server */
  lanPort: number;
  /** Active AI companion engine preference (`auto` detects agy -> codex -> claude -> openai-compat) */
  aiProvider: AiProviderId;
  /** OpenAI-compatible API endpoint (e.g. DeepSeek / Gemini / OpenRouter / Ollama) */
  aiApiBaseUrl: string;
  /** OpenAI-compatible API Key (stored only in local PC prefs.json, never exposed over LAN) */
  aiApiKey: string;
  /** Model ID for OpenAI-compatible API */
  aiApiModel: string;
}

export const DEFAULT_PREFS: UserPrefs = {
  darkMode: true,
  explorerRoot: null,
  selectedModel: '',
  includeFrameByDefault: false,
  seekStepSec: 5,
  holdSpeedRate: 3.0,
  subOffsetStepSec: 0.5,
  autoPauseOnSelect: true,
  explorerSortMode: 'name',
  explorerSortDir: 'asc',
  manualOrderByDir: {},
  keybindings: { ...DEFAULT_KEYBINDINGS },
  subOffsets: {},
  lanAutoStart: true,
  lanPort: 17420,
  aiProvider: 'auto',
  aiApiBaseUrl: '',
  aiApiKey: '',
  aiApiModel: '',
};

export function cloneDefaultKeybindings(): KeybindingsMap {
  const out = {} as KeybindingsMap;
  for (const k of Object.keys(DEFAULT_KEYBINDINGS) as KeybindingActionId[]) {
    out[k] = [...DEFAULT_KEYBINDINGS[k]];
  }
  return out;
}

export function mergePrefs(raw: unknown): UserPrefs {
  const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const kbRaw =
    obj.keybindings && typeof obj.keybindings === 'object'
      ? (obj.keybindings as Record<string, unknown>)
      : {};
  const keybindings = cloneDefaultKeybindings();
  for (const id of Object.keys(DEFAULT_KEYBINDINGS) as KeybindingActionId[]) {
    const val = kbRaw[id];
    if (Array.isArray(val)) {
      const cleaned = val.filter((x): x is string => typeof x === 'string' && x.length > 0);
      keybindings[id] = cleaned;
    }
  }

  const sortModes: ExplorerSortMode[] = [
    'name',
    'recent-watch',
    'modified',
    'progress',
    'manual',
  ];
  const sortMode = sortModes.includes(obj.explorerSortMode as ExplorerSortMode)
    ? (obj.explorerSortMode as ExplorerSortMode)
    : DEFAULT_PREFS.explorerSortMode;

  const sortDir: ExplorerSortDir =
    obj.explorerSortDir === 'desc' ? 'desc' : 'asc';

  const manualOrderByDir: Record<string, string[]> = {};
  if (obj.manualOrderByDir && typeof obj.manualOrderByDir === 'object') {
    for (const [k, v] of Object.entries(obj.manualOrderByDir as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        manualOrderByDir[k] = v.filter((x): x is string => typeof x === 'string');
      }
    }
  }

  const subOffsets: Record<string, number> = {};
  if (obj.subOffsets && typeof obj.subOffsets === 'object') {
    for (const [k, v] of Object.entries(obj.subOffsets as Record<string, unknown>)) {
      if (typeof v === 'number' && Number.isFinite(v)) {
        subOffsets[k] = Math.round(v * 10) / 10;
      }
    }
  }

  return {
    darkMode: typeof obj.darkMode === 'boolean' ? obj.darkMode : DEFAULT_PREFS.darkMode,
    explorerRoot:
      typeof obj.explorerRoot === 'string' && obj.explorerRoot.trim()
        ? obj.explorerRoot
        : null,
    selectedModel:
      typeof obj.selectedModel === 'string' && obj.selectedModel.trim()
        ? obj.selectedModel
        : DEFAULT_PREFS.selectedModel,
    includeFrameByDefault:
      typeof obj.includeFrameByDefault === 'boolean'
        ? obj.includeFrameByDefault
        : DEFAULT_PREFS.includeFrameByDefault,
    seekStepSec:
      typeof obj.seekStepSec === 'number' && obj.seekStepSec >= 1 && obj.seekStepSec <= 30
        ? obj.seekStepSec
        : DEFAULT_PREFS.seekStepSec,
    holdSpeedRate:
      typeof obj.holdSpeedRate === 'number' && obj.holdSpeedRate >= 1.5 && obj.holdSpeedRate <= 4
        ? obj.holdSpeedRate
        : DEFAULT_PREFS.holdSpeedRate,
    subOffsetStepSec:
      typeof obj.subOffsetStepSec === 'number' &&
      obj.subOffsetStepSec >= 0.1 &&
      obj.subOffsetStepSec <= 2
        ? Math.round(obj.subOffsetStepSec * 10) / 10
        : DEFAULT_PREFS.subOffsetStepSec,
    autoPauseOnSelect:
      typeof obj.autoPauseOnSelect === 'boolean'
        ? obj.autoPauseOnSelect
        : DEFAULT_PREFS.autoPauseOnSelect,
    explorerSortMode: sortMode,
    explorerSortDir: sortDir,
    manualOrderByDir,
    keybindings,
    subOffsets,
    lanAutoStart:
      typeof obj.lanAutoStart === 'boolean'
        ? obj.lanAutoStart
        : DEFAULT_PREFS.lanAutoStart,
    lanPort:
      typeof obj.lanPort === 'number' && obj.lanPort >= 1024 && obj.lanPort <= 65535
        ? Math.round(obj.lanPort)
        : DEFAULT_PREFS.lanPort,
    aiProvider: (
      ['auto', 'agy', 'codex', 'claude', 'openai-compat'] as AiProviderId[]
    ).includes(obj.aiProvider as AiProviderId)
      ? (obj.aiProvider as AiProviderId)
      : DEFAULT_PREFS.aiProvider,
    aiApiBaseUrl:
      typeof obj.aiApiBaseUrl === 'string' ? obj.aiApiBaseUrl.trim() : '',
    aiApiKey: typeof obj.aiApiKey === 'string' ? obj.aiApiKey.trim() : '',
    aiApiModel: typeof obj.aiApiModel === 'string' ? obj.aiApiModel.trim() : '',
  };
}

/** One-time best-effort migration from legacy browser localStorage when prefs.json is empty. */
export function readLegacyLocalStoragePrefs(): Partial<UserPrefs> {
  if (typeof window === 'undefined') return {};
  const out: Partial<UserPrefs> = {};
  try {
    const root = localStorage.getItem('sublens:explorer-root');
    if (root) out.explorerRoot = root;
    const dark = localStorage.getItem('sublens:anthropic:dark');
    if (dark === '1') out.darkMode = true;
    else if (dark === '0') out.darkMode = false;
    const model = localStorage.getItem('sublens:selected-model');
    if (model) out.selectedModel = model;
    const rawOffsets = localStorage.getItem('sublens:sub-offsets');
    if (rawOffsets) {
      const parsed = JSON.parse(rawOffsets) as Record<string, number>;
      if (parsed && typeof parsed === 'object') {
        out.subOffsets = parsed;
      }
    }
  } catch {
    // Ignore storage read errors
  }
  return out;
}

const MODIFIER_CODES = new Set([
  'ControlLeft',
  'ControlRight',
  'ShiftLeft',
  'ShiftRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
]);

/** Converts a KeyboardEvent into a normalized key combo string like `ArrowLeft`, `Comma`, `Ctrl+KeyB`. */
export function eventToKeyCombo(
  e: KeyboardEvent,
  options?: { ignoreShift?: boolean },
): string | null {
  if (!e.code || MODIFIER_CODES.has(e.code)) return null;
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('Ctrl');
  if (e.altKey) parts.push('Alt');
  if (e.shiftKey && !options?.ignoreShift) parts.push('Shift');
  parts.push(e.code);
  return parts.join('+');
}

const CODE_DISPLAY_MAP: Record<string, string> = {
  Space: 'Space',
  ArrowLeft: '←',
  ArrowRight: '→',
  ArrowUp: '↑',
  ArrowDown: '↓',
  Comma: '< (,)',
  Period: '> (.)',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Slash: '/',
  Minus: '-',
  Equal: '=',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
};

export function formatKeyCombo(combo: string): string {
  const parts = combo.split('+');
  return parts
    .map((p) => {
      if (p === 'Ctrl' || p === 'Shift' || p === 'Alt') return p;
      if (CODE_DISPLAY_MAP[p]) return CODE_DISPLAY_MAP[p];
      if (p.startsWith('Key') && p.length === 4) return p.slice(3);
      if (p.startsWith('Digit') && p.length === 6) return p.slice(5);
      return p;
    })
    .join(' + ');
}

export function keybindingsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  return a.every((v, i) => v === b[i]);
}
