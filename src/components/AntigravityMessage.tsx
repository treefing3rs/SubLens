import React, { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  AlertCircle,
  Check,
  ChevronRight,
  FileEdit,
  FileText,
  Globe,
  History,
  Image as ImageIcon,
  Layers,
  Loader2,
  Search,
  Terminal,
  Wrench,
} from 'lucide-react';
import { logDiag } from '@/core/diagLog';
import { resolveModelLabel, useLiveElapsed } from '@/core/shellKit';
import type {
  AgyModelInfo,
  CompanionMessage,
  MessageBlock,
  StepKind,
  ToolStepState,
} from '@/core/types';
import styles from './AntigravityMessage.module.css';

const REMARK_PLUGINS = [remarkGfm];

const LiveElapsed: React.FC<{ startedAt?: number }> = ({ startedAt }) => {
  const text = useLiveElapsed(startedAt, true);
  return <span>{text}</span>;
};

type ToolBlock = Extract<MessageBlock, { type: 'tool' }>;

function isImageReadTool(block: ToolBlock): boolean {
  if (block.toolName !== 'read_file' && block.toolName !== 'view_file') {
    return false;
  }
  const summary = block.summary || '';
  const detail = (block.detail || '').toLowerCase();
  return (
    summary.includes('截图') ||
    summary.includes('画面') ||
    /\.(png|jpe?g|webp|gif|bmp)(\s|$)/i.test(detail)
  );
}

function renderSemanticToolIcon(block: ToolBlock) {
  const kind: StepKind | undefined = block.stepKind;
  if (kind === 'subagent' || block.toolName === 'invoke_subagent') {
    return <Layers size={12} className={styles.stepKindIcon} />;
  }
  switch (block.toolName) {
    case 'search_web':
    case 'read_url_content':
      return <Globe size={12} className={styles.stepKindIcon} />;
    case 'run_command':
      return <Terminal size={12} className={styles.stepKindIcon} />;
    case 'read_file':
    case 'view_file':
      return isImageReadTool(block) ? (
        <ImageIcon size={12} className={styles.stepKindIcon} />
      ) : (
        <FileText size={12} className={styles.stepKindIcon} />
      );
    case 'write_file':
    case 'edit_file':
    case 'write_to_file':
    case 'replace_file_content':
    case 'multi_replace_file_content':
      return <FileEdit size={12} className={styles.stepKindIcon} />;
    case 'grep_search':
    case 'find_by_name':
    case 'list_dir':
      return <Search size={12} className={styles.stepKindIcon} />;
    default:
      return <Wrench size={12} className={styles.stepKindIcon} />;
  }
}

function renderStateIcon(state: ToolStepState) {
  if (state === 'active') {
    return <Loader2 size={12} className={styles.stepStateSpin} />;
  }
  if (state === 'error') {
    return <AlertCircle size={12} className={styles.stepStateError} />;
  }
  return <Check size={12} className={styles.stepStateDone} />;
}

const AntigravityStepCard: React.FC<{ block: ToolBlock }> = React.memo(({ block }) => {
  const [expanded, setExpanded] = useState(false);

  if (block.stepKind === 'checkpoint') {
    return (
      <div className={styles.checkpointDivider}>
        <span className={styles.checkpointLine} />
        <span className={styles.checkpointPill}>
          <History size={11} />
          <span>{block.summary || '已自动压缩长对话上下文'}</span>
        </span>
        <span className={styles.checkpointLine} />
      </div>
    );
  }

  const hasDetail = Boolean(block.detail && block.detail.trim().length > 0);
  const stateClass =
    block.state === 'error'
      ? styles.stepCardError
      : block.state === 'active'
        ? styles.stepCardActive
        : '';

  return (
    <div className={`${styles.stepCard} ${stateClass}`}>
      <button
        type="button"
        className={`${styles.stepHeader} ${hasDetail ? styles.stepHeaderClickable : ''}`}
        onClick={() => {
          if (hasDetail) setExpanded((v) => !v);
        }}
        disabled={!hasDetail}
        aria-expanded={hasDetail ? expanded : undefined}
        title={hasDetail ? '点击展开/收起步骤详情' : undefined}
      >
        <span className={styles.stepIcons}>
          {renderStateIcon(block.state)}
          {renderSemanticToolIcon(block)}
        </span>
        <span className={styles.stepSummary}>{block.summary}</span>
        <span className={styles.stepRight}>
          {block.state === 'error' && (
            <span className={styles.stepErrorBadge}>失败</span>
          )}
          {typeof block.durationSec === 'number' && Number.isFinite(block.durationSec) && (
            <span className={styles.stepDuration}>{block.durationSec.toFixed(1)}s</span>
          )}
          {hasDetail && (
            <ChevronRight
              size={12}
              className={`${styles.stepChevron} ${
                expanded ? styles.stepChevronOpen : ''
              }`}
            />
          )}
        </span>
      </button>

      {hasDetail && (
        <div
          className={`${styles.stepDetailAccordion} ${
            expanded ? styles.stepDetailOpen : ''
          }`}
        >
          <div className={styles.stepDetailInner}>
            <pre className={styles.stepDetailPre}>{block.detail}</pre>
          </div>
        </div>
      )}
    </div>
  );
});

export interface AntigravityMessageProps {
  msg: CompanionMessage;
  models: AgyModelInfo[];
  showSessionResumeTag?: boolean;
}

class MessageErrorBoundary extends React.Component<
  { msgId: string; fallbackText?: string; children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { msgId: string; fallbackText?: string; children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[SubLens Message Crash]', this.props.msgId, error, info.componentStack);
    logDiag(
      'ERROR',
      'react:message',
      `msg=${this.props.msgId} err=${error.message || String(error)}`,
    );
  }

  render() {
    if (this.state.error) {
      return (
        <article className={styles.assistantTurn}>
          <div className={styles.turnErrorBox}>
            <AlertCircle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, flex: 1 }}>
              <div>该条消息渲染异常（不影响视频播放）：{this.state.error.message}</div>
              {this.props.fallbackText && (
                <pre className={styles.stepDetailPre} style={{ borderRadius: 6 }}>
                  {this.props.fallbackText}
                </pre>
              )}
              <div>
                <button
                  type="button"
                  className={styles.retryBtn}
                  onClick={() => this.setState({ error: null })}
                >
                  重试渲染
                </button>
              </div>
            </div>
          </div>
        </article>
      );
    }
    return this.props.children;
  }
}

const AntigravityMessageInner: React.FC<AntigravityMessageProps> = ({
  msg,
  models,
  showSessionResumeTag,
}) => {
  const { activeTool, toolCount, failedToolCount } = useMemo(() => {
    const blocks = msg.blocks ?? [];
    let currentActive: ToolBlock | null = null;
    let totalTools = 0;
    let failedTools = 0;
    for (const b of blocks) {
      if (b.type === 'tool' && b.stepKind !== 'checkpoint') {
        totalTools += 1;
        if (b.state === 'active') currentActive = b;
        if (b.state === 'error') failedTools += 1;
      }
    }
    return {
      activeTool: currentActive,
      toolCount: totalTools,
      failedToolCount: failedTools,
    };
  }, [msg.blocks]);

  return (
    <article className={styles.assistantTurn}>
      <div className={styles.assistantMark}>
        <span
          className={`${styles.claudeSpark} ${
            msg.isStreaming ? styles.claudeSparkStreaming : ''
          }`}
        >
          ✦
        </span>
        <span>{resolveModelLabel(models, msg.model) || 'Companion'}</span>
      </div>

      {msg.blocks && msg.blocks.length > 0 ? (
        msg.blocks.map((block, bIdx) =>
          block.type === 'tool' ? (
            <AntigravityStepCard
              key={`tool-${block.stepIndex}-${bIdx}`}
              block={block}
            />
          ) : (
            <div
              key={`text-${block.stepIndex}-${bIdx}`}
              className={styles.assistantProse}
            >
              <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>{block.content}</ReactMarkdown>
            </div>
          ),
        )
      ) : msg.content ? (
        <div className={styles.assistantProse}>
          <ReactMarkdown remarkPlugins={REMARK_PLUGINS}>{msg.content}</ReactMarkdown>
        </div>
      ) : null}

      {msg.isStreaming && (
        <div className={styles.liveWorkingBar}>
          <Loader2 size={12} className={styles.stepStateSpin} />
          <span className={styles.liveWorkingText}>
            {activeTool ? `执行中：${activeTool.summary}` : '正在思考与生成'}
          </span>
          <span className={styles.liveWorkingTime}>
            <LiveElapsed startedAt={msg.startedAt} />
          </span>
        </div>
      )}

      {msg.error && (
        <div className={styles.turnErrorBox}>
          <AlertCircle size={13} style={{ flexShrink: 0, marginTop: 1 }} />
          <span>{msg.error}</span>
        </div>
      )}

      {!msg.isStreaming &&
        (typeof msg.thinkingTokens === 'number' ||
          typeof msg.durationSec === 'number' ||
          toolCount > 0) && (
          <div className={styles.turnMeta}>
            {typeof msg.durationSec === 'number' && Number.isFinite(msg.durationSec) && (
              <span>耗时 {msg.durationSec.toFixed(1)}s</span>
            )}
            {toolCount > 0 && (
              <span>
                {toolCount} 个步骤
                {failedToolCount > 0 ? `（${failedToolCount} 失败）` : ''}
              </span>
            )}
            {typeof msg.thinkingTokens === 'number' && msg.thinkingTokens > 0 && (
              <span>思考 {msg.thinkingTokens} tok</span>
            )}
            {showSessionResumeTag && <span>本集续聊</span>}
          </div>
        )}
    </article>
  );
};

export const AntigravityMessage: React.FC<AntigravityMessageProps> = React.memo(
  (props) => (
    <MessageErrorBoundary msgId={props.msg.id} fallbackText={props.msg.content}>
      <AntigravityMessageInner {...props} />
    </MessageErrorBoundary>
  ),
);
