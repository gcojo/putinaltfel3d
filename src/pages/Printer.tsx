import type { ReactNode } from 'react';
import { Fan, Gauge, Lightbulb, RefreshCw, Thermometer, TriangleAlert, Wifi } from 'lucide-react';
import { minute, stareInfo, VITEZE, type BambuReply, type LiveExtra, type LiveStatus, type Lucrare, type Tava } from '@/lib/bambu';
import { useBambuLive } from '@/hooks/useBambuLive';
import { dateTime, grams, relativeDateTime, time } from '@/lib/format';
import { PageHeader } from '@/components/layout/AppLayout';
import { Button } from '@/components/ui/Button';
import { Card, CardHeader, ProgressBar } from '@/components/ui/Card';
import { EmptyState, Skeleton } from '@/components/ui/Feedback';
import { Dot, Signal } from '@/components/ui/Status';
import { BambuConnect } from '@/components/settings/BambuConnect';

const deg = (v: number | null | undefined) => (v == null ? '—' : `${Math.round(v)}°`);
const pctText = (v: number | null | undefined) => (v == null ? '—' : `${v}%`);

/** Rând etichetă / valoare, cu iconiță. */
function Row({ icon, label, value, hint }: { icon?: ReactNode; label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3 py-2.5">
      <span className="flex min-w-0 items-center gap-2 text-sm text-muted">
        {icon}
        {label}
      </span>
      <span className="num text-right text-md text-fg">
        {value}
        {hint && <span className="ml-1.5 text-xs text-muted">{hint}</span>}
      </span>
    </div>
  );
}

/** Temperatură curentă față de țintă, cu bară. */
function Temp({ label, now, target, max }: { label: string; now: number | null; target: number | null; max: number }) {
  const heating = target != null && target > 0 && now != null && Math.abs(target - now) > 3;
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="label">{label}</span>
        <span className="num text-xs text-muted">{target ? `țintă ${deg(target)}` : 'oprit'}</span>
      </div>
      <div className="num mt-1 text-kpi font-light">
        {deg(now)}
        {heating && <span className="ml-2 align-middle text-xs text-warning">{now! < target! ? 'se încălzește' : 'se răcește'}</span>}
      </div>
      <ProgressBar value={(now ?? 0) / max} signal={heating ? 'warning' : target ? 'ok' : 'neutral'} className="mt-2" />
    </div>
  );
}

function Swatch({ color, className = 'h-4 w-4' }: { color: string | null; className?: string }) {
  return (
    <span
      className={`inline-block shrink-0 rounded-full border border-line ${className}`}
      style={{ background: color ?? 'repeating-linear-gradient(45deg, transparent 0 3px, rgb(128 128 128 / 0.25) 3px 6px)' }}
      aria-hidden
    />
  );
}

function Slot({ t }: { t: Tava }) {
  return (
    <div className={`flex flex-col gap-2 rounded-tile border p-3 ${t.activa ? 'border-ok/60 bg-ok/5' : 'border-line'}`}>
      <div className="flex items-center justify-between gap-2">
        <span className="label">{t.nume}</span>
        {t.activa && <Signal signal="ok" label="în uz" pulse />}
      </div>
      <div className="flex items-center gap-2.5">
        <Swatch color={t.culoare} className="h-7 w-7" />
        <div className="min-w-0">
          <div className="truncate text-md">{t.material ?? 'Gol'}</div>
          <div className="num truncate text-xs text-muted">{t.culoare ?? '—'}</div>
        </div>
      </div>
      {t.ramas != null && (
        <div>
          <ProgressBar value={t.ramas / 100} signal={t.ramas < 15 ? 'critical' : t.ramas < 30 ? 'warning' : 'ok'} />
          <div className="num mt-1 text-xs text-muted">{t.ramas}% rămas</div>
        </div>
      )}
    </div>
  );
}

function Hero({ r, s, busy }: { r: BambuReply; s: LiveStatus | undefined; busy: boolean }) {
  const info = s ? stareInfo(s.stare) : null;
  if (!s || !info) {
    return (
      <Card className="flex gap-5 p-5">
        <Skeleton className="h-32 w-32" />
        <div className="flex flex-1 flex-col gap-3">
          <Skeleton className="h-4 w-56" />
          <Skeleton className="h-12 w-32" />
          <Skeleton className="h-2 w-full" />
        </div>
      </Card>
    );
  }
  const end = s.minute_ramase != null && info.activ ? new Date(new Date(s.citit_la).getTime() + s.minute_ramase * 60_000) : null;
  return (
    <Card className="overflow-hidden">
      <CardHeader
        title="Acum"
        sub={r.imprimanta ?? undefined}
        right={<Signal signal={info.signal} label={info.label} pulse={s.stare === 'RUNNING'} />}
      />
      <div className="flex flex-col gap-5 p-4 sm:flex-row md:p-5">
        {s.poza ? (
          <img src={s.poza} alt="" className="h-40 w-full shrink-0 rounded-tile border border-line bg-glass/60 object-contain sm:h-36 sm:w-36" />
        ) : (
          <div className="hidden h-36 w-36 shrink-0 items-center justify-center rounded-tile border border-dashed border-line text-xs text-muted sm:flex">fără previzualizare</div>
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-lg">{s.fisier ?? (s.online ? 'Niciun print pornit' : 'Imprimanta e oprită sau fără internet')}</div>
          {info.activ ? (
            <>
              <div className="mt-3 flex flex-wrap items-end justify-between gap-x-8 gap-y-4">
                <div className="num text-hero font-light">{s.procent ?? 0}%</div>
                <div className="num grid grid-cols-2 gap-x-8 gap-y-3 sm:grid-cols-4 sm:text-right">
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
                    <div className="label">Pornit</div>
                    <div className="mt-1 text-md">{s.inceput ? relativeDateTime(new Date(s.inceput)) : '—'}</div>
                  </div>
                </div>
              </div>
              <ProgressBar value={(s.procent ?? 0) / 100} signal={info.signal === 'warning' ? 'warning' : 'ok'} className="mt-4" />
            </>
          ) : (
            <p className="mt-2 text-sm text-muted">
              {s.stare === 'FINISH'
                ? 'Ultimul print s-a terminat. Poți scoate piesa de pe placă.'
                : s.stare === 'FAILED'
                  ? 'Ultimul print a eșuat. Verifică imprimanta.'
                  : s.online
                    ? 'Imprimanta e pornită și liberă.'
                    : 'Pornește imprimanta ca să vezi starea live.'}
            </p>
          )}
          <div className="num mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
            {s.greutate_g != null && s.greutate_g > 0 && <span>filament estimat: {grams(s.greutate_g)}</span>}
            <span title={r.mqtt_eroare ?? undefined}>
              actualizat la {time(s.citit_la)}
              {busy && ' · se reîmprospătează…'}
              {!s.exact && info.activ && ' · estimare din Bambu Studio (imprimanta nu a răspuns direct)'}
            </span>
          </div>
        </div>
      </div>
    </Card>
  );
}

function Details({ s, x }: { s: LiveStatus; x: LiveExtra }) {
  const icon = 'h-4 w-4';
  const alerts = [...(x.eroare ? [`Eroare print ${x.eroare}`] : []), ...x.hms.map((h) => `HMS ${h}`)];
  return (
    <>
      {alerts.length > 0 && (
        <Card className="border-warning/50">
          <CardHeader title="Avertizări de la imprimantă" right={<Signal signal="warning" label={`${alerts.length}`} />} />
          <ul className="flex flex-col gap-1.5 p-4 md:p-5">
            {alerts.map((a) => (
              <li key={a} className="num flex items-center gap-2 text-sm">
                <TriangleAlert className="h-4 w-4 shrink-0 text-warning" />
                {a}
              </li>
            ))}
            <li className="mt-1 text-xs text-muted">Codul îl cauți pe wiki.bambulab.com (HMS) sau îl vezi explicat în Bambu Handy.</li>
          </ul>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <Card>
          <CardHeader title="Temperaturi" right={<Thermometer className="h-4 w-4 text-muted" />} />
          <div className="flex flex-col gap-5 p-4 md:p-5">
            <Temp label="Duză" now={s.temp_duza} target={x.tinta_duza} max={300} />
            <Temp label="Pat" now={s.temp_pat} target={x.tinta_pat} max={110} />
            {x.temp_camera != null && <Row label="Cameră" value={deg(x.temp_camera)} />}
          </div>
        </Card>

        <Card>
          <CardHeader title="Ventilatoare & viteză" right={<Fan className="h-4 w-4 text-muted" />} />
          <div className="divide-y divide-line px-4 md:px-5">
            <Row icon={<Gauge className={icon} />} label="Viteză" value={x.viteza ? VITEZE[x.viteza] ?? `nivel ${x.viteza}` : '—'} hint={x.viteza_procent ? `${x.viteza_procent}%` : undefined} />
            <Row icon={<Fan className={icon} />} label="Răcire piesă" value={pctText(x.vent_piesa)} />
            <Row icon={<Fan className={icon} />} label="Auxiliar" value={pctText(x.vent_aux)} />
            <Row icon={<Fan className={icon} />} label="Cameră" value={pctText(x.vent_camera)} />
          </div>
        </Card>

        <Card>
          <CardHeader title="Imprimanta" right={<Dot signal={s.online ? 'ok' : 'neutral'} />} />
          <div className="divide-y divide-line px-4 md:px-5">
            <Row icon={<Wifi className={icon} />} label="Wi-Fi" value={x.wifi ?? '—'} />
            <Row label="Duză" value={x.duza ?? '—'} />
            <Row icon={<Lightbulb className={icon} />} label="Lumină" value={x.lumina == null ? '—' : x.lumina ? 'aprinsă' : 'stinsă'} />
            <Row label="Avertizări" value={alerts.length ? <span className="text-warning">{alerts.length}</span> : <span className="text-ok">niciuna</span>} />
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader title="Filament încărcat" sub={x.ams.length ? undefined : 'AMS-ul nu a trimis sloturile'} />
        {x.ams.length > 0 ? (
          <div className="grid grid-cols-2 gap-3 p-4 sm:grid-cols-3 md:p-5 lg:grid-cols-5">
            {x.ams.map((t) => (
              <Slot key={t.nume} t={t} />
            ))}
          </div>
        ) : (
          <p className="p-4 text-sm text-muted md:p-5">Fără AMS sau fără informații despre filament.</p>
        )}
      </Card>
    </>
  );
}

function History({ list }: { list: Lucrare[] }) {
  return (
    <Card>
      <CardHeader title="Ultimele printuri" sub="din contul Bambu Lab" />
      {list.length === 0 ? (
        <div className="p-5">
          <EmptyState title="Niciun print în istoric" text="Printurile trimise din Bambu Studio sau Bambu Handy apar aici." />
        </div>
      ) : (
        <ul className="divide-y divide-line">
          {list.map((l) => {
            const ok = l.stare === 2;
            const running = !l.sfarsit;
            return (
              <li key={l.id} className="flex items-center gap-3 px-4 py-3 md:px-5">
                {l.poza ? (
                  <img src={l.poza} alt="" loading="lazy" className="h-12 w-12 shrink-0 rounded-tile border border-line bg-glass/60 object-contain" />
                ) : (
                  <span className="h-12 w-12 shrink-0 rounded-tile border border-dashed border-line" />
                )}
                <div className="min-w-0 flex-1">
                  <div className="truncate text-md">{l.titlu}</div>
                  <div className="num flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                    <span>{l.inceput ? dateTime(l.inceput) : '—'}</span>
                    <span>{minute(l.minute)}</span>
                    {l.greutate_g != null && l.greutate_g > 0 && <span>{grams(l.greutate_g)}</span>}
                    {l.filamente.length > 0 && (
                      <span className="flex items-center gap-1">
                        {l.filamente.map((f, i) => (
                          <span key={i} title={[f.material, f.greutate_g ? grams(f.greutate_g) : null].filter(Boolean).join(' · ')}>
                            <Swatch color={f.culoare} className="h-3 w-3" />
                          </span>
                        ))}
                      </span>
                    )}
                  </div>
                </div>
                {running ? <Signal signal="ok" label="în curs" pulse /> : ok ? <Signal signal="ok" label="gata" /> : <Signal signal="neutral" label="oprit" />}
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

/** Pagina imprimantei: tot ce trimite Bambu Lab despre ea. */
export default function PrinterPage() {
  const { r, busy, load } = useBambuLive({ istoric: true });
  const s = r?.status;

  const header = (
    <PageHeader
      title="Imprimantă"
      sub={r?.conectat ? [r.imprimanta, r.model].filter(Boolean).join(' · ') || 'Bambu Lab' : 'Bambu Lab'}
      actions={
        r?.conectat && !r.token_expirat ? (
          <Button variant="ghost" icon={<RefreshCw className={`h-4 w-4 ${busy ? 'animate-spin' : ''}`} />} onClick={() => void load()} disabled={busy}>
            Reîmprospătează
          </Button>
        ) : undefined
      }
    />
  );

  // încă nu știm nimic
  if (!r) {
    return (
      <>
        {header}
        <Hero r={{ ok: true }} s={undefined} busy />
      </>
    );
  }

  // funcție neinstalată / cont neconectat / token expirat / eroare
  if (!r.ok || !r.conectat || r.token_expirat || !s) {
    const text = r.fara_functie || r.fara_tabel
      ? 'Imprimanta live nu e instalată încă. Pașii sunt în README, secțiunea „Imprimanta live”.'
      : r.eroare ?? (!r.conectat ? 'Conectează contul Bambu Lab ca să vezi aici imprimanta.' : 'Nu am putut citi imprimanta.');
    return (
      <>
        {header}
        <div className="flex flex-col gap-4">
          <Card className="px-5 py-4 text-sm text-muted">{text}</Card>
          {!r.fara_functie && !r.fara_tabel && (
            <div className="max-w-xl">
              <BambuConnect onChange={() => void load()} />
            </div>
          )}
        </div>
      </>
    );
  }

  return (
    <>
      {header}
      <div className="stagger flex flex-col gap-4">
        <Hero r={r} s={s} busy={busy} />
        {r.extra ? (
          <Details s={s} x={r.extra} />
        ) : (
          <Card className="px-5 py-4 text-sm text-muted">
            {s.online
              ? 'Temperaturile țintă, ventilatoarele și filamentul din AMS apar când imprimanta răspunde direct (prin MQTT). Acum vedem doar ce știe cloud-ul Bambu.'
              : 'Imprimanta e oprită: temperaturile, ventilatoarele și filamentul din AMS apar când o pornești.'}
            {r.extra === undefined && ' Dacă imprimanta e pornită și tot nu apar, actualizează funcția din Supabase cu versiunea nouă (README, „Imprimanta live”).'}
          </Card>
        )}
        {r.istoric ? <History list={r.istoric} /> : null}
      </div>
    </>
  );
}
