import type React from 'react';

export type SubtitleDisplayMode = 'off' | 'target' | 'bilingual';
export type FuriganaMode = 'on' | 'hover' | 'off';
export type SubtitleRenderTrack = 'sublens' | 'mpv-native';

export interface MediaInfo {
  filePath: string;
  fileName: string;
  title: string;
  season?: number;
  episode?: number;
  episodeKey: string;
  durationSec: number;
  videoWidth?: number;
  videoHeight?: number;
}

export interface MediaTrack {
  id: number;
  type: 'audio' | 'sub';
  title?: string;
  lang?: string;
  external?: boolean;
  filePath?: string;
  selected: boolean;
}

export interface PlayerState {
  media: MediaInfo | null;
  isPlaying: boolean;
  currentTimeSec: number;
  durationSec: number;
  volume: number;
  muted: boolean;
  playbackRate: number;
  isFullscreen: boolean;
  pausedFrameUrl: string | null;
  audioTracks: MediaTrack[];
  subtitleTracks: MediaTrack[];
  error: string | null;
}

export interface RubySegment {
  text: string;
  reading?: string;
}

export interface SubtitleToken {
  id: string;
  index: number;
  surface: string;
  lemma?: string;
  pos?: string;
  ruby?: RubySegment[];
  selectable: boolean;
}

export interface SubtitleCue {
  id: string;
  index: number;
  startSec: number;
  endSec: number;
  primaryText: string;
  secondaryText?: string;
  tokens: SubtitleToken[];
  lang: 'ja' | 'en' | 'other';
}

export interface SubtitleCandidate {
  filePath: string;
  fileName: string;
  score: number;
}

export interface EmbeddedSubTrack {
  trackNumber: number;
  codec: string;
  lang?: string;
  name?: string;
}

export interface DirEntryItem {
  path: string;
  name: string;
  kind: 'dir' | 'video' | 'subtitle';
  modifiedMs?: number;
}

export interface DictEntry {
  headword: string;
  reading?: string;
  phonetic?: string;
  pos?: string;
  meaning: string;
  source: string;
}

export interface SubtitleSelection {
  cueId: string;
  mode: 'word' | 'phrase' | 'sentence';
  startTokenIndex: number;
  endTokenIndex: number;
  selectedText: string;
  lemma?: string;
  lang?: 'ja' | 'en' | 'other';
}

export interface AskPreset {
  id: string;
  label: string;
  description: string;
}

export interface AgyModelInfo {
  id: string;
  label: string;
}

export type ToolStepState = 'active' | 'done' | 'error';
export type StepKind = 'tool' | 'subagent' | 'checkpoint' | 'system';

export interface ToolStep {
  stepIndex: number;
  stepKind?: StepKind;
  state: ToolStepState;
  toolName: string;
  summary: string;
  detail?: string;
  durationSec?: number;
}

export type MessageBlock =
  | {
      type: 'text';
      stepIndex: number;
      content: string;
    }
  | {
      type: 'tool';
      stepIndex: number;
      stepKind?: StepKind;
      state: ToolStepState;
      toolName: string;
      summary: string;
      detail?: string;
      durationSec?: number;
    };

export interface CompanionMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** Ordered chronological blocks (text -> tool -> text) matching Antigravity native flow */
  blocks?: MessageBlock[];
  createdAt: number;
  startedAt?: number;
  model?: string;
  durationSec?: number;
  thinkingTokens?: number;
  toolSteps?: ToolStep[];
  cueId?: string;
  timestampSec?: number;
  selectedText?: string;
  attachedFramePath?: string;
  attachedFrameUrl?: string;
  isStreaming?: boolean;
  error?: string;
}

export interface SavedNote {
  id: string;
  mediaPath: string;
  mediaTitle: string;
  season?: number;
  episode?: number;
  timestampSec: number;
  selectedText: string;
  lemma?: string;
  sentencePrimary: string;
  sentenceSecondary?: string;
  aiSummary?: string;
  frameImagePath?: string;
  frameImageUrl?: string;
  createdAt: number;
}

export interface HistoryEntry {
  mediaPath: string;
  title: string;
  season?: number;
  episode?: number;
  lastPositionSec: number;
  durationSec: number;
  updatedAt: number;
  subOffsetSec?: number;
}

export interface ShellDefinition {
  id: string;
  name: string;
  description: string;
  Component: React.FC;
}
