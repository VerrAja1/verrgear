import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";

const url = import.meta.env.VITE_SUPABASE_URL;
const publishableKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!url || !publishableKey) {
  throw new Error(
    "VITE_SUPABASE_URL dan VITE_SUPABASE_ANON_KEY belum diatur. Salin .env.example menjadi .env lalu isi.",
  );
}

// The publishable key is designed to live in client code: every table is guarded by RLS.
export const supabase = createClient<Database>(url, publishableKey, {
  auth: {
    storageKey: "verrgear.auth",
    persistSession: true,
    autoRefreshToken: true,
    // Desktop app (tauri://localhost): there is no browser redirect to parse.
    detectSessionInUrl: false,
  },
});
