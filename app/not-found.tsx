import Link from "next/link";

export const metadata = { title: "Sayfa Bulunamadı | LahmacunTok", robots: { index: false } };

export default function NotFound() {
  return (
    <div data-error-state="404" className="flex min-h-[calc(100dvh-var(--bottom-bar))] flex-col items-center justify-center px-6 text-center">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src="/astronaut-empty.png" alt="" className="h-32 w-32 rounded-2xl object-contain" />
      <h1 className="mt-5 text-[20px] font-medium text-text">Bu sayfa bulunamadı.</h1>
      <p className="mt-2 text-[14px] text-text-2">Bağlantı hatalı veya kaldırılmış olabilir.</p>
      <Link href="/" className="btn-primary mt-5">
        Ana sayfaya dön
      </Link>
    </div>
  );
}
