// Automatizări cu imprimanta Bambu: ce comandă e un print, cum se scade filamentul, când pornește o comandă.
import type { Component, Order } from '@/types/db';
import type { Lucrare } from './bambu';
import { orderComponents, type StockItem } from './stock';

/** Codul Bambu pentru „print terminat cu succes”. */
export const BAMBU_DONE = 2;

const strip = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\.(gcode|3mf)$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Cuvintele care nu spun nimic despre model (din numele fișierelor). */
const NOISE = new Set(['plate', 'placa', 'print', 'model', 'copy', 'final', 'v1', 'v2', 'v3', 'pla', 'petg', 'tpu', 'abs', 'asa', 'x', 'buc']);
const words = (s: string) => strip(s).split(' ').filter((w) => w.length > 1 && !NOISE.has(w) && !/^\d+$/.test(w));

/** Numele printului (fișierul din Bambu) se potrivește cu titlul comenzii? */
export function titleMatches(fisier: string | null | undefined, titlu: string | null | undefined): boolean {
  if (!fisier || !titlu) return false;
  const a = words(fisier);
  const b = words(titlu);
  if (!a.length || !b.length) return false;
  const ja = a.join(' ');
  const jb = b.join(' ');
  if (ja.length >= 4 && jb.length >= 4 && (ja.includes(jb) || jb.includes(ja))) return true;
  const sa = new Set(a);
  const common = b.filter((w) => sa.has(w)).length;
  return common / Math.min(a.length, b.length) >= 0.6 && common / Math.max(a.length, b.length) >= 0.5;
}

// ------------------------------------------------------------------ culori

const NAMED: [string, number, number, number][] = [
  ['Alb', 255, 255, 255],
  ['Negru', 0, 0, 0],
  ['Gri', 128, 128, 128],
  ['Argintiu', 192, 192, 192],
  ['Roșu', 200, 30, 40],
  ['Portocaliu', 255, 130, 0],
  ['Galben', 250, 220, 0],
  ['Verde', 0, 160, 60],
  ['Albastru', 0, 80, 200],
  ['Bleu', 100, 180, 240],
  ['Mov', 130, 50, 170],
  ['Roz', 245, 140, 180],
  ['Maro', 110, 70, 40],
  ['Bej', 225, 200, 160],
  ['Auriu', 210, 170, 60],
];

/** „#FF0000” -> „Roșu” (cea mai apropiată culoare cu nume). */
export function colorName(hex: string | null | undefined): string | null {
  const m = /^#?([0-9a-f]{6})/i.exec(hex ?? '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  let best = NAMED[0];
  let bestD = Infinity;
  for (const c of NAMED) {
    // distanță „redmean”: mai aproape de cum vede ochiul
    const rm = (r + c[1]) / 2;
    const d = (2 + rm / 256) * (r - c[1]) ** 2 + 4 * (g - c[2]) ** 2 + (2 + (255 - rm) / 256) * (b - c[3]) ** 2;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best[0];
}

/** Rola din stoc pentru un filament Bambu (material + culoare hex). */
export function resolveFilament(stock: StockItem[], material: string | null, hex: string | null): { material: string; culoare: string | null } {
  const mat = (material ?? '').trim() || 'PLA';
  const name = colorName(hex);
  const same = stock.filter((s) => s.material.trim().toLowerCase() === mat.toLowerCase() || strip(s.material) === strip(mat));
  // material „PLA Basic”, „PLA Matte” -> PLA din stoc
  const loose = same.length ? same : stock.filter((s) => strip(mat).split(' ')[0] === strip(s.material).split(' ')[0]);
  const useMat = loose[0]?.material ?? mat;
  if (name) {
    const hit = loose.find((s) => s.culoare && strip(s.culoare).split(' ').includes(strip(name)));
    if (hit) return { material: hit.material, culoare: hit.culoare };
  }
  // o singură rolă din materialul ăsta: e sigur ea
  if (loose.length === 1) return { material: loose[0].material, culoare: loose[0].culoare };
  return { material: useMat, culoare: name };
}

// ------------------------------------------------------------------ printuri terminate

export interface PrintPlan {
  order: Order | null;
  filamente: Component[];
}

const t = (s: string | null | undefined) => (s ? new Date(s).getTime() : NaN);
const H = 3_600_000;

/** Comanda căreia îi aparține un print terminat (sau null = print fără comandă). */
export function findOrderFor(p: Lucrare, orders: Order[], linked: Set<number>): Order | null {
  const end = t(p.sfarsit);
  const start = t(p.inceput);
  const free = orders.filter((o) => !linked.has(o.id));

  // 1. comanda marcată „Se printează”, pornită înainte să se termine printul
  const printing = free.filter((o) => o.status === 'se_printeaza' && !(t(o.data_start) > end));
  const byTitle = printing.find((o) => titleMatches(p.titlu, o.titlu));
  if (byTitle) return byTitle;
  if (printing.length === 1) {
    const o = printing[0];
    // un print scurt de test nu „termină” o comandă lungă
    const realH = (p.minute ?? (end - start) / 60000) / 60;
    const anotherMatches = free.some((x) => x.id !== o.id && x.status === 'in_coada' && titleMatches(p.titlu, x.titlu));
    if (!anotherMatches && (!(o.durata_print_ore > 0) || !Number.isFinite(realH) || realH >= o.durata_print_ore * 0.4)) return o;
  }

  // 2. comandă finalizată manual chiar atunci: corectăm consumul cu gramele reale
  const done = free.filter((o) => (o.status === 'finalizata' || o.status === 'livrata') && Math.abs(t(o.data_finalizare) - end) <= 6 * H);
  const doneTitle = done.find((o) => titleMatches(p.titlu, o.titlu));
  if (doneTitle) return doneTitle;
  const doneClose = done.filter((o) => Math.abs(t(o.data_finalizare) - end) <= 1.5 * H);
  if (doneClose.length === 1) return doneClose[0];

  // 3. comandă din coadă cu același nume (n-ai apucat să o pornești din aplicație)
  return free.find((o) => (o.status === 'in_coada' || o.status === 'noua') && titleMatches(p.titlu, o.titlu)) ?? null;
}

/** Ce se scade din stoc pentru un print terminat. */
export function planPrint(p: Lucrare, orders: Order[], stock: StockItem[], linked: Set<number>): PrintPlan {
  const order = findOrderFor(p, orders, linked);
  const fromBambu = p.filamente
    .filter((f) => (f.greutate_g ?? 0) > 0)
    .map((f) => ({ ...resolveFilament(stock, f.material, f.culoare), grame: round(f.greutate_g!) }));
  const real = fromBambu.length ? fromBambu.reduce((a, f) => a + f.grame, 0) : p.greutate_g ?? 0;

  if (order) {
    const comps = orderComponents(order);
    const est = comps.reduce((a, c) => a + Number(c.grame), 0);
    // folosim materialele/culorile comenzii (cum le-ai scris tu), cu gramele reale ale imprimantei
    if (comps.length && est > 0 && real > 0) {
      return { order, filamente: comps.map((c) => ({ material: c.material, culoare: c.culoare, grame: round((Number(c.grame) / est) * real) })) };
    }
    if (!comps.length && real > 0 && !fromBambu.length) return { order, filamente: [{ material: order.material, culoare: order.culoare, grame: round(real) }] };
    return { order, filamente: fromBambu };
  }
  if (fromBambu.length) return { order: null, filamente: merge(fromBambu) };
  // Bambu n-a trimis materialul: dacă ai un singur fel de filament în stoc, e acela
  if (real > 0 && stock.length === 1) return { order: null, filamente: [{ material: stock[0].material, culoare: stock[0].culoare, grame: round(real) }] };
  return { order: null, filamente: [] };
}

const round = (n: number) => Math.round(n * 100) / 100;

function merge(list: Component[]): Component[] {
  const m = new Map<string, Component>();
  for (const c of list) {
    const k = `${c.material}|${(c.culoare ?? '').toLowerCase()}`;
    const prev = m.get(k);
    m.set(k, prev ? { ...prev, grame: round(Number(prev.grame) + Number(c.grame)) } : c);
  }
  return [...m.values()];
}

/** Printurile din istoric de procesat: terminate cu succes, după pornirea automatizării, neprocesate. */
export function pendingPrints(history: Lucrare[], since: string | null | undefined, done: Set<string>, now = Date.now()): Lucrare[] {
  if (!since) return [];
  const from = t(since);
  return history
    .filter((p) => p.stare === BAMBU_DONE && p.sfarsit && t(p.sfarsit) > from && t(p.sfarsit) <= now + 60_000 && !done.has(p.id))
    .sort((a, b) => t(a.sfarsit) - t(b.sfarsit));
}

/** Comanda din coadă care se potrivește cu ce a pornit imprimanta (doar dacă nimic nu e marcat „Se printează”). */
export function orderToStart(fisier: string | null | undefined, orders: Order[]): Order | null {
  if (!fisier || orders.some((o) => o.status === 'se_printeaza')) return null;
  const hits = orders.filter((o) => o.status === 'in_coada' && titleMatches(fisier, o.titlu));
  if (!hits.length) return null;
  return hits.sort((a, b) => (a.pozitie_in_coada ?? 1e9) - (b.pozitie_in_coada ?? 1e9))[0];
}
