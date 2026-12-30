import type {
  AgyModelInfo,
  CompanionMessage,
  DictEntry,
  DirEntryItem,
  HistoryEntry,
  MediaInfo,
  SavedNote,
  SubtitleCue,
} from './types';

/**
 * Rich, realistic browser-only preview fixture (active ONLY when !isTauriRuntime()).
 * Lets AI agents and developers visually inspect & interact with any UI Shell in a regular
 * browser at http://localhost:1420/ with zero impact on the real Tauri desktop runtime.
 */

// Crisp 16:9 stylized cinema frame SVG data URL for browser preview
const PREVIEW_FRAME_SVG = `data:image/svg+xml;utf8,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0.8" y2="1">
        <stop offset="0%" stop-color="#0f172a"/>
        <stop offset="48%" stop-color="#1e293b"/>
        <stop offset="100%" stop-color="#312e81"/>
      </linearGradient>
      <radialGradient id="glow" cx="72%" cy="32%" r="42%">
        <stop offset="0%" stop-color="#f59e0b" stop-opacity="0.45"/>
        <stop offset="55%" stop-color="#ec4899" stop-opacity="0.14"/>
        <stop offset="100%" stop-color="#0f172a" stop-opacity="0"/>
      </radialGradient>
    </defs>
    <rect width="1280" height="720" fill="url(#sky)"/>
    <rect width="1280" height="720" fill="url(#glow)"/>
    <circle cx="920" cy="230" r="78" fill="#fef3c7" opacity="0.88"/>
    <path d="M0 540 L210 430 L420 510 L680 390 L980 485 L1280 410 L1280 720 L0 720 Z" fill="#0b1020" opacity="0.88"/>
    <path d="M0 600 L310 520 L610 590 L930 515 L1280 570 L1280 720 L0 720 Z" fill="#070a14"/>
    <rect x="48" y="42" width="210" height="32" rx="8" fill="#000" fill-opacity="0.45"/>
    <text x="64" y="63" fill="#e2e8f0" font-family="sans-serif" font-size="14" opacity="0.85">WEB PREVIEW · 4K HDR</text>
  </svg>`,
)}`;

export const PREVIEW_FRAME_URL = PREVIEW_FRAME_SVG;

export const PREVIEW_MEDIA: MediaInfo = {
  filePath: 'C:\\Media\\SampleAnime\\[SampleGroup][Sample Anime][01][1080P].mkv',
  fileName: '[SampleGroup][Sample Anime][01][1080P].mkv',
  title: 'Sample Anime',
  episode: 1,
  episodeKey: 'sample_anime::E01',
  durationSec: 1420,
  videoWidth: 1920,
  videoHeight: 1080,
};

export const PREVIEW_CUES: SubtitleCue[] = [
  {
    id: 'cue-0',
    index: 0,
    startSec: 238,
    endSec: 242.5,
    lang: 'ja',
    primaryText: '放課後のファミレスって、ちょっと特別だよね。',
    secondaryText: '放学后的家庭餐厅，总觉得有点特别呢。',
    tokens: [
      {
        id: 'cue-0-t0',
        index: 0,
        surface: '放課後',
        lemma: '放課後',
        pos: '名詞',
        ruby: [{ text: '放課後', reading: 'ほうかご' }],
        selectable: true,
      },
      { id: 'cue-0-t1', index: 1, surface: 'の', lemma: 'の', pos: '助詞', selectable: true },
      { id: 'cue-0-t2', index: 2, surface: 'ファミレス', lemma: 'ファミレス', pos: '名詞', selectable: true },
      { id: 'cue-0-t3', index: 3, surface: 'って、', selectable: false },
      { id: 'cue-0-t4', index: 4, surface: 'ちょっと', lemma: 'ちょっと', pos: '副詞', selectable: true },
      {
        id: 'cue-0-t5',
        index: 5,
        surface: '特別',
        lemma: '特別',
        pos: '名詞',
        ruby: [{ text: '特別', reading: 'とくべつ' }],
        selectable: true,
      },
      { id: 'cue-0-t6', index: 6, surface: 'だよね。', selectable: false },
    ],
  },
  {
    id: 'cue-1',
    index: 1,
    startSec: 243,
    endSec: 248.2,
    lang: 'ja',
    primaryText: '幼馴染って、どうしていつも負けヒロインになるんだろう。',
    secondaryText: '青梅竹马为什么总是会变成败犬女主呢？',
    tokens: [
      {
        id: 'cue-1-t0',
        index: 0,
        surface: '幼馴染',
        lemma: '幼馴染',
        pos: '名詞',
        ruby: [{ text: '幼馴染', reading: 'おさななじみ' }],
        selectable: true,
      },
      { id: 'cue-1-t1', index: 1, surface: 'って、', selectable: false },
      { id: 'cue-1-t2', index: 2, surface: 'どうして', lemma: 'どうして', pos: '副詞', selectable: true },
      { id: 'cue-1-t3', index: 3, surface: 'いつも', lemma: 'いつも', pos: '副詞', selectable: true },
      {
        id: 'cue-1-t4',
        index: 4,
        surface: '負け',
        lemma: '負ける',
        pos: '動詞',
        ruby: [
          { text: '負', reading: 'ま' },
          { text: 'け' },
        ],
        selectable: true,
      },
      { id: 'cue-1-t5', index: 5, surface: 'ヒロイン', lemma: 'ヒロイン', pos: '名詞', selectable: true },
      { id: 'cue-1-t6', index: 6, surface: 'になるんだろう。', selectable: false },
    ],
  },
  {
    id: 'cue-2',
    index: 2,
    startSec: 249,
    endSec: 253.5,
    lang: 'en',
    primaryText: "Anyway, that's how I escaped from space prison!",
    secondaryText: '总之，我就是这么从太空监狱里逃出来的！',
    tokens: [
      { id: 'cue-2-t0', index: 0, surface: 'Anyway', selectable: true },
      { id: 'cue-2-t1', index: 1, surface: ', ', selectable: false },
      { id: 'cue-2-t2', index: 2, surface: "that's", selectable: true },
      { id: 'cue-2-t3', index: 3, surface: ' ', selectable: false },
      { id: 'cue-2-t4', index: 4, surface: 'how', selectable: true },
      { id: 'cue-2-t5', index: 5, surface: ' ', selectable: false },
      { id: 'cue-2-t6', index: 6, surface: 'I', selectable: true },
      { id: 'cue-2-t7', index: 7, surface: ' ', selectable: false },
      { id: 'cue-2-t8', index: 8, surface: 'escaped', lemma: 'escape', selectable: true },
      { id: 'cue-2-t9', index: 9, surface: ' ', selectable: false },
      { id: 'cue-2-t10', index: 10, surface: 'from', selectable: true },
      { id: 'cue-2-t11', index: 11, surface: ' ', selectable: false },
      { id: 'cue-2-t12', index: 12, surface: 'space', selectable: true },
      { id: 'cue-2-t13', index: 13, surface: ' ', selectable: false },
      { id: 'cue-2-t14', index: 14, surface: 'prison', selectable: true },
      { id: 'cue-2-t15', index: 15, surface: '!', selectable: false },
    ],
  },
];

export const PREVIEW_DICT: Record<string, DictEntry> = {
  幼馴染: {
    headword: '幼馴染',
    reading: 'おさななじみ',
    pos: 'n',
    meaning: 'childhood friend; friend from infancy; playmate',
    source: 'JMdict',
  },
  負ける: {
    headword: '負ける',
    reading: 'まける',
    pos: 'v1, vi',
    meaning: 'to lose; to be defeated / to succumb; to give in',
    source: 'JMdict',
  },
  放課後: {
    headword: '放課後',
    reading: 'ほうかご',
    pos: 'n',
    meaning: 'after school',
    source: 'JMdict',
  },
  escaped: {
    headword: 'escape',
    phonetic: "ɪ'skeɪp",
    pos: 'cet4 toefl',
    meaning: 'n. 逃亡, 避难设备, 逃避\nv. 逃脱, 避开, 溜走',
    source: 'ECDICT',
  },
};

export const PREVIEW_MODELS: AgyModelInfo[] = [
  { id: 'gemini-2.5-pro-high', label: 'Gemini 2.5 Pro (High)' },
  { id: 'gemini-2.5-pro-medium', label: 'Gemini 2.5 Pro (Medium)' },
  { id: 'gemini-2.5-flash-low', label: 'Gemini 2.5 Flash (Low)' },
  { id: 'gemini-2.5-flash-medium', label: 'Gemini 2.5 Flash (Medium)' },
  { id: 'claude-sonnet-4-medium', label: 'Claude Sonnet 4 (Medium)' },
  { id: 'claude-sonnet-4-high', label: 'Claude Sonnet 4 (High)' },
  { id: 'deepseek-chat', label: 'DeepSeek Chat' },
];

export const PREVIEW_MESSAGES: CompanionMessage[] = [
  {
    id: 'preview-u-1',
    role: 'user',
    content: '语境释义：「幼馴染」',
    createdAt: Date.now() - 60_000,
    timestampSec: 245,
    selectedText: '幼馴染',
    attachedFrameUrl: PREVIEW_FRAME_SVG,
  },
  {
    id: 'preview-a-1',
    role: 'assistant',
    content:
      '**幼馴染（おさななじみ）** 就是中文里的「青梅竹马」。\n\n在这句台词里带着一点自嘲和吐槽的语气：日漫恋爱喜剧里有个经典套路——青梅竹马虽然认识最早、相处最自然，但往往容易输给半路杀出来的“天降系”角色，也就是后面提到的 **負けヒロイン（败犬女主）**。',
    blocks: [
      {
        type: 'text',
        stepIndex: 1,
        content: '我先看一眼当前画面并确认一下这部作品里的语境。',
      },
      {
        type: 'tool',
        stepIndex: 2,
        stepKind: 'tool',
        state: 'done',
        toolName: 'read_file',
        summary: '查看当前视频帧截图',
        detail: 'C:\\Media\\.sublens\\frames\\frame_245.jpg',
        durationSec: 0.4,
      },
      {
        type: 'tool',
        stepIndex: 3,
        stepKind: 'tool',
        state: 'done',
        toolName: 'search_web',
        summary: '联网搜索「幼馴染 負けヒロイン」',
        detail: 'query: 幼馴染 負けヒロイン',
        durationSec: 1.1,
      },
      {
        type: 'text',
        stepIndex: 4,
        content:
          '**幼馴染（おさななじみ）** 就是中文里的「青梅竹马」。\n\n在这句台词里带着一点自嘲和吐槽的语气：日漫恋爱喜剧里有个经典套路——青梅竹马虽然认识最早、相处最自然，但往往容易输给半路杀出来的“天降系”角色，也就是后面提到的 **負けヒロイン（败犬女主）**。',
      },
    ],
    createdAt: Date.now() - 55_000,
    model: 'gemini-2.5-flash-low',
    durationSec: 2.4,
    thinkingTokens: 52,
  },
];

export const PREVIEW_EXPLORER_ROOT = 'C:\\Media';

export const PREVIEW_EXPLORER_CACHE: Record<string, DirEntryItem[]> = {
  'C:\\Media': [
    { path: 'C:\\Media\\SampleAnime', name: 'SampleAnime', kind: 'dir' },
    { path: 'C:\\Media\\TVShows', name: 'TVShows', kind: 'dir' },
    { path: 'C:\\Media\\Movies', name: 'Movies', kind: 'dir' },
  ],
  'C:\\Media\\SampleAnime': [
    {
      path: PREVIEW_MEDIA.filePath,
      name: PREVIEW_MEDIA.fileName,
      kind: 'video',
    },
    {
      path: 'C:\\Media\\SampleAnime\\[SampleGroup][Sample Anime][01].scjp.ass',
      name: '[SampleGroup][Sample Anime][01].scjp.ass',
      kind: 'subtitle',
    },
    {
      path: 'C:\\Media\\SampleAnime\\ClassicShow.S01E01.mkv',
      name: 'ClassicShow.S01E01.mkv',
      kind: 'video',
    },
  ],
};

export const PREVIEW_HISTORY: HistoryEntry[] = [
  {
    mediaPath: PREVIEW_MEDIA.filePath,
    title: PREVIEW_MEDIA.title,
    episode: 1,
    lastPositionSec: 245,
    durationSec: 1420,
    updatedAt: Date.now(),
  },
  {
    mediaPath: 'C:\\Media\\SampleAnime\\ClassicShow.S01E01.mkv',
    title: 'ClassicShow',
    season: 1,
    episode: 1,
    lastPositionSec: 1380,
    durationSec: 1419,
    updatedAt: Date.now() - 3600_000,
  },
];

export const PREVIEW_NOTES: SavedNote[] = [
  {
    id: 'preview-note-1',
    mediaPath: PREVIEW_MEDIA.filePath,
    mediaTitle: PREVIEW_MEDIA.title,
    episode: 1,
    timestampSec: 243,
    selectedText: '幼馴染',
    lemma: '幼馴染',
    sentencePrimary: '幼馴染って、どうしていつも負けヒロインになるんだろう。',
    sentenceSecondary: '青梅竹马为什么总是会变成败犬女主呢？',
    aiSummary: '[JMdict] childhood friend; friend from infancy',
    frameImageUrl: PREVIEW_FRAME_SVG,
    createdAt: Date.now() - 50_000,
  },
];
