import { createClient } from '@supabase/supabase-js';

// Le build Android standalone non caricano il file .env locale.
// Queste sono le credenziali pubbliche client-side del progetto (mai usare service_role).
const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || 'https://efaeuygazfcqkjjppdon.supabase.co';
const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY || 'sb_publishable_QA3iLZpIGCRJ-byTaWX5Ig_DMCA3-QC';

export const supabase = createClient(
  supabaseUrl,
  supabaseKey
);
