"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

const TABS = [
  { href: "/admin", label: "Özellikler" },
  { href: "/admin/settings", label: "Ayarlar" },
  { href: "/admin/reports", label: "Bildirimler" },
  { href: "/admin/videos", label: "Videolar" },
  { href: "/admin/accounts", label: "Hesaplar" },
  { href: "/admin/log", label: "Kayıtlar" },
  { href: "/admin/stats", label: "İstatistikler" },
];

/** The frame of every admin page: the title and the row of tabs. */
export function AdminShell({ children }: { children: ReactNode }) {
  const path = usePathname();
  return (
    <div className="mx-auto max-w-[1100px] px-4 py-6 sm:px-6" data-admin>
      <h1 className="text-[24px] font-medium leading-8 text-text">Yönetici Paneli</h1>
      <nav aria-label="Yönetici" className="-mx-4 mt-4 flex gap-1 overflow-x-auto border-b border-divider px-4 sm:mx-0 sm:px-0">
        {TABS.map((tab) => {
          const active = tab.href === "/admin" ? path === "/admin" : path.startsWith(tab.href);
          return (
            <Link
              key={tab.href}
              href={tab.href}
              prefetch={false}
              aria-current={active ? "page" : undefined}
              className={`-mb-px shrink-0 border-b-2 px-3 py-2.5 text-[14px] font-medium transition-colors ${active ? "border-[var(--brand)] text-text" : "border-transparent text-text-2 hover:text-text"}`}
            >
              {tab.label}
            </Link>
          );
        })}
      </nav>
      <div className="pt-6">{children}</div>
    </div>
  );
}

/** Shown on top of an admin page while it runs on made up rows. */
export function PreviewNote() {
  return (
    <p role="status" className="mb-4 rounded-xl border border-divider bg-hover px-4 py-3 text-[14px] text-text" data-admin-preview>
      <span className="font-medium">Veritabanı bağlı değil.</span> Bu veriler önizleme amaçlıdır. Sunucu bağlanana kadar değişiklik yapılamaz.
    </p>
  );
}

export function ChangedBy({ who, when }: { who: { username: string } | null; when: string }) {
  if (!who) return <span className="text-[12px] text-text-3">henüz değiştirilmedi</span>;
  return (
    <span className="text-[12px] text-text-3">
      @{who.username} değiştirdi
      {when && ` · ${when}`}
    </span>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="card px-4 py-10 text-center text-[14px] text-text-2">{children}</p>;
}

export function ListFilter({ q, state, states, placeholder }: { q: string; state: string; states: [string, string][]; placeholder: string }) {
  return (
    <form method="get" className="mb-4 flex flex-wrap gap-2" role="search">
      <input name="q" defaultValue={q} placeholder={placeholder} aria-label="Ara" className="field !h-10 min-w-0 flex-1 text-[14px] sm:max-w-[360px]" />
      <select name="state" defaultValue={state} aria-label="Filtre" className="field !h-10 !w-auto text-[14px]">
        {states.map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <button type="submit" className="btn-ghost">
        Ara
      </button>
    </form>
  );
}
