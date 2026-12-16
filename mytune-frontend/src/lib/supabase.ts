import { createClient, SupabaseClient } from '@supabase/supabase-js';

const DEFAULT_SUPABASE_URL = 'https://spjpsmfqavcvckiouxvw.supabase.co';
const DEFAULT_SUPABASE_ANON_KEY =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNwanBzbWZxYXZjdmNraW91eHZ3Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTc0MzAwMzMsImV4cCI6MjExMzAwNjAzM30.E4gAprDiUX2k0RzGkW2MBKr6IiBCglXtheJpy1Upd-8';

const supabaseUrl = (import.meta.env.VITE_SUPABASE_URL || DEFAULT_SUPABASE_URL).replace(/\/rest\/v1\/?$/, '').replace(/\/$/, '');
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || DEFAULT_SUPABASE_ANON_KEY;

export let isSupabaseConfigured = Boolean(
  supabaseUrl &&
  supabaseUrl.startsWith('http') &&
  supabaseAnonKey
);

if (!isSupabaseConfigured) {
  console.warn('Missing Supabase URL or Anon Key. Please set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY in your .env file.');
}

export let supabase: SupabaseClient;

try {
  supabase = createClient(
    supabaseUrl,
    supabaseAnonKey
  );
} catch (error) {
  console.error("Failed to initialize Supabase client:", error);
  isSupabaseConfigured = false;
  // Provide a dummy client so the module doesn't crash
  supabase = {
    auth: {
      getSession: async () => ({ data: { session: null }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => {} } } })
    }
  } as unknown as SupabaseClient;
}
