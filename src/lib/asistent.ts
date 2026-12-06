// Discuția cu asistentul AI (funcția Supabase „asistent”, vezi supabase/functions/asistent/index.ts).
import { friendlyError } from './api';
import { supabase } from './supabase';

/** Numele funcției din Supabase → Edge Functions. */
export const ASISTENT_FUNCTION = 'asistent';

/**
 * Un mesaj din istoric, exact cum îl cere API-ul Claude. Istoricul se trimite înapoi neschimbat
 * (inclusiv blocurile de gândire și rezultatele uneltelor), de aceea nu îl interpretăm aici.
 */
export interface ApiMessage {
  role: 'user' | 'assistant';
  content: string | unknown[];
}

export interface AsistentReply {
  messages: ApiMessage[];
  text: string;
  actiuni: string[];
  changed: boolean;
}

export class AsistentError extends Error {
  constructor(message: string, readonly reset = false) {
    super(message);
  }
}

export async function askAsistent(history: ApiMessage[]): Promise<AsistentReply> {
  const { data, error } = await supabase.functions.invoke(ASISTENT_FUNCTION, { body: { messages: history } });
  if (!error) return data as AsistentReply;
  const ctx = (error as { context?: Response }).context;
  if (ctx instanceof Response) {
    if (ctx.status === 404) throw new AsistentError('Funcția „asistent” nu e instalată în Supabase (vezi README, secțiunea 13).');
    try {
      const j = await ctx.json();
      if (j && typeof j.error === 'string') throw new AsistentError(j.error, Boolean(j.reset));
    } catch (e) {
      if (e instanceof AsistentError) throw e;
    }
  }
  if (error.name === 'FunctionsFetchError') throw new AsistentError('Funcția „asistent” nu răspunde. Verifică dacă e instalată în Supabase.');
  throw new AsistentError(friendlyError(error));
}
