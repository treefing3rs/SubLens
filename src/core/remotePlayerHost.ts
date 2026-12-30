import type Hls from 'hls.js';
import { logDiag } from './diagLog';
import {
  remoteApi,
  withRemoteTokenQuery,
  type MediaProbeInfoDto,
} from './remoteBridge';
import type { MpvRuntimeStateDto } from './tauriBridge';
import type { MediaTrack } from './types';

export interface RemoteStreamSnapshot {
  sessionId: string | null;
  filePath: string | null;
  streamStartSec: number;
  seekingTargetSec: number | null;
  isDirect: boolean;
  probe: MediaProbeInfoDto | null;
  audioIdx: number;
  loading: boolean;
  buffering: boolean;
  error: string | null;
}

type StateCallback = (s: MpvRuntimeStateDto) => void;
type SnapshotListener = (snap: RemoteStreamSnapshot) => void;
type EndedCallback = () => void;

class RemotePlayerHost {
  private video: HTMLVideoElement | null = null;
  private hls: Hls | null = null;
  private stateCb: StateCallback | null = null;
  private endedCb: EndedCallback | null = null;
  private snapListeners = new Set<SnapshotListener>();

  private snap: RemoteStreamSnapshot = {
    sessionId: null,
    filePath: null,
    streamStartSec: 0,
    seekingTargetSec: null,
    isDirect: false,
    probe: null,
    audioIdx: 0,
    loading: false,
    buffering: false,
    error: null,
  };

  private openSeq = 0;
  private seekRestartTimer: number | null = null;
  private desiredRate = 1.0;
  private pendingDirectSeekSec: number | null = null;
  private activeMediaUrl: string | null = null;

  setCallbacks(onState: StateCallback, onEnded: EndedCallback) {
    this.stateCb = onState;
    this.endedCb = onEnded;
  }

  getSnapshot(): RemoteStreamSnapshot {
    return this.snap;
  }

  subscribeSnapshot(fn: SnapshotListener): () => void {
    this.snapListeners.add(fn);
    fn(this.snap);
    return () => {
      this.snapListeners.delete(fn);
    };
  }

  private updateSnap(patch: Partial<RemoteStreamSnapshot>) {
    this.snap = { ...this.snap, ...patch };
    for (const fn of this.snapListeners) fn(this.snap);
  }

  attachVideo(el: HTMLVideoElement | null) {
    if (this.video === el) return;
    this.detachVideoListeners();
    this.video = el;
    if (el) {
      el.addEventListener('timeupdate', this.handleVideoEvent);
      el.addEventListener('play', this.handleVideoEvent);
      el.addEventListener('pause', this.handleVideoEvent);
      el.addEventListener('ratechange', this.handleVideoEvent);
      el.addEventListener('loadedmetadata', this.handleLoadedMetadata);
      el.addEventListener('waiting', this.handleWaiting);
      el.addEventListener('playing', this.handlePlaying);
      el.addEventListener('canplay', this.handlePlaying);
      el.addEventListener('seeked', this.handleSeeked);
      el.addEventListener('ended', this.handleEnded);
      el.addEventListener('error', this.handleError);
      // If a stream was opened before the <video> mounted, attach it now
      if (this.activeMediaUrl) {
        if (this.snap.isDirect) {
          this.attachDirectMedia(this.activeMediaUrl, true);
        } else {
          this.attachPlaylist(this.activeMediaUrl, true);
        }
      }
    }
  }

  private detachVideoListeners() {
    const el = this.video;
    if (!el) return;
    el.removeEventListener('timeupdate', this.handleVideoEvent);
    el.removeEventListener('play', this.handleVideoEvent);
    el.removeEventListener('pause', this.handleVideoEvent);
    el.removeEventListener('ratechange', this.handleVideoEvent);
    el.removeEventListener('loadedmetadata', this.handleLoadedMetadata);
    el.removeEventListener('waiting', this.handleWaiting);
    el.removeEventListener('playing', this.handlePlaying);
    el.removeEventListener('canplay', this.handlePlaying);
    el.removeEventListener('seeked', this.handleSeeked);
    el.removeEventListener('ended', this.handleEnded);
    el.removeEventListener('error', this.handleError);
  }

  private destroyHls() {
    if (this.hls) {
      this.hls.destroy();
      this.hls = null;
    }
  }

  private buildAudioTracks(): MediaTrack[] {
    const tracks = this.snap.probe?.audioTracks ?? [];
    return tracks.map((t, idx) => ({
      id: idx + 1,
      type: 'audio',
      title:
        [t.title, t.lang?.toUpperCase(), `${t.codec} ${t.channels}ch`]
          .filter(Boolean)
          .join(' · ') || `音轨 ${idx + 1}`,
      lang: t.lang || undefined,
      selected: idx === this.snap.audioIdx,
    }));
  }

  getActualCurrentTimeSec(): number {
    if (this.snap.seekingTargetSec !== null) {
      return this.snap.seekingTargetSec;
    }
    const v = this.video;
    if (!v || !Number.isFinite(v.currentTime)) return this.snap.streamStartSec;
    return this.snap.isDirect ? v.currentTime : this.snap.streamStartSec + v.currentTime;
  }

  private emitRuntimeState() {
    if (!this.stateCb) return;
    const v = this.video;
    const probe = this.snap.probe;
    const actualTime = this.getActualCurrentTimeSec();
    const totalDur =
      probe && probe.durationSec > 0
        ? probe.durationSec
        : v && Number.isFinite(v.duration)
          ? this.snap.isDirect
            ? v.duration
            : this.snap.streamStartSec + v.duration
          : 0;

    this.stateCb({
      isPlaying: Boolean(v && !v.paused && !v.ended),
      currentTimeSec: Math.min(actualTime, totalDur || actualTime),
      durationSec: totalDur,
      volume: v ? Math.round(v.volume * 100) : 100,
      muted: Boolean(v?.muted),
      playbackRate: v?.playbackRate || this.desiredRate,
      videoWidth: probe?.width || v?.videoWidth || undefined,
      videoHeight: probe?.height || v?.videoHeight || undefined,
      audioTracks: this.buildAudioTracks(),
      subtitleTracks: [],
    });
  }

  private handleLoadedMetadata = () => {
    const v = this.video;
    if (v && this.snap.isDirect && this.pendingDirectSeekSec !== null) {
      const target = this.pendingDirectSeekSec;
      this.pendingDirectSeekSec = null;
      try {
        v.currentTime = target;
      } catch {
        // Ignore if browser rejects early seek
      }
    }
    this.emitRuntimeState();
  };

  private handleVideoEvent = () => {
    this.emitRuntimeState();
  };

  private handleWaiting = () => {
    this.updateSnap({ buffering: true });
  };

  private handlePlaying = () => {
    this.updateSnap({ buffering: false, loading: false, seekingTargetSec: null, error: null });
    this.emitRuntimeState();
  };

  private handleSeeked = () => {
    this.updateSnap({ buffering: false, seekingTargetSec: null });
    this.emitRuntimeState();
  };

  private handleEnded = () => {
    this.emitRuntimeState();
    // Only treat as true episode end if we are near the end of probed duration
    const dur = this.snap.probe?.durationSec ?? 0;
    const actual = this.getActualCurrentTimeSec();
    if (dur > 10 && actual >= dur - 8) {
      logDiag('INFO', 'mobile:video', `episode ended at ${actual.toFixed(1)}s / ${dur.toFixed(1)}s`);
      this.endedCb?.();
    }
  };

  private handleError = () => {
    const err = this.video?.error;
    const msg = err
      ? `视频解码错误 (code=${err.code}${err.message ? `: ${err.message}` : ''})`
      : '视频流加载失败';
    logDiag('ERROR', 'mobile:video', msg);
    this.updateSnap({ loading: false, buffering: false, error: msg });
  };

  private attachDirectMedia(mediaUrl: string, autoplay: boolean) {
    const v = this.video;
    if (!v) return;
    this.destroyHls();
    v.src = mediaUrl;
    v.load();
    v.playbackRate = this.desiredRate;
    if (autoplay) {
      void v.play().catch(() => {
        // iOS may require first tap to unmute/start playback
      });
    }
  }

  private attachPlaylist(playlistUrl: string, autoplay: boolean) {
    const v = this.video;
    if (!v) return;
    this.destroyHls();

    // iOS Safari & macOS Safari natively support fMP4 HLS inside <video playsInline>
    const nativeHls =
      v.canPlayType('application/vnd.apple.mpegurl') !== '' ||
      v.canPlayType('application/x-mpegURL') !== '';

    if (nativeHls) {
      v.src = playlistUrl;
      v.load();
      v.playbackRate = this.desiredRate;
      if (autoplay) {
        void v.play().catch(() => {
          // iOS may require first tap to unmute/start playback
        });
      }
      return;
    }

    // Lazily load hls.js (~620 kB) ONLY on non-Safari browsers so Desktop, Overlay & iPhone Safari stay ultra-light!
    const seqAtStart = this.openSeq;
    void import('hls.js')
      .then(({ default: HlsCtor }) => {
        if (seqAtStart !== this.openSeq || this.video !== v) return;
        if (HlsCtor.isSupported()) {
          const hls = new HlsCtor({
            enableWorker: true,
            lowLatencyMode: false,
            backBufferLength: 60,
            maxBufferLength: 30,
          });
          this.hls = hls;
          hls.loadSource(playlistUrl);
          hls.attachMedia(v);
          hls.on(HlsCtor.Events.MANIFEST_PARSED, () => {
            v.playbackRate = this.desiredRate;
            if (autoplay) {
              void v.play().catch(() => {});
            }
          });
          hls.on(HlsCtor.Events.ERROR, (_ev, data) => {
            if (data.fatal) {
              const msg = `HLS 流错误: ${data.type} / ${data.details}`;
              logDiag('ERROR', 'mobile:hls', msg);
              this.updateSnap({ loading: false, buffering: false, error: msg });
            }
          });
          return;
        }
        this.updateSnap({
          loading: false,
          error: '当前浏览器不支持 HLS 播放，请使用 iPhone Safari 打开',
        });
      })
      .catch((err) => {
        if (seqAtStart !== this.openSeq) return;
        this.updateSnap({
          loading: false,
          error: `加载 HLS 播放模块失败：${String(err)}`,
        });
      });
  }

  /** Immediately pauses & clears previous video before switching episodes so stale timeupdate events never pollute the new episode's history. */
  resetForNewFile(): void {
    this.openSeq += 1;
    this.pendingDirectSeekSec = null;
    this.activeMediaUrl = null;
    if (this.seekRestartTimer) {
      window.clearTimeout(this.seekRestartTimer);
      this.seekRestartTimer = null;
    }
    this.destroyHls();
    if (this.video) {
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
    }
    const prevSid = this.snap.sessionId;
    this.updateSnap({
      sessionId: null,
      filePath: null,
      streamStartSec: 0,
      seekingTargetSec: null,
      isDirect: false,
      probe: null,
      audioIdx: 0,
      loading: true,
      buffering: true,
      error: null,
    });
    if (prevSid) {
      void remoteApi.streamStop(prevSid).catch(() => {});
    }
  }

  async openStream(
    filePath: string,
    startSec = 0,
    audioIdx = 0,
    autoplay = true,
  ): Promise<void> {
    const seq = ++this.openSeq;
    this.updateSnap({
      filePath,
      audioIdx,
      loading: true,
      buffering: true,
      error: null,
    });

    try {
      const resp = await remoteApi.streamStart(filePath, Math.max(0, startSec), audioIdx);
      if (seq !== this.openSeq) return; // Superseded by newer seek/open

      const isDirect = resp.probe.transcodeMode === 'direct';
      const mediaUrl = withRemoteTokenQuery(resp.playlistUrl);
      this.activeMediaUrl = mediaUrl;
      this.pendingDirectSeekSec = isDirect && resp.startSec > 0.5 ? resp.startSec : null;

      this.updateSnap({
        sessionId: resp.sessionId,
        filePath,
        streamStartSec: isDirect ? 0 : resp.startSec,
        seekingTargetSec: isDirect && resp.startSec > 0.5 ? resp.startSec : null,
        isDirect,
        probe: resp.probe,
        audioIdx,
        loading: false,
        error: null,
      });

      if (isDirect) {
        this.attachDirectMedia(mediaUrl, autoplay);
      } else {
        this.attachPlaylist(mediaUrl, autoplay);
      }
      this.emitRuntimeState();
    } catch (err) {
      if (seq !== this.openSeq) return;
      const msg = err instanceof Error ? err.message : String(err);
      logDiag('ERROR', 'mobile:stream', `openStream failed: ${msg}`);
      this.updateSnap({ loading: false, buffering: false, seekingTargetSec: null, error: msg });
      throw err;
    }
  }

  async seekTo(targetSec: number): Promise<void> {
    const dur = this.snap.probe?.durationSec ?? 0;
    const clamped = Math.max(0, dur > 0 ? Math.min(dur - 0.5, targetSec) : targetSec);
    const v = this.video;

    // Direct Play MP4 (HTTP 206 Byte-Range): 0ms native Safari seek — ZERO FFmpeg restarts!
    if (this.snap.isDirect && this.snap.sessionId && v) {
      if (v.readyState >= 1) {
        this.pendingDirectSeekSec = null;
        this.updateSnap({ seekingTargetSec: clamped, buffering: true });
        try {
          v.currentTime = clamped;
        } catch {
          this.pendingDirectSeekSec = clamped;
        }
        this.emitRuntimeState();
      } else {
        this.pendingDirectSeekSec = clamped;
        this.updateSnap({ seekingTargetSec: clamped, buffering: true });
        this.emitRuntimeState();
      }
      return;
    }

    // HLS Fast path: target is already inside the currently remuxed HLS timeline & metadata is ready -> 0ms seek!
    if (
      v &&
      this.snap.sessionId &&
      !this.snap.loading &&
      v.readyState >= 1 &&
      clamped >= this.snap.streamStartSec &&
      Number.isFinite(v.duration) &&
      v.duration > 1.5 &&
      clamped <= this.snap.streamStartSec + v.duration - 0.6
    ) {
      this.updateSnap({ seekingTargetSec: clamped, buffering: true });
      v.currentTime = Math.max(0, clamped - this.snap.streamStartSec);
      this.emitRuntimeState();
      return;
    }

    // Otherwise debounce & restart FFmpeg keyframe-aligned at targetSec without corrupting streamStartSec
    if (!this.snap.filePath) return;
    if (this.seekRestartTimer) {
      window.clearTimeout(this.seekRestartTimer);
    }
    const filePath = this.snap.filePath;
    const audioIdx = this.snap.audioIdx;

    this.updateSnap({ seekingTargetSec: clamped, buffering: true });
    this.emitRuntimeState();

    this.seekRestartTimer = window.setTimeout(() => {
      this.seekRestartTimer = null;
      void this.openStream(filePath, clamped, audioIdx, true);
    }, 80);
  }

  async seekRelative(deltaSec: number): Promise<void> {
    await this.seekTo(this.getActualCurrentTimeSec() + deltaSec);
  }

  async play(): Promise<void> {
    if (!this.video) return;
    try {
      await this.video.play();
    } catch {
      // Ignore autoplay restriction
    }
    this.emitRuntimeState();
  }

  pause(): void {
    this.video?.pause();
    this.emitRuntimeState();
  }

  async togglePlay(): Promise<boolean> {
    if (!this.video) return false;
    if (this.video.paused) {
      await this.play();
      return true;
    } else {
      this.pause();
      return false;
    }
  }

  setPlaybackRate(rate: number): void {
    const r = Math.max(0.5, Math.min(4.0, rate));
    this.desiredRate = r;
    if (this.video) {
      this.video.playbackRate = r;
    }
    this.emitRuntimeState();
  }

  async selectAudioTrack(trackId: number): Promise<void> {
    const newIdx = Math.max(0, trackId - 1);
    if (!this.snap.filePath || newIdx === this.snap.audioIdx) return;
    const cur = this.getActualCurrentTimeSec();
    const wasPlaying = Boolean(this.video && !this.video.paused);
    await this.openStream(this.snap.filePath, cur, newIdx, wasPlaying);
  }

  async stop(): Promise<void> {
    this.destroyHls();
    if (this.video) {
      this.video.pause();
      this.video.removeAttribute('src');
      this.video.load();
    }
    const sid = this.snap.sessionId;
    this.updateSnap({
      sessionId: null,
      loading: false,
      buffering: false,
      error: null,
    });
    if (sid) {
      void remoteApi.streamStop(sid).catch(() => {});
    }
  }
}

export const remotePlayerHost = new RemotePlayerHost();
