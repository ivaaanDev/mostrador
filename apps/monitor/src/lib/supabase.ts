// Cliente de Supabase del monitor. Usa la llave publicable: lo que cada quien puede ver lo decide RLS.
// Cuando exista el esquema completo, genera tipos con `npx supabase gen types typescript` y pásalos a createClient.

import { createClient, type SupabaseClient } from '@supabase/supabase-js';

const url = import.meta.env['VITE_SUPABASE_URL'] as string | undefined;
const key = import.meta.env['VITE_SUPABASE_PUBLISHABLE_KEY'] as string | undefined;

export const supabase: SupabaseClient | null = url && key
  ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } })
  : null;
