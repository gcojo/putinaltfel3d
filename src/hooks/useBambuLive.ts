import { useCallback, useEffect, useRef, useState } from 'react';
import { callBambu, stareInfo, type BambuReply } from '@/lib/bambu';
import { isConfigured } from '@/lib/supabase';

/** Cât de des întrebăm imprimanta: des cât printează, rar când stă. */
const POLL_ACTIV = 30_000;
const POLL_LIBER = 120_000;

/**
 * Starea imprimantei din cloud-ul Bambu Lab, reîmprospătată automat
 * (doar cât pagina e vizibilă). `istoric` cere și ultimele printuri.
 */
export function useBambuLive({ istoric = false }: { istoric?: boolean } = {}) {
  const [r, setR] = useState<BambuReply | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const alive = useRef(true);

  const load = useCallback(async () => {
    clearTimeout(timer.current);
    setBusy(true);
    const res = await callBambu('live', istoric ? { istoric: true } : {}).catch((e) => ({ ok: false, eroare: String(e) }) as BambuReply);
    if (!alive.current) return;
    setR(res);
    setBusy(false);
    // fără conexiune configurată nu mai întrebăm automat
    if (!res.ok || !res.conectat || res.token_expirat) return;
    const delay = res.status && stareInfo(res.status.stare).activ ? POLL_ACTIV : POLL_LIBER;
    timer.current = setTimeout(() => {
      if (document.visibilityState === 'visible') void load();
    }, delay);
  }, [istoric]);

  useEffect(() => {
    alive.current = true;
    if (!isConfigured) return;
    void load();
    // când revii în aplicație, datele se reîmprospătează imediat
    const onVisible = () => document.visibilityState === 'visible' && void load();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive.current = false;
      clearTimeout(timer.current);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  return { r, busy, load };
}
