import type { SubtitleCue, SubtitleToken } from './types';

const HIRAGANA_KATAKANA_RE = /[\u3040-\u309F\u30A0-\u30FF]/;
const CJK_HAN_RE = /[\u4E00-\u9FFF]/;
const LATIN_WORD_RE = /[A-Za-z]/;

const IGNORED_ASS_STYLES = /^(工作表|staff|op|ed|opjp|opcn|edjp|edcn|title|sign|signs|screen|comment|note|credits|logo|watermark)/i;

interface RawEntry {
  startSec: number;
  endSec: number;
  lines: string[];
  style?: string;
}

function parseSrtTime(raw: string): number {
  const m = raw.trim().match(/(\d+):(\d{2}):(\d{2})[,.](\d{1,3})/);
  if (!m) return 0;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const s = Number(m[3]);
  const ms = Number(m[4].padEnd(3, '0'));
  return h * 3600 + min * 60 + s + ms / 1000;
}

function parseAssTime(raw: string): number {
  const m = raw.trim().match(/(\d+):(\d{2}):(\d{2})\.(\d{1,3})/);
  if (!m) return 0;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const s = Number(m[3]);
  // ASS uses centiseconds (2 digits)
  const frac = m[4].length === 2 ? Number(m[4]) * 10 : Number(m[4].padEnd(3, '0'));
  return h * 3600 + min * 60 + s + frac / 1000;
}

function cleanAssText(raw: string): string[] {
  // Skip vector drawing lines like {\p1}m 0 0 l 100 100
  if (/\{\\[^}]*\\p[1-9]/.test(raw)) {
    return [];
  }
  const normalized = raw
    .replace(/\\h/g, ' ')
    .replace(/\{[^}]*\}/g, '')
    .replace(/\\N|\\n/g, '\n');

  return normalized
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function cleanSrtText(raw: string): string[] {
  const normalized = raw
    .replace(/<[^>]+>/g, '')
    .replace(/\{[^}]*\}/g, '');

  return normalized
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function classifyLine(line: string): 'ja' | 'en' | 'zh' | 'other' {
  if (HIRAGANA_KATAKANA_RE.test(line)) return 'ja';
  const latinCount = (line.match(/[A-Za-z]/g) || []).length;
  const hanCount = (line.match(/[\u4E00-\u9FFF]/g) || []).length;
  if (latinCount >= hanCount * 2 && latinCount >= 2) return 'en';
  if (hanCount > 0) return 'zh';
  if (LATIN_WORD_RE.test(line)) return 'en';
  return 'other';
}

function splitBilingualLines(lines: string[]): {
  primaryText: string;
  secondaryText?: string;
  lang: 'ja' | 'en' | 'other';
} {
  if (lines.length === 0) {
    return { primaryText: '', lang: 'other' };
  }
  if (lines.length === 1) {
    const cls = classifyLine(lines[0]);
    return {
      primaryText: lines[0],
      lang: cls === 'ja' ? 'ja' : cls === 'en' ? 'en' : 'other',
    };
  }

  const jaLines: string[] = [];
  const enLines: string[] = [];
  const zhLines: string[] = [];
  const otherLines: string[] = [];

  for (const l of lines) {
    const cls = classifyLine(l);
    if (cls === 'ja') jaLines.push(l);
    else if (cls === 'en') enLines.push(l);
    else if (cls === 'zh') zhLines.push(l);
    else otherLines.push(l);
  }

  // Japanese + Chinese bilingual
  if (jaLines.length > 0 && zhLines.length > 0) {
    return {
      primaryText: [...jaLines, ...otherLines].join(' '),
      secondaryText: zhLines.join(' '),
      lang: 'ja',
    };
  }
  // English + Chinese bilingual
  if (enLines.length > 0 && zhLines.length > 0) {
    return {
      primaryText: [...enLines, ...otherLines].join(' '),
      secondaryText: zhLines.join(' '),
      lang: 'en',
    };
  }
  // Pure Japanese multi-line
  if (jaLines.length > 0) {
    return { primaryText: lines.join(' '), lang: 'ja' };
  }
  // Pure English multi-line
  if (enLines.length > 0) {
    return { primaryText: lines.join(' '), lang: 'en' };
  }
  // Only Chinese or CJK without kana (could be pure kanji Japanese line or Chinese)
  if (zhLines.length > 0 && CJK_HAN_RE.test(lines[0])) {
    return { primaryText: lines.join(' '), lang: 'other' };
  }
  return { primaryText: lines.join(' '), lang: 'other' };
}

export function tokenizeEnglishOrFallback(cueId: string, text: string): SubtitleToken[] {
  // Split into words (including contractions like don't / sci-fi) vs spaces/punctuation
  const parts = text.match(/[A-Za-z0-9]+(?:['’\-][A-Za-z0-9]+)*|\s+|[^\sA-Za-z0-9]+/g) || [];
  return parts.map((surface, index) => ({
    id: `${cueId}-t${index}`,
    index,
    surface,
    selectable: /[A-Za-z0-9\u3040-\u30FF\u4E00-\u9FFF]/.test(surface),
  }));
}

function parseAssEntries(content: string): RawEntry[] {
  const lines = content.split(/\r?\n/);
  let inEvents = false;
  let formatFields: string[] = [];
  const entries: RawEntry[] = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (line.startsWith('[')) {
      inEvents = line.toLowerCase() === '[events]';
      continue;
    }
    if (!inEvents) continue;

    if (line.toLowerCase().startsWith('format:')) {
      formatFields = line
        .slice(7)
        .split(',')
        .map((f) => f.trim().toLowerCase());
      continue;
    }

    if (!line.toLowerCase().startsWith('dialogue:')) continue;
    const body = line.slice(9).trim();
    const fieldCount = formatFields.length || 10;
    const parts: string[] = [];
    let cursor = 0;
    for (let i = 0; i < fieldCount - 1; i++) {
      const comma = body.indexOf(',', cursor);
      if (comma === -1) break;
      parts.push(body.slice(cursor, comma).trim());
      cursor = comma + 1;
    }
    parts.push(body.slice(cursor));

    const startIdx = formatFields.indexOf('start');
    const endIdx = formatFields.indexOf('end');
    const styleIdx = formatFields.indexOf('style');
    const textIdx = formatFields.indexOf('text');

    const startRaw = parts[startIdx >= 0 ? startIdx : 1] || '';
    const endRaw = parts[endIdx >= 0 ? endIdx : 2] || '';
    const style = parts[styleIdx >= 0 ? styleIdx : 3] || '';
    const textRaw = parts[textIdx >= 0 ? textIdx : parts.length - 1] || '';

    if (IGNORED_ASS_STYLES.test(style)) continue;

    const startSec = parseAssTime(startRaw);
    const endSec = parseAssTime(endRaw);
    if (endSec <= startSec) continue;

    const cleaned = cleanAssText(textRaw);
    if (cleaned.length === 0) continue;

    entries.push({ startSec, endSec, lines: cleaned, style });
  }

  return entries;
}

function parseSrtEntries(content: string): RawEntry[] {
  const normalized = content.replace(/^\uFEFF/, '').replace(/^WEBVTT[^\n]*\n+/i, '');
  const blocks = normalized.split(/\r?\n\r?\n+/);
  const entries: RawEntry[] = [];

  for (const block of blocks) {
    const rawLines = block
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (rawLines.length < 2) continue;

    const timeLineIdx = rawLines.findIndex((l) => l.includes('-->'));
    if (timeLineIdx === -1) continue;

    const [startRaw, endRaw] = rawLines[timeLineIdx].split('-->');
    if (!startRaw || !endRaw) continue;

    const startSec = parseSrtTime(startRaw);
    const endSec = parseSrtTime(endRaw.trim().split(/\s+/)[0]);
    if (endSec <= startSec) continue;

    const textLines = cleanSrtText(rawLines.slice(timeLineIdx + 1).join('\n'));
    if (textLines.length === 0) continue;

    entries.push({ startSec, endSec, lines: textLines });
  }

  return entries;
}

/**
 * Merges duplicate/split bilingual entries that share nearly identical timestamps
 * (common in ASS files where JP/EN and ZH are separate Dialogue rows).
 */
function mergeSimultaneousEntries(entries: RawEntry[]): RawEntry[] {
  const sorted = [...entries].sort(
    (a, b) => a.startSec - b.startSec || a.endSec - b.endSec,
  );
  const merged: RawEntry[] = [];

  for (const item of sorted) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(prev.startSec - item.startSec) <= 0.15 &&
      Math.abs(prev.endSec - item.endSec) <= 0.35
    ) {
      for (const l of item.lines) {
        if (!prev.lines.includes(l)) {
          prev.lines.push(l);
        }
      }
      prev.endSec = Math.max(prev.endSec, item.endSec);
    } else {
      merged.push({ ...item, lines: [...item.lines] });
    }
  }
  return merged;
}

export function parseSubtitleContent(content: string, fileName: string): SubtitleCue[] {
  const lower = fileName.toLowerCase();
  const isAss =
    lower.endsWith('.ass') ||
    lower.endsWith('.ssa') ||
    /\[Script Info\]/i.test(content.slice(0, 600));

  const rawEntries = isAss ? parseAssEntries(content) : parseSrtEntries(content);
  const merged = mergeSimultaneousEntries(rawEntries);

  // Detect if file as a whole is Japanese (helps handle pure-kanji lines in JP tracks)
  const jaLineCount = merged.filter((e) =>
    e.lines.some((l) => HIRAGANA_KATAKANA_RE.test(l)),
  ).length;
  const isJapaneseFile = jaLineCount >= Math.max(3, merged.length * 0.12);

  return merged.map((entry, index) => {
    const id = `cue-${index}`;
    const split = splitBilingualLines(entry.lines);
    let lang = split.lang;
    if (lang === 'other' && isJapaneseFile && CJK_HAN_RE.test(split.primaryText)) {
      lang = 'ja';
    }

    return {
      id,
      index,
      startSec: entry.startSec,
      endSec: entry.endSec,
      primaryText: split.primaryText,
      secondaryText: split.secondaryText,
      tokens: tokenizeEnglishOrFallback(id, split.primaryText),
      lang,
    };
  });
}

/** Binary search for the active cue at `timeSec`. Returns -1 if none active. */
export function findActiveCueIndex(cues: SubtitleCue[], timeSec: number): number {
  let lo = 0;
  let hi = cues.length - 1;
  let candidate = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (cues[mid].startSec <= timeSec) {
      candidate = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidate !== -1 && timeSec <= cues[candidate].endSec + 0.08) {
    return candidate;
  }
  // Check nearby preceding cue in case of slight overlap
  if (candidate > 0 && timeSec <= cues[candidate - 1].endSec + 0.05) {
    return candidate - 1;
  }
  return -1;
}
