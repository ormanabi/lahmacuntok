"use client";

import type Hls from "hls.js";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { HeartIcon, PlayIcon } from "@/components/icons";
import { clipLength } from "@/lib/feed/format";
import { DOUBLE_TAP_MS, FAST_RATE, HOLD_MS, holdAction, isDoubleTap, movedTooFar, scrubTime, type HoldAction } from "@/lib/feed/gestures";

/** Safari (desktop and iOS) plays HLS itself; everybody else gets hls.js for .m3u8 streams. */
function preferNative(video: HTMLVideoElement): boolean {
  if (!video.canPlayType("application/vnd.apple.mpegurl")) return false;
  const ua = navigator.userAgent;
  return /safari/i.test(ua) && !/chrome|chromium|crios|android|edg/i.test(ua);
}

export type ClipPlayerHandle = {
  togglePlay: () => void;
  setFastHold: (on: boolean) => void;
};

/**
 * One clip's video.
 * Supports both direct MP4/WebM/MOV/MKV files (HTTP 206 Range) and HLS (.m3u8).
 * Engagement (like, save, follow, comment, menu) never changes `open` or `src`,
 * so playback never restarts or stutters. Holding anywhere on the video (or
 * holding Spacebar in the feed) plays at 2x speed until released.
 */
export function ClipPlayer({
  src,
  poster,
  mode,
  muted,
  cover = true,
  gestures = true,
  scrub = true,
  ref,
  onWatched,
  onDoubleTap,
  onSoundBlocked,
}: {
  src: string | null;
  poster: string | null;
  mode: "active" | "preload" | "poster";
  muted: boolean;
  cover?: boolean;
  gestures?: boolean;
  scrub?: boolean;
  ref?: Ref<ClipPlayerHandle>;
  onWatched?: (seconds: number) => void;
  onDoubleTap?: () => void;
  onSoundBlocked?: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [paused, setPaused] = useState(false);
  const [progress, setProgress] = useState(0);
  const [failed, setFailed] = useState(false);
  const [held, setHeld] = useState<HoldAction | null>(null);
  const [burst, setBurst] = useState(0);
  const [scrubbing, setScrubbing] = useState<{ at: number; total: number } | null>(null);
  const press = useRef<{ x: number; y: number; timer: ReturnType<typeof setTimeout> | undefined } | null>(null);
  const lastTap = useRef(0);
  const single = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const swallowClick = useRef(false);
  const open = mode !== "poster" && src !== null;
  const active = mode === "active";

  // Open the stream for the clip on screen and the next one; let it go otherwise.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !open || !src) return;
    let hls: Hls | null = null;
    let cancelled = false;
    setFailed(false);
    const isHls = /\.m3u8($|\?)/i.test(src);
    if (!isHls || preferNative(video)) {
      video.preload = "auto";
      video.src = src;
    } else {
      void import("hls.js").then(({ default: HlsClass }) => {
        if (cancelled) return;
        if (!HlsClass.isSupported()) {
          video.src = src;
          return;
        }
        hls = new HlsClass({ maxBufferLength: 10, backBufferLength: 10, capLevelToPlayerSize: false });
        hls.on(HlsClass.Events.ERROR, (_e, data) => {
          if (!data.fatal || !hls) return;
          if (data.type === HlsClass.ErrorTypes.NETWORK_ERROR) hls.startLoad();
          else if (data.type === HlsClass.ErrorTypes.MEDIA_ERROR) hls.recoverMediaError();
          else setFailed(true);
        });
        hls.loadSource(new URL(src, window.location.href).toString());
        hls.attachMedia(video);
      });
    }
    return () => {
      cancelled = true;
      video.pause();
      hls?.destroy();
      video.removeAttribute("src");
      video.load();
      setProgress(0);
    };
  }, [open, src]);

  // Play while on screen; pause and rewind when it leaves.
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !open) return;
    if (!active) {
      video.pause();
      video.playbackRate = 1;
      return;
    }
    let cancelled = false;
    const play = () => {
      video.play().catch((err: unknown) => {
        if (cancelled) return;
        if (!video.muted && err instanceof DOMException && err.name === "NotAllowedError") {
          video.muted = true;
          onSoundBlocked?.();
          video.play().catch(() => !cancelled && setPaused(true));
        } else if (!(err instanceof DOMException && err.name === "AbortError")) setPaused(true);
      });
    };
    play();
    video.addEventListener("canplay", play, { once: true });
    return () => {
      cancelled = true;
      video.removeEventListener("canplay", play);
      onWatched?.(video.currentTime);
      video.playbackRate = 1;
      video.pause();
      try {
        video.currentTime = 0;
      } catch {
        // Not seekable yet.
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, open]);

  useEffect(() => {
    if (videoRef.current) videoRef.current.muted = muted;
  }, [muted, mode]);

  const togglePlay = () => {
    const video = videoRef.current;
    if (!video || !active) return;
    if (video.paused) void video.play().catch(() => setPaused(true));
    else video.pause();
  };

  const setFastHold = (on: boolean) => {
    const video = videoRef.current;
    if (!video || !active) return;
    if (on) {
      if (video.paused) void video.play().catch(() => setPaused(true));
      video.playbackRate = FAST_RATE;
      setHeld("fast");
    } else {
      video.playbackRate = 1;
      setHeld(null);
    }
  };

  useImperativeHandle(ref, () => ({ togglePlay, setFastHold }));

  const endHold = (fromLift: boolean) => {
    const video = videoRef.current;
    clearTimeout(press.current?.timer);
    press.current = null;
    if (!held || !video) return;
    if (held === "fast") video.playbackRate = 1;
    else void video.play().catch(() => setPaused(true));
    setHeld(null);
    if (fromLift) swallowClick.current = true;
  };

  const seekTo = (clientX: number, bar: HTMLElement) => {
    const video = videoRef.current;
    if (!video) return;
    const box = bar.getBoundingClientRect();
    const t = scrubTime(clientX, box.left, box.width, video.duration);
    video.currentTime = t;
    setScrubbing({ at: t, total: video.duration });
    setProgress(video.duration > 0 ? t / video.duration : 0);
  };

  return (
    <div className="absolute inset-0" data-clip-player={mode}>
      <video
        ref={videoRef}
        poster={poster ?? undefined}
        loop
        playsInline
        muted={muted}
        preload="none"
        onPlay={() => setPaused(false)}
        onPause={() => setPaused(true)}
        onError={() => setFailed(true)}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          if (v.duration > 0) setProgress(v.currentTime / v.duration);
        }}
        className={`h-full w-full bg-black ${cover ? "object-cover" : "object-contain"}`}
      />
      <button
        type="button"
        aria-label={paused ? "Oynat" : "Duraklat"}
        data-clip-tap
        data-held={held ?? undefined}
        className="absolute inset-0 cursor-pointer select-none [-webkit-touch-callout:none]"
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          swallowClick.current = false;
          if (!active || e.button !== 0) return;
          const box = e.currentTarget.getBoundingClientRect();
          const action = gestures ? holdAction(e.clientX - box.left, box.width) : "fast";
          const timer = setTimeout(() => {
            const video = videoRef.current;
            if (!video) return;
            if (action === "fast") {
              if (video.paused) void video.play().catch(() => setPaused(true));
              video.playbackRate = FAST_RATE;
            } else {
              video.pause();
            }
            setHeld(action);
          }, HOLD_MS);
          press.current = { x: e.clientX, y: e.clientY, timer };
        }}
        onPointerMove={(e) => {
          const p = press.current;
          if (p && !held && movedTooFar(e.clientX - p.x, e.clientY - p.y)) {
            clearTimeout(p.timer);
            press.current = null;
          }
        }}
        onPointerUp={() => endHold(true)}
        onPointerCancel={() => endHold(false)}
        onPointerLeave={() => endHold(false)}
        onClick={(e) => {
          if (swallowClick.current) {
            swallowClick.current = false;
            return;
          }
          if (!gestures || e.detail === 0) return togglePlay();
          clearTimeout(single.current);
          if (isDoubleTap(e.timeStamp, lastTap.current)) {
            lastTap.current = 0;
            setBurst((n) => n + 1);
            onDoubleTap?.();
            return;
          }
          lastTap.current = e.timeStamp;
          single.current = setTimeout(togglePlay, DOUBLE_TAP_MS);
        }}
      >
        {burst > 0 && (
          <span key={burst} aria-hidden data-heart-burst className="heart-burst pointer-events-none absolute left-1/2 top-1/2">
            <HeartIcon className="h-28 w-28 text-[var(--accent)] drop-shadow-lg" />
          </span>
        )}
        {active && held === "fast" && (
          <span
            data-speed-pill
            className="over-video speed-pill pointer-events-none absolute left-1/2 top-14 z-20 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-black/65 px-3.5 py-1.5 text-[13px] font-semibold text-white backdrop-blur-sm"
          >
            <span>2x hızda</span>
            <span aria-hidden className="tracking-tighter text-[var(--accent)]">
              ▸▸
            </span>
          </span>
        )}
        {active && paused && !held && scrubbing === null && !failed && src && (
          <span className="absolute left-1/2 top-1/2 grid h-[72px] w-[72px] -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-black/45 backdrop-blur-xs transition-transform">
            <PlayIcon className="h-10 w-10 text-white" />
          </span>
        )}
      </button>
      {(failed || !src) && active && (
        <p className="over-video pointer-events-none absolute inset-x-6 top-1/2 -translate-y-1/2 text-center text-[14px] text-white">
          Bu video şu anda oynatılamıyor.
        </p>
      )}
      {active && !scrub && (
        <div aria-hidden className="absolute inset-x-0 bottom-0 h-[3px] bg-white/25">
          <div className="h-full bg-[var(--brand)]" style={{ width: `${Math.round(progress * 1000) / 10}%` }} />
        </div>
      )}
      {active && scrub && (
        <div
          role="slider"
          tabIndex={0}
          aria-label="Video ilerleme çubuğu"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
          data-no-swipe
          data-scrub
          className="group absolute inset-x-0 bottom-0 flex h-6 cursor-pointer touch-none items-end"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            seekTo(e.clientX, e.currentTarget);
          }}
          onPointerMove={(e) => scrubbing !== null && seekTo(e.clientX, e.currentTarget)}
          onPointerUp={() => setScrubbing(null)}
          onPointerCancel={() => setScrubbing(null)}
          onKeyDown={(e) => {
            const video = videoRef.current;
            if (!video || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
            e.preventDefault();
            video.currentTime = Math.min(video.duration || 0, Math.max(0, video.currentTime + (e.key === "ArrowRight" ? 2 : -2)));
          }}
        >
          {scrubbing !== null && (
            <span className="over-video absolute bottom-8 left-1/2 -translate-x-1/2 rounded-full bg-black/60 px-3 py-1 text-[14px] font-medium tabular-nums text-white">
              {clipLength(scrubbing.at)} / {clipLength(scrubbing.total)}
            </span>
          )}
          <div className={`w-full bg-white/25 transition-[height] group-hover:h-[6px] ${scrubbing !== null ? "h-[6px]" : "h-[3px]"}`}>
            <div className="h-full bg-[var(--brand)]" style={{ width: `${Math.round(progress * 1000) / 10}%` }} />
          </div>
        </div>
      )}
    </div>
  );
}
