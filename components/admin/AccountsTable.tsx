"use client";

import Link from "next/link";
import { Avatar } from "@/components/Avatar";
import type { AdminAccount } from "@/lib/admin/types";
import { compactCount, timeAgo } from "@/lib/feed/format";
import { Empty } from "./AdminShell";
import { ConfirmButton } from "./Confirm";
import { useAdminAction } from "./useAdminAction";

/**
 * Every account, newest first: ban and unban, verify, invite, and add/remove admin.
 * Founder account @gekdake is permanently protected from ban or admin removal.
 */
export function AccountsTable({ accounts, preview }: { accounts: AdminAccount[]; preview: boolean }) {
  const { run, busy } = useAdminAction(preview);
  if (accounts.length === 0) return <Empty>Eşleşen hesap bulunamadı.</Empty>;
  return (
    <ul className="card divide-y divide-divider" data-account-list>
      {accounts.map((a) => {
        const isFounder = a.username.toLowerCase() === "gekdake";
        const mark = (name: "verified" | "invited", on: boolean, done: string) =>
          void run(a.id, "admin_set_mark", { p_user: a.id, p_mark: name, p_on: on }, done);
        return (
          <li key={a.id} className="flex gap-3 p-3 transition-colors hover:bg-hover/40 sm:gap-4 sm:p-4" data-account={a.username}>
            <Avatar name={a.displayName} url={a.avatarUrl} size={40} />
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-[14px] text-text">
                <Link href={`/@${a.username}`} prefetch={false} className="font-medium hover:underline">
                  @{a.username}
                </Link>
                <span className="text-text-2">{a.displayName}</span>
                {isFounder && <span className="pill !bg-[var(--accent)] !font-bold !text-black">kurucu</span>}
                {a.isAdmin && <span className="pill !bg-[var(--brand-strong)] !text-white">yönetici</span>}
                {a.banned && <span className="pill pill-bad">yasaklı</span>}
                {a.verified && <span className="pill pill-ok">onaylı</span>}
                {a.invited && <span className="pill">davetli</span>}
                {!a.onboarded && <span className="pill pill-warn">kaydı tamamlanmadı</span>}
              </p>
              <p className="mt-1 text-[12px] text-text-2">
                katılım: {timeAgo(a.createdAt)} · {compactCount(a.videoCount)} video · {compactCount(a.followerCount)} takipçi
                {a.banned && a.bannedReason && ` · yasak nedeni: ${a.bannedReason}`}
              </p>
              <div className="mt-2 flex flex-wrap gap-2">
                {!isFounder && (
                  <button
                    type="button"
                    disabled={busy === a.id}
                    onClick={() => mark("verified", !a.verified, a.verified ? "Onay rozeti kaldırıldı" : "Hesap onaylandı")}
                    className="btn-ghost btn-sm"
                    data-action="verify"
                  >
                    {a.verified ? "Onayı kaldır" : "Onayla"}
                  </button>
                )}
                {!isFounder && (
                  <button
                    type="button"
                    disabled={busy === a.id}
                    onClick={() => mark("invited", !a.invited, a.invited ? "Yükleme daveti kaldırıldı" : "Yükleme daveti verildi")}
                    className="btn-ghost btn-sm"
                    data-action="invite"
                  >
                    {a.invited ? "Daveti kaldır" : "Yükleme daveti ver"}
                  </button>
                )}
                {!isFounder && !a.banned && (
                  <button
                    type="button"
                    disabled={busy === a.id}
                    onClick={() =>
                      void run(
                        a.id,
                        "admin_set_admin",
                        { p_user: a.id, p_on: !a.isAdmin },
                        a.isAdmin ? "Yönetici yetkisi kaldırıldı" : "Yönetici yetkisi verildi",
                      )
                    }
                    className={a.isAdmin ? "btn-ghost btn-sm" : "btn-primary btn-sm"}
                    data-action="admin"
                  >
                    {a.isAdmin ? "Yöneticiliği kaldır" : "Yönetici yap"}
                  </button>
                )}
                {a.banned ? (
                  <button
                    type="button"
                    disabled={busy === a.id}
                    onClick={() => void run(a.id, "admin_unban", { p_user: a.id }, "Hesap yasağı kaldırıldı")}
                    className="btn-ghost btn-sm"
                    data-action="unban"
                  >
                    Yasağı kaldır
                  </button>
                ) : (
                  !a.isAdmin &&
                  !isFounder && (
                    <ConfirmButton
                      label="Yasakla"
                      confirmLabel="Hesabı yasakla"
                      reason="Neden (kayıtlarda görünür)"
                      disabled={busy === a.id}
                      testId="ban"
                      onConfirm={(reason) => void run(a.id, "admin_ban", { p_user: a.id, p_reason: reason }, "Hesap yasaklandı")}
                    />
                  )
                )}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
