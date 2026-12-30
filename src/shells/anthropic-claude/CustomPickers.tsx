import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Cpu,
  Gauge,
  Layers,
  Loader2,
  RotateCcw,
  Sparkles,
  Subtitles,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import type {
  AgyModelInfo,
  EmbeddedSubTrack,
  MediaTrack,
  SubtitleCandidate,
} from '@/core/types';
import {
  groupModelsByFamily,
  splitModelDisplay,
  type ModelVendor,
} from './modelGrouping';
import styles from './anthropicClaude.module.css';

const VendorIcon: React.FC<{ vendor: ModelVendor }> = ({ vendor }) => {
  if (vendor === 'claude') {
    return (
      <span className={styles.vendorClaude} aria-hidden="true">
        ✳
      </span>
    );
  }
  if (vendor === 'gemini') {
    return (
      <Sparkles
        size={13}
        className={styles.vendorGemini}
        aria-hidden="true"
      />
    );
  }
  if (vendor === 'orchestrator') {
    return (
      <Layers
        size={13}
        className={styles.vendorOrchestrator}
        aria-hidden="true"
      />
    );
  }
  return <Cpu size={13} style={{ color: 'var(--text-muted)', flexShrink: 0 }} />;
};

/* =========================================================================
 * 1. Antigravity-Style Grouped Model Picker Popover (100% inside right pane, mpv-safe)
 * ========================================================================= */
interface ModelPickerPopoverProps {
  models: AgyModelInfo[];
  selectedModel: string;
  onSelect: (modelId: string) => void;
  providerLabel?: string;
  onOpenSettings?: () => void;
}

export const ModelPickerPopover: React.FC<ModelPickerPopoverProps> = ({
  models,
  selectedModel,
  onSelect,
  providerLabel,
  onOpenSettings,
}) => {
  const [open, setOpen] = useState(false);
  const [expandedFamily, setExpandedFamily] = useState<string | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  const groups = useMemo(() => groupModelsByFamily(models), [models]);
  const current = useMemo(
    () => splitModelDisplay(models, selectedModel),
    [models, selectedModel],
  );

  // When opening, auto-expand the currently selected family
  useEffect(() => {
    if (open) {
      setExpandedFamily(current.family);
    }
  }, [open, current.family]);

  // Close on outside click or Escape
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  return (
    <div ref={wrapRef} className={styles.modelPickerWrap}>
      <button
        type="button"
        className={`${styles.modelTriggerBtn} ${open ? styles.modelTriggerOpen : ''}`}
        onClick={() => setOpen((v) => !v)}
        title={
          providerLabel
            ? `当前引擎：${providerLabel} · 点击切换模型`
            : '切换 AI 模型与思考强度'
        }
      >
        <VendorIcon vendor={current.vendor} />
        <span className={styles.modelTriggerName}>{current.family}</span>
        {current.effort && (
          <span className={styles.modelTriggerEffort}>{current.effort}</span>
        )}
        <ChevronDown
          size={12}
          className={`${styles.chevronAnim} ${open ? styles.chevronFlipped : ''}`}
        />
      </button>

      {open && (
        <div className={styles.modelPopover} role="dialog" aria-label="选择模型">
          <div className={styles.popoverHeader}>
            <span>{providerLabel || 'Model'}</span>
            {onOpenSettings ? (
              <button
                type="button"
                className={styles.aiLinkBtn}
                onClick={() => {
                  setOpen(false);
                  onOpenSettings();
                }}
              >
                切换引擎
              </button>
            ) : (
              <span className={styles.popoverSubHint}>按系列分组 · 选思考强度</span>
            )}
          </div>

          <div className={styles.popoverList}>
            {groups.length === 0 ? (
              <div className={styles.muted} style={{ padding: '8px 10px' }}>
                {selectedModel}
              </div>
            ) : (
              groups.map((g) => {
                const isSelectedFamily = g.variants.some((v) => v.id === selectedModel);
                const isExpanded = expandedFamily === g.family;
                const activeVariant =
                  g.variants.find((v) => v.id === selectedModel) ?? g.variants[0];
                const hasMultiple = g.variants.length > 1;

                return (
                  <div
                    key={g.family}
                    className={`${styles.familyGroup} ${
                      isSelectedFamily ? styles.familyGroupActive : ''
                    }`}
                  >
                    <button
                      type="button"
                      className={styles.familyRow}
                      onClick={() => {
                        if (!hasMultiple) {
                          onSelect(g.variants[0].id);
                          setOpen(false);
                        } else {
                          setExpandedFamily(isExpanded ? null : g.family);
                        }
                      }}
                    >
                      <VendorIcon vendor={g.vendor} />
                      <span className={styles.familyName}>{g.family}</span>
                      {activeVariant?.effort && activeVariant.effort !== 'Default' && (
                        <span className={styles.familyEffortTag}>
                          {activeVariant.effort}
                        </span>
                      )}
                      <span className={styles.familyRightIcon}>
                        {isSelectedFamily && !hasMultiple ? (
                          <Check size={13} style={{ color: 'var(--accent)' }} />
                        ) : hasMultiple ? (
                          <ChevronRight
                            size={13}
                            className={`${styles.chevronAnim} ${
                              isExpanded ? styles.chevronRotated : ''
                            }`}
                          />
                        ) : null}
                      </span>
                    </button>

                    {hasMultiple && (
                      <div
                        className={`${styles.effortAccordion} ${
                          isExpanded ? styles.effortAccordionOpen : ''
                        }`}
                      >
                        <div className={styles.effortInner}>
                          <div className={styles.effortPills}>
                            {g.variants.map((v) => {
                              const active = v.id === selectedModel;
                              return (
                                <button
                                  key={v.id}
                                  type="button"
                                  className={`${styles.effortPill} ${
                                    active ? styles.effortPillActive : ''
                                  }`}
                                  onClick={() => {
                                    onSelect(v.id);
                                    setOpen(false);
                                  }}
                                >
                                  <span>{v.effort}</span>
                                  {active && <Check size={11} />}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
};

/* =========================================================================
 * 2. Inline Expanding Speed Picker (Zero native <select>, 100% mpv-safe)
 * ========================================================================= */
const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];

export const InlineSpeedPicker: React.FC<{
  rate: number;
  onChange: (rate: number) => void;
}> = ({ rate, onChange }) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  return (
    <div ref={wrapRef} className={styles.inlineTrayWrap}>
      <button
        type="button"
        className={`${styles.chipBtn} ${open ? styles.ghostBtnActive : ''}`}
        style={{ height: 26, padding: '0 8px', fontFamily: 'var(--font-mono)', fontSize: 11.5 }}
        onClick={() => setOpen((v) => !v)}
        title="点击展开倍速选择（长按 → 临时 3x 快进）"
      >
        <Gauge size={12} />
        <span>{rate}x</span>
      </button>

      <div className={`${styles.inlineTray} ${open ? styles.inlineTrayOpen : ''}`}>
        <div className={styles.inlineTrayInner}>
          {SPEED_OPTIONS.map((r) => (
            <button
              key={r}
              type="button"
              className={`${styles.trayPill} ${
                Math.abs(rate - r) < 0.01 ? styles.trayPillActive : ''
              }`}
              onClick={() => {
                onChange(r);
                setOpen(false);
              }}
            >
              {r}x
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

/* =========================================================================
 * 3. Inline Expanding Audio Track Picker (Zero native <select>, 100% mpv-safe)
 * ========================================================================= */
export const InlineAudioPicker: React.FC<{
  tracks: MediaTrack[];
  onSelect: (trackId: number) => void;
}> = ({ tracks, onSelect }) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    return () => window.removeEventListener('mousedown', onDown);
  }, [open]);

  if (tracks.length <= 1) return null;
  const active = tracks.find((t) => t.selected) ?? tracks[0];

  return (
    <div ref={wrapRef} className={styles.inlineTrayWrap}>
      <button
        type="button"
        className={`${styles.chipBtn} ${open ? styles.ghostBtnActive : ''}`}
        style={{ height: 26, padding: '0 8px', fontSize: 11.5 }}
        onClick={() => setOpen((v) => !v)}
        title="切换音轨"
      >
        <Volume2 size={12} />
        <span>
          音轨 {active.id} {active.lang || ''}
        </span>
      </button>

      <div className={`${styles.inlineTray} ${open ? styles.inlineTrayOpen : ''}`}>
        <div className={styles.inlineTrayInner}>
          {tracks.map((t) => (
            <button
              key={t.id}
              type="button"
              className={`${styles.trayPill} ${t.selected ? styles.trayPillActive : ''}`}
              onClick={() => {
                onSelect(t.id);
                setOpen(false);
              }}
              title={t.title || `音轨 ${t.id}`}
            >
              #{t.id} {t.lang || t.title || ''}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
};

/* =========================================================================
 * 3.5 Dedicated Full-Width Subtitle Sync Bar (Zero line-wrap, zero shift, 100% mpv-safe!)
 * ========================================================================= */
export function formatOffsetLabel(sec: number): string {
  const rounded = Math.round(sec * 10) / 10;
  if (Math.abs(rounded) < 0.01) return '0.0s';
  return `${rounded > 0 ? '+' : ''}${rounded.toFixed(1)}s`;
}

export const SubSyncBar: React.FC<{
  open: boolean;
  offsetSec: number;
  isSyncing?: boolean;
  canAutoSync?: boolean;
  onAutoSync: () => void;
  onAdjust: (deltaSec: number) => void;
  onReset: () => void;
  onClose: () => void;
}> = ({
  open,
  offsetSec,
  isSyncing = false,
  canAutoSync = false,
  onAutoSync,
  onAdjust,
  onReset,
  onClose,
}) => {
  const hasOffset = Math.abs(offsetSec) >= 0.01;

  return (
    <div className={`${styles.syncBarShell} ${open ? styles.syncBarShellOpen : ''}`}>
      <div className={styles.syncBarInner}>
        <div className={styles.syncBarCard}>
          <button
            type="button"
            className={`${styles.trayPill} ${styles.trayPillAccent}`}
            disabled={!canAutoSync || isSyncing}
            onClick={onAutoSync}
            title="分析当前人声波形与字幕节奏（5.1 声道自动单抽中置人声），2~3 秒一键对齐"
          >
            {isSyncing ? (
              <Loader2 size={11} className={styles.stepStateSpin} />
            ) : (
              <Wand2 size={11} />
            )}
            <span>{isSyncing ? '分析中…' : '自动对齐'}</span>
          </button>

          <span className={styles.trayDivider} aria-hidden="true" />

          <div className={styles.syncManualGroup}>
            {([-1, -0.5, -0.1] as const).map((delta) => (
              <button
                key={delta}
                type="button"
                className={styles.trayPill}
                onClick={() => onAdjust(delta)}
                title={`字幕提前 ${Math.abs(delta)} 秒（字幕出晚了点这里）`}
              >
                {delta}s
              </button>
            ))}
            <span
              className={styles.syncReadout}
              style={{
                color: hasOffset ? 'var(--accent)' : 'var(--text-muted)',
              }}
              title="当前字幕偏移（正值延后，负值提前，已按视频记住）"
            >
              {formatOffsetLabel(offsetSec)}
            </span>
            {([0.1, 0.5, 1] as const).map((delta) => (
              <button
                key={delta}
                type="button"
                className={styles.trayPill}
                onClick={() => onAdjust(delta)}
                title={`字幕延后 ${delta} 秒（字幕出早了点这里）`}
              >
                +{delta}s
              </button>
            ))}
            <button
              type="button"
              className={`${styles.trayPill} ${
                hasOffset ? styles.trayPillActive : styles.trayPillMuted
              }`}
              disabled={!hasOffset}
              onClick={onReset}
              title={hasOffset ? '将字幕时间轴归零' : '当前无偏移'}
            >
              <RotateCcw size={10} />
            </button>
          </div>

          <span className={styles.trayDivider} aria-hidden="true" />

          <button
            type="button"
            className={styles.trayPill}
            onClick={onClose}
            title="收起字幕轴条"
          >
            <X size={11} />
          </button>
        </div>
      </div>
    </div>
  );
};

/* =========================================================================
 * 4. Slide-down Subtitle & Embedded Track Drawer (Zero native <select>, 100% mpv-safe!)
 * ========================================================================= */
export const SubtitleDrawerTray: React.FC<{
  open: boolean;
  onClose: () => void;
  candidates: SubtitleCandidate[];
  embeddedTracks: EmbeddedSubTrack[];
  activeSubtitlePath: string | null;
  mediaPath?: string;
  onPickExternal: (path: string) => void;
  onPickEmbedded: (trackNumber: number) => void;
  onBrowseExternal: () => void;
  subOffsetSec: number;
  isSyncingSub?: boolean;
  canAutoSyncSub?: boolean;
  onAutoSyncSub?: () => void;
  onAdjustSubOffset: (deltaSec: number) => void;
  onResetSubOffset: () => void;
  overlayFontSize: number;
  overlayBackdrop: boolean;
  onChangeOverlayFontSize: (px: number) => void;
  onToggleOverlayBackdrop: () => void;
  onResetOverlayBottom: () => void;
}> = ({
  open,
  onClose,
  candidates,
  embeddedTracks,
  activeSubtitlePath,
  mediaPath,
  onPickExternal,
  onPickEmbedded,
  onBrowseExternal,
  subOffsetSec,
  isSyncingSub = false,
  canAutoSyncSub = false,
  onAutoSyncSub,
  onAdjustSubOffset,
  onResetSubOffset,
  overlayFontSize,
  overlayBackdrop,
  onChangeOverlayFontSize,
  onToggleOverlayBackdrop,
  onResetOverlayBottom,
}) => {
  return (
    <div
      className={`${styles.subDrawerAccordion} ${
        open ? styles.subDrawerAccordionOpen : ''
      }`}
    >
      <div className={styles.subDrawerInner}>
        <div className={styles.subDrawerBar}>
          <div className={styles.subDrawerList}>
            <span className={styles.subDrawerLabel}>
              <Subtitles size={13} /> 切换字幕轨
            </span>

            {candidates.map((c) => {
              const active = c.filePath === activeSubtitlePath;
              return (
                <button
                  key={c.filePath}
                  type="button"
                  className={`${styles.subTrackChip} ${
                    active ? styles.subTrackChipActive : ''
                  }`}
                  onClick={() => {
                    onPickExternal(c.filePath);
                    onClose();
                  }}
                  title={c.fileName}
                >
                  {active && <Check size={11} />}
                  <span className={styles.subTrackName}>{c.fileName}</span>
                </button>
              );
            })}

            {embeddedTracks.map((t) => {
              const key = `embedded://${mediaPath ?? ''}#${t.trackNumber}`;
              const active = key === activeSubtitlePath;
              return (
                <button
                  key={key}
                  type="button"
                  className={`${styles.subTrackChip} ${
                    active ? styles.subTrackChipActive : ''
                  }`}
                  onClick={() => {
                    onPickEmbedded(t.trackNumber);
                    onClose();
                  }}
                >
                  {active && <Check size={11} />}
                  <span className={styles.subTrackTag}>内封</span>
                  <span>
                    #{t.trackNumber} {t.lang || ''} {t.name || t.codec}
                  </span>
                </button>
              );
            })}

            <button
              type="button"
              className={styles.chipBtn}
              style={{ height: 25, fontSize: 11.5 }}
              onClick={() => {
                onClose();
                onBrowseExternal();
              }}
            >
              + 加载外部文件…
            </button>

            <span className={styles.headerDivider} />

            <span className={styles.subDrawerLabel} style={{ marginRight: 0 }}>
              <Clock size={12} /> 时间轴
            </span>
            {onAutoSyncSub && (
              <button
                type="button"
                className={`${styles.subTrackChip} ${styles.subTrackChipActive}`}
                disabled={!canAutoSyncSub || isSyncingSub}
                onClick={onAutoSyncSub}
                title="自动分析人声波形对齐字幕"
              >
                {isSyncingSub ? (
                  <Loader2 size={11} className={styles.stepStateSpin} />
                ) : (
                  <Wand2 size={11} />
                )}
                <span>{isSyncingSub ? '对齐中…' : '自动对齐'}</span>
              </button>
            )}
            <button
              type="button"
              className={styles.subTrackChip}
              onClick={() => onAdjustSubOffset(-0.5)}
              title="字幕提前 0.5 秒（快捷键 Z）"
            >
              -0.5s
            </button>
            <button
              type="button"
              className={styles.subTrackChip}
              onClick={() => onAdjustSubOffset(-0.1)}
              title="字幕提前 0.1 秒（快捷键 Shift+Z）"
            >
              -0.1s
            </button>
            <span
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
                fontWeight: 600,
                fontVariantNumeric: 'tabular-nums',
                color: Math.abs(subOffsetSec) >= 0.01 ? 'var(--accent)' : 'var(--text-muted)',
                width: 44,
                textAlign: 'center',
              }}
            >
              {formatOffsetLabel(subOffsetSec)}
            </span>
            <button
              type="button"
              className={styles.subTrackChip}
              onClick={() => onAdjustSubOffset(0.1)}
              title="字幕延后 0.1 秒（快捷键 Shift+X）"
            >
              +0.1s
            </button>
            <button
              type="button"
              className={styles.subTrackChip}
              onClick={() => onAdjustSubOffset(0.5)}
              title="字幕延后 0.5 秒（快捷键 X）"
            >
              +0.5s
            </button>
            <button
              type="button"
              className={`${styles.subTrackChip} ${
                Math.abs(subOffsetSec) >= 0.01
                  ? styles.subTrackChipActive
                  : styles.trayPillMuted
              }`}
              disabled={Math.abs(subOffsetSec) < 0.01}
              onClick={onResetSubOffset}
              title="归零字幕时间轴偏移"
            >
              归零
            </button>

            <span className={styles.headerDivider} />

            <span className={styles.subDrawerLabel} style={{ marginRight: 0 }}>
              悬浮字幕
            </span>
            <button
              type="button"
              className={styles.subTrackChip}
              onClick={() => onChangeOverlayFontSize(Math.max(16, overlayFontSize - 2))}
              title="缩小影院悬浮字幕字号"
            >
              A-
            </button>
            <span
              style={{
                fontFamily: 'var(--font-mono)',
                fontSize: 11,
                color: 'var(--text-muted)',
              }}
            >
              {overlayFontSize}px
            </span>
            <button
              type="button"
              className={styles.subTrackChip}
              onClick={() => onChangeOverlayFontSize(Math.min(40, overlayFontSize + 2))}
              title="放大影院悬浮字幕字号"
            >
              A+
            </button>
            <button
              type="button"
              className={`${styles.subTrackChip} ${
                overlayBackdrop ? styles.subTrackChipActive : ''
              }`}
              onClick={onToggleOverlayBackdrop}
              title="开关影院悬浮字幕黑底框"
            >
              {overlayBackdrop ? '黑底框: 开' : '黑底框: 关'}
            </button>
            <button
              type="button"
              className={styles.subTrackChip}
              onClick={onResetOverlayBottom}
              title="重置影院悬浮字幕垂直高度"
            >
              高度归位
            </button>
          </div>

          <button
            type="button"
            className={styles.ghostBtn}
            style={{ height: 24, padding: '0 6px' }}
            onClick={onClose}
            title="收起字幕选择栏"
          >
            <X size={13} />
          </button>
        </div>
      </div>
    </div>
  );
};
