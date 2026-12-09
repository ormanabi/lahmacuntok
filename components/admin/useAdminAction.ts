"use client";

import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { adminErrorText } from "@/lib/admin/types";
import { callRpc } from "@/lib/social/client";
import { useUi } from "@/lib/store/ui";

export function useAdminAction(preview: boolean) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const run = useCallback(
    async (key: string, fn: string, args: Record<string, unknown>, done: string): Promise<boolean> => {
      const { showToast } = useUi.getState();
      if (preview) {
        showToast("Önizleme modu: değişiklik yapmak için sunucuyu bağlayın.");
        return false;
      }
      setBusy(key);
      const res = await callRpc(fn, args);
      setBusy(null);
      if (!res.ok) {
        showToast(adminErrorText(res.code));
        return false;
      }
      showToast(done);
      router.refresh();
      return true;
    },
    [preview, router],
  );
  return { run, busy };
}
