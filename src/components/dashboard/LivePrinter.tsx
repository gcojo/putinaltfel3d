import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, RefreshCw } from 'lucide-react';
import { callBambu, minute, stareInfo, type BambuReply } from '@/lib/bambu';
import { isConfigured } from '@/lib/supabase';
import { relativeDateTime, time } from '@/lib/format';
import { Card, CardHeader, ProgressBar } from '@/components/ui/Card';
import { Signal } from '@/components/ui/Status';
import { IconButton } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Feedback';

/** Cât de des întrebăm imprimanta: des cât printează, rar când stă. */
const POLL_ACTIV = 30_000;
const POLL_LIBER = 120_000;

/** Ce printează imprimanta acum, citit prin cloud-ul Bambu Lab (funcția Supabase „bambu”). */
export function LivePrinter() {
  const [r, setR] = useState<BambuReply | null>(null);
  const [busy, setBusy] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const alive = useRef(true);

  const load = useCallback(async () => {
    clearTimeout(timer.current);
    setBusy(true);
    const res = await callBambu('live').catch((e) => ({ ok: false, eroare: String(e) }) as BambuReply);
    if (!alive.current) return;
    setR(res);
    setBusy(false);
    // fără conexiune configurată nu mai întrebăm automat
    if (!res.ok || !res.conectat || res.token_expirat) return;
    const delay = res.status && stareInfo(res.status.stare).activ ? POLL_ACTIV : POLL_LIBER;
    timer.current = setTimeout(() => {
      if (document.visibilityState === 'visible') void load();
    }, delay);
  }, []);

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

  if (!isConfigured) return null;

  const s = r?.status;
  const info = s ? stareInfo(s.stare) : null;
  const refresh = (
    <IconButton label="Reîmprospătează" onClick={() => void load()} disabled={busy} className="h-8 w-8">
      <RefreshCw className={`h-3.5 w-3.5 ${busy ? 'animate-spin' : ''}`} />
    </IconButton>
  );

  // nimic configurat încă / contul nu e conectat / tokenul a expirat
  if (r && (!r.ok || !r.conectat || r.token_expirat || !s)) {
    const text = r.fara_functie || r.fara_tabel
      ? 'Imprimanta live nu e instalată încă. Pașii sunt în README, secțiunea „Imprimanta live”.'
      : !r.ok || r.token_expirat || r.eroare
        ? r.eroare ?? 'Nu am putut citi imprimanta.'
        : 'Conectează contul Bambu Lab ca să vezi aici ce se printează acum.';
    return (
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5">
          <div className="flex min-w-0 items-center gap-2">
            <h2 className="eyebrow">Imprimanta live</h2>
            <span className="truncate text-sm text-muted">{text}</span>
          </div>
          <div className="flex items-center gap-1">
            {r.ok && r.conectat && !r.token_expirat && refresh}
            <Link to="/setari" className="inline-flex items-center gap-1 text-xs text-muted hover:text-fg">
              Setări <ArrowRight className="h-3 w-3" />
            </Link>
          </div>
        </div>
      </Card>
    );
  }

  const end = s?.minute_ramase != null && info?.activ ? new Date(new Date(s.citit_la).getTime() + s.minute_ramase * 60_000) : null;

  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Imprimanta live"
        sub={r?.imprimanta ?? undefined}
        right={
          <>
            {info && <Signal signal={info.signal} label={info.label} pulse={s?.stare === 'RUNNING'} />}
            {refresh}
          </>
        }
      />
      {!s ? (
        <div className="flex items-center gap-4 p-4 md:p-5">
          <Skeleton className="h-16 w-16" />
          <div className="flex flex-1 flex-col gap-2">
            <Skeleton className="h-3 w-48" />
            <Skeleton className="h-8 w-24" />
          </div>
        </div>
      ) : (
        <div className="flex gap-4 p-4 md:p-5">
          {s.poza && (
            <img src={s.poza} alt="" className="hidden h-20 w-20 shrink-0 rounded-tile border border-line bg-glass/60 object-contain sm:block" loading="lazy" />
          )}
          <div className="min-w-0 flex-1">
            <div className="truncate text-md">{s.fisier ?? (s.online ? 'Niciun print pornit' : 'Imprimanta e oprită sau fără internet')}</div>
            {info?.activ ? (
              <>
                <div className="mt-3 flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
                  <div className="num text-hero font-light">{s.procent ?? 0}%</div>
                  <div className="num grid grid-cols-2 gap-x-6 gap-y-2 text-right sm:grid-cols-4">
                    <div>
                      <div className="label">Rămas</div>
                      <div className="mt-1 text-md">{minute(s.minute_ramase)}</div>
                    </div>
                    <div>
                      <div className="label">Gata</div>
                      <div className="mt-1 text-md">{end ? relativeDateTime(end) : '—'}</div>
                    </div>
                    <div>
                      <div className="label">Strat</div>
                      <div className="mt-1 text-md">{s.strat != null && s.straturi ? `${s.strat} / ${s.straturi}` : '—'}</div>
                    </div>
                    <div>
                      <div className="label">Duză · Pat</div>
                      <div className="mt-1 text-md">{s.temp_duza != null ? `${Math.round(s.temp_duza)}° · ${Math.round(s.temp_pat ?? 0)}°` : '—'}</div>
                    </div>
                  </div>
                </div>
                <ProgressBar value={(s.procent ?? 0) / 100} signal={info.signal === 'warning' ? 'warning' : 'ok'} className="mt-4" />
              </>
            ) : (
              <p className="mt-1 text-sm text-muted">
                {s.stare === 'FINISH' ? 'Ultimul print s-a terminat.' : s.stare === 'FAILED' ? 'Ultimul print a eșuat. Verifică imprimanta.' : s.online ? 'Imprimanta e pornită și liberă.' : 'Pornește imprimanta ca să vezi starea live.'}
              </p>
            )}
            <div className="num mt-3 text-xs text-muted" title={r?.mqtt_eroare ?? undefined}>
              actualizat la {time(s.citit_la)}
              {!s.exact && info?.activ && ' · estimare din Bambu Studio (imprimanta nu a răspuns direct)'}
            </div>
          </div>
        </div>
      )}
    </Card>
  );
}
