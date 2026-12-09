import { AdminShell } from "@/components/admin/AdminShell";

export const metadata = { title: "Yönetici | LahmacunTok", robots: { index: false } };

export default function AdminLayout({ children }: LayoutProps<"/admin">) {
  return <AdminShell>{children}</AdminShell>;
}
