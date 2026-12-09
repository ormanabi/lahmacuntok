import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { readSupabaseConfig } from "./env";

export async function createClient(opts: { headers?: Record<string, string> } = {}) {
  const config = readSupabaseConfig();
  if (!config) return null;

  const cookieStore = await cookies();
  const isLoopback = /^http:\/\/127\.0\.0\.1:\d+$/i.test(config.url);

  return createServerClient(config.url, config.key, {
    ...(opts.headers ? { global: { headers: opts.headers } } : {}),
    ...(isLoopback ? { cookieOptions: { name: "sb-127-auth-token" } } : {}),
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Server Components have read-only cookies.
        }
      },
    },
  });
}
