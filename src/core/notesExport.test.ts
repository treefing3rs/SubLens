import { describe, expect, it } from 'vitest';
import {
  filterNotesByQuery,
  formatNotesAsAnkiTsv,
  formatNotesAsMarkdown,
} from './notesExport';
import type { SavedNote } from './types';

const SAMPLE_NOTES: SavedNote[] = [
  {
    id: 'n1',
    mediaPath: 'C:\\Media\\Sample\\ep01.mkv',
    mediaTitle: 'K-On!',
    season: 1,
    episode: 1,
    timestampSec: 262,
    selectedText: '部活',
    lemma: '部活',
    sentencePrimary: '部活やってないだけでニート！？',
    sentenceSecondary: '只是没参加社团活动就算尼特族了吗！？',
    aiSummary: '社团活动（部活動的简称）\n常用于日本校园语境\t口语高频',
    createdAt: 1700000000000,
  },
  {
    id: 'n2',
    mediaPath: 'C:\\Media\\Sample\\ep02.mkv',
    mediaTitle: 'Rick and Morty',
    season: 4,
    episode: 1,
    timestampSec: 95,
    selectedText: 'wubba',
    lemma: 'wubba',
    sentencePrimary: 'For starters, I just need to get there.',
    sentenceSecondary: '首先我得先到那儿。',
    createdAt: 1700000001000,
  },
];

describe('notesExport', () => {
  it('formats Markdown with source tag, sentence, and AI notes', () => {
    const md = formatNotesAsMarkdown(SAMPLE_NOTES);
    expect(md).toContain('## 部活');
    expect(md).toContain('K-On! S01E01 @ 04:22');
    expect(md).toContain('部活やってないだけでニート！？');
    expect(md).toContain('共收录 **2** 条');
  });

  it('formats Anki TSV with official headers and escapes tabs/newlines cleanly', () => {
    const tsv = formatNotesAsAnkiTsv(SAMPLE_NOTES);
    const lines = tsv.trim().split('\n');
    expect(lines[0]).toBe('#separator:tab');
    expect(lines[1]).toBe('#html:true');
    expect(lines[2]).toContain('#columns:Expression\tLemma');
    // Each data row must have strictly 6 tab-separated columns (5 tabs)
    const row1Cols = lines[3].split('\t');
    expect(row1Cols).toHaveLength(6);
    expect(row1Cols[0]).toBe('部活');
    expect(row1Cols[4]).toContain('<br>');
    expect(row1Cols[4]).not.toContain('\n');
  });

  it('filters notes across word, sentence, translation, summary, and title', () => {
    expect(filterNotesByQuery(SAMPLE_NOTES, '社团')).toHaveLength(1);
    expect(filterNotesByQuery(SAMPLE_NOTES, 'rick')).toHaveLength(1);
    expect(filterNotesByQuery(SAMPLE_NOTES, '   ')).toHaveLength(2);
  });
});
