import type { MediaInfo } from './types';

/**
 * Parses common TV/Anime/Movie release filenames (e.g. Rick and Morty S01E02,
 * [DBD-Raws][Make Heroine][01], All About Lily Chou-Chou 2001) into clean metadata.
 */
export function parseMediaMeta(filePath: string, durationSec = 0): MediaInfo {
  const normalized = filePath.replace(/\\/g, '/');
  const fileName = normalized.split('/').pop() || filePath;
  const stem = fileName.replace(/\.[^.]+$/, '');

  let season: number | undefined;
  let episode: number | undefined;
  let title = stem;

  // Pattern 1: S01E02 / s1e2
  const seMatch = stem.match(/(?:^|[\s._\-[])S(\d{1,2})E(\d{1,3})(?:$|[\s._\-\]])/i);
  if (seMatch) {
    season = Number(seMatch[1]);
    episode = Number(seMatch[2]);
    title = stem.slice(0, seMatch.index ?? stem.length);
  } else {
    // Pattern 2: Anime brackets e.g. [DBD-Raws][Title][01][1080P] or [Group] Title [12]
    const bracketEp = stem.match(/\[(\d{2,3})(?:v\d)?\]/);
    const dashEp = stem.match(/\s-\s(\d{2,3})(?:v\d)?(?:\s|\[|\(|$)/);
    if (bracketEp) {
      episode = Number(bracketEp[1]);
      title = stem.slice(0, bracketEp.index ?? stem.length);
    } else if (dashEp) {
      episode = Number(dashEp[1]);
      title = stem.slice(0, dashEp.index ?? stem.length);
    }
  }

  // Handle bracket-style anime titles like [DBD-Raws][Make Heroine ga Oosugiru!]
  const bracketGroups = [...title.matchAll(/\[([^\]]+)\]/g)].map((m) =>
    m[1].trim(),
  );
  const nonBracketText = title.replace(/\[[^\]]*\]/g, '').trim();
  if (nonBracketText.length === 0 && bracketGroups.length >= 2) {
    // First bracket is usually release group, second is actual title
    title = bracketGroups[1];
  } else if (nonBracketText.length === 0 && bracketGroups.length === 1) {
    title = bracketGroups[0];
  } else {
    // Strip only leading release-group bracket(s) when followed by plain title text
    title = title
      .replace(/^\s*\[[^\]]+\]\s*/, '')
      .replace(/\[[^\]]*\]/g, ' ');
  }

  title = title
    .replace(/\((?:19|20)\d{2}\)/g, ' ')
    .replace(/\b(?:2160p|1080p|720p|4K|UHD|BluRay|BDRip|WEB-DL|WEBRip|HEVC|x265|x264|10bit|Hi10p|HDR|DV|FLAC|AAC|DTS|OPUS)\b.*$/i, '')
    .replace(/[._]+/g, ' ')
    .replace(/[-–—\s]+$/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (!title) {
    title = stem;
  }

  const epTag =
    season !== undefined && episode !== undefined
      ? `S${String(season).padStart(2, '0')}E${String(episode).padStart(2, '0')}`
      : episode !== undefined
        ? `E${String(episode).padStart(2, '0')}`
        : 'MOVIE';

  const episodeKey = `${title.toLowerCase().replace(/\s+/g, '_')}::${epTag}`;

  return {
    filePath,
    fileName,
    title,
    season,
    episode,
    episodeKey,
    durationSec,
  };
}

export function formatTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
