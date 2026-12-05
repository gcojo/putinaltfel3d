import { afterEach, describe, expect, it, vi } from 'vitest';
import { syncUser } from '../../supabase/functions/bambu/index';

const U = 'user-1';

function mockServer(opts: { moves2: number }) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  let movesCalls = 0;
  const json = (v: unknown) => new Response(JSON.stringify(v), { status: 200 });
  (globalThis as unknown as { Deno: unknown }).Deno = { env: { get: (k: string) => ({ SUPABASE_URL: 'https://x.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'eyJsrv' })[k] } };
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url.includes('/rest/v1/settings')) return json([{ auto_bambu_de_la: '2026-12-01T00:00:00Z' }]);
    if (url.includes('/rest/v1/bambu_cont')) return json([{ user_id: U, token: 't', uid: '1', serial: 'S1' }]);
    if (url.includes('/user/bind')) return json({ devices: [{ dev_id: 'S1', print_status: 'IDLE', online: true }] });
    if (url.includes('/my/tasks'))
      return json({ hits: [{ id: 99, title: 'Suport telefon_plate_1', startTime: '2026-12-05T08:00:00Z', endTime: '2026-12-05T12:00:00Z', status: 2, weight: 80,
        amsDetailMapping: [{ filamentType: 'PLA', sourceColor: 'FFFFFFFF', weight: 80 }] }] });
    if (url.includes('/rest/v1/bambu_prints')) return json([]);
    if (url.includes('/rest/v1/orders'))
      return json([{ id: 7, titlu: 'Suport telefon', status: 'se_printeaza', material: 'PLA', culoare: 'Alb', grame_filament: 100, durata_print_ore: 4,
        data_start: '2026-12-05T07:59:00Z', data_finalizare: null, pozitie_in_coada: null, componente: null }]);
    if (url.includes('/rest/v1/filament_moves'))
      return json(movesCalls++ === 0 ? [{ material: 'PLA', culoare: 'Alb', grame: 1000 }] : [{ material: 'PLA', culoare: 'Alb', grame: opts.moves2 }]);
    if (url.includes('/rpc/bambu_print_record')) return json(true);
    if (url.includes('/rest/v1/push_subscriptions')) return json([]);
    return new Response('nu', { status: 500 });
  }));
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
  delete (globalThis as unknown as { Deno?: unknown }).Deno;
});

describe('sync pe server', () => {
  it('print terminat: finalizează comanda cu gramele reale și avertizează rola pe terminate', async () => {
    const calls = mockServer({ moves2: 100 });
    const r = await syncUser(U);
    const rpc = calls.find((c) => c.url.includes('bambu_print_record'))!;
    expect(rpc.body).toEqual({
      p_user: U, p_task: '99', p_titlu: 'Suport telefon_plate_1', p_sfarsit: '2026-12-05T12:00:00.000Z', p_order: 7,
      p_filamente: [{ material: 'PLA', culoare: 'Alb', grame: 80 }],
    });
    expect(r.evenimente.map((e) => e.tip)).toEqual(['ok', 'error']);
    expect(r.evenimente[0].text).toContain('#7');
    expect(r.evenimente[1].text).toContain('100 g');
  });

  it('fără rolă pe terminate: doar mesajul de print terminat', async () => {
    mockServer({ moves2: 920 });
    const r = await syncUser(U);
    expect(r.evenimente).toHaveLength(1);
  });
});
