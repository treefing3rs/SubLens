import React, { useEffect, useRef, useState } from 'react';
import {
  BookmarkPlus,
  Camera,
  GripHorizontal,
  Square,
  X,
} from 'lucide-react';
import {
  overlayWindowBridge,
  type CinemaOverlayAction,
  type CinemaOverlayState,
} from '@/core/cinemaOverlayBridge';
import type { SubtitleToken } from '@/core/types';
import styles from './cinemaOverlay.module.css';

interface CinemaSubOverlayViewProps {
  state: CinemaOverlayState;
  onAction: (action: CinemaOverlayAction) => void;
  /** True when rendered inside the standalone Tauri transparent window */
  standalone?: boolean;
}

/**
 * Shared transparent floating Cinema clickable subtitle + Option A mini offline dictionary card.
 * Used identically inside Tauri's transparent owned `sub-overlay` window AND in browser preview.
 */
export const CinemaSubOverlayView: React.FC<CinemaSubOverlayViewProps> = ({
  state,
  onAction,
  standalone = false,
}) => {
  const [customQ, setCustomQ] = useState('');
  const [isDraggingPos, setIsDraggingPos] = useState(false);
  const [dragAnchor, setDragAnchor] = useState<{
    cueId: string;
    tokenIdx: number;
  } | null>(null);
  const clickTimerRef = useRef<number | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      if (clickTimerRef.current) window.clearTimeout(clickTimerRef.current);
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const startDragSubtitleHeight = (e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    dragCleanupRef.current?.();
    const startScreenY = e.screenY;
    const startBottom = state.baseBottomPx;
    setIsDraggingPos(true);

    const onMove = (ev: MouseEvent) => {
      const deltaUp = startScreenY - ev.screenY;
      const next = Math.max(24, Math.min(340, Math.round(startBottom + deltaUp)));
      onAction({ type: 'setOverlayBottom', bottomPx: next });
    };
    const onUp = () => {
      setIsDraggingPos(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      dragCleanupRef.current = null;
    };
    dragCleanupRef.current = onUp;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  useEffect(() => {
    if (!dragAnchor) return;
    const clear = () => setDragAnchor(null);
    window.addEventListener('mouseup', clear);
    window.addEventListener('blur', clear);
    return () => {
      window.removeEventListener('mouseup', clear);
      window.removeEventListener('blur', clear);
    };
  }, [dragAnchor]);

  // Forward playback / navigation keys from standalone overlay window back to main window
  // (forwards full key + modifiers so custom `prefs.keybindings` work identically in Cinema Mode!)
  useEffect(() => {
    if (!standalone) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = Boolean(
        el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA'),
      );
      if (e.key === 'Escape') {
        e.preventDefault();
        if (state.selection) {
          onAction({ type: 'clearSelection' });
        } else {
          onAction({ type: 'forwardKey', key: e.key, code: e.code });
        }
        return;
      }
      if (typing) return;
      if (
        e.code === 'ShiftLeft' ||
        e.code === 'ShiftRight' ||
        e.code === 'ControlLeft' ||
        e.code === 'ControlRight' ||
        e.code === 'AltLeft' ||
        e.code === 'AltRight' ||
        e.code === 'MetaLeft' ||
        e.code === 'MetaRight'
      ) {
        return;
      }
      e.preventDefault();
      onAction({
        type: 'forwardKey',
        key: e.key,
        code: e.code,
        shiftKey: e.shiftKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        metaKey: e.metaKey,
      });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [standalone, state.selection, onAction]);

  const { activeCue, displayMode, furiganaMode, selection, dictResult, dictLoading } =
    state;

  if (displayMode === 'off' || (!activeCue && !selection)) {
    return <div className={styles.overlayRoot} />;
  }

  const isTokenSelected = (cueId: string, tokenIndex: number) =>
    selection !== null &&
    selection.cueId === cueId &&
    tokenIndex >= selection.startTokenIndex &&
    tokenIndex <= selection.endTokenIndex;

  const renderToken = (tok: SubtitleToken) => {
    if (!tok.ruby || furiganaMode === 'off') return tok.surface;
    const cls =
      furiganaMode === 'hover' ? `${styles.ruby} ${styles.rubyHover}` : styles.ruby;
    return tok.ruby.map((seg, i) =>
      seg.reading ? (
        <ruby key={i} className={cls}>
          {seg.text}
          <rt>{seg.reading}</rt>
        </ruby>
      ) : (
        <React.Fragment key={i}>{seg.text}</React.Fragment>
      ),
    );
  };

  const handleBackdropClick = (e: React.MouseEvent) => {
    if (e.target !== e.currentTarget) return;
    if (selection) {
      onAction({ type: 'clearSelection' });
      return;
    }
    if (!standalone) return;
    if (clickTimerRef.current) window.clearTimeout(clickTimerRef.current);
    clickTimerRef.current = window.setTimeout(() => {
      clickTimerRef.current = null;
      onAction({ type: 'togglePlay' });
    }, 200);
  };

  const handleBackdropDoubleClick = (e: React.MouseEvent) => {
    if (e.target !== e.currentTarget || !standalone) return;
    if (clickTimerRef.current) {
      window.clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }
    onAction({ type: 'toggleFullscreen' });
  };

  const handleWheel = (e: React.WheelEvent) => {
    if (!standalone) return;
    const target = e.target as HTMLElement | null;
    if (target?.closest(`.${styles.miniCard}`)) return;
    e.preventDefault();
    onAction({ type: 'adjustVolume', delta: e.deltaY < 0 ? 5 : -5 });
  };

  const handleAskSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!customQ.trim()) return;
    onAction({
      type: 'askCustom',
      question: customQ.trim(),
      includeFrame: state.includeFrame,
    });
    setCustomQ('');
  };

  return (
    <div
      className={styles.overlayRoot}
      onClick={handleBackdropClick}
      onDoubleClick={handleBackdropDoubleClick}
      onWheel={handleWheel}
    >
      {/* Option A: Floating Mini Warm-Charcoal Dictionary Card directly above subtitle */}
      {selection && (
        <div
          className={styles.miniCard}
          onClick={(e) => e.stopPropagation()}
        >
          <div className={styles.cardTop}>
            <div className={styles.cardHeadRow}>
              <span className={styles.headword}>
                {dictResult?.headword ?? selection.selectedText}
              </span>
              {dictResult?.reading && (
                <span className={styles.reading}>{dictResult.reading}</span>
              )}
              {dictResult?.phonetic && (
                <span className={styles.reading}>/{dictResult.phonetic}/</span>
              )}
              {dictResult?.pos && (
                <span className={styles.posText}>{dictResult.pos}</span>
              )}
              {dictResult?.source && (
                <span className={styles.sourcePill}>
                  {dictResult.source} 离线秒查
                </span>
              )}
            </div>
            <button
              type="button"
              className={styles.closeBtn}
              onClick={() => onAction({ type: 'clearSelection' })}
              title="关闭词卡 (Esc)"
            >
              <X size={13} />
            </button>
          </div>

          {selection.mode === 'word' && (
            <div className={styles.meaning}>
              {dictLoading
                ? '正在检索离线词库…'
                : dictResult
                  ? dictResult.meaning
                  : '本地离线词库暂未收录，点下方按钮切回右侧问 AI。'}
            </div>
          )}

          <div className={styles.actionRow}>
            {state.presets.map((p) => (
              <button
                key={p.id}
                type="button"
                className={styles.chip}
                onClick={() =>
                  onAction({
                    type: 'askPreset',
                    presetId: p.id,
                    includeFrame: state.includeFrame,
                  })
                }
                title={`${p.description}（自动切回右侧对话栏）`}
              >
                {p.label}
              </button>
            ))}

            <button
              type="button"
              className={`${styles.chip} ${
                state.includeFrame ? styles.chipAccent : ''
              }`}
              onClick={() => onAction({ type: 'toggleIncludeFrame' })}
              title="问 AI 时附带当前视频帧截图"
            >
              <Camera size={11} /> 带画面
            </button>

            <button
              type="button"
              className={styles.chip}
              onClick={() => onAction({ type: 'saveNote' })}
              title="直接收藏到生词笔记（无需退出影院）"
            >
              <BookmarkPlus size={11} /> {state.noteSavedToast ? '已收藏' : '收藏'}
            </button>

            <form className={styles.askForm} onSubmit={handleAskSubmit}>
              <input
                className={styles.askInput}
                value={customQ}
                onChange={(e) => setCustomQ(e.target.value)}
                placeholder="细问 AI…"
              />
              <button
                type="submit"
                className={`${styles.chip} ${styles.chipAccent}`}
              >
                问 AI
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Floating Clickable Bilingual + Furigana Subtitle Strip + Hover-only Tweak Pill */}
      {activeCue && (
        <div
          className={`${styles.subWrapper} ${
            isDraggingPos ? styles.subWrapperDragging : ''
          }`}
          style={
            {
              '--sub-font-size': `${state.fontSizePx}px`,
            } as React.CSSProperties
          }
          onClick={(e) => e.stopPropagation()}
        >
          {/* Hover-revealed mini tweak bar: 6-dot drag handle / font size / backdrop toggle */}
          <div
            className={styles.tweakBar}
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => e.stopPropagation()}
          >
            <span
              className={styles.dragHandle}
              onMouseDown={startDragSubtitleHeight}
              onDoubleClick={() => onAction({ type: 'resetOverlayBottom' })}
              title="按住上下拖动调节字幕高度（双击恢复默认）"
            >
              <GripHorizontal size={14} />
            </span>
            <span className={styles.tweakDivider} />
            <button
              type="button"
              className={styles.tweakBtn}
              onClick={() =>
                onAction({
                  type: 'setOverlayFontSize',
                  fontSizePx: Math.max(16, state.fontSizePx - 2),
                })
              }
              title="缩小悬浮字幕字号"
            >
              A-
            </button>
            <span className={styles.tweakValue}>{state.fontSizePx}</span>
            <button
              type="button"
              className={styles.tweakBtn}
              onClick={() =>
                onAction({
                  type: 'setOverlayFontSize',
                  fontSizePx: Math.min(40, state.fontSizePx + 2),
                })
              }
              title="放大悬浮字幕字号"
            >
              A+
            </button>
            <span className={styles.tweakDivider} />
            <button
              type="button"
              className={`${styles.tweakBtn} ${
                state.showBackdrop ? styles.tweakBtnActive : ''
              }`}
              onClick={() => onAction({ type: 'toggleOverlayBackdrop' })}
              title="开关字幕背后的半透明黑底框"
            >
              <Square size={10} /> {state.showBackdrop ? '底框 开' : '无底框'}
            </button>
          </div>

          <div
            key={activeCue.id}
            className={`${styles.subPill} ${
              !state.showBackdrop ? styles.subPillBare : ''
            }`}
            onClick={(e) => {
              e.stopPropagation();
              if (e.target === e.currentTarget) {
                onAction({ type: 'selectSentence', cueId: activeCue.id });
              }
            }}
          >
          <div
            className={styles.subPrimary}
            onClick={(e) => {
              if (e.target === e.currentTarget) {
                e.stopPropagation();
                onAction({ type: 'selectSentence', cueId: activeCue.id });
              }
            }}
            title="单击查词（影院内秒出词卡）· 拖选短语 · 双击直问 AI"
          >
            {activeCue.tokens.map((tok) => (
              <span
                key={tok.id}
                className={`${styles.token} ${
                  tok.selectable ? styles.tokenSelectable : ''
                } ${
                  isTokenSelected(activeCue.id, tok.index)
                    ? styles.tokenSelected
                    : ''
                }`}
                onClick={(e) => {
                  if (tok.selectable) e.stopPropagation();
                }}
                onMouseDown={(e) => {
                  if (!tok.selectable) return;
                  e.stopPropagation();
                  if (e.shiftKey && selection && selection.cueId === activeCue.id) {
                    onAction({
                      type: 'selectPhrase',
                      cueId: activeCue.id,
                      startTokenIndex: selection.startTokenIndex,
                      endTokenIndex: tok.index,
                    });
                    return;
                  }
                  setDragAnchor({ cueId: activeCue.id, tokenIdx: tok.index });
                  onAction({
                    type: 'selectWord',
                    cueId: activeCue.id,
                    tokenIndex: tok.index,
                  });
                }}
                onMouseEnter={() => {
                  if (!dragAnchor || dragAnchor.cueId !== activeCue.id || !tok.selectable) {
                    return;
                  }
                  onAction({
                    type: 'selectPhrase',
                    cueId: activeCue.id,
                    startTokenIndex: dragAnchor.tokenIdx,
                    endTokenIndex: tok.index,
                  });
                }}
                onDoubleClick={(e) => {
                  if (!tok.selectable) return;
                  e.stopPropagation();
                  onAction({
                    type: 'selectWord',
                    cueId: activeCue.id,
                    tokenIndex: tok.index,
                  });
                  onAction({
                    type: 'askPreset',
                    presetId: 'context-meaning',
                    includeFrame: state.includeFrame,
                  });
                }}
              >
                {renderToken(tok)}
              </span>
            ))}
          </div>

          {displayMode === 'bilingual' && activeCue.secondaryText && (
            <div className={styles.subSecondary}>{activeCue.secondaryText}</div>
          )}
          </div>
        </div>
      )}
    </div>
  );
};

/**
 * Standalone entry mounted when Tauri opens `index.html?overlay=1` in the transparent `sub-overlay` window.
 */
export const CinemaOverlayWindow: React.FC = () => {
  const [overlayState, setOverlayState] = useState<CinemaOverlayState>({
    activeCue: null,
    displayMode: 'bilingual',
    furiganaMode: 'on',
    selection: null,
    dictResult: null,
    dictLoading: false,
    presets: [],
    includeFrame: false,
    noteSavedToast: false,
    fontSizePx: 24,
    showBackdrop: true,
    baseBottomPx: 38,
  });

  useEffect(() => {
    document.documentElement.style.background = 'transparent';
    document.body.style.background = 'transparent';

    let active = true;
    let unlisten: (() => void) | undefined;

    overlayWindowBridge
      .onOverlayState((payload) => {
        if (!active || !payload || typeof payload !== 'object') return;
        setOverlayState(payload as CinemaOverlayState);
      })
      .then((fn) => {
        if (!active) fn();
        else {
          unlisten = fn;
          void overlayWindowBridge.overlayRequestState().catch(() => {});
        }
      })
      .catch(() => {});

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const handleAction = (action: CinemaOverlayAction) => {
    void overlayWindowBridge.overlayEmitAction(action).catch(() => {});
  };

  return (
    <CinemaSubOverlayView
      state={overlayState}
      onAction={handleAction}
      standalone
    />
  );
};
