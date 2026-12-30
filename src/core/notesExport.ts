import { formatTime } from './mediaMeta';
import { isTauriRuntime, pickSaveExportFile, tauriApi } from './tauriBridge';
import type { SavedNote } from './types';

function formatSourceTag(note: SavedNote): string {
  const ep =
    note.season !== undefined && note.episode !== undefined
      ? ` S${String(note.season).padStart(2, '0')}E${String(note.episode).padStart(2, '0')}`
      : note.episode !== undefined
        ? ` E${String(note.episode).padStart(2, '0')}`
        : '';
  return `${note.mediaTitle}${ep} @ ${formatTime(note.timestampSec)}`;
}

function sanitizeTsvField(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .replace(/\r\n/g, '\n')
    .replace(/\t/g, ' ')
    .replace(/\n+/g, '<br>')
    .trim();
}

/**
 * Exports notes into clean editorial Markdown suitable for Notion, Obsidian, or reading review.
 */
export function formatNotesAsMarkdown(notes: SavedNote[]): string {
  const dateStr = new Date().toISOString().slice(0, 10);
  const lines: string[] = [
    `# SubLens 生词与金句笔记 (${dateStr})`,
    '',
    `> 共收录 **${notes.length}** 条观影精读笔记`,
    '',
  ];

  for (const n of notes) {
    const lemmaPart =
      n.lemma && n.lemma !== n.selectedText ? `（原型：${n.lemma}）` : '';
    lines.push(`## ${n.selectedText}${lemmaPart}`);
    lines.push(`- **出处**：${formatSourceTag(n)}`);
    if (n.sentencePrimary) {
      lines.push(`- **原句**：${n.sentencePrimary}`);
    }
    if (n.sentenceSecondary) {
      lines.push(`- **译文**：${n.sentenceSecondary}`);
    }
    if (n.aiSummary) {
      lines.push(`- **释义 / 笔记**：${n.aiSummary.replace(/\r?\n/g, ' ')}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

/**
 * Exports notes into standard Anki 2.1.54+ self-describing Tab-Separated Values (.tsv).
 * Users can import directly via Anki -> File -> Import and map columns freely to ANY personal card template.
 */
export function formatNotesAsAnkiTsv(notes: SavedNote[]): string {
  const lines: string[] = [
    '#separator:tab',
    '#html:true',
    '#columns:Expression\tLemma\tSentence\tTranslation\tNotes\tSource',
  ];

  for (const n of notes) {
    const row = [
      sanitizeTsvField(n.selectedText),
      sanitizeTsvField(n.lemma && n.lemma !== n.selectedText ? n.lemma : ''),
      sanitizeTsvField(n.sentencePrimary),
      sanitizeTsvField(n.sentenceSecondary),
      sanitizeTsvField(n.aiSummary),
      sanitizeTsvField(formatSourceTag(n)),
    ];
    lines.push(row.join('\t'));
  }

  return `${lines.join('\n')}\n`;
}

export function filterNotesByQuery(notes: SavedNote[], query: string): SavedNote[] {
  const q = query.trim().toLowerCase();
  if (!q) return notes;
  return notes.filter(
    (n) =>
      n.selectedText.toLowerCase().includes(q) ||
      (n.lemma?.toLowerCase().includes(q) ?? false) ||
      n.sentencePrimary.toLowerCase().includes(q) ||
      (n.sentenceSecondary?.toLowerCase().includes(q) ?? false) ||
      (n.aiSummary?.toLowerCase().includes(q) ?? false) ||
      n.mediaTitle.toLowerCase().includes(q),
  );
}

export async function saveExportedNotes(
  notes: SavedNote[],
  format: 'markdown' | 'anki-tsv',
): Promise<{ saved: boolean; path?: string }> {
  if (notes.length === 0) return { saved: false };
  const dateTag = new Date().toISOString().slice(0, 10);
  const content =
    format === 'markdown'
      ? formatNotesAsMarkdown(notes)
      : formatNotesAsAnkiTsv(notes);
  const ext = format === 'markdown' ? 'md' : 'tsv';
  const defaultName =
    format === 'markdown'
      ? `SubLens-Notes-${dateTag}.md`
      : `SubLens-Anki-${dateTag}.tsv`;
  const filterName =
    format === 'markdown' ? 'Markdown 笔记' : 'Anki 导入表格 (TSV)';

  if (isTauriRuntime()) {
    const targetPath = await pickSaveExportFile(defaultName, filterName, ext);
    if (!targetPath) return { saved: false };
    await tauriApi.fsWriteTextExport(targetPath, content);
    return { saved: true, path: targetPath };
  }

  // Browser fallback (Preview / Mobile Safari)
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = defaultName;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  return { saved: true, path: defaultName };
}
