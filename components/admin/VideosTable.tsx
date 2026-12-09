"use client";

import Link from "next/link";
import type { AdminVideo } from "@/lib/admin/types";
import { clipLength, compactCount, timeAgo } from "@/lib/feed/format";
import { Empty } from "./AdminShell";
import { ConfirmButton } from "./Confirm";
import { useAdminAction } from "./useAdminAction";

function StatusPill({ v }: { v: AdminVideo }) {
  if (v.removed) return <span className="pill pill-bad">kaldırıldı</span>;
  if (v.status === "failed") return <span className="pill pill-bad">hatalı</span>;
  if (v.status !== "ready") return <span className="pill pill-warn">{v.status}</span>;
  if (v.visibility === "private") return <span className="pill">gizli</span>;
  return <span className="pill pill-ok">yayında</span>;
}

/** Every clip, newest first: hide/restore or permanently delete. */
export function VideosTable({ videos, preview }: { videos: AdminVideo[]; preview: boolean }) {
  const { run, busy } = useAdminAction(preview);
  if (videos.length === 0) return <Empty>Eşleşen video bulunamadı.</Empty>;
  return (
    <ul className="card divide-y divide-divider" data-video-list>
      {videos.map((v) => (
        <li key={v.id} className="flex gap-3 p-3 transition-colors hover:bg-hover/40 sm:gap-4 sm:p-4" data-video={v.id}>
          <div className="h-[96px] w-[54px] shrink-0 overflow-hidden rounded-md bg-skeleton">
            {v.thumbnailUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={v.thumbnailUrl} alt="" loading="lazy" className="h-full w-full object-cover" />
            )}
          </div>
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 text-[14px] leading-5 text-text">{v.caption || <span className="text-text-3">açıklama yok</span>}</p>
            <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-text-2">
              <StatusPill v={v} />
              {v.openReports > 0 && <span className="pill pill-warn">{v.openReports} açık bildirim</span>}
              <span>{v.owner ? `@${v.owner.username}` : "silinmiş hesap"}</span>
              <span>· {timeAgo(v.createdAt)}</span>
              {v.durationS !== null && <span>· {clipLength(v.durationS)}</span>}
              <span>· {compactCount(v.viewCount)} izlenme</span>
              <span>· {compactCount(v.likeCount)} beğeni</span>
            </p>
            {v.removed && v.removedReason && <p className="mt-1 text-[12px] text-text-2">Neden: {v.removedReason}</p>}
            {v.status === "failed" && v.error && <p className="mt-1 text-[12px] text-error">{v.error}</p>}
            <div className="mt-2 flex flex-wrap gap-2">
              <Link href={`/v/${v.id}`} prefetch={false} className="btn-ghost btn-sm">
                İzle
              </Link>
              {v.removed ? (
                <button
                  type="button"
                  disabled={busy === v.id}
                  onClick={() => void run(v.id, "admin_restore_video", { p_video: v.id }, "Video yeniden yayına alındı")}
                  className="btn-ghost btn-sm"
                  data-action="restore"
                >
                  Geri yükle
                </button>
              ) : (
                <ConfirmButton
                  label="Yayından kaldır"
                  confirmLabel="Kaldır"
                  reason="Neden (kayıtlarda görünür)"
                  disabled={busy === v.id}
                  testId="remove"
                  onConfirm={(reason) => void run(v.id, "admin_remove_video", { p_video: v.id, p_reason: reason }, "Video yayından kaldırıldı")}
                />
              )}
              <ConfirmButton
                label="Kalıcı sil"
                confirmLabel="Kalıcı olarak sil"
                disabled={busy === v.id}
                testId="delete"
                onConfirm={() => void run(v.id, "delete_video", { video_id: v.id }, "Video kalıcı olarak silindi")}
              />
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
