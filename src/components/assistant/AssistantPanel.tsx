import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { Check, Loader2, Mic, RotateCcw, SendHorizontal, Sparkles } from 'lucide-react';
import { SlideOver } from '@/components/ui/SlideOver';
import { IconButton } from '@/components/ui/Button';
import { useData } from '@/hooks/useData';
import { askAsistent, AsistentError, type ApiMessage } from '@/lib/asistent';

interface Bubble {
  role: 'user' | 'assistant' | 'error';
  text: string;
  actiuni?: string[];
}

interface Saved {
  bubbles: Bubble[];
  history: ApiMessage[];
}

const STORE_KEY = 'asistent-discutie';

const EXEMPLE = [
  'La comanda pentru vază am pus filament roz în loc de negru',
  'Cât ar costa un suport de telefon de 45 g în PETG?',
  'Ce comenzi am în coadă și când trebuie livrate?',
  'Am cumpărat o rolă de 1 kg PLA alb',
];

function load(): Saved {
  try {
    const s = JSON.parse(sessionStorage.getItem(STORE_KEY) ?? '') as Saved;
    if (Array.isArray(s.bubbles) && Array.isArray(s.history)) return s;
  } catch {
    /* nimic salvat */
  }
  return { bubbles: [], history: [] };
}

// dictare (Chrome / Edge / Safari): recunoașterea vocală a browserului, în română
type Recognition = { lang: string; interimResults: boolean; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; start: () => void; stop: () => void };
const SpeechRec: (new () => Recognition) | undefined =
  typeof window !== 'undefined' ? ((window as unknown as Record<string, unknown>).SpeechRecognition ?? (window as unknown as Record<string, unknown>).webkitSpeechRecognition) as never : undefined;

/** Panoul de chat cu asistentul: îi spui ce să schimbe sau îl întrebi de prețuri, iar el lucrează direct în date. */
export function AssistantPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { reload } = useData();
  const [{ bubbles, history }, setState] = useState<Saved>(load);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [listening, setListening] = useState(false);
  const rec = useRef<Recognition | null>(null);
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => {
    try {
      sessionStorage.setItem(STORE_KEY, JSON.stringify({ bubbles, history }));
    } catch {
      /* stocare plină: discuția rămâne doar în memorie */
    }
  }, [bubbles, history]);

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'end' });
  }, [bubbles, busy, open]);

  useEffect(() => () => rec.current?.stop(), []);

  async function send(text: string) {
    const msg = text.trim();
    if (!msg || busy) return;
    setDraft('');
    rec.current?.stop();
    const next: ApiMessage[] = [...history, { role: 'user', content: msg }];
    setState((s) => ({ ...s, bubbles: [...s.bubbles, { role: 'user', text: msg }] }));
    setBusy(true);
    try {
      const r = await askAsistent(next);
      setState((s) => ({
        history: [...next, ...r.messages],
        bubbles: [...s.bubbles, { role: 'assistant', text: r.text, actiuni: r.actiuni }],
      }));
      if (r.changed) await reload();
    } catch (e) {
      const err = e instanceof Error ? e.message : String(e);
      // mesajul nu a intrat în istoric; dacă istoricul nu mai e acceptat, începem o discuție nouă
      setState((s) => ({
        history: e instanceof AsistentError && e.reset ? [] : s.history,
        bubbles: [...s.bubbles, { role: 'error', text: e instanceof AsistentError && e.reset ? `${err} Am început o discuție nouă.` : err }],
      }));
      setDraft(msg);
    } finally {
      setBusy(false);
    }
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    send(draft);
  }

  function onKey(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      send(draft);
    }
  }

  function dictate() {
    if (!SpeechRec) return;
    if (listening) {
      rec.current?.stop();
      return;
    }
    const r = new SpeechRec();
    r.lang = 'ro-RO';
    r.interimResults = true;
    const before = draft ? `${draft.trim()} ` : '';
    r.onresult = (e) => setDraft(before + Array.from(e.results, (x) => x[0].transcript).join(''));
    r.onend = () => setListening(false);
    rec.current = r;
    setListening(true);
    r.start();
  }

  function reset() {
    setState({ bubbles: [], history: [] });
    setDraft('');
  }

  return (
    <SlideOver
      open={open}
      onClose={onClose}
      title={
        <span className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-accent" strokeWidth={1.8} /> Asistent
        </span>
      }
      subtitle="Spune-i ce să modifice sau întreabă-l de prețuri"
      footer={
        <form onSubmit={onSubmit} className="flex items-end gap-2">
          {bubbles.length > 0 && (
            <IconButton label="Discuție nouă" onClick={reset} disabled={busy} className="mb-0.5 shrink-0">
              <RotateCcw className="h-4 w-4" />
            </IconButton>
          )}
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={onKey}
            rows={Math.min(5, Math.max(1, draft.split('\n').length))}
            placeholder={listening ? 'Te ascult…' : 'Scrie aici…'}
            aria-label="Mesaj pentru asistent"
            className="input min-h-[40px] flex-1 resize-none py-2"
          />
          {SpeechRec && (
            <IconButton label={listening ? 'Oprește dictarea' : 'Dictează'} onClick={dictate} className={`mb-0.5 shrink-0 ${listening ? 'animate-pulse text-accent' : ''}`}>
              <Mic className="h-4 w-4" />
            </IconButton>
          )}
          <button
            type="submit"
            disabled={busy || !draft.trim()}
            aria-label="Trimite"
            className="mb-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-accent text-white transition-transform active:scale-90 disabled:opacity-40"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <SendHorizontal className="h-4 w-4" />}
          </button>
        </form>
      }
    >
      <div className="flex flex-col gap-3 px-5 py-4" aria-live="polite">
        {bubbles.length === 0 && (
          <div className="flex flex-col gap-2">
            <p className="text-sm text-muted">
              Asistentul vede comenzile, clienții, catalogul și stocul tău și le poate modifica direct. Nu șterge nimic. Exemple:
            </p>
            {EXEMPLE.map((ex) => (
              <button key={ex} onClick={() => send(ex)} className="rounded-tile border border-line bg-glass/60 px-3 py-2 text-left text-sm transition-colors hover:border-accent">
                {ex}
              </button>
            ))}
          </div>
        )}

        {bubbles.map((b, i) => (
          <div key={i} className={`flex flex-col gap-1 ${b.role === 'user' ? 'items-end' : 'items-start'}`}>
            <div
              className={`max-w-[88%] whitespace-pre-wrap rounded-tile px-3.5 py-2.5 text-sm leading-relaxed ${
                b.role === 'user'
                  ? 'bg-accent text-white'
                  : b.role === 'error'
                    ? 'border border-critical/40 bg-critical/10 text-critical'
                    : 'border border-line bg-glass/70'
              }`}
            >
              {b.text}
            </div>
            {b.actiuni?.map((a, j) => (
              <span key={j} className="flex items-center gap-1 text-xs text-ok">
                <Check className="h-3 w-3" /> {a}
              </span>
            ))}
          </div>
        ))}

        {busy && (
          <div className="flex items-center gap-2 text-sm text-muted">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Lucrez…
          </div>
        )}
        <div ref={end} />
      </div>
    </SlideOver>
  );
}
