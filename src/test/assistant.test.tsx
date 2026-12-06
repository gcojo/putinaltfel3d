// Panoul asistentului: trimite mesajul cu tot istoricul, arată răspunsul și reîncarcă datele după o modificare.
import { describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { DataProvider } from '@/hooks/useData';
import { AssistantPanel } from '@/components/assistant/AssistantPanel';
import { clients, payments, seedLike, settings } from './fixtures';

const ask = vi.fn();
vi.mock('@/lib/asistent', async (orig) => ({ ...(await orig<typeof import('@/lib/asistent')>()), askAsistent: (h: unknown) => ask(h) }));

describe('asistent', () => {
  it('trimite mesajul și păstrează istoricul pentru următorul', async () => {
    sessionStorage.clear();
    ask.mockResolvedValueOnce({
      messages: [{ role: 'assistant', content: [{ type: 'text', text: 'Gata: culoarea e Roz.' }] }],
      text: 'Gata: culoarea e Roz.',
      actiuni: ['Comanda #12: culoare'],
      changed: true,
    });
    render(
      <DataProvider initial={{ clients, orders: seedLike(), payments, settings }}>
        <AssistantPanel open onClose={() => {}} />
      </DataProvider>,
    );

    fireEvent.change(screen.getByLabelText('Mesaj pentru asistent'), { target: { value: 'vaza e roz, nu neagră' } });
    await act(async () => {
      fireEvent.click(screen.getByLabelText('Trimite'));
    });

    expect(await screen.findByText('Gata: culoarea e Roz.')).toBeTruthy();
    expect(screen.getByText('Comanda #12: culoare')).toBeTruthy();
    expect(ask).toHaveBeenLastCalledWith([{ role: 'user', content: 'vaza e roz, nu neagră' }]);

    ask.mockResolvedValueOnce({ messages: [{ role: 'assistant', content: [] }], text: 'Ok', actiuni: [], changed: false });
    fireEvent.change(screen.getByLabelText('Mesaj pentru asistent'), { target: { value: 'mersi' } });
    await act(async () => {
      fireEvent.keyDown(screen.getByLabelText('Mesaj pentru asistent'), { key: 'Enter' });
    });
    expect(ask.mock.calls[1][0]).toHaveLength(3);
  });
});
