import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  FileText,
  FolderOpen,
  Keyboard,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Wrench,
  X,
  Zap,
} from 'lucide-react';
import {
  useCompanion,
  useExplorer,
  useLibrary,
  usePrefs,
} from '@/core/hooks';
import {
  AI_API_PRESETS,
  DEFAULT_KEYBINDINGS,
  DEFAULT_PREFS,
  eventToKeyCombo,
  formatKeyCombo,
  KEYBINDING_META,
  KEYBINDING_PRESETS,
  keybindingsEqual,
  type AiProviderId,
  type KeybindingActionId,
} from '@/core/prefs';
import { isTauriRuntime, tauriApi, type AiTestResultDto } from '@/core/tauriBridge';
import styles from './anthropicClaude.module.css';

export type SettingsSection = 'keybindings' | 'playback' | 'companion' | 'diagnostics';

interface SettingsModalProps {
  open: boolean;
  initialSection?: SettingsSection;
  onClose: () => void;
}

const ResetIconBtn: React.FC<{
  modified: boolean;
  onReset: () => void;
  title?: string;
}> = ({ modified, onReset, title = '恢复该项默认设置' }) => (
  <button
    type="button"
    className={`${styles.settingResetBtn} ${
      modified ? styles.settingResetBtnActive : ''
    }`}
    onClick={onReset}
    disabled={!modified}
    title={modified ? title : '当前为默认值'}
  >
    <RotateCcw size={12} />
  </button>
);

export const SettingsModal: React.FC<SettingsModalProps> = ({
  open,
  initialSection,
  onClose,
}) => {
  const {
    prefs,
    updatePrefs,
    resetPrefKey,
    setKeybinding,
    resetKeybinding,
    applyKeybindingPreset,
    resetAllPrefs,
  } = usePrefs();
  const ai = useCompanion();
  const library = useLibrary();
  const explorer = useExplorer();

  const [section, setSection] = useState<SettingsSection>(initialSection ?? 'keybindings');
  const [recording, setRecording] = useState<{
    action: KeybindingActionId;
    slotIndex: number; // -1 means append secondary key
  } | null>(null);
  const [conflictNotice, setConflictNotice] = useState<string | null>(null);
  const [logPath, setLogPath] = useState<string>('');
  const [apiBaseDraft, setApiBaseDraft] = useState(prefs.aiApiBaseUrl);
  const [apiKeyDraft, setApiKeyDraft] = useState(prefs.aiApiKey);
  const [apiModelDraft, setApiModelDraft] = useState(prefs.aiApiModel);
  const [showApiKey, setShowApiKey] = useState(false);
  const [aiBusy, setAiBusy] = useState(false);
  const [aiTestResult, setAiTestResult] = useState<AiTestResultDto | null>(null);

  useEffect(() => {
    if (!open) {
      setRecording(null);
      setConflictNotice(null);
      setAiTestResult(null);
      return;
    }
    if (initialSection) {
      setSection(initialSection);
    }
    setApiBaseDraft(prefs.aiApiBaseUrl);
    setApiKeyDraft(prefs.aiApiKey);
    setApiModelDraft(prefs.aiApiModel);
    if (isTauriRuntime()) {
      if (!ai.aiStatus) {
        void ai.refreshAiStatus();
      }
      tauriApi
        .diagGetLogPath()
        .then(setLogPath)
        .catch(() => {});
    } else if (library.storageDataDir) {
      setLogPath(`${library.storageDataDir}\\logs\\sublens.log`);
    }
  }, [open, initialSection, library.storageDataDir]);

  // Close on Escape when not recording a key
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (recording) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === 'Escape') {
          setRecording(null);
          return;
        }
        const combo = eventToKeyCombo(e);
        if (!combo) return;

        // Clear conflict if another action already uses this combo
        let conflictLabel: string | null = null;
        for (const meta of KEYBINDING_META) {
          if (meta.id === recording.action) continue;
          const existing = prefs.keybindings[meta.id] ?? [];
          if (existing.includes(combo)) {
            conflictLabel = meta.label;
            setKeybinding(
              meta.id,
              existing.filter((c) => c !== combo),
            );
          }
        }

        const curList = [...(prefs.keybindings[recording.action] ?? [])];
        if (recording.slotIndex === -1) {
          if (!curList.includes(combo)) curList.push(combo);
        } else {
          curList[recording.slotIndex] = combo;
        }
        // Deduplicate while preserving order
        const deduped = Array.from(new Set(curList));
        setKeybinding(recording.action, deduped);
        setRecording(null);

        if (conflictLabel) {
          setConflictNotice(
            `按键 ${formatKeyCombo(combo)} 已从「${conflictLabel}」移至当前动作`,
          );
        } else {
          setConflictNotice(null);
        }
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };

    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, recording, prefs.keybindings, setKeybinding, onClose]);

  if (!open) return null;

  const isPresetActive = (presetId: 'standard' | 'subtitle-first') => {
    const ov = KEYBINDING_PRESETS[presetId].overrides;
    return (Object.keys(ov) as KeybindingActionId[]).every((k) =>
      keybindingsEqual(prefs.keybindings[k] ?? [], ov[k] ?? []),
    );
  };

  const renderKeybindingGroup = (
    title: string,
    group: 'subtitle' | 'playback' | 'workspace',
  ) => {
    const rows = KEYBINDING_META.filter((m) => m.group === group);
    return (
      <div className={styles.settingGroup}>
        <div className={styles.settingGroupTitle}>{title}</div>
        {rows.map((meta) => {
          const combos = prefs.keybindings[meta.id] ?? [];
          const modified = !keybindingsEqual(combos, DEFAULT_KEYBINDINGS[meta.id]);
          const isRecAppend =
            recording?.action === meta.id && recording.slotIndex === -1;

          return (
            <div key={meta.id} className={styles.settingRow}>
              <div className={styles.settingInfo}>
                <div className={styles.settingLabel}>{meta.label}</div>
                <div className={styles.settingDesc}>{meta.description}</div>
              </div>
              <div className={styles.settingControl}>
                <div className={styles.keyPillList}>
                  {combos.map((combo, idx) => {
                    const isRecSlot =
                      recording?.action === meta.id && recording.slotIndex === idx;
                    return (
                      <span key={`${combo}-${idx}`} className={styles.keyPillWrap}>
                        <button
                          type="button"
                          className={`${styles.keyPillBtn} ${
                            isRecSlot ? styles.keyPillRecording : ''
                          }`}
                          onClick={() =>
                            setRecording({ action: meta.id, slotIndex: idx })
                          }
                          title="点击后按下新按键即可改绑"
                        >
                          {isRecSlot ? '请按键…' : formatKeyCombo(combo)}
                        </button>
                        {combos.length > 1 && (
                          <button
                            type="button"
                            className={styles.keyPillRemove}
                            onClick={() =>
                              setKeybinding(
                                meta.id,
                                combos.filter((_, i) => i !== idx),
                              )
                            }
                            title="移除此副键"
                          >
                            <X size={10} />
                          </button>
                        )}
                      </span>
                    );
                  })}
                  {combos.length < 2 && (
                    <button
                      type="button"
                      className={`${styles.keyPillAdd} ${
                        isRecAppend ? styles.keyPillRecording : ''
                      }`}
                      onClick={() =>
                        setRecording({ action: meta.id, slotIndex: -1 })
                      }
                      title="添加备用快捷键"
                    >
                      {isRecAppend ? '请按键…' : <Plus size={11} />}
                    </button>
                  )}
                </div>
                <ResetIconBtn
                  modified={modified}
                  onReset={() => {
                    resetKeybinding(meta.id);
                    setConflictNotice(null);
                  }}
                  title={`恢复默认 (${DEFAULT_KEYBINDINGS[meta.id]
                    .map(formatKeyCombo)
                    .join(' / ')})`}
                />
              </div>
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div
      className={styles.modalBackdrop}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={styles.settingsModal}
        role="dialog"
        aria-modal="true"
        aria-label="SubLens 偏好设置"
      >
        <div className={styles.settingsHeader}>
          <div>
            <div className={styles.settingsTitle}>偏好设置</div>
            <div className={styles.settingsSubtitle}>
              所有偏好由本地 prefs.json 统一持久保存，更新版本自动继承
            </div>
          </div>
          <button
            type="button"
            className={styles.ghostBtn}
            onClick={onClose}
            title="关闭设置 (Esc)"
          >
            <X size={15} />
          </button>
        </div>

        <div className={styles.settingsBody}>
          <nav className={styles.settingsNav}>
            <button
              type="button"
              className={`${styles.settingsNavItem} ${
                section === 'keybindings' ? styles.settingsNavActive : ''
              }`}
              onClick={() => setSection('keybindings')}
            >
              <Keyboard size={14} /> 快捷键
            </button>
            <button
              type="button"
              className={`${styles.settingsNavItem} ${
                section === 'playback' ? styles.settingsNavActive : ''
              }`}
              onClick={() => setSection('playback')}
            >
              <SlidersHorizontal size={14} /> 播放与学习
            </button>
            <button
              type="button"
              className={`${styles.settingsNavItem} ${
                section === 'companion' ? styles.settingsNavActive : ''
              }`}
              onClick={() => setSection('companion')}
            >
              <Sparkles size={14} /> AI 对话
            </button>
            <button
              type="button"
              className={`${styles.settingsNavItem} ${
                section === 'diagnostics' ? styles.settingsNavActive : ''
              }`}
              onClick={() => setSection('diagnostics')}
            >
              <Wrench size={14} /> 片库与诊断
            </button>
          </nav>

          <div className={styles.settingsContent}>
            {section === 'keybindings' && (
              <>
                <div className={styles.presetGrid}>
                  {(['standard', 'subtitle-first'] as const).map((pid) => {
                    const preset = KEYBINDING_PRESETS[pid];
                    const active = isPresetActive(pid);
                    return (
                      <button
                        key={pid}
                        type="button"
                        className={`${styles.presetCard} ${
                          active ? styles.presetCardActive : ''
                        }`}
                        onClick={() => {
                          applyKeybindingPreset(pid);
                          setConflictNotice(null);
                        }}
                      >
                        <div className={styles.presetCardTitle}>{preset.name}</div>
                        <div className={styles.presetCardDesc}>
                          {preset.description}
                        </div>
                      </button>
                    );
                  })}
                </div>

                {conflictNotice && (
                  <div className={styles.settingNotice}>{conflictNotice}</div>
                )}

                {renderKeybindingGroup('字幕与台词精听', 'subtitle')}
                {renderKeybindingGroup('播放与进度控制', 'playback')}
                {renderKeybindingGroup('工作台与面板', 'workspace')}
              </>
            )}

            {section === 'playback' && (
              <div className={styles.settingGroup}>
                <div className={styles.settingGroupTitle}>观影与查词行为</div>

                <div className={styles.settingRow}>
                  <div className={styles.settingInfo}>
                    <div className={styles.settingLabel}>外观主题</div>
                    <div className={styles.settingDesc}>
                      默认暖炭黑深色模式，护眼更适合夜间看番
                    </div>
                  </div>
                  <div className={styles.settingControl}>
                    <div className={styles.segControl}>
                      <button
                        type="button"
                        className={`${styles.segBtn} ${
                          prefs.darkMode ? styles.segBtnActive : ''
                        }`}
                        onClick={() => updatePrefs({ darkMode: true })}
                      >
                        深色
                      </button>
                      <button
                        type="button"
                        className={`${styles.segBtn} ${
                          !prefs.darkMode ? styles.segBtnActive : ''
                        }`}
                        onClick={() => updatePrefs({ darkMode: false })}
                      >
                        浅色
                      </button>
                    </div>
                    <ResetIconBtn
                      modified={prefs.darkMode !== DEFAULT_PREFS.darkMode}
                      onReset={() => resetPrefKey('darkMode')}
                    />
                  </div>
                </div>

                <div className={styles.settingRow}>
                  <div className={styles.settingInfo}>
                    <div className={styles.settingLabel}>按秒快进 / 后退步长</div>
                    <div className={styles.settingDesc}>
                      按下「按秒快进/后退」快捷键时单次跳转的秒数
                    </div>
                  </div>
                  <div className={styles.settingControl}>
                    <div className={styles.segControl}>
                      {[2, 3, 5, 10].map((sec) => (
                        <button
                          key={sec}
                          type="button"
                          className={`${styles.segBtn} ${
                            prefs.seekStepSec === sec ? styles.segBtnActive : ''
                          }`}
                          onClick={() => updatePrefs({ seekStepSec: sec })}
                        >
                          {sec}s
                        </button>
                      ))}
                    </div>
                    <ResetIconBtn
                      modified={prefs.seekStepSec !== DEFAULT_PREFS.seekStepSec}
                      onReset={() => resetPrefKey('seekStepSec')}
                    />
                  </div>
                </div>

                <div className={styles.settingRow}>
                  <div className={styles.settingInfo}>
                    <div className={styles.settingLabel}>长按快进临时倍速</div>
                    <div className={styles.settingDesc}>
                      长按「按秒快进」键时临时切换的倍速，松手恢复原速
                    </div>
                  </div>
                  <div className={styles.settingControl}>
                    <div className={styles.segControl}>
                      {[2.0, 2.5, 3.0, 4.0].map((rate) => (
                        <button
                          key={rate}
                          type="button"
                          className={`${styles.segBtn} ${
                            Math.abs(prefs.holdSpeedRate - rate) < 0.05
                              ? styles.segBtnActive
                              : ''
                          }`}
                          onClick={() => updatePrefs({ holdSpeedRate: rate })}
                        >
                          {rate}x
                        </button>
                      ))}
                    </div>
                    <ResetIconBtn
                      modified={
                        Math.abs(prefs.holdSpeedRate - DEFAULT_PREFS.holdSpeedRate) >
                        0.05
                      }
                      onReset={() => resetPrefKey('holdSpeedRate')}
                    />
                  </div>
                </div>

                <div className={styles.settingRow}>
                  <div className={styles.settingInfo}>
                    <div className={styles.settingLabel}>字幕轴微调默认步长</div>
                    <div className={styles.settingDesc}>
                      单按字幕提前/延后键时的调整量（按住 Shift 始终为 0.1s）
                    </div>
                  </div>
                  <div className={styles.settingControl}>
                    <div className={styles.segControl}>
                      {[0.1, 0.2, 0.5, 1.0].map((step) => (
                        <button
                          key={step}
                          type="button"
                          className={`${styles.segBtn} ${
                            Math.abs(prefs.subOffsetStepSec - step) < 0.02
                              ? styles.segBtnActive
                              : ''
                          }`}
                          onClick={() => updatePrefs({ subOffsetStepSec: step })}
                        >
                          {step}s
                        </button>
                      ))}
                    </div>
                    <ResetIconBtn
                      modified={
                        Math.abs(
                          prefs.subOffsetStepSec - DEFAULT_PREFS.subOffsetStepSec,
                        ) > 0.02
                      }
                      onReset={() => resetPrefKey('subOffsetStepSec')}
                    />
                  </div>
                </div>

                <div className={styles.settingRow}>
                  <div className={styles.settingInfo}>
                    <div className={styles.settingLabel}>点词查词典时自动暂停</div>
                    <div className={styles.settingDesc}>
                      单击字幕单词查看离线释义时自动暂停播放
                    </div>
                  </div>
                  <div className={styles.settingControl}>
                    <div className={styles.segControl}>
                      <button
                        type="button"
                        className={`${styles.segBtn} ${
                          prefs.autoPauseOnSelect ? styles.segBtnActive : ''
                        }`}
                        onClick={() => updatePrefs({ autoPauseOnSelect: true })}
                      >
                        开启
                      </button>
                      <button
                        type="button"
                        className={`${styles.segBtn} ${
                          !prefs.autoPauseOnSelect ? styles.segBtnActive : ''
                        }`}
                        onClick={() => updatePrefs({ autoPauseOnSelect: false })}
                      >
                        关闭
                      </button>
                    </div>
                    <ResetIconBtn
                      modified={
                        prefs.autoPauseOnSelect !== DEFAULT_PREFS.autoPauseOnSelect
                      }
                      onReset={() => resetPrefKey('autoPauseOnSelect')}
                    />
                  </div>
                </div>
              </div>
            )}

            {section === 'companion' && (
              <div className={styles.settingGroup}>
                <div className={styles.settingGroupTitle}>AI 对话引擎</div>

                <div className={styles.settingRow} style={{ flexDirection: 'column', alignItems: 'stretch', gap: 10 }}>
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                    <div className={styles.settingInfo}>
                      <div className={styles.settingLabel}>当前 AI 后端引擎</div>
                      <div className={styles.settingDesc}>
                        默认「自动检测」优先复用本机订阅 CLI（Antigravity → Codex → Claude Code），也支持通用 API Key
                      </div>
                    </div>
                    <button
                      type="button"
                      className={styles.chipBtn}
                      style={{ height: 26, fontSize: 11.5 }}
                      disabled={ai.aiChecking}
                      onClick={() => void ai.refreshAiStatus()}
                    >
                      {ai.aiChecking ? (
                        <Loader2 size={12} className={styles.stepStateSpin} />
                      ) : (
                        <RefreshCw size={12} />
                      )}
                      重新检测
                    </button>
                  </div>

                  <div className={styles.segControl} style={{ flexWrap: 'wrap' }}>
                    {(
                      [
                        { id: 'auto', label: '自动检测' },
                        { id: 'agy', label: 'Antigravity' },
                        { id: 'codex', label: 'Codex (ChatGPT)' },
                        { id: 'claude', label: 'Claude Code' },
                        { id: 'openai-compat', label: '通用 API' },
                      ] as { id: AiProviderId; label: string }[]
                    ).map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className={`${styles.segBtn} ${
                          prefs.aiProvider === item.id ? styles.segBtnActive : ''
                        }`}
                        onClick={() => {
                          setAiTestResult(null);
                          void ai.saveAiConfig({ aiProvider: item.id });
                        }}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>

                  {ai.aiStatus?.providers && ai.aiStatus.providers.length > 0 && (
                    <div className={styles.aiStatusGrid}>
                      {ai.aiStatus.providers.map((p) => {
                        const isActive = ai.aiStatus?.activeProvider === p.id && p.available;
                        return (
                          <div
                            key={p.id}
                            className={`${styles.aiStatusChip} ${
                              isActive ? styles.aiStatusChipActive : ''
                            }`}
                            title={p.path || p.detail || p.label}
                          >
                            <span
                              className={`${styles.aiStatusDot} ${
                                p.available ? styles.aiStatusDotOk : styles.aiStatusDotIdle
                              }`}
                            />
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {p.label}
                            </span>
                            <span className={styles.muted} style={{ fontSize: 10.5, flexShrink: 0 }}>
                              {isActive ? '使用中' : p.available ? '可用' : '未就绪'}
                            </span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                {(prefs.aiProvider === 'openai-compat' ||
                  ai.aiStatus?.activeProvider === 'openai-compat') && (
                  <div className={styles.settingHintCard}>
                    <div style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
                      通用 OpenAI 兼容 API（DeepSeek / Gemini / OpenRouter / 通义千问 / Ollama）
                    </div>
                    <div className={styles.aiPresetRow}>
                      {AI_API_PRESETS.map((preset) => (
                        <button
                          key={preset.id}
                          type="button"
                          className={`${styles.chipBtn} ${
                            preset.baseUrl &&
                            apiBaseDraft.trim().replace(/\/+$/, '') === preset.baseUrl
                              ? styles.chipBtnAccent
                              : ''
                          }`}
                          style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                          onClick={() => {
                            if (preset.baseUrl) setApiBaseDraft(preset.baseUrl);
                            if (preset.defaultModel) setApiModelDraft(preset.defaultModel);
                            setAiTestResult(null);
                          }}
                        >
                          {preset.label}
                        </button>
                      ))}
                    </div>

                    <div className={styles.aiSettingsApiGrid}>
                      <div className={styles.aiFieldGroup}>
                        <label className={styles.aiFieldLabel}>Base URL</label>
                        <input
                          className={styles.aiFieldInput}
                          value={apiBaseDraft}
                          onChange={(e) => setApiBaseDraft(e.target.value)}
                          placeholder="https://api.deepseek.com/v1"
                          spellCheck={false}
                        />
                      </div>
                      <div className={styles.aiFieldGroup}>
                        <label className={styles.aiFieldLabel}>模型 ID</label>
                        <input
                          className={styles.aiFieldInput}
                          value={apiModelDraft}
                          onChange={(e) => setApiModelDraft(e.target.value)}
                          placeholder="deepseek-chat / gemini-2.5-flash"
                          spellCheck={false}
                        />
                      </div>
                    </div>

                    <div className={styles.aiFieldGroup}>
                      <label className={styles.aiFieldLabel}>
                        API Key（仅保存在本机 prefs.json，绝不暴露给局域网；Ollama 本地可留空）
                      </label>
                      <div className={styles.aiKeyWrap}>
                        <input
                          className={styles.aiFieldInput}
                          type={showApiKey ? 'text' : 'password'}
                          value={apiKeyDraft}
                          onChange={(e) => setApiKeyDraft(e.target.value)}
                          placeholder="sk-..."
                          spellCheck={false}
                        />
                        <button
                          type="button"
                          className={styles.aiKeyEyeBtn}
                          onClick={() => setShowApiKey((v) => !v)}
                        >
                          {showApiKey ? <EyeOff size={13} /> : <Eye size={13} />}
                        </button>
                      </div>
                    </div>

                    {aiTestResult && (
                      <div
                        className={
                          aiTestResult.ok ? styles.aiTestOk : styles.aiTestErr
                        }
                      >
                        {aiTestResult.ok && <CheckCircle2 size={13} />}
                        <span>{aiTestResult.message}</span>
                      </div>
                    )}

                    {aiTestResult?.discoveredModels &&
                      aiTestResult.discoveredModels.length > 0 && (
                        <div className={styles.aiPresetRow}>
                          {aiTestResult.discoveredModels.slice(0, 8).map((m) => (
                            <button
                              key={m}
                              type="button"
                              className={styles.chipBtn}
                              style={{ height: 22, padding: '0 7px', fontSize: 10.5 }}
                              onClick={() => setApiModelDraft(m)}
                            >
                              {m}
                            </button>
                          ))}
                        </div>
                      )}

                    <div className={styles.aiFormActions}>
                      <button
                        type="button"
                        className={styles.chipBtn}
                        disabled={aiBusy || !apiBaseDraft.trim()}
                        onClick={async () => {
                          setAiBusy(true);
                          setAiTestResult(null);
                          try {
                            await ai.saveAiConfig({
                              aiProvider: 'openai-compat',
                              aiApiBaseUrl: apiBaseDraft.trim(),
                              aiApiKey: apiKeyDraft.trim(),
                              aiApiModel: apiModelDraft.trim(),
                            });
                            const res = await ai.testAiConnection();
                            setAiTestResult(res);
                          } finally {
                            setAiBusy(false);
                          }
                        }}
                      >
                        {aiBusy ? (
                          <Loader2 size={12} className={styles.stepStateSpin} />
                        ) : (
                          <Zap size={12} />
                        )}
                        测试连接
                      </button>
                      <button
                        type="button"
                        className={`${styles.chipBtn} ${styles.chipBtnAccent}`}
                        disabled={aiBusy || !apiBaseDraft.trim() || !apiModelDraft.trim()}
                        onClick={async () => {
                          setAiBusy(true);
                          setAiTestResult(null);
                          try {
                            const st = await ai.saveAiConfig({
                              aiProvider: 'openai-compat',
                              aiApiBaseUrl: apiBaseDraft.trim(),
                              aiApiKey: apiKeyDraft.trim(),
                              aiApiModel: apiModelDraft.trim(),
                            });
                            setAiTestResult({
                              ok: Boolean(st?.available),
                              provider: 'openai-compat',
                              message: st?.available
                                ? '已保存并切换到通用 API 引擎'
                                : '已保存，但请检查 Base URL / 模型与 Key 是否完整',
                              latencyMs: 0,
                            });
                          } finally {
                            setAiBusy(false);
                          }
                        }}
                      >
                        保存 API 配置
                      </button>
                    </div>
                  </div>
                )}

                <div className={styles.settingRow}>
                  <div className={styles.settingInfo}>
                    <div className={styles.settingLabel}>默认对话模型</div>
                    <div className={styles.settingDesc}>
                      当前引擎（{ai.aiStatus?.activeLabel ?? 'AI 对话'}）默认选中的模型
                    </div>
                  </div>
                  <div className={styles.settingControl}>
                    <select
                      className={styles.settingSelect}
                      value={ai.selectedModel}
                      onChange={(e) => ai.setSelectedModel(e.target.value)}
                    >
                      {ai.models.length > 0 ? (
                        ai.models.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.label}
                          </option>
                        ))
                      ) : (
                        <option value={ai.selectedModel}>{ai.selectedModel}</option>
                      )}
                    </select>
                    <ResetIconBtn
                      modified={prefs.selectedModel !== DEFAULT_PREFS.selectedModel}
                      onReset={() => resetPrefKey('selectedModel')}
                    />
                  </div>
                </div>

                <div className={styles.settingRow}>
                  <div className={styles.settingInfo}>
                    <div className={styles.settingLabel}>提问默认附带当前画面截图</div>
                    <div className={styles.settingDesc}>
                      开启后发送聊天默认截取轻量 JPG 画面发给 AI（也可随时在输入框单次切换）
                    </div>
                  </div>
                  <div className={styles.settingControl}>
                    <div className={styles.segControl}>
                      <button
                        type="button"
                        className={`${styles.segBtn} ${
                          prefs.includeFrameByDefault ? styles.segBtnActive : ''
                        }`}
                        onClick={() => ai.setIncludeFrameByDefault(true)}
                      >
                        带画面
                      </button>
                      <button
                        type="button"
                        className={`${styles.segBtn} ${
                          !prefs.includeFrameByDefault ? styles.segBtnActive : ''
                        }`}
                        onClick={() => ai.setIncludeFrameByDefault(false)}
                      >
                        纯文本
                      </button>
                    </div>
                    <ResetIconBtn
                      modified={
                        prefs.includeFrameByDefault !==
                        DEFAULT_PREFS.includeFrameByDefault
                      }
                      onReset={() => resetPrefKey('includeFrameByDefault')}
                    />
                  </div>
                </div>
              </div>
            )}

            {section === 'diagnostics' && (
              <div className={styles.settingGroup}>
                <div className={styles.settingGroupTitle}>片库自愈与排障诊断</div>

                <div className={styles.settingRow}>
                  <div className={styles.settingInfo}>
                    <div className={styles.settingLabel}>启动时自动开启局域网播放服务</div>
                    <div className={styles.settingDesc}>
                      允许同一 Wi-Fi 下的手机通过扫码或主屏幕图标直连本机片库（端口 {prefs.lanPort}）
                    </div>
                  </div>
                  <div className={styles.settingControl}>
                    <div className={styles.segControl}>
                      <button
                        type="button"
                        className={`${styles.segBtn} ${
                          prefs.lanAutoStart ? styles.segBtnActive : ''
                        }`}
                        onClick={() => updatePrefs({ lanAutoStart: true })}
                      >
                        自动开启
                      </button>
                      <button
                        type="button"
                        className={`${styles.segBtn} ${
                          !prefs.lanAutoStart ? styles.segBtnActive : ''
                        }`}
                        onClick={() => updatePrefs({ lanAutoStart: false })}
                      >
                        手动开启
                      </button>
                    </div>
                    <ResetIconBtn
                      modified={prefs.lanAutoStart !== DEFAULT_PREFS.lanAutoStart}
                      onReset={() => resetPrefKey('lanAutoStart')}
                    />
                  </div>
                </div>

                <div className={styles.settingRow}>
                  <div className={styles.settingInfo}>
                    <div className={styles.settingLabel}>临时显示隐藏目录</div>
                    <div className={styles.settingDesc}>
                      默认隐藏 .sublens 及 Windows 标记为「隐藏」的目录（同步隐藏其最近观看与笔记）；仅本次会话生效，重启自动恢复隐藏
                    </div>
                  </div>
                  <div className={styles.settingControl}>
                    <div className={styles.segControl}>
                      <button
                        type="button"
                        className={`${styles.segBtn} ${
                          !explorer.showHiddenFiles ? styles.segBtnActive : ''
                        }`}
                        onClick={() => {
                          if (explorer.showHiddenFiles) {
                            void explorer.toggleShowHiddenFiles();
                          }
                        }}
                      >
                        已隐藏
                      </button>
                      <button
                        type="button"
                        className={`${styles.segBtn} ${
                          explorer.showHiddenFiles ? styles.segBtnActive : ''
                        }`}
                        onClick={() => {
                          if (!explorer.showHiddenFiles) {
                            void explorer.toggleShowHiddenFiles();
                          }
                        }}
                      >
                        本次会话已显示
                      </button>
                    </div>
                  </div>
                </div>

                <div className={styles.settingRow}>
                  <div className={styles.settingInfo}>
                    <div className={styles.settingLabel}>片库数据目录（.sublens）</div>
                    <div className={styles.settingDescMono}>
                      {library.storageDataDir || '尚未选择片库根目录'}
                    </div>
                  </div>
                  <div className={styles.settingControl}>
                    <button
                      type="button"
                      className={styles.chipBtn}
                      disabled={!library.storageDataDir}
                      onClick={() => {
                        if (library.storageDataDir) {
                          void explorer.openSystemPath(library.storageDataDir);
                        }
                      }}
                    >
                      <FolderOpen size={12} /> 打开目录
                    </button>
                  </div>
                </div>

                <div className={styles.settingRow}>
                  <div className={styles.settingInfo}>
                    <div className={styles.settingLabel}>黑匣子诊断日志（sublens.log）</div>
                    <div className={styles.settingDescMono}>
                      {logPath || '启动后自动生成'}
                    </div>
                  </div>
                  <div className={styles.settingControl}>
                    <button
                      type="button"
                      className={styles.chipBtn}
                      disabled={!logPath}
                      onClick={() => {
                        if (logPath) void explorer.openSystemPath(logPath);
                      }}
                    >
                      <FileText size={12} /> 打开日志
                    </button>
                  </div>
                </div>

                <div className={styles.settingHintCard}>
                  <div>
                    <strong>统一内容指纹自愈已启用：</strong>
                    观看进度、字幕轴偏移、生词笔记与 AI 对话均通过 128KB 内容指纹绑定（AI 对话兼顾剧集号洗版兜底），在资源管理器或使用 Agent 批量移动、重命名片库文件后会自动静默找回。
                  </div>
                  <div>
                    <strong>快捷切换提示：</strong>
                    日常也可直接按{' '}
                    <code>
                      {prefs.keybindings.toggleHiddenFiles?.[0]
                        ? formatKeyCombo(prefs.keybindings.toggleHiddenFiles[0])
                        : 'Ctrl + Shift + H'}
                    </code>{' '}
                    临时显示/隐藏系统隐藏目录（可在左侧「快捷键」中自定义，重启自动恢复隐藏）。
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className={styles.settingsFooter}>
          <button
            type="button"
            className={styles.ghostBtn}
            onClick={() => {
              resetAllPrefs();
              setConflictNotice('已将所有快捷键与偏好恢复为默认设置（保留片库与手动排序）');
            }}
          >
            <RotateCcw size={12} /> 恢复全部默认设置
          </button>
          <button
            type="button"
            className={`${styles.chipBtn} ${styles.chipBtnAccent}`}
            onClick={onClose}
          >
            完成
          </button>
        </div>
      </div>
    </div>
  );
};
