"use client";

import "./globals.css";
import { themeScript } from "@/lib/theme";

export default function GlobalError({ retry }: { error: unknown; retry: () => void }) {
  return (
    <html lang="tr" className="h-full" suppressHydrationWarning>
      <head>
        <title>Bir sorun oluştu | LahmacunTok</title>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-full font-sans">
        <main data-error-state="500" className="flex min-h-screen flex-col items-center justify-center bg-page px-6 text-center">
          <h1 className="text-[20px] font-medium text-text">Bir sorun oluştu.</h1>
          <p className="mt-2 text-[14px] text-text-2">Lütfen birkaç saniye sonra tekrar deneyin.</p>
          <div className="mt-5 flex gap-2">
            <button type="button" onClick={() => retry()} className="btn-ghost">
              Tekrar dene
            </button>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/" className="btn-primary">
              Ana sayfaya dön
            </a>
          </div>
        </main>
      </body>
    </html>
  );
}
