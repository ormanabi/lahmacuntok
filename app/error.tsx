"use client";

import Link from "next/link";
import { useEffect } from "react";

export default function Error({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <div data-error-state="500" className="flex min-h-[calc(100dvh-var(--bottom-bar))] flex-col items-center justify-center px-6 text-center">
      <h1 className="text-[20px] font-medium text-text">Bir sorun oluştu.</h1>
      <p className="mt-2 text-[14px] text-text-2">Lütfen birkaç saniye sonra tekrar deneyin.</p>
      <div className="mt-5 flex gap-2">
        <button type="button" onClick={() => retry()} className="btn-ghost">
          Tekrar dene
        </button>
        <Link href="/" className="btn-primary">
          Ana sayfaya dön
        </Link>
      </div>
    </div>
  );
}
