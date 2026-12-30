import { formatTime } from './mediaMeta';
import type { AskPreset, MediaInfo, SubtitleCue, SubtitleSelection } from './types';

export const DEFAULT_ASK_PRESETS: AskPreset[] = [
  {
    id: 'context-meaning',
    label: '语境释义',
    description: '结合当前剧情与前后语境自然讲讲词义和语气',
  },
  {
    id: 'grammar-idiom',
    label: '拆解表达',
    description: '讲讲句式、口语习惯或更地道的说法',
  },
  {
    id: 'culture-ref',
    label: '查文化梗',
    description: '结合剧情与联网信息聊聊双关、背景或彩蛋',
  },
];

export interface BuildPromptInput {
  media: MediaInfo | null;
  currentTimeSec: number;
  cues: SubtitleCue[];
  activeCueIndex: number;
  selection?: SubtitleSelection | null;
  presetId?: string;
  customQuestion?: string;
  framePath?: string | null;
  frameAttachedDirectly?: boolean;
  windowSize?: number;
}

/**
 * Builds a clean, natural Antigravity-style prompt with zero stiff persona boilerplate.
 * Free user questions are sent verbatim after a brief factual context header.
 */
export function buildCompanionPrompt(input: BuildPromptInput): string {
  const {
    media,
    currentTimeSec,
    cues,
    activeCueIndex,
    selection,
    presetId,
    customQuestion,
    framePath,
    frameAttachedDirectly = false,
    windowSize = 8,
  } = input;

  const lines: string[] = [];

  // 1. Minimal factual media context
  if (media) {
    const epPart =
      media.season !== undefined && media.episode !== undefined
        ? ` S${String(media.season).padStart(2, '0')}E${String(media.episode).padStart(2, '0')}`
        : media.episode !== undefined
          ? ` 第 ${media.episode} 集`
          : '';
    lines.push(
      `我正在看《${media.title}》${epPart}（当前进度 ${formatTime(currentTimeSec)} / ${formatTime(media.durationSec)}）。`,
    );
  } else {
    lines.push(`当前视频时间点：${formatTime(currentTimeSec)}。`);
  }

  // 2. Surrounding subtitle lines
  const focusIdx =
    selection != null
      ? cues.findIndex((c) => c.id === selection.cueId)
      : activeCueIndex;

  if (focusIdx >= 0 && cues.length > 0) {
    const start = Math.max(0, focusIdx - windowSize);
    const end = Math.min(cues.length - 1, focusIdx + windowSize);
    lines.push('附近的台词上下文：');
    for (let i = start; i <= end; i++) {
      const c = cues[i];
      const marker = i === focusIdx ? '>>> ' : '    ';
      const secPart = c.secondaryText ? `  // ${c.secondaryText}` : '';
      lines.push(`${marker}[${formatTime(c.startSec)}] ${c.primaryText}${secPart}`);
    }
  }

  // 3. Optional screenshot path or native multimodal attachment notice
  if (framePath) {
    if (frameAttachedDirectly) {
      lines.push('已随本条消息附带当前视频画面的截图，请结合画面细节一并理解。');
    } else {
      lines.push(`当前画面的截图路径（可直接读取查看画面细节）：${framePath}`);
    }
  }

  // 4. Natural question (verbatim if user typed one; conversational if quick-ask button)
  const targetRef = selection
    ? `「${selection.selectedText}」${
        selection.lemma && selection.lemma !== selection.selectedText
          ? `（原型 ${selection.lemma}）`
          : ''
      }`
    : '';

  lines.push('');

  if (customQuestion && customQuestion.trim()) {
    if (targetRef) {
      lines.push(`关于这里的 ${targetRef}：${customQuestion.trim()}`);
    } else {
      lines.push(customQuestion.trim());
    }
  } else {
    switch (presetId) {
      case 'grammar-idiom':
        lines.push(
          targetRef
            ? `结合上面的语境，帮我拆解一下 ${targetRef} 的表达习惯、语法或口语 nuance，顺便给一两个日常地道说法。`
            : '结合上面的语境，帮我拆解一下当前这句台词的表达习惯和地道用法。',
        );
        break;
      case 'culture-ref':
        lines.push(
          targetRef
            ? `这里面的 ${targetRef} 有没有什么文化梗、双关语或剧情背景彩蛋？有需要可以直接联网查一下再告诉我。`
            : '当前这一段有没有什么文化梗、双关语或剧情彩蛋？有需要可以联网查一下再告诉我。',
        );
        break;
      case 'context-meaning':
      default:
        lines.push(
          targetRef
            ? `结合上面的前后语境，帮我讲讲这里面的 ${targetRef} 是什么意思、带着什么语气？`
            : '结合上面的前后语境，帮我解释一下当前这句台词的意思和语气。',
        );
        break;
    }
  }

  return lines.join('\n');
}
