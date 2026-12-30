import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  RefreshCw,
  Terminal,
  Zap,
} from 'lucide-react';
import { useCompanion, usePrefs } from '@/core/hooks';
import { AI_API_PRESETS, type AiProviderId } from '@/core/prefs';
import type { AiTestResultDto } from '@/core/tauriBridge';
import styles from './anthropicClaude.module.css';

const CLI_INSTALL_HINTS: Record<string, string> = {
  agy: '复用 Google Antigravity 订阅 · 需已登录 agy',
  codex: '复用 ChatGPT 订阅 · 支持桌面端内置或 @openai/codex',
  claude: '复用 Claude 订阅 · 需本机已登录 claude CLI',
};

export const AiSetupCard: React.FC<{ onOpenSettings?: () => void }> = ({
  onOpenSettings,
}) => {
  const ai = useCompanion();
  const { prefs } = usePrefs();

  const cliProviders = (ai.aiStatus?.providers ?? []).filter(
    (p) => p.id !== 'openai-compat',
  );
  const anyCliFound = cliProviders.some((p) => p.available);

  const [showApiForm, setShowApiForm] = useState(!anyCliFound);
  const [baseUrl, setBaseUrl] = useState(
    prefs.aiApiBaseUrl || AI_API_PRESETS[0].baseUrl,
  );
  const [apiKey, setApiKey] = useState(prefs.aiApiKey || '');
  const [apiModel, setApiModel] = useState(
    prefs.aiApiModel || AI_API_PRESETS[0].defaultModel,
  );
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<AiTestResultDto | null>(null);

  useEffect(() => {
    if (!anyCliFound) setShowApiForm(true);
  }, [anyCliFound]);

  const applyPreset = (presetId: string) => {
    const p = AI_API_PRESETS.find((x) => x.id === presetId);
    if (!p) return;
    if (p.baseUrl) setBaseUrl(p.baseUrl);
    if (p.defaultModel) setApiModel(p.defaultModel);
    setTestResult(null);
  };

  const handleSelectCli = async (providerId: AiProviderId) => {
    setSaving(true);
    try {
      await ai.saveAiConfig({ aiProvider: providerId });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveApi = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!baseUrl.trim() || !apiModel.trim()) return;
    setSaving(true);
    setTestResult(null);
    try {
      const st = await ai.saveAiConfig({
        aiProvider: 'openai-compat',
        aiApiBaseUrl: baseUrl.trim(),
        aiApiKey: apiKey.trim(),
        aiApiModel: apiModel.trim(),
      });
      if (!st?.available) {
        setTestResult({
          ok: false,
          provider: 'openai-compat',
          message: '配置未完整：非本地地址需填写 API Key',
          latencyMs: 0,
        });
      }
    } finally {
      setSaving(false);
    }
  };

  const handleTestApi = async () => {
    if (!baseUrl.trim() || !apiModel.trim()) return;
    setTesting(true);
    setTestResult(null);
    try {
      await ai.saveAiConfig({
        aiProvider: 'openai-compat',
        aiApiBaseUrl: baseUrl.trim(),
        aiApiKey: apiKey.trim(),
        aiApiModel: apiModel.trim(),
      });
      const res = await ai.testAiConnection();
      setTestResult(res);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className={styles.aiSetupCard}>
      <div className={styles.aiSetupHeader}>
        <div className={styles.aiSetupTitle}>
          <span className={styles.claudeSpark}>✦</span>
          <span>连接 AI 服务</span>
        </div>
        <button
          type="button"
          className={styles.ghostBtn}
          style={{ height: 24, padding: '0 7px', fontSize: 11 }}
          onClick={() => void ai.refreshAiStatus()}
          disabled={ai.aiChecking}
          title="重新扫描本机已安装的 CLI"
        >
          {ai.aiChecking ? (
            <Loader2 size={12} className={styles.stepStateSpin} />
          ) : (
            <RefreshCw size={12} />
          )}
          重新检测
        </button>
      </div>

      <div className={styles.aiSetupSub}>
        优先免 API 费复用本机订阅 CLI（Antigravity / Codex / Claude Code），也支持 DeepSeek、Gemini、Ollama 等通用接口。
      </div>

      {/* Local Subscription CLIs */}
      <div className={styles.aiSetupSection}>
        <div className={styles.aiSetupLabel}>
          <Terminal size={12} /> 本机 CLI 直连（免 API 费）
        </div>
        <div className={styles.aiProviderList}>
          {cliProviders.map((p) => (
            <button
              key={p.id}
              type="button"
              className={`${styles.aiProviderItem} ${
                p.available ? styles.aiProviderItemReady : ''
              }`}
              disabled={!p.available || saving}
              onClick={() => void handleSelectCli(p.id)}
            >
              <span
                className={`${styles.aiStatusDot} ${
                  p.available ? styles.aiStatusDotOk : styles.aiStatusDotIdle
                }`}
              />
              <div className={styles.aiProviderMeta}>
                <div className={styles.aiProviderName}>{p.label}</div>
                <div className={styles.aiProviderDesc}>
                  {p.available
                    ? p.version
                      ? `已就绪 · ${p.version}`
                      : '已就绪 · 点击立即连接'
                    : CLI_INSTALL_HINTS[p.id] ?? '未检测到可执行文件'}
                </div>
              </div>
              <span className={styles.aiProviderBadge}>
                {p.available ? '一键连接' : '未检测到'}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Universal OpenAI-Compatible API */}
      <div className={styles.aiSetupSection}>
        <button
          type="button"
          className={styles.aiApiToggleBtn}
          onClick={() => setShowApiForm((v) => !v)}
        >
          <span className={styles.aiSetupLabel}>
            <KeyRound size={12} /> 通用 API Key（DeepSeek / Gemini / OpenRouter / Ollama）
          </span>
          <span className={styles.muted} style={{ fontSize: 11 }}>
            {showApiForm ? '收起' : '展开配置'}
          </span>
        </button>

        {showApiForm && (
          <form className={styles.aiApiForm} onSubmit={handleSaveApi}>
            <div className={styles.aiPresetRow}>
              {AI_API_PRESETS.map((preset) => {
                const active =
                  preset.baseUrl &&
                  baseUrl.trim().replace(/\/+$/, '') === preset.baseUrl;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className={`${styles.chipBtn} ${
                      active ? styles.chipBtnAccent : ''
                    }`}
                    style={{ height: 24, padding: '0 8px', fontSize: 11 }}
                    onClick={() => applyPreset(preset.id)}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            <div className={styles.aiFieldGroup}>
              <label className={styles.aiFieldLabel}>Base URL</label>
              <input
                className={styles.aiFieldInput}
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="https://api.deepseek.com/v1"
                spellCheck={false}
              />
            </div>

            <div className={styles.aiFieldGroup}>
              <label className={styles.aiFieldLabel}>
                API Key（Ollama 等本地模型可留空，仅存本机）
              </label>
              <div className={styles.aiKeyWrap}>
                <input
                  className={styles.aiFieldInput}
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="sk-..."
                  spellCheck={false}
                />
                <button
                  type="button"
                  className={styles.aiKeyEyeBtn}
                  onClick={() => setShowKey((v) => !v)}
                  title={showKey ? '隐藏 Key' : '显示 Key'}
                >
                  {showKey ? <EyeOff size={13} /> : <Eye size={13} />}
                </button>
              </div>
            </div>

            <div className={styles.aiFieldGroup}>
              <label className={styles.aiFieldLabel}>模型名称</label>
              <input
                className={styles.aiFieldInput}
                value={apiModel}
                onChange={(e) => setApiModel(e.target.value)}
                placeholder="deepseek-chat / gemini-2.5-flash / qwen2.5:14b"
                spellCheck={false}
              />
            </div>

            {testResult && (
              <div
                className={
                  testResult.ok ? styles.aiTestOk : styles.aiTestErr
                }
              >
                {testResult.ok && <CheckCircle2 size={13} />}
                <span>{testResult.message}</span>
              </div>
            )}

            <div className={styles.aiFormActions}>
              <button
                type="button"
                className={styles.chipBtn}
                disabled={testing || !baseUrl.trim() || !apiModel.trim()}
                onClick={() => void handleTestApi()}
              >
                {testing ? (
                  <Loader2 size={12} className={styles.stepStateSpin} />
                ) : (
                  <Zap size={12} />
                )}
                测试连接
              </button>
              <button
                type="submit"
                className={`${styles.chipBtn} ${styles.chipBtnAccent}`}
                disabled={saving || !baseUrl.trim() || !apiModel.trim()}
              >
                {saving ? '正在连接…' : '保存并连接'}
              </button>
            </div>
          </form>
        )}
      </div>

      <div className={styles.aiSetupFoot}>
        <span>不连接 AI 也可照常使用 0ms 离线词典、振假名与全部观影功能。</span>
        {onOpenSettings && (
          <button
            type="button"
            className={styles.aiLinkBtn}
            onClick={onOpenSettings}
          >
            打开完整设置
          </button>
        )}
      </div>
    </div>
  );
};
