import React, { useCallback, useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Power,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { usePrefs } from '@/core/hooks';
import {
  isTauriRuntime,
  tauriApi,
  type LanServerInfoDto,
} from '@/core/tauriBridge';
import styles from './anthropicClaude.module.css';

interface LanCompanionModalProps {
  open: boolean;
  onClose: () => void;
}

export const LanCompanionModal: React.FC<LanCompanionModalProps> = ({
  open,
  onClose,
}) => {
  const { prefs, updatePrefs } = usePrefs();
  const [info, setInfo] = useState<LanServerInfoDto | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const refreshStatus = useCallback(async () => {
    if (!isTauriRuntime()) {
      setInfo({
        running: true,
        port: prefs.lanPort || 17420,
        lanIp: '192.168.1.100',
        hostname: 'sublens-pc',
        ipUrl: `http://192.168.1.100:${prefs.lanPort || 17420}`,
        mdnsUrl: `http://sublens-pc.local:${prefs.lanPort || 17420}`,
        pairUrl: `http://192.168.1.100:${prefs.lanPort || 17420}/?token=preview&mobile=1`,
        pin: '4829',
        qrSvg: '',
        powerStatus: {
          afterEpisode: false,
          keepAwakeActive: false,
        },
      });
      return;
    }
    try {
      const st = await tauriApi.lanGetStatus();
      setInfo(st);
      setErrorMsg(st.error ?? null);
    } catch (err) {
      setErrorMsg(String(err));
    }
  }, [prefs.lanPort]);

  useEffect(() => {
    if (!open) {
      setConfirmReset(false);
      return;
    }
    void refreshStatus();
    const timer = window.setInterval(() => {
      void refreshStatus();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [open, refreshStatus]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const handleToggleServer = async () => {
    if (!isTauriRuntime()) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const next = info?.running
        ? await tauriApi.lanStop()
        : await tauriApi.lanStart(prefs.lanPort || 17420);
      setInfo(next);
      setErrorMsg(next.error ?? null);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRegeneratePin = async () => {
    if (!confirmReset) {
      setConfirmReset(true);
      return;
    }
    setConfirmReset(false);
    if (!isTauriRuntime()) return;
    setBusy(true);
    try {
      const next = await tauriApi.lanRegeneratePin();
      setInfo(next);
    } catch (err) {
      setErrorMsg(String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCancelPower = async () => {
    if (!isTauriRuntime()) return;
    try {
      await tauriApi.powerCancel();
      await refreshStatus();
    } catch (err) {
      setErrorMsg(String(err));
    }
  };

  const copyText = (key: string, text: string) => {
    void navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      window.setTimeout(() => setCopiedKey(null), 1600);
    });
  };

  const power = info?.powerStatus;
  const hasPowerSchedule =
    Boolean(power?.scheduledAction) || Boolean(power?.afterEpisode);

  return (
    <div
      className={styles.modalBackdrop}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className={styles.settingsModal}
        style={{ width: 'min(580px, 92vw)', height: 'auto', maxHeight: '86vh' }}
        role="dialog"
        aria-modal="true"
        aria-label="局域网播放"
      >
        <div className={styles.settingsHeader}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <Smartphone size={16} style={{ color: 'var(--accent)', flexShrink: 0 }} />
            <span className={styles.settingsTitle}>局域网播放</span>
            <span
              style={{
                fontSize: 11.5,
                fontWeight: 500,
                padding: '2px 8px',
                borderRadius: 99,
                background: info?.running ? 'var(--accent-soft)' : 'var(--bg-subtle)',
                color: info?.running ? 'var(--accent)' : 'var(--ink-muted)',
              }}
            >
              {info?.running
                ? `● 运行中 · 端口 ${info.port}`
                : '○ 已停止'}
            </span>
          </div>
          <button
            type="button"
            className={styles.ghostBtn}
            onClick={onClose}
            title="关闭 (Esc)"
          >
            <X size={15} />
          </button>
        </div>

        <div
          className={styles.settingsContent}
          style={{ padding: '18px 20px', display: 'flex', flexDirection: 'column', gap: 16 }}
        >
          {errorMsg && (
            <div className={styles.settingNotice} style={{ color: '#e57373' }}>
              {errorMsg}
            </div>
          )}

          {hasPowerSchedule && (
            <div
              className={styles.settingNotice}
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 10,
              }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                <Power size={13} />
                {power?.scheduledAction === 'shutdown' && typeof power.remainingSec === 'number'
                  ? `手机端已安排电脑在 ${Math.ceil(power.remainingSec / 60)} 分钟内关机（剩余 ${power.remainingSec}s）`
                  : '手机端已开启「本集播完自动关机」'}
              </span>
              <button
                type="button"
                className={`${styles.chipBtn} ${styles.chipBtnAccent}`}
                onClick={() => void handleCancelPower()}
              >
                撤销关机
              </button>
            </div>
          )}

          {/* Main QR + Connection Details Card */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '176px 1fr',
              gap: 18,
              alignItems: 'center',
              padding: 16,
              borderRadius: 'var(--r-lg)',
              background: 'var(--bg-elevated)',
              border: '1px solid var(--border-soft)',
            }}
          >
            <div
              style={{
                width: 176,
                height: 176,
                borderRadius: 12,
                overflow: 'hidden',
                background: '#FAF9F5',
                border: '1px solid var(--border)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: 6,
                opacity: info?.running ? 1 : 0.38,
                transition: 'opacity 180ms ease',
              }}
            >
              {info?.qrSvg ? (
                <div
                  style={{ width: '100%', height: '100%' }}
                  dangerouslySetInnerHTML={{ __html: info.qrSvg }}
                />
              ) : (
                <span className={styles.muted} style={{ fontSize: 12 }}>
                  预览二维码占位
                </span>
              )}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span style={{ fontSize: 12, color: 'var(--ink-muted)' }}>配对 PIN 码</span>
                  <span
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 18,
                      fontWeight: 700,
                      letterSpacing: '0.16em',
                      color: 'var(--accent)',
                      padding: '2px 10px',
                      borderRadius: 8,
                      background: 'var(--accent-soft)',
                    }}
                  >
                    {info?.pin ?? '----'}
                  </span>
                </div>
                <button
                  type="button"
                  className={styles.chipBtn}
                  disabled={busy}
                  onClick={() => void handleRegeneratePin()}
                  title="重置后已配对手机需要重新扫码或输入新 PIN"
                >
                  <RefreshCw size={11} />
                  {confirmReset ? '再点确认重置' : '重置'}
                </button>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '6px 10px',
                    borderRadius: 8,
                    background: 'var(--bg-subtle)',
                    border: '1px solid var(--border-soft)',
                  }}
                >
                  <span
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 12,
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {info?.ipUrl ?? '...'}
                  </span>
                  <button
                    type="button"
                    className={styles.ghostBtn}
                    style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                    onClick={() => info?.pairUrl && copyText('ip', info.pairUrl)}
                    title="复制带免密配对令牌的完整地址"
                  >
                    {copiedKey === 'ip' ? <Check size={12} /> : <Copy size={12} />}
                    {copiedKey === 'ip' ? '已复制' : '复制'}
                  </button>
                </div>

                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 8,
                    padding: '6px 10px',
                    borderRadius: 8,
                    background: 'var(--bg-subtle)',
                    border: '1px solid var(--border-soft)',
                  }}
                >
                  <span
                    style={{
                      fontFamily: 'var(--font-mono)',
                      fontSize: 11.5,
                      color: 'var(--ink-secondary)',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {info?.mdnsUrl ?? '...'}
                  </span>
                  <button
                    type="button"
                    className={styles.ghostBtn}
                    style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                    onClick={() => info?.mdnsUrl && copyText('mdns', info.mdnsUrl)}
                    title="复制 .local 局域网域名（IP 变动时依然有效）"
                  >
                    {copiedKey === 'mdns' ? <Check size={12} /> : <Copy size={12} />}
                  </button>
                </div>
              </div>

              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 2 }}>
                <button
                  type="button"
                  disabled={busy}
                  className={`${styles.chipBtn} ${
                    info?.running ? '' : styles.chipBtnAccent
                  }`}
                  onClick={() => void handleToggleServer()}
                >
                  {info?.running ? <WifiOff size={12} /> : <Wifi size={12} />}
                  {info?.running ? '暂停局域网服务' : '开启局域网服务'}
                </button>
                {power?.keepAwakeActive && (
                  <span style={{ fontSize: 11.5, color: 'var(--accent)' }}>
                    防自动睡眠已激活
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Startup Toggle Row */}
          <div className={styles.settingRow} style={{ padding: '10px 14px' }}>
            <div className={styles.settingInfo}>
              <div className={styles.settingLabel}>启动 SubLens 时自动开启局域网服务</div>
              <div className={styles.settingDesc}>
                开启后同一 Wi-Fi 下的手机或平板可直接连接电脑片库，外出用公共 Wi-Fi 时可随时关闭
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
            </div>
          </div>

          {/* Concise Usage & Privacy Hints */}
          <div className={styles.settingHintCard}>
            <div style={{ display: 'flex', alignItems: 'flex-start', gap: 6 }}>
              <ShieldCheck size={14} style={{ flexShrink: 0, marginTop: 2, color: 'var(--accent)' }} />
              <div>
                <strong>iPhone 使用提示：</strong>
                连同一 Wi-Fi 用相机扫二维码即可免密直连；在 Safari 点底部分享 →「添加到主屏幕」，以后直接点图标全屏打开、无需重扫。隐藏目录默认锁定，可在手机端输入 PIN 临时解锁。若首次无法连通，请允许 Windows 防火墙放行 SubLens 专用网络访问。
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
