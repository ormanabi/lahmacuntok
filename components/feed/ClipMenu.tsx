"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CheckIcon, FlagIcon, ShieldIcon, TrashIcon } from "@/components/icons";
import { socialErrorText } from "@/lib/feed/format";
import type { Clip } from "@/lib/feed/types";
import { callRpc, loginUrl } from "@/lib/social/client";
import { useFeed } from "@/lib/store/feed";
import { useFlag, useSession } from "@/lib/store/session";
import { useUi } from "@/lib/store/ui";

const QUALITIES = ["Otomatik (8K 240fps)", "8K 240fps", "4K 120fps", "1080p60 HD", "720p"] as const;

/** The "more" button on a clip: quality selector, report, delete (owner or admin), open in admin panel. */
export function ClipMenu({ clip, signedIn, children }: { clip: Clip; signedIn: boolean; children: ReactNode }) {
  const router = useRouter();
  const reports = useFlag("reports");
  const admin = useSession((s) => s.admin);
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [qualityOpen, setQualityOpen] = useState(false);
  const [quality, setQuality] = useState<(typeof QUALITIES)[number]>("Otomatik (8K 240fps)");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent | TouchEvent) => {
      if (!ref.current?.contains(e.target as Node)) {
        setOpen(false);
        setQualityOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setQualityOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const canReport = reports && !clip.mine;
  const canDelete = clip.mine || admin;

  async function remove() {
    const res = await callRpc("delete_video", { video_id: clip.id });
    if (!res.ok) return useUi.getState().showToast(socialErrorText(res.code));
    setOpen(false);
    useFeed.getState().remove(clip.id);
    useUi.getState().showToast("Video kalıcı olarak silindi");
    router.refresh();
  }

  const row = "flex h-11 w-full items-center gap-3 px-4 text-left text-[14px] text-text hover:bg-hover";
  return (
    <div ref={ref} className="relative" data-no-swipe>
      <button
        type="button"
        aria-label="Daha fazla seçenek"
        aria-haspopup="menu"
        aria-expanded={open}
        data-rail="more"
        onClick={() => {
          setOpen(!open);
          setConfirming(false);
          setQualityOpen(false);
        }}
        className="grid h-12 w-12 place-items-center rounded-full bg-black/35 backdrop-blur-sm transition-transform active:scale-90 desk:bg-white/10 desk:hover:bg-white/20"
      >
        {children}
      </button>
      {open && (
        <div
          role="menu"
          style={{ boxShadow: "var(--menu-shadow)" }}
          className="menu-pop absolute bottom-14 right-0 z-40 w-[240px] overflow-hidden rounded-xl bg-surface py-1"
        >
          <button
            role="menuitem"
            type="button"
            className={`${row} justify-between`}
            onClick={() => setQualityOpen((v) => !v)}
          >
            <span className="truncate">Kalite: {quality.replace("Otomatik ", "")}</span>
            <span className="pill !h-5 !px-2 !text-[11px] !text-[var(--link)]">Ultra HD</span>
          </button>
          {qualityOpen && (
            <div className="border-y border-divider bg-hover/40 py-1">
              {QUALITIES.map((q) => (
                <button
                  key={q}
                  role="menuitemradio"
                  aria-checked={quality === q}
                  type="button"
                  onClick={() => {
                    setQuality(q);
                    setQualityOpen(false);
                    useUi.getState().showToast(`Kalite: ${q}`);
                  }}
                  className="flex h-9 w-full items-center justify-between px-5 text-left text-[13px] text-text hover:bg-hover"
                >
                  <span>{q}</span>
                  {quality === q && <CheckIcon className="h-4 w-4 text-[var(--link)]" />}
                </button>
              ))}
            </div>
          )}
          {canReport && (
            <button
              role="menuitem"
              type="button"
              className={row}
              onClick={() => {
                setOpen(false);
                if (!signedIn) return router.push(loginUrl(`/v/${clip.id}`));
                useFeed.getState().openSheet("report");
              }}
            >
              <FlagIcon className="h-5 w-5 text-icon" />
              Bildir
            </button>
          )}
          {canDelete &&
            (confirming ? (
              <button role="menuitem" type="button" className={`${row} !text-error`} onClick={() => void remove()} data-confirm-delete>
                <TrashIcon className="h-5 w-5 shrink-0" />
                Kalıcı silmek için tekrar dokun
              </button>
            ) : (
              <button role="menuitem" type="button" className={row} onClick={() => setConfirming(true)}>
                <TrashIcon className="h-5 w-5 text-icon" />
                Videoyu sil
              </button>
            ))}
          {admin && (
            <a role="menuitem" href={`/admin/videos?q=${clip.id}`} className={row}>
              <ShieldIcon className="h-5 w-5 text-icon" />
              Yönetici panelinde aç
            </a>
          )}
        </div>
      )}
    </div>
  );
}
