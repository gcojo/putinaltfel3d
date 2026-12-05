import { describe, expect, it } from 'vitest';
import type { FilamentMove } from '@/types/db';
import { order } from '@/test/fixtures';
import type { Lucrare } from './bambu';
import { colorName, findOrderFor, orderToStart, pendingPrints, planPrint, resolveFilament, titleMatches } from './autoBambu';
import { buildStock } from './stock';

const roll = (material: string, culoare: string | null, grame = 1000): FilamentMove => ({
  id: Math.random(), user_id: 'u', material, culoare, grame, tip: 'rola', order_id: null, note: null, created_at: '',
});
const stock = buildStock([roll('PLA', 'Alb mat'), roll('PLA', 'Negru'), roll('PETG', 'Gri')], []);

const print = (p: Partial<Lucrare> = {}): Lucrare => ({
  id: 't1', titlu: 'Suport telefon_plate_1', poza: null, inceput: '2026-12-05T08:00:00Z', sfarsit: '2026-12-05T12:00:00Z',
  minute: 240, greutate_g: 80, stare: 2, filamente: [{ material: 'PLA', culoare: '#FFFFFF', greutate_g: 80 }], ...p,
});

describe('titleMatches', () => {
  it('recunoaște numele fișierului', () => {
    expect(titleMatches('Suport telefon_plate_1.3mf', 'Suport telefon birou')).toBe(true);
    expect(titleMatches('Breloc inimă', 'breloc inima x20')).toBe(true);
    expect(titleMatches('Cub de test', 'Suport telefon')).toBe(false);
    expect(titleMatches('plate_1', 'Suport')).toBe(false);
  });
});

describe('culori', () => {
  it('hex -> nume', () => {
    expect(colorName('#FFFFFF')).toBe('Alb');
    expect(colorName('#000000FF')).toBe('Negru');
    expect(colorName('#E01020')).toBe('Roșu');
    expect(colorName(null)).toBeNull();
  });
  it('găsește rola din stoc', () => {
    expect(resolveFilament(stock, 'PLA', '#FAFAFA')).toEqual({ material: 'PLA', culoare: 'Alb mat' });
    expect(resolveFilament(stock, 'PETG', '#FF0000')).toEqual({ material: 'PETG', culoare: 'Gri' }); // singura rolă PETG
    expect(resolveFilament(stock, 'PLA', '#00A040')).toEqual({ material: 'PLA', culoare: 'Verde' });
  });
});

describe('printuri terminate', () => {
  it('doar cele terminate cu succes, după pornire, neprocesate', () => {
    const h = [print(), print({ id: 't2', stare: 3 }), print({ id: 't3', sfarsit: '2026-12-01T00:00:00Z' }), print({ id: 't4' })];
    expect(pendingPrints(h, '2026-12-04T00:00:00Z', new Set(['t4']), Date.parse('2026-12-05T13:00:00Z')).map((p) => p.id)).toEqual(['t1']);
    expect(pendingPrints(h, null, new Set())).toEqual([]);
  });

  it('comanda care se printează primește gramele reale, cu culorile ei', () => {
    const o = order({ id: 7, titlu: 'Altceva', status: 'se_printeaza', culoare: 'Alb mat', grame_filament: 100, durata_print_ore: 4, data_start: '2026-12-05T07:55:00Z' });
    const plan = planPrint(print(), [o], stock, new Set());
    expect(plan.order?.id).toBe(7);
    expect(plan.filamente).toEqual([{ material: 'PLA', culoare: 'Alb mat', grame: 80 }]);
  });

  it('multicolor: gramele reale împărțite proporțional', () => {
    const o = order({
      id: 8, titlu: 'Suport telefon', status: 'se_printeaza', grame_filament: 100,
      componente: [{ material: 'PLA', culoare: 'Alb mat', grame: 75 }, { material: 'PLA', culoare: 'Negru', grame: 25 }],
    });
    expect(planPrint(print({ greutate_g: 120, filamente: [] }), [o], stock, new Set()).filamente).toEqual([
      { material: 'PLA', culoare: 'Alb mat', grame: 90 },
      { material: 'PLA', culoare: 'Negru', grame: 30 },
    ]);
  });

  it('un print scurt nu finalizează o comandă lungă fără același nume', () => {
    const o = order({ id: 9, titlu: 'Vază', status: 'se_printeaza', durata_print_ore: 10 });
    expect(findOrderFor(print({ titlu: 'cub test', minute: 30 }), [o], new Set())).toBeNull();
  });

  it('comandă din coadă recunoscută după nume; altfel print fără comandă', () => {
    const q = order({ id: 10, titlu: 'Suport telefon birou', status: 'in_coada' });
    expect(findOrderFor(print(), [q], new Set())?.id).toBe(10);
    expect(findOrderFor(print(), [q], new Set([10]))).toBeNull();
    const plan = planPrint(print({ titlu: 'cub' }), [q], stock, new Set());
    expect(plan.order).toBeNull();
    expect(plan.filamente).toEqual([{ material: 'PLA', culoare: 'Alb mat', grame: 80 }]);
  });

  it('comandă finalizată manual chiar atunci: corectăm cu gramele reale', () => {
    const f = order({ id: 11, titlu: 'X', status: 'finalizata', data_finalizare: '2026-12-05T12:20:00Z' });
    expect(findOrderFor(print(), [f], new Set())?.id).toBe(11);
  });
});

describe('pornire automată', () => {
  it('pornește comanda din coadă cu același nume, doar dacă nimic nu se printează', () => {
    const a = order({ id: 1, titlu: 'Suport telefon', status: 'in_coada', pozitie_in_coada: 2 });
    const b = order({ id: 2, titlu: 'Breloc', status: 'in_coada', pozitie_in_coada: 1 });
    expect(orderToStart('Suport telefon_plate_1', [a, b])?.id).toBe(1);
    expect(orderToStart('Ceva', [a, b])).toBeNull();
    expect(orderToStart('Suport telefon', [a, order({ id: 3, status: 'se_printeaza' })])).toBeNull();
  });
});
