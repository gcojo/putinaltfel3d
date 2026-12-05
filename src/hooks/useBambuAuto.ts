// Automatizări cu imprimanta Bambu. Le face funcția din Supabase (action „sync”), care rulează singură și la 5 minute,
// deci merg și cu aplicația închisă; aici o chemăm imediat când aplicația e deschisă și arătăm ce s-a întâmplat.
// Dacă funcția instalată e mai veche, aplicația face aceleași lucruri singură:
//   • print terminat  -> gramele reale se scad din stoc; comanda lui devine „Finalizată”
//   • print pornit    -> comanda din coadă cu același nume devine „Se printează”
//   • rolă pe terminate după un print -> notificare
// Istoricul Bambu ține ultimele printuri, deci și cele terminate cât aplicația a fost închisă se scad la deschidere.
import { useEffect, useRef } from 'react';
import * as api from '@/lib/api';
import { callBambu, stareInfo } from '@/lib/bambu';
import { orderToStart, pendingPrints, planPrint } from '@/lib/autoBambu';
import { grams } from '@/lib/format';
import { isConfigured } from '@/lib/supabase';
import { LOW_STOCK_G, buildStock, stockKey } from '@/lib/stock';
import { useFeedback } from '@/components/ui/Toast';
import { notificationsOn, showNotification } from './usePrintNotifications';
import { useData } from './useData';

const EVERY = 4 * 60_000;
const STARTED_KEY = 'auto-start-done';
/** ce a răspuns serverul despre cron (afișat în Setări) */
export const CRON_KEY = 'bambu-cron';

function startedOnce(key: string): boolean {
  try {
    const all = JSON.parse(localStorage.getItem(STARTED_KEY) ?? '[]') as string[];
    if (all.includes(key)) return true;
    localStorage.setItem(STARTED_KEY, JSON.stringify([...all, key].slice(-30)));
  } catch {
    /* stocare indisponibilă */
  }
  return false;
}

export function useBambuAuto() {
  const data = useData();
  const { toast } = useFeedback();
  const latest = useRef({ data, toast });
  latest.current = { data, toast };
  const since = data.settings.auto_bambu_de_la;
  const ready = !data.loading && isConfigured && since !== undefined;

  useEffect(() => {
    if (!ready) return;
    let alive = true;
    let running = false;
    let timer: ReturnType<typeof setTimeout>;

    const run = async () => {
      clearTimeout(timer);
      if (running || document.visibilityState !== 'visible') return schedule();
      running = true;
      try {
        await sync();
      } catch {
        /* încercăm din nou la următorul tur */
      } finally {
        running = false;
        schedule();
      }
    };
    const schedule = () => {
      if (alive) timer = setTimeout(run, EVERY);
    };

    const sync = async () => {
      const { data: d, toast: say } = latest.current;
      if (!d.settings.auto_bambu_de_la) return; // oprit din Setări
      const s = await callBambu('sync');
      if (!alive) return;
      if (s.ok) {
        try {
          localStorage.setItem(CRON_KEY, s.cron ? 'ok' : s.cron_eroare || 'nu');
        } catch {
          /* stocare indisponibilă */
        }
        const ev = s.evenimente ?? [];
        for (const e of ev) {
          say(e.text, e.tip);
          // fără push pe server, măcar notificarea locală
          if (!s.push && e.tip !== 'info' && notificationsOn()) void showNotification(e.tip === 'error' ? 'Filament pe terminate' : 'Print terminat', e.text, `auto-${e.text.slice(0, 40)}`);
        }
        if (ev.length) await latest.current.data.reload();
        return;
      }
      // funcția veche („Acțiune necunoscută”) sau fără migrația 0007: o facem din aplicație
      if (s.fara_migratie || /necunoscut/i.test(s.eroare ?? '')) await syncLocal();
    };

    const syncLocal = async () => {
      const { data: d, toast: say } = latest.current;
      const from = d.settings.auto_bambu_de_la;
      if (!from) return;
      const r = await callBambu('live', { istoric: true });
      if (!alive || !r.ok || !r.conectat || r.token_expirat) return;

      // print pornit pe imprimantă -> comanda din coadă cu același nume
      const st = r.status;
      if (st && stareInfo(st.stare).activ && st.fisier) {
        const o = orderToStart(st.fisier, d.orders);
        if (o && !startedOnce(`${o.id}|${st.fisier}|${st.inceput ?? ''}`)) {
          await api.setOrderStatus(o.id, 'se_printeaza');
          say(`Imprimanta a pornit „${st.fisier}” → #${o.id} e acum „Se printează”.`, 'info');
          await d.reload();
        }
      }

      // printuri terminate -> stoc
      const known = await api.fetchBambuPrints();
      if (!alive || !known) return; // migrația 0006 lipsește
      const todo = pendingPrints(r.istoric ?? [], from, new Set(known.map((k) => k.task_id)));
      if (!todo.length) return;
      const linked = new Set(known.map((k) => k.order_id).filter((x): x is number => x != null));
      let { orders, stock } = latest.current.data;
      const touched = new Set<string>();
      for (const p of todo) {
        const plan = planPrint(p, orders, stock, linked);
        const ok = await api.bambuPrintDone({ task: p.id, titlu: p.titlu, sfarsit: p.sfarsit, order: plan.order?.id ?? null, filamente: plan.filamente });
        if (!ok) continue;
        if (plan.order) {
          linked.add(plan.order.id);
          orders = orders.map((o) => (o.id === plan.order!.id && o.status !== 'livrata' ? { ...o, status: 'finalizata' } : o));
        }
        plan.filamente.forEach((f) => touched.add(stockKey(f.material, f.culoare)));
        const what = plan.filamente.map((f) => `${grams(Number(f.grame))} ${f.material}${f.culoare ? ` ${f.culoare}` : ''}`).join(' + ');
        const msg = plan.order
          ? `Print terminat: #${plan.order.id} „${plan.order.titlu}” e finalizată${what ? ` · scăzut ${what}` : ''}.`
          : what
            ? `Print terminat „${p.titlu}” · scăzut ${what} din stoc.`
            : `Print terminat „${p.titlu}” · Bambu n-a trimis gramele, nu s-a scăzut nimic.`;
        say(msg, 'ok');
        if (notificationsOn()) void showNotification('Print terminat', msg, `bambu-${p.id}`);
      }
      await latest.current.data.reload();

      // rolă pe terminate după scădere: avertizare imediată
      const moves = (await api.fetchExtras()).moves;
      stock = buildStock(moves, orders);
      for (const it of stock) {
        if (!touched.has(it.key) || it.grame >= LOW_STOCK_G) continue;
        const name = `${it.material}${it.culoare ? ` ${it.culoare}` : ''}`;
        const msg = it.grame <= 0 ? `${name}: rola s-a terminat. Adaugă o rolă nouă în stoc.` : `${name}: mai ai doar ${grams(it.grame)}.`;
        say(msg, 'error');
        if (notificationsOn()) void showNotification('Filament pe terminate', msg, `stoc-${it.key}`);
      }
    };

    const onVisible = () => document.visibilityState === 'visible' && void run();
    void run();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      alive = false;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ready]);
}
