// =====================================================================
// Funcția Supabase „asistent”: un asistent AI (Claude) care îți citește și îți modifică datele din aplicație.
//
// Instalare (o singură dată): vezi README, secțiunea 13. Pe scurt:
//   1. Supabase → Edge Functions → Secrets → ANTHROPIC_API_KEY = cheia ta de la console.anthropic.com
//   2. Edge Functions → Deploy a new function → Via Editor, numele „asistent”, lipești TOT acest fișier → Deploy.
//
// Ce poate face (prin „unelte”):
//   • caută comenzi, clienți, produse din catalog, stocul și mișcările de filament
//   • modifică o comandă (culoare, material, grame, preț, status, deadline, note...) și creează comenzi noi
//   • calculează prețul de vânzare din setările tale (preț filament, adaos, taxă de proiectare)
//   • adaugă role / corecții în stoc, corectează o mișcare de stoc (ex. culoarea greșită a unui print)
//   • adaugă încasări, salvează produse în catalog, schimbă prețurile din setări
// Nu șterge nimic. Lucrează cu sesiunea ta: vede și modifică doar datele contului logat (aceleași reguli ca site-ul).
// =====================================================================

import Anthropic from 'npm:@anthropic-ai/sdk@1';

const MODEL = 'claude-opus-5-5';
/** câte runde de unelte poate face asistentul pentru un singur mesaj */
const MAX_PASI = 12;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

// ------------------------------------------------------------------ tipuri

export interface Component {
  material: string;
  culoare: string | null;
  grame: number;
}

export interface CostSettings {
  pret_filament_lei_kg: Record<string, number>;
  adaos_procent: number;
  tarif_proiectare_lei_ora?: number;
}

export interface Move {
  id: number;
  material: string;
  culoare: string | null;
  grame: number;
  tip: string;
  order_id: number | null;
  note: string | null;
  created_at: string;
}

interface OrderRow {
  id: number;
  client_id: number | null;
  titlu: string;
  descriere: string | null;
  material: string;
  culoare: string | null;
  componente: Component[] | null;
  grame_filament: number;
  durata_print_ore: number;
  nr_bucati: number;
  pret_vanzare: number;
  cost_material: number;
  ore_proiectare?: number;
  status: string;
  prioritate: string;
  data_comanda: string;
  deadline: string | null;
  platit: string;
  suma_incasata: number;
  note: string | null;
}

type Json = Record<string, unknown>;

// ------------------------------------------------------------------ calcule (aceleași reguli ca src/lib/calc.ts)

const round2 = (n: number) => Math.round(n * 100) / 100;

export function filamentPrice(s: CostSettings, material: string): number {
  const p = s.pret_filament_lei_kg ?? {};
  return Number(p[material] ?? p['Altul'] ?? 0);
}

/** Preț sugerat = material × (1 + adaos) + proiectare, rotunjit în sus la 5 lei. */
export function priceQuote(
  s: CostSettings,
  input: { material?: string; grame?: number; componente?: Component[] | null; ore_proiectare?: number; nr_bucati?: number; adaos_procent?: number },
) {
  const parts: Component[] = input.componente?.length
    ? input.componente
    : [{ material: input.material || 'PLA', culoare: null, grame: Number(input.grame) || 0 }];
  const detalii = parts.map((c) => {
    const lei_kg = filamentPrice(s, c.material);
    return { material: c.material, culoare: c.culoare, grame: Number(c.grame) || 0, lei_kg, cost: round2((lei_kg * (Number(c.grame) || 0)) / 1000) };
  });
  const material = round2(detalii.reduce((a, d) => a + d.cost, 0));
  const tarif = Number(s.tarif_proiectare_lei_ora ?? 0);
  const proiectare = round2((Number(input.ore_proiectare) || 0) * tarif);
  const adaos = input.adaos_procent ?? Number(s.adaos_procent);
  const raw = material * (1 + adaos / 100) + proiectare;
  const sugerat = raw > 0 ? Math.ceil(raw / 5) * 5 : 0;
  const buc = Math.max(1, Number(input.nr_bucati) || 1);
  return {
    cost_material: material,
    taxa_proiectare: proiectare,
    tarif_proiectare_lei_ora: tarif,
    adaos_procent: adaos,
    pret_sugerat_total: sugerat,
    pret_sugerat_pe_bucata: round2(sugerat / buc),
    profit_estimat: round2(sugerat - material),
    detalii_material: detalii,
  };
}

const norm = (s: string | null | undefined) => (s ?? '').trim().toLowerCase();
const stockKey = (material: string, culoare: string | null | undefined) => `${material.trim()}|${norm(culoare)}`;

/** Componentele unei comenzi: lista multicoloră sau materialul unic. */
export function orderComponents(o: Pick<OrderRow, 'material' | 'culoare' | 'grame_filament' | 'componente'>): Component[] {
  if (o.componente && o.componente.length) return o.componente;
  return Number(o.grame_filament) > 0 ? [{ material: o.material, culoare: o.culoare, grame: Number(o.grame_filament) }] : [];
}

/** Stocul pe material + culoare (suma mișcărilor) și cât e rezervat de comenzile din coadă / în printare. */
export function stockSummary(moves: Move[], orders: Pick<OrderRow, 'status' | 'material' | 'culoare' | 'grame_filament' | 'componente'>[]) {
  const map = new Map<string, { material: string; culoare: string | null; grame: number; rezervat: number }>();
  for (const m of moves) {
    const k = stockKey(m.material, m.culoare);
    const it = map.get(k) ?? { material: m.material, culoare: m.culoare, grame: 0, rezervat: 0 };
    it.grame += Number(m.grame);
    map.set(k, it);
  }
  for (const o of orders) {
    if (o.status !== 'in_coada' && o.status !== 'se_printeaza') continue;
    for (const c of orderComponents(o)) {
      const it = map.get(stockKey(c.material, c.culoare));
      if (it) it.rezervat += Number(c.grame);
    }
  }
  return [...map.values()].map((i) => ({ ...i, grame: round2(i.grame), rezervat: round2(i.rezervat) }));
}

// ------------------------------------------------------------------ validare

export class InputError extends Error {}

const STATUSES = ['noua', 'in_coada', 'se_printeaza', 'finalizata', 'livrata', 'anulata'];
const METODE = ['numerar', 'transfer', 'card', 'altul'];

function num(v: unknown, name: string, min = 0): number {
  const n = typeof v === 'string' ? Number(v.replace(',', '.')) : Number(v);
  if (!Number.isFinite(n) || n < min) throw new InputError(`${name} trebuie să fie un număr ≥ ${min}`);
  return n;
}

function text(v: unknown): string | null {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s : null;
}

function date(v: unknown, name: string): string | null {
  if (v == null || v === '') return null;
  const s = String(v);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new InputError(`${name} trebuie să fie de forma AAAA-LL-ZZ`);
  return s;
}

function components(v: unknown): Component[] | null {
  if (v == null) return null;
  if (!Array.isArray(v)) throw new InputError('componente trebuie să fie o listă');
  if (v.length === 0) return null;
  return v.map((c, i) => {
    const o = (c ?? {}) as Json;
    const material = text(o.material);
    if (!material) throw new InputError(`componenta ${i + 1} nu are material`);
    return { material, culoare: text(o.culoare), grame: num(o.grame, `grame (componenta ${i + 1})`) };
  });
}

/** Câmpurile unei comenzi pe care asistentul le poate scrie, verificate. */
export function orderPatch(input: Json): Json {
  const out: Json = {};
  const has = (k: string) => Object.prototype.hasOwnProperty.call(input, k);
  if (has('titlu')) {
    const t = text(input.titlu);
    if (!t) throw new InputError('titlul nu poate fi gol');
    out.titlu = t;
  }
  for (const k of ['descriere', 'culoare', 'note']) if (has(k)) out[k] = text(input[k]);
  if (has('material')) {
    const m = text(input.material);
    if (!m) throw new InputError('materialul nu poate fi gol');
    out.material = m;
  }
  if (has('grame_filament')) out.grame_filament = num(input.grame_filament, 'grame_filament');
  if (has('durata_print_ore')) out.durata_print_ore = num(input.durata_print_ore, 'durata_print_ore');
  if (has('ore_proiectare')) out.ore_proiectare = num(input.ore_proiectare, 'ore_proiectare');
  if (has('pret_vanzare')) out.pret_vanzare = num(input.pret_vanzare, 'pret_vanzare');
  if (has('nr_bucati')) {
    const n = num(input.nr_bucati, 'nr_bucati', 1);
    if (!Number.isInteger(n)) throw new InputError('nr_bucati trebuie să fie întreg');
    out.nr_bucati = n;
  }
  if (has('status')) {
    if (!STATUSES.includes(String(input.status))) throw new InputError(`status necunoscut; folosește: ${STATUSES.join(', ')}`);
    out.status = input.status;
  }
  if (has('prioritate')) {
    if (!['normala', 'urgenta'].includes(String(input.prioritate))) throw new InputError('prioritate: normala sau urgenta');
    out.prioritate = input.prioritate;
  }
  if (has('deadline')) out.deadline = date(input.deadline, 'deadline');
  if (has('client_id')) out.client_id = input.client_id == null ? null : num(input.client_id, 'client_id', 1);
  if (has('componente')) {
    const comp = components(input.componente);
    out.componente = comp;
    // totalul de grame și primul material țin pasul cu lista (ca în formularul din aplicație)
    if (comp) {
      out.grame_filament = round2(comp.reduce((a, c) => a + c.grame, 0));
      out.material = comp[0].material;
      out.culoare = comp.map((c) => c.culoare || c.material).join(' + ');
    }
  }
  return out;
}

// ------------------------------------------------------------------ baza de date (cu sesiunea utilizatorului)

function env(name: string): string {
  // deno-lint-ignore no-explicit-any
  return (globalThis as any).Deno?.env.get(name) ?? '';
}

export class Db {
  constructor(private url: string, private apikey: string, private auth: string) {}

  async call(method: string, path: string, body?: unknown, prefer = 'return=representation'): Promise<unknown> {
    const res = await fetch(`${this.url}/rest/v1/${path}`, {
      method,
      headers: { apikey: this.apikey, Authorization: this.auth, 'Content-Type': 'application/json', Prefer: prefer },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const t = await res.text();
    if (!res.ok) throw new Error(`Baza de date (${res.status}): ${t.slice(0, 300)}`);
    return t ? JSON.parse(t) : null;
  }

  get = (path: string) => this.call('GET', path) as Promise<Json[]>;
  async one(method: 'POST' | 'PATCH', path: string, body: unknown): Promise<Json> {
    const rows = (await this.call(method, path, body)) as Json[];
    if (!rows?.length) throw new InputError('nu am găsit înregistrarea (verifică id-ul)');
    return rows[0];
  }
}

const enc = encodeURIComponent;
/** caută text în mai multe coloane (ilike), pentru PostgREST */
function orFilter(cols: string[], q: string): string {
  const safe = q.replace(/[(),*%]/g, ' ').trim();
  return `or=(${cols.map((c) => `${c}.ilike.*${enc(safe)}*`).join(',')})`;
}

const ORDER_COLS =
  'id,client_id,titlu,descriere,material,culoare,componente,grame_filament,durata_print_ore,nr_bucati,pret_vanzare,cost_material,ore_proiectare,status,prioritate,data_comanda,deadline,platit,suma_incasata,note';

async function loadSettings(db: Db): Promise<CostSettings> {
  const rows = await db.get('settings?select=*');
  const s = rows[0] ?? {};
  return {
    pret_filament_lei_kg: (s.pret_filament_lei_kg as Record<string, number>) ?? {},
    adaos_procent: Number(s.adaos_procent ?? 100),
    tarif_proiectare_lei_ora: Number(s.tarif_proiectare_lei_ora ?? 50),
  };
}

// ------------------------------------------------------------------ unelte

const obj = (properties: Json, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false });
const componentSchema = {
  type: 'array',
  description: 'Pentru comenzi/produse cu mai multe culori sau materiale. Gramele sunt totale (pentru toată comanda).',
  items: obj({ material: { type: 'string' }, culoare: { type: ['string', 'null'] }, grame: { type: 'number' } }, ['material', 'grame']),
};
const orderFields = {
  titlu: { type: 'string' },
  descriere: { type: ['string', 'null'] },
  client_id: { type: ['integer', 'null'], description: 'id din cauta_clienti' },
  material: { type: 'string', description: 'ex. PLA, PETG, TPU, ABS, ASA, PLA-CF, Altul' },
  culoare: { type: ['string', 'null'] },
  componente: { ...componentSchema, type: ['array', 'null'] },
  grame_filament: { type: 'number', description: 'total pentru toată comanda' },
  durata_print_ore: { type: 'number', description: 'total pentru toată comanda' },
  nr_bucati: { type: 'integer' },
  pret_vanzare: { type: 'number', description: 'lei, total pentru toată comanda' },
  ore_proiectare: { type: 'number' },
  status: { type: 'string', enum: STATUSES },
  prioritate: { type: 'string', enum: ['normala', 'urgenta'] },
  deadline: { type: ['string', 'null'], description: 'AAAA-LL-ZZ' },
  note: { type: ['string', 'null'] },
};

export const TOOLS: Anthropic.Beta.BetaTool[] = [
  {
    name: 'cauta_comenzi',
    description:
      'Caută comenzi după text (titlu, descriere, note, culoare, material) și/sau status. Fără filtre: cele mai noi comenzi. Întoarce toate câmpurile, inclusiv numele clientului.',
    input_schema: obj({
      text: { type: 'string', description: 'cuvinte din titlu / descriere / note / culoare' },
      status: { type: 'array', items: { type: 'string', enum: STATUSES } },
      client_id: { type: 'integer' },
      limita: { type: 'integer', description: 'implicit 20, maxim 100' },
    }),
  },
  {
    name: 'modifica_comanda',
    description:
      'Modifică o comandă existentă. Trimite DOAR câmpurile care se schimbă. Costul materialului, datele de start/finalizare, poziția în coadă și istoricul se actualizează singure. Dacă o comandă finalizată își schimbă culoarea/materialul, consumul din stoc se mută automat pe noua culoare.',
    input_schema: obj({ id: { type: 'integer' }, modificari: obj(orderFields) }, ['id', 'modificari']),
  },
  {
    name: 'creeaza_comanda',
    description: 'Creează o comandă nouă (status implicit „noua”). Pentru preț, calculează-l întâi cu calculeaza_pret dacă utilizatorul nu l-a dat.',
    input_schema: obj(orderFields, ['titlu']),
  },
  {
    name: 'calculeaza_pret',
    description:
      'Calculează costul materialului și prețul de vânzare sugerat din setările utilizatorului (preț filament lei/kg, adaos %, tarif proiectare). Grame = TOTAL pentru toate bucățile.',
    input_schema: obj({
      material: { type: 'string' },
      grame: { type: 'number' },
      componente: componentSchema,
      ore_proiectare: { type: 'number' },
      nr_bucati: { type: 'integer' },
      adaos_procent: { type: 'number', description: 'doar dacă utilizatorul vrea alt adaos decât cel din setări' },
    }),
  },
  {
    name: 'citeste_setari',
    description: 'Prețurile filamentului (lei/kg pe material), adaosul % și tariful de proiectare (lei/oră).',
    input_schema: obj({}),
  },
  {
    name: 'modifica_setari',
    description: 'Schimbă prețul unui filament (lei/kg), adaosul % sau tariful de proiectare. Prețurile trimise se adaugă peste cele existente.',
    input_schema: obj({
      pret_filament_lei_kg: { type: 'object', additionalProperties: { type: 'number' }, description: 'ex. {"PLA": 95}' },
      adaos_procent: { type: 'number' },
      tarif_proiectare_lei_ora: { type: 'number' },
    }),
  },
  {
    name: 'stoc_filament',
    description: 'Stocul de filament pe material + culoare (grame rămase și cât e rezervat de comenzile din coadă / în printare).',
    input_schema: obj({}),
  },
  {
    name: 'miscari_stoc',
    description:
      'Ultimele mișcări de stoc: rola = rolă adăugată, comanda = consumul unei comenzi finalizate, print = print Bambu fără comandă, ajustare = corecție. Grame negative = consum.',
    input_schema: obj({
      order_id: { type: 'integer' },
      text: { type: 'string', description: 'material, culoare sau notă' },
      limita: { type: 'integer', description: 'implicit 20' },
    }),
  },
  {
    name: 'modifica_miscare_stoc',
    description: 'Corectează o mișcare de stoc existentă (ex. printul a fost de fapt cu filament roz, nu negru).',
    input_schema: obj(
      { id: { type: 'integer' }, material: { type: 'string' }, culoare: { type: ['string', 'null'] }, grame: { type: 'number' }, note: { type: ['string', 'null'] } },
      ['id'],
    ),
  },
  {
    name: 'adauga_in_stoc',
    description: 'Adaugă o rolă nouă (grame pozitive) sau o corecție (ajustare, poate fi negativă).',
    input_schema: obj(
      { material: { type: 'string' }, culoare: { type: ['string', 'null'] }, grame: { type: 'number' }, tip: { type: 'string', enum: ['rola', 'ajustare'] }, note: { type: ['string', 'null'] } },
      ['material', 'grame', 'tip'],
    ),
  },
  {
    name: 'cauta_clienti',
    description: 'Caută clienți după nume, telefon, email sau oraș. Fără text: toți clienții.',
    input_schema: obj({ text: { type: 'string' } }),
  },
  {
    name: 'cauta_produse',
    description: 'Caută produse în catalog. Valorile din catalog sunt PE BUCATĂ (grame, ore, preț).',
    input_schema: obj({ text: { type: 'string' } }),
  },
  {
    name: 'salveaza_produs',
    description: 'Adaugă un produs în catalog (fără id) sau modifică unul existent (cu id; trimite doar ce se schimbă). Valori PE BUCATĂ.',
    input_schema: obj({
      id: { type: 'integer' },
      nume: { type: 'string' },
      descriere: { type: ['string', 'null'] },
      material: { type: 'string' },
      culoare: { type: ['string', 'null'] },
      componente: { ...componentSchema, type: ['array', 'null'] },
      grame: { type: 'number' },
      ore: { type: 'number' },
      pret: { type: 'number' },
      note: { type: ['string', 'null'] },
    }),
  },
  {
    name: 'adauga_incasare',
    description: 'Înregistrează o plată primită pentru o comandă. Statusul de plată al comenzii se actualizează singur.',
    input_schema: obj(
      {
        order_id: { type: 'integer' },
        suma: { type: 'number' },
        metoda: { type: 'string', enum: METODE },
        data: { type: 'string', description: 'AAAA-LL-ZZ, implicit azi' },
        note: { type: ['string', 'null'] },
      },
      ['order_id', 'suma'],
    ),
  },
];

/** Uneltele care schimbă ceva (după ele, aplicația își reîncarcă datele). */
const WRITES = new Set(['modifica_comanda', 'creeaza_comanda', 'modifica_setari', 'modifica_miscare_stoc', 'adauga_in_stoc', 'salveaza_produs', 'adauga_incasare']);

function limit(v: unknown, def: number, max = 100): number {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : def;
}

export async function runTool(db: Db, name: string, input: Json): Promise<unknown> {
  switch (name) {
    case 'cauta_comenzi': {
      const q = [`select=${ORDER_COLS},clients(nume)`, 'order=id.desc', `limit=${limit(input.limita, 20)}`];
      if (Array.isArray(input.status) && input.status.length) q.push(`status=in.(${input.status.filter((s) => STATUSES.includes(String(s))).join(',')})`);
      if (input.client_id != null) q.push(`client_id=eq.${num(input.client_id, 'client_id', 1)}`);
      if (text(input.text)) q.push(orFilter(['titlu', 'descriere', 'note', 'culoare', 'material'], String(input.text)));
      return db.get(`orders?${q.join('&')}`);
    }

    case 'modifica_comanda': {
      const id = num(input.id, 'id', 1);
      const patch = orderPatch((input.modificari ?? {}) as Json);
      if (!Object.keys(patch).length) throw new InputError('nicio modificare de făcut');
      const [before] = (await db.get(`orders?id=eq.${id}&select=${ORDER_COLS}`)) as unknown as OrderRow[];
      if (!before) throw new InputError(`comanda #${id} nu există`);
      // o comandă fără listă de culori: o culoare / un material simplu șterge lista veche
      if (('culoare' in patch || 'material' in patch) && !('componente' in patch) && before.componente?.length === 1) patch.componente = null;
      const after = (await db.one('PATCH', `orders?id=eq.${id}&select=${ORDER_COLS}`, patch)) as unknown as OrderRow;
      const stoc = await moveConsumption(db, before, after);
      return { comanda: after, ...(stoc ? { stoc } : {}) };
    }

    case 'creeaza_comanda': {
      const patch = orderPatch(input);
      if (!patch.titlu) throw new InputError('titlul e obligatoriu');
      return db.one('POST', `orders?select=${ORDER_COLS}`, patch);
    }

    case 'calculeaza_pret': {
      const s = await loadSettings(db);
      return priceQuote(s, {
        material: text(input.material) ?? undefined,
        grame: input.grame == null ? 0 : num(input.grame, 'grame'),
        componente: components(input.componente),
        ore_proiectare: input.ore_proiectare == null ? 0 : num(input.ore_proiectare, 'ore_proiectare'),
        nr_bucati: input.nr_bucati == null ? 1 : num(input.nr_bucati, 'nr_bucati', 1),
        adaos_procent: input.adaos_procent == null ? undefined : num(input.adaos_procent, 'adaos_procent'),
      });
    }

    case 'citeste_setari':
      return loadSettings(db);

    case 'modifica_setari': {
      const s = await loadSettings(db);
      const patch: Json = {};
      if (input.pret_filament_lei_kg && typeof input.pret_filament_lei_kg === 'object') {
        const prices = { ...s.pret_filament_lei_kg };
        for (const [k, v] of Object.entries(input.pret_filament_lei_kg as Json)) prices[k] = num(v, `preț ${k}`);
        patch.pret_filament_lei_kg = prices;
      }
      if (input.adaos_procent != null) patch.adaos_procent = num(input.adaos_procent, 'adaos_procent');
      if (input.tarif_proiectare_lei_ora != null) patch.tarif_proiectare_lei_ora = num(input.tarif_proiectare_lei_ora, 'tarif_proiectare_lei_ora');
      if (!Object.keys(patch).length) throw new InputError('nicio modificare de făcut');
      // RLS limitează la rândul utilizatorului; filtrul e obligatoriu pentru PATCH în PostgREST
      return db.one('PATCH', 'settings?user_id=not.is.null&select=pret_filament_lei_kg,adaos_procent,tarif_proiectare_lei_ora', patch);
    }

    case 'stoc_filament': {
      const [moves, orders] = await Promise.all([
        db.get('filament_moves?select=id,material,culoare,grame,tip,order_id,note,created_at'),
        db.get(`orders?select=status,material,culoare,grame_filament,componente&status=in.(in_coada,se_printeaza)`),
      ]);
      return stockSummary(moves as unknown as Move[], orders as unknown as OrderRow[]);
    }

    case 'miscari_stoc': {
      const q = ['select=id,material,culoare,grame,tip,order_id,note,created_at', 'order=created_at.desc', `limit=${limit(input.limita, 20)}`];
      if (input.order_id != null) q.push(`order_id=eq.${num(input.order_id, 'order_id', 1)}`);
      if (text(input.text)) q.push(orFilter(['material', 'culoare', 'note'], String(input.text)));
      return db.get(`filament_moves?${q.join('&')}`);
    }

    case 'modifica_miscare_stoc': {
      const id = num(input.id, 'id', 1);
      const patch: Json = {};
      if ('material' in input) {
        const m = text(input.material);
        if (!m) throw new InputError('materialul nu poate fi gol');
        patch.material = m;
      }
      if ('culoare' in input) patch.culoare = text(input.culoare);
      if ('note' in input) patch.note = text(input.note);
      if ('grame' in input) {
        const g = Number(input.grame);
        if (!Number.isFinite(g) || g === 0) throw new InputError('grame trebuie să fie un număr diferit de 0');
        patch.grame = g;
      }
      if (!Object.keys(patch).length) throw new InputError('nicio modificare de făcut');
      return db.one('PATCH', `filament_moves?id=eq.${id}&select=*`, patch);
    }

    case 'adauga_in_stoc': {
      const tip = input.tip === 'rola' ? 'rola' : 'ajustare';
      const material = text(input.material);
      if (!material) throw new InputError('materialul e obligatoriu');
      const g = Number(input.grame);
      if (!Number.isFinite(g) || g === 0) throw new InputError('grame trebuie să fie un număr diferit de 0');
      if (tip === 'rola' && g < 0) throw new InputError('o rolă nouă are grame pozitive');
      return db.one('POST', 'filament_moves?select=*', { material, culoare: text(input.culoare), grame: g, tip, note: text(input.note) });
    }

    case 'cauta_clienti': {
      const q = ['select=id,nume,telefon,email,oras,note', 'order=nume', 'limit=50'];
      if (text(input.text)) q.push(orFilter(['nume', 'telefon', 'email', 'oras'], String(input.text)));
      return db.get(`clients?${q.join('&')}`);
    }

    case 'cauta_produse': {
      const q = ['select=*', 'order=nume', 'limit=50'];
      if (text(input.text)) q.push(orFilter(['nume', 'descriere', 'culoare', 'material'], String(input.text)));
      return db.get(`products?${q.join('&')}`);
    }

    case 'salveaza_produs': {
      const p: Json = {};
      const has = (k: string) => Object.prototype.hasOwnProperty.call(input, k);
      if (has('nume')) {
        const n = text(input.nume);
        if (!n) throw new InputError('numele nu poate fi gol');
        p.nume = n;
      }
      for (const k of ['descriere', 'culoare', 'note']) if (has(k)) p[k] = text(input[k]);
      if (has('material')) p.material = text(input.material) ?? 'PLA';
      for (const k of ['grame', 'ore', 'pret']) if (has(k)) p[k] = num(input[k], k);
      if (has('componente')) {
        const comp = components(input.componente);
        p.componente = comp;
        if (comp) {
          p.grame = round2(comp.reduce((a, c) => a + c.grame, 0));
          p.material = comp[0].material;
          p.culoare = comp.map((c) => c.culoare || c.material).join(' + ');
        }
      }
      if (input.id != null) {
        if (!Object.keys(p).length) throw new InputError('nicio modificare de făcut');
        return db.one('PATCH', `products?id=eq.${num(input.id, 'id', 1)}&select=*`, p);
      }
      if (!p.nume) throw new InputError('numele e obligatoriu');
      return db.one('POST', 'products?select=*', p);
    }

    case 'adauga_incasare': {
      const metoda = METODE.includes(String(input.metoda)) ? input.metoda : 'numerar';
      const body: Json = { order_id: num(input.order_id, 'order_id', 1), suma: num(input.suma, 'suma'), metoda, note: text(input.note) };
      if (!(Number(body.suma) > 0)) throw new InputError('suma trebuie să fie mai mare ca 0');
      const d = date(input.data, 'data');
      if (d) body.data = d;
      return db.one('POST', 'payments?select=*', body);
    }
  }
  throw new InputError(`unealtă necunoscută: ${name}`);
}

/**
 * Comanda era deja finalizată (filamentul scăzut) și i s-a schimbat culoarea / materialul:
 * consumul ei din stoc se mută pe noua culoare. Comenzile cu mai multe culori rămân de corectat
 * mișcare cu mișcare (modifica_miscare_stoc).
 */
async function moveConsumption(db: Db, before: OrderRow, after: OrderRow): Promise<string | null> {
  if (!['finalizata', 'livrata'].includes(before.status) || !['finalizata', 'livrata'].includes(after.status)) return null;
  const same = (a: OrderRow, b: OrderRow) => a.material === b.material && norm(a.culoare) === norm(b.culoare) && JSON.stringify(a.componente ?? null) === JSON.stringify(b.componente ?? null);
  if (same(before, after)) return null;
  const moves = (await db.get(`filament_moves?order_id=eq.${after.id}&tip=eq.comanda&select=id,material,culoare,grame`)) as unknown as Move[];
  if (!moves.length) return null;
  const comp = orderComponents(after);
  if (comp.length !== 1) return 'Comanda are mai multe culori: verifică mișcările ei de stoc (miscari_stoc) și corectează-le dacă e nevoie.';
  await db.call('PATCH', `filament_moves?order_id=eq.${after.id}&tip=eq.comanda`, { material: comp[0].material, culoare: comp[0].culoare }, 'return=minimal');
  return `Consumul din stoc (${moves.length} mișcări) a fost mutat pe ${comp[0].material} ${comp[0].culoare ?? ''}`.trim();
}

// ------------------------------------------------------------------ instrucțiuni

export function systemPrompt(today: string): string {
  return `Ești asistentul din aplicația de administrare a unui mic atelier de printare 3D (o imprimantă Bambu Lab A1). Vorbești cu proprietarul, în română, scurt și prietenos.

Ai unelte care citesc și modifică datele reale ale aplicației: comenzi, clienți, catalog, stoc de filament, încasări, setări de preț.

Cum lucrezi:
- Când ți se cere o modificare, găsește întâi înregistrarea (ex. cauta_comenzi), apoi fă modificarea direct, fără să ceri confirmare, dacă e clar despre ce e vorba. La final spune pe scurt ce ai schimbat (ex. „Comanda #12 „Vază” – culoare: Negru → Roz”).
- Dacă se potrivesc mai multe înregistrări și nu e clar care, întreabă scurt, cu variantele (id + titlu).
- Nu inventa id-uri, prețuri sau date: ia-le din unelte.
- Întrebări de preț („cât ar costa…”, „la cât să vând…”): folosește calculeaza_pret cu gramele și orele de proiectare. Dacă lipsesc gramele, întreabă (sau folosește produsul din catalog / o comandă asemănătoare și spune asta). Explică pe scurt: cost material, adaos, proiectare, preț sugerat, preț pe bucată.
- Gramele și orele dintr-o comandă sunt TOTALE pentru toate bucățile; în catalog sunt PE BUCATĂ.
- Statusuri comenzi: noua, in_coada, se_printeaza, finalizata, livrata, anulata. Când o comandă devine finalizată, filamentul se scade singur din stoc.
- Nu poți șterge nimic; dacă ți se cere, spune că se face din aplicație.
- Sumele sunt în lei. Data de azi: ${today}.`;
}

// ------------------------------------------------------------------ bucla agentului

export interface ChatResult {
  /** mesajele noi (asistent + rezultate unelte), de păstrat neschimbate în istoric */
  messages: Anthropic.Beta.BetaMessageParam[];
  text: string;
  /** rezumatul fiecărei modificări făcute */
  actiuni: string[];
  changed: boolean;
}

type Creator = Pick<Anthropic['beta']['messages'], 'create'>;

export async function chat(client: { beta: { messages: Creator } }, db: Db, history: Anthropic.Beta.BetaMessageParam[], today: string): Promise<ChatResult> {
  const added: Anthropic.Beta.BetaMessageParam[] = [];
  const actiuni: string[] = [];
  let lastText = '';

  for (let pas = 0; pas < MAX_PASI; pas++) {
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium' },
      cache_control: { type: 'ephemeral' },
      system: systemPrompt(today),
      tools: TOOLS,
      messages: [...history, ...added],
    });
    // conținutul se păstrează exact cum a venit (inclusiv blocurile de gândire)
    added.push({ role: 'assistant', content: res.content });
    const texts = res.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text.trim()).filter(Boolean);
    if (texts.length) lastText = texts.join('\n\n');

    if (res.stop_reason === 'refusal') {
      lastText = 'Nu pot ajuta cu asta.';
      break;
    }
    if (res.stop_reason !== 'tool_use') {
      if (res.stop_reason === 'max_tokens') lastText += '\n\n(Răspunsul a fost tăiat: e prea lung.)';
      break;
    }

    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const block of res.content) {
      if (block.type !== 'tool_use') continue;
      const input = (block.input && typeof block.input === 'object' ? block.input : {}) as Json;
      try {
        const out = await runTool(db, block.name, input);
        if (WRITES.has(block.name)) actiuni.push(describe(block.name, input));
        results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(out) });
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        results.push({ type: 'tool_result', tool_use_id: block.id, content: `Eroare: ${msg}`, is_error: true });
      }
    }
    added.push({ role: 'user', content: results });
    if (pas === MAX_PASI - 1) lastText = (lastText ? `${lastText}\n\n` : '') + '(M-am oprit: erau prea mulți pași. Spune-mi dacă să continui.)';
  }

  return { messages: added, text: lastText || 'Gata.', actiuni, changed: actiuni.length > 0 };
}

/** Rezumat scurt al unei modificări, pentru eticheta de sub răspuns. */
export function describe(name: string, input: Json): string {
  switch (name) {
    case 'modifica_comanda':
      return `Comanda #${input.id}: ${Object.keys((input.modificari ?? {}) as Json).join(', ')}`;
    case 'creeaza_comanda':
      return `Comandă nouă: ${input.titlu}`;
    case 'modifica_setari':
      return 'Setări de preț';
    case 'modifica_miscare_stoc':
      return `Mișcare de stoc #${input.id}`;
    case 'adauga_in_stoc':
      return `Stoc: ${input.grame} g ${input.material} ${input.culoare ?? ''}`.trim();
    case 'salveaza_produs':
      return input.id != null ? `Produsul #${input.id}` : `Produs nou: ${input.nume}`;
    case 'adauga_incasare':
      return `Încasare ${input.suma} lei, comanda #${input.order_id}`;
  }
  return name;
}

// ------------------------------------------------------------------ server

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
}

async function handle(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'Doar POST' }, 405);

  const auth = req.headers.get('Authorization') ?? '';
  const url = env('SUPABASE_URL');
  const apikey = env('SUPABASE_ANON_KEY') || req.headers.get('apikey') || '';
  const who = await fetch(`${url}/auth/v1/user`, { headers: { apikey, Authorization: auth } });
  if (!auth.startsWith('Bearer ') || !who.ok) return json({ error: 'Sesiunea a expirat. Autentifică-te din nou.' }, 401);

  if (!env('ANTHROPIC_API_KEY')) {
    return json({ error: 'Lipsește cheia ANTHROPIC_API_KEY: Supabase → Edge Functions → Secrets (vezi README, secțiunea 13).' }, 500);
  }

  let body: { messages?: Anthropic.Beta.BetaMessageParam[] };
  try {
    body = await req.json();
  } catch {
    return json({ error: 'Cerere invalidă' }, 400);
  }
  const history = Array.isArray(body.messages) ? body.messages : [];
  if (!history.length || history[history.length - 1].role !== 'user') return json({ error: 'Lipsește mesajul' }, 400);

  const client = new Anthropic({ apiKey: env('ANTHROPIC_API_KEY') });
  const db = new Db(url, apikey, auth);
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Bucharest' });
  try {
    return json(await chat(client, db, history, today));
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return json({ error: 'Cheia ANTHROPIC_API_KEY nu e validă.' }, 500);
    if (e instanceof Anthropic.RateLimitError) return json({ error: 'Prea multe cereri deodată. Încearcă din nou peste un minut.' }, 429);
    if (e instanceof Anthropic.BadRequestError) return json({ error: `Cerere respinsă: ${e.message}`, reset: true }, 400);
    if (e instanceof Anthropic.APIError) return json({ error: `Claude nu răspunde acum (${e.status ?? 'rețea'}). Încearcă din nou.` }, 502);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
}

// deno-lint-ignore no-explicit-any
(globalThis as any).Deno?.serve(handle);
