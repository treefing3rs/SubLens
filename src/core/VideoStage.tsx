import React, { useEffect, useRef } from 'react';
import { isTauriRuntime, tauriApi } from '@/core/tauriBridge';
import { useSubLensStore } from '@/stores/useSubLensStore';

interface VideoStageProps {
  className?: string;
  style?: React.CSSProperties;
  /** Optional CSS-pixel top/bottom clip bands (e.g. Cinema edge overlays) so mpv keeps constant full-frame size with zero squirm */
  clipTop?: number;
  clipBottom?: number;
  /** Hide native mpv HWND while a full-window modal (e.g. Settings) is open so Win32 HWND never punches through */
  occluded?: boolean;
  onClick?: React.MouseEventHandler<HTMLDivElement>;
  onDoubleClick?: React.MouseEventHandler<HTMLDivElement>;
  onWheel?: React.WheelEventHandler<HTMLDivElement>;
  children?: React.ReactNode;
}

/**
 * Headless viewport anchor for the native mpv child HWND.
 * Any UI Shell can place <VideoStage /> anywhere in its layout (full-bleed or split).
 * When `clipTop` / `clipBottom` are provided in Cinema/Fullscreen mode, the outer Win32 clip
 * window reveals the WebView2 edge bars while mpv itself remains at constant full-screen size
 * (zero video scaling/wiggle) and native subtitles automatically lift above the bottom bar.
 */
export const VideoStage: React.FC<VideoStageProps> = ({
  className,
  style,
  clipTop = 0,
  clipBottom = 0,
  occluded = false,
  onClick,
  onDoubleClick,
  onWheel,
  children,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const clipRef = useRef({ top: clipTop, bottom: clipBottom, occluded });
  const lastSubPosRef = useRef<number>(100);
  const hasMedia = useSubLensStore((s) => s.player.media !== null);
  const pausedFrameUrl = useSubLensStore((s) => s.player.pausedFrameUrl);
  const isBrowserPreview = !isTauriRuntime();

  clipRef.current = { top: clipTop, bottom: clipBottom, occluded };

  useEffect(() => {
    if (!isTauriRuntime()) return;
    const el = stageRef.current;
    if (!el) return;

    let rafId = 0;
    const syncBounds = () => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => {
        const rect = el.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        const x = Math.round(rect.left * dpr);
        const y = Math.round(rect.top * dpr);
        const w = Math.round(rect.width * dpr);
        const h = Math.round(rect.height * dpr);
        const ct = Math.max(0, Math.round(clipRef.current.top * dpr));
        const cb = Math.max(0, Math.round(clipRef.current.bottom * dpr));
        const visible = hasMedia && !clipRef.current.occluded && w > 2 && h > 2;
        void tauriApi.playerSetBounds(x, y, w, h, visible, ct, cb);
      });
    };

    syncBounds();

    const ro = new ResizeObserver(syncBounds);
    ro.observe(el);
    window.addEventListener('resize', syncBounds);
    window.addEventListener('scroll', syncBounds, true);

    return () => {
      cancelAnimationFrame(rafId);
      ro.disconnect();
      window.removeEventListener('resize', syncBounds);
      window.removeEventListener('scroll', syncBounds, true);
      void tauriApi.playerSetBounds(0, 0, 0, 0, false, 0, 0);
    };
  }, [hasMedia]);

  // Fast-path clip, modal occlusion & native subtitle anti-overlap lift
  useEffect(() => {
    if (!isTauriRuntime() || !hasMedia) return;
    const el = stageRef.current;
    if (!el) return;

    const rect = el.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const x = Math.round(rect.left * dpr);
    const y = Math.round(rect.top * dpr);
    const w = Math.round(rect.width * dpr);
    const h = Math.round(rect.height * dpr);
    const ct = Math.max(0, Math.round(clipTop * dpr));
    const cb = Math.max(0, Math.round(clipBottom * dpr));
    const visible = !occluded && w > 2 && h > 2;
    void tauriApi.playerSetBounds(x, y, w, h, visible, ct, cb);

    // Lift mpv native subtitles smoothly above the bottom progress bar so they are never occluded
    const nextSubPos =
      clipBottom > 1 && rect.height > 120
        ? Math.max(72, Math.min(100, Math.round(100 - (clipBottom / rect.height) * 100)))
        : 100;
    if (nextSubPos !== lastSubPosRef.current) {
      lastSubPosRef.current = nextSubPos;
      void tauriApi.playerCmd(['set_property', 'sub-pos', nextSubPos]).catch(() => {});
    }
  }, [hasMedia, clipTop, clipBottom, occluded]);

  return (
    <div
      ref={stageRef}
      className={className}
      onClick={onClick}
      onDoubleClick={onDoubleClick}
      onWheel={onWheel}
      style={{
        position: 'relative',
        background: hasMedia ? '#000000' : '#0b0d12',
        ...style,
      }}
    >
      {isBrowserPreview && hasMedia && pausedFrameUrl && (
        <img
          src={pausedFrameUrl}
          alt="Preview Video Frame"
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            pointerEvents: 'none',
          }}
        />
      )}
      {children}
    </div>
  );
};
