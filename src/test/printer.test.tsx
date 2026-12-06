// Pagina „Imprimantă”, cu răspunsul funcției Bambu simulat.
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { BambuReply } from '@/lib/bambu';
import { FeedbackProvider } from '@/components/ui/Toast';

let reply: BambuReply = { ok: true, conectat: false };

vi.mock('@/lib/supabase', async (orig) => ({ ...(await orig<typeof import('@/lib/supabase')>()), isConfigured: true }));
vi.mock('@/lib/bambu', async (orig) => ({ ...(await orig<typeof import('@/lib/bambu')>()), callBambu: async () => reply }));

const status = {
  online: true, stare: 'RUNNING', fisier: 'Vaza spirala', procent: 64, minute_ramase: 83, strat: 210, straturi: 340,
  temp_duza: 219.6, temp_pat: 65, inceput: '2026-12-05T10:00:00Z', poza: null, greutate_g: 42, exact: true, citit_la: '2026-12-05T12:00:00Z',
};

async function show() {
  const { default: PrinterPage } = await import('@/pages/Printer');
  render(
    <MemoryRouter>
      <FeedbackProvider>
        <PrinterPage />
      </FeedbackProvider>
    </MemoryRouter>,
  );
}

describe('pagina Imprimantă', () => {
  it('cont neconectat: arată formularul de conectare', async () => {
    reply = { ok: true, conectat: false };
    await show();
    expect(await screen.findByText(/Conectează contul Bambu Lab/)).toBeTruthy();
    expect(await screen.findByText('Email cont Bambu Lab', {}, { timeout: 3000 })).toBeTruthy();
  });

  it('printează: progres, temperaturi, AMS, istoric', async () => {
    reply = {
      ok: true, conectat: true, imprimanta: 'A1 atelier', model: 'Bambu Lab A1', status,
      extra: {
        tinta_duza: 220, tinta_pat: 65, temp_camera: null, vent_piesa: 100, vent_aux: 0, vent_camera: 50, viteza: 3, viteza_procent: 124,
        wifi: '-48dBm', duza: '0.4 mm', lumina: true, eroare: null, hms: ['0700_0200_0002_0001'],
        ams: [{ nume: 'A1', material: 'PLA', culoare: '#FF0000', ramas: 80, activa: true }, { nume: 'A2', material: 'PETG', culoare: '#00FF00', ramas: null, activa: false }],
      },
      istoric: [{ id: '1', titlu: 'Breloc inimă', poza: null, inceput: '2026-12-04T08:00:00Z', sfarsit: '2026-12-04T09:00:00Z', minute: 60, greutate_g: 12, stare: 2, filamente: [] }],
    };
    await show();
    expect(await screen.findByText('Vaza spirala')).toBeTruthy();
    expect(screen.getByText('64%')).toBeTruthy();
    expect(screen.getByText('210 / 340')).toBeTruthy();
    expect(screen.getByText('Sport')).toBeTruthy();
    expect(screen.getByText('PETG')).toBeTruthy();
    expect(screen.getByText('HMS 0700_0200_0002_0001')).toBeTruthy();
    expect(screen.getByText('Breloc inimă')).toBeTruthy();
  });
});
