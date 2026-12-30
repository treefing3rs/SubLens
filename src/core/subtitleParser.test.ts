import { describe, expect, it } from 'vitest';
import { buildCompanionPrompt } from './contextBuilder';
import { parseMediaMeta } from './mediaMeta';
import { findActiveCueIndex, parseSubtitleContent } from './subtitleParser';

describe('parseMediaMeta', () => {
  it('parses TV show season and episode cleanly', () => {
    const m = parseMediaMeta(
      'C:\\Media\\TV\\Sample Show\\S01\\Sample Show (2020) - S01E02 - Pilot [Bluray-1080p][Opus 5.1][x265].mkv',
    );
    expect(m.title).toBe('Sample Show');
    expect(m.season).toBe(1);
    expect(m.episode).toBe(2);
    expect(m.episodeKey).toBe('sample_show::S01E02');
  });

  it('parses bracketed anime filenames', () => {
    const m = parseMediaMeta(
      '[SampleGroup][Sample Anime][01][1080P][BDRip][HEVC-10bit][FLACx2].mkv',
    );
    expect(m.title).toBe('Sample Anime');
    expect(m.episode).toBe(1);
    expect(m.episodeKey).toBe('sample_anime::E01');
  });
});

describe('parseSubtitleContent', () => {
  it('parses bilingual ASS, strips tags & credits, and splits target vs Chinese', () => {
    const ass = `[Script Info]
Title: Test
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.99,0:00:05.99,工作表,NTP,0,0,0,,{\\an8\\fs32}翻译: 测试组
Dialogue: 0,0:00:06.00,0:00:09.50,*Default,NTP,0,0,0,,总之我逃出太空监狱了\\N{\\fs38}Anyway, that's how I escaped from space prison!
Dialogue: 0,0:00:10.00,0:00:13.00,JP,,0,0,0,,今日はいい天気ですね
Dialogue: 0,0:00:10.00,0:00:13.00,ZH,,0,0,0,,今天天气真好呢
`;
    const cues = parseSubtitleContent(ass, 'ep01.en-zh.ass');
    expect(cues).toHaveLength(2);
    expect(cues[0].lang).toBe('en');
    expect(cues[0].primaryText).toBe("Anyway, that's how I escaped from space prison!");
    expect(cues[0].secondaryText).toBe('总之我逃出太空监狱了');
    expect(cues[0].tokens.some((t) => t.surface === "that's" && t.selectable)).toBe(true);

    expect(cues[1].lang).toBe('ja');
    expect(cues[1].primaryText).toBe('今日はいい天気ですね');
    expect(cues[1].secondaryText).toBe('今天天气真好呢');

    expect(findActiveCueIndex(cues, 7.2)).toBe(0);
    expect(findActiveCueIndex(cues, 11.0)).toBe(1);
    expect(findActiveCueIndex(cues, 9.7)).toBe(-1);
  });

  it('builds rich AI companion prompt with context window and optional frame', () => {
    const cues = parseSubtitleContent(
      `1\n00:00:01,000 --> 00:00:03,000\nWubba lubba dub dub!\n`,
      's01e01.srt',
    );
    const meta = parseMediaMeta('Rick.and.Morty.S01E01.mkv', 1320);
    const prompt = buildCompanionPrompt({
      media: meta,
      currentTimeSec: 2,
      cues,
      activeCueIndex: 0,
      selection: {
        cueId: cues[0].id,
        mode: 'phrase',
        startTokenIndex: 0,
        endTokenIndex: 4,
        selectedText: 'Wubba lubba dub dub',
      },
      presetId: 'culture-ref',
      framePath: 'C:\\frames\\f1.png',
    });
    expect(prompt).toContain('《Rick and Morty》 S01E01');
    expect(prompt).toContain('>>> [00:01] Wubba lubba dub dub!');
    expect(prompt).toContain('C:\\frames\\f1.png');
    expect(prompt).toContain('Wubba lubba dub dub');
  });
});
