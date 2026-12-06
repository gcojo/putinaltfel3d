import { afterEach, describe, expect, it, vi } from 'vitest';
import { chat, Db, InputError, orderPatch, priceQuote, runTool, stockSummary, TOOLS } from '../../supabase/functions/asistent/index';
import { costBreakdown } from './calc';

const settings = { pret_filament_lei_kg: { PLA: 100, PETG: 120, Altul: 80 }, adaos_procent: 100, tarif_proiectare_lei_ora: 50 };

describe('calculul de preț (funcția asistent)', () => {
  it('dă același preț ca formularul din aplicație', () => {
    for (const input of [
      { material: 'PLA', grame: 45, nr_bucati: 1, ore_proiectare: 0 },
      { material: 'PETG', grame: 333, nr_bucati: 4, ore_proiectare: 1.5 },
      { material: 'Necunoscut', grame: 10, nr_bucati: 1, ore_proiectare: 0 },
    ]) {
      const q = priceQuote(settings, input);
      const c = costBreakdown(settings, { material: input.material, grame_filament: input.grame, nr_bucati: input.nr_bucati, ore_proiectare: input.ore_proiectare });
      expect(q.cost_material).toBe(c.material);
      expect(q.taxa_proiectare).toBe(c.design);
      expect(q.pret_sugerat_total).toBe(c.suggested);
      expect(q.pret_sugerat_pe_bucata).toBe(c.perPiece);
    }
  });

  it('mai multe culori și alt adaos', () => {
    const q = priceQuote(settings, {
      componente: [{ material: 'PLA', culoare: 'Alb', grame: 50 }, { material: 'PETG', culoare: 'Roz', grame: 50 }],
      adaos_procent: 50,
    });
    expect(q.cost_material).toBe(11);
    expect(q.pret_sugerat_total).toBe(20); // 16,5 → rotunjit în sus la 5 lei
  });
});

describe('modificările de comandă', () => {
  it('păstrează doar câmpurile permise, verificate', () => {
    expect(orderPatch({ culoare: ' Roz ', pret_vanzare: '45,5', cost_material: 1, user_id: 'x' })).toEqual({ culoare: 'Roz', pret_vanzare: 45.5 });
    expect(orderPatch({ deadline: null, note: '' })).toEqual({ deadline: null, note: null });
  });

  it('refuză valori greșite', () => {
    expect(() => orderPatch({ status: 'gata' })).toThrow(InputError);
    expect(() => orderPatch({ grame_filament: -3 })).toThrow(InputError);
    expect(() => orderPatch({ deadline: '12.05.2026' })).toThrow(InputError);
    expect(() => orderPatch({ nr_bucati: 1.5 })).toThrow(InputError);
    expect(() => orderPatch({ titlu: '  ' })).toThrow(InputError);
  });

  it('componentele țin pasul cu totalul de grame și culoarea', () => {
    expect(orderPatch({ componente: [{ material: 'PLA', culoare: 'Alb', grame: 30 }, { material: 'PLA', culoare: 'Roz', grame: 12.5 }] })).toEqual({
      componente: [{ material: 'PLA', culoare: 'Alb', grame: 30 }, { material: 'PLA', culoare: 'Roz', grame: 12.5 }],
      grame_filament: 42.5,
      material: 'PLA',
      culoare: 'Alb + Roz',
    });
  });
});

describe('stocul', () => {
  it('adună mișcările pe material + culoare și rezervările', () => {
    const m = (material: string, culoare: string | null, grame: number) => ({ id: 1, material, culoare, grame, tip: 'rola', order_id: null, note: null, created_at: '' });
    const s = stockSummary(
      [m('PLA', 'Negru', 1000), m('PLA', 'negru ', -200), m('PLA', 'Roz', 500)],
      [{ status: 'in_coada', material: 'PLA', culoare: 'Roz', grame_filament: 120, componente: null }, { status: 'livrata', material: 'PLA', culoare: 'Roz', grame_filament: 99, componente: null }],
    );
    expect(s).toEqual([
      { material: 'PLA', culoare: 'Negru', grame: 800, rezervat: 0 },
      { material: 'PLA', culoare: 'Roz', grame: 500, rezervat: 120 },
    ]);
  });
});

describe('uneltele', () => {
  it('fiecare unealtă are o schemă de obiect', () => {
    const names = TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of TOOLS) expect(t.input_schema.type).toBe('object');
  });
});

// ------------------------------------------------------------------ bucla, cu Claude și baza de date simulate

type Call = { method: string; url: string; body: unknown };

function fakeFetch(rows: Record<string, unknown>) {
  const calls: Call[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    calls.push({ method: init.method ?? 'GET', url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    // cheie = „METODĂ bucată-din-URL”
    const key = Object.keys(rows).find((k) => {
      const [m, part] = k.split(' ');
      return m === (init.method ?? 'GET') && url.includes(part);
    });
    return new Response(JSON.stringify(key ? rows[key] : []), { status: 200 });
  });
  return calls;
}

afterEach(() => vi.unstubAllGlobals());

const order = { id: 12, client_id: null, titlu: 'Vază', descriere: null, material: 'PLA', culoare: 'Negru', componente: null, grame_filament: 80, durata_print_ore: 3, nr_bucati: 1, pret_vanzare: 40, cost_material: 8, status: 'finalizata', prioritate: 'normala', data_comanda: '2026-12-01', deadline: null, platit: 'nu', suma_incasata: 0, note: null };

describe('modifica_comanda', () => {
  it('schimbă culoarea și mută consumul din stoc pe noua culoare', async () => {
    const calls = fakeFetch({
      'GET orders?id=eq.12': [order],
      'PATCH orders?id=eq.12': [{ ...order, culoare: 'Roz' }],
      'GET filament_moves': [{ id: 5, material: 'PLA', culoare: 'Negru', grame: -80 }],
      'PATCH filament_moves': null,
    });
    const db = new Db('https://x.supabase.co', 'anon', 'Bearer t');
    const out = (await runTool(db, 'modifica_comanda', { id: 12, modificari: { culoare: 'Roz' } })) as { stoc?: string };
    const patches = calls.filter((c) => c.method === 'PATCH');
    expect(patches[0].body).toEqual({ culoare: 'Roz' });
    expect(patches[1].url).toContain('filament_moves?order_id=eq.12&tip=eq.comanda');
    expect(patches[1].body).toEqual({ material: 'PLA', culoare: 'Roz' });
    expect(out.stoc).toContain('Roz');
    for (const c of calls) expect(c.url.startsWith('https://x.supabase.co/rest/v1/')).toBe(true);
  });
});

describe('chat', () => {
  it('rulează uneltele până la răspunsul final și raportează modificările', async () => {
    fakeFetch({
      'GET orders?select=': [order],
      'GET orders?id=eq.12': [{ ...order, status: 'noua' }],
      'PATCH orders?id=eq.12': [{ ...order, culoare: 'Roz', status: 'noua' }],
    });
    const replies = [
      { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'cauta_comenzi', input: { text: 'vază' } }] },
      { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't2', name: 'modifica_comanda', input: { id: 12, modificari: { culoare: 'Roz' } } }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Comanda #12 „Vază” – culoare: Negru → Roz' }] },
    ];
    const create = vi.fn(async () => replies.shift());
    const db = new Db('https://x.supabase.co', 'anon', 'Bearer t');
    const r = await chat({ beta: { messages: { create } } } as never, db, [{ role: 'user', content: 'la vază am pus roz' }], '2026-12-06');

    expect(r.text).toContain('Negru → Roz');
    expect(r.changed).toBe(true);
    expect(r.actiuni).toEqual(['Comanda #12: culoare']);
    // asistent, rezultat, asistent, rezultat, asistent
    expect(r.messages.map((m) => m.role)).toEqual(['assistant', 'user', 'assistant', 'user', 'assistant']);
    const req = (create.mock.calls[2] as unknown as [{ messages: unknown[]; model: string }])[0];
    expect(req.model).toBe('claude-opus-5-5');
    expect(req.messages).toHaveLength(5);
  });

  it('o eroare de unealtă ajunge la Claude ca rezultat cu is_error', async () => {
    fakeFetch({});
    const replies = [
      { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 't1', name: 'modifica_comanda', input: { id: 3, modificari: { status: 'gata' } } }] },
      { stop_reason: 'end_turn', content: [{ type: 'text', text: 'Statusul nu e valid.' }] },
    ];
    const db = new Db('https://x.supabase.co', 'anon', 'Bearer t');
    const r = await chat({ beta: { messages: { create: async () => replies.shift() } } } as never, db, [{ role: 'user', content: 'x' }], '2026-12-06');
    const result = (r.messages[1].content as { is_error?: boolean; content: string }[])[0];
    expect(result.is_error).toBe(true);
    expect(result.content).toContain('status necunoscut');
    expect(r.changed).toBe(false);
  });
});
