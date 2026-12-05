// Legătura cu funcția Supabase „bambu” (supabase/functions/bambu): imprimanta live prin cloud-ul Bambu Lab.
import type { Signal } from './constants';
import { friendlyError } from './api';
import { supabase } from './supabase';

/** Starea imprimantei, așa cum o trimite funcția. */
export interface LiveStatus {
  online: boolean;
  stare: string;
  fisier: string | null;
  procent: number | null;
  minute_ramase: number | null;
  strat: number | null;
  straturi: number | null;
  temp_duza: number | null;
  temp_pat: number | null;
  inceput: string | null;
  poza: string | null;
  greutate_g: number | null;
  /** false = procent/timp estimate din ultimul print (imprimanta nu a răspuns direct) */
  exact: boolean;
  citit_la: string;
}

/** Un slot de filament: AMS (lite) sau bobina externă. */
export interface Tava {
  nume: string;
  material: string | null;
  culoare: string | null;
  ramas: number | null;
  activa: boolean;
}

/** Detalii trimise direct de imprimantă (doar când a răspuns prin MQTT). */
export interface LiveExtra {
  tinta_duza: number | null;
  tinta_pat: number | null;
  temp_camera: number | null;
  vent_piesa: number | null;
  vent_aux: number | null;
  vent_camera: number | null;
  viteza: number | null;
  viteza_procent: number | null;
  wifi: string | null;
  duza: string | null;
  lumina: boolean | null;
  eroare: string | null;
  hms: string[];
  ams: Tava[];
}

/** Un print din istoricul contului Bambu. */
export interface Lucrare {
  id: string;
  titlu: string;
  poza: string | null;
  inceput: string | null;
  sfarsit: string | null;
  minute: number | null;
  greutate_g: number | null;
  stare: number | null;
  filamente: { material: string | null; culoare: string | null; greutate_g: number | null }[];
}

export interface BambuReply {
  ok: boolean;
  eroare?: string;
  /** funcția „bambu” nu e instalată în Supabase */
  fara_functie?: boolean;
  /** migrația 0005 nu a fost rulată */
  fara_tabel?: boolean;
  conectat?: boolean;
  token_expirat?: boolean;
  imprimanta?: string | null;
  model?: string | null;
  email?: string | null;
  expira_la?: string | null;
  fara_imprimanta?: boolean;
  /** de ce nu s-a găsit imprimanta (pentru depanare) */
  detalii?: string;
  status?: LiveStatus;
  /** lipsește dacă funcția din Supabase e o versiune mai veche sau imprimanta n-a răspuns direct */
  extra?: LiveExtra | null;
  /** doar când e cerut cu { istoric: true } */
  istoric?: Lucrare[];
  /** de ce nu am citit imprimanta direct (pentru depanare) */
  mqtt_eroare?: string | null;
  /** pașii de login: cod pe email sau autentificare în doi pași */
  pas?: 'cod' | 'tfa';
  tfaKey?: string;
  mesaj?: string;
  /** action „sync”: ce s-a întâmplat (print terminat, comandă pornită, rolă pe terminate) */
  evenimente?: { text: string; tip: 'ok' | 'info' | 'error' }[];
  /** câte notificări push au plecat */
  push?: number;
  /** migrațiile 0006 / 0007 nu au fost rulate */
  fara_migratie?: boolean;
  /** action „push_key”: cheia publică VAPID */
  cheie?: string;
  /** action „sync”: cron-ul de pe server (la 5 minute) e programat */
  cron?: boolean;
  cron_eroare?: string | null;
  /** action „push_test” */
  trimise?: number;
}

/** Numele funcției din Supabase → Edge Functions (Supabase i-a dat automat „swift-responder”). */
export const BAMBU_FUNCTION = 'swift-responder';

export async function callBambu(action: 'live' | 'cont' | 'login' | 'logout' | 'sync' | 'push_key' | 'push_test', extra: Record<string, unknown> = {}): Promise<BambuReply> {
  const { data, error } = await supabase.functions.invoke(BAMBU_FUNCTION, { body: { action, ...extra } });
  if (!error) return data as BambuReply;
  const ctx = (error as { context?: Response }).context;
  if (ctx instanceof Response) {
    if (ctx.status === 404) return { ok: false, fara_functie: true, eroare: 'Funcția „bambu” nu e instalată în Supabase.' };
    try {
      const j = await ctx.json();
      if (j && typeof j.eroare === 'string') return j as BambuReply;
    } catch {
      /* răspuns fără JSON */
    }
  }
  if (error.name === 'FunctionsFetchError') return { ok: false, fara_functie: true, eroare: 'Funcția „bambu” nu răspunde. Verifică dacă e instalată în Supabase.' };
  return { ok: false, eroare: friendlyError(error) };
}

export const STARI: Record<string, { label: string; signal: Signal; activ: boolean }> = {
  RUNNING: { label: 'Printează', signal: 'ok', activ: true },
  PREPARE: { label: 'Pregătește', signal: 'ok', activ: true },
  SLICING: { label: 'Pregătește', signal: 'ok', activ: true },
  PAUSE: { label: 'Pauză', signal: 'warning', activ: true },
  FAILED: { label: 'Eșuat', signal: 'critical', activ: false },
  FINISH: { label: 'Terminat', signal: 'ok', activ: false },
  IDLE: { label: 'Liberă', signal: 'neutral', activ: false },
  OFFLINE: { label: 'Offline', signal: 'neutral', activ: false },
};

export const stareInfo = (s: string) => STARI[s] ?? { label: s, signal: 'neutral' as Signal, activ: false };

export const VITEZE: Record<number, string> = { 1: 'Silențios', 2: 'Standard', 3: 'Sport', 4: 'Ludicrous' };

/** 83 -> „1h 23min”, 45 -> „45 min”, 120 -> „2h” */
export function minute(m: number | null | undefined): string {
  if (m == null || !Number.isFinite(m)) return '—';
  const t = Math.max(0, Math.round(m));
  if (t < 60) return `${t} min`;
  const h = Math.floor(t / 60);
  const r = t % 60;
  return r ? `${h}h ${r}min` : `${h}h`;
}
