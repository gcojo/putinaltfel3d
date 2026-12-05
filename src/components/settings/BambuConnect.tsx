import { useEffect, useState } from 'react';
import { callBambu, type BambuReply } from '@/lib/bambu';
import { isConfigured } from '@/lib/supabase';
import { date } from '@/lib/format';
import { Card, CardHeader } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Field, Input } from '@/components/ui/Field';
import { Dot } from '@/components/ui/Status';
import { Skeleton } from '@/components/ui/Feedback';
import { useFeedback } from '@/components/ui/Toast';

/** Conectarea contului Bambu Lab (pentru „Imprimanta live” de pe Dashboard). */
export function BambuConnect({ onChange }: { onChange?: () => void } = {}) {
  const { toast } = useFeedback();
  const [cont, setCont] = useState<BambuReply | null>(null);
  const [email, setEmail] = useState('');
  const [parola, setParola] = useState('');
  const [cod, setCod] = useState('');
  const [pas, setPas] = useState<{ tip: 'cod' | 'tfa'; mesaj?: string; tfaKey?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isConfigured) return;
    let on = true;
    void callBambu('cont').then((r) => on && setCont(r));
    return () => {
      on = false;
    };
  }, []);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await callBambu('login', pas ? { email, cod, tfaKey: pas.tfaKey } : { email, parola });
      if (!r.ok) {
        toast(r.eroare ?? 'Conectarea nu a reușit.', 'error');
        return;
      }
      if (r.pas) {
        setPas({ tip: r.pas, mesaj: r.mesaj, tfaKey: r.tfaKey });
        setCod('');
        return;
      }
      setCont(r);
      onChange?.();
      setPas(null);
      setParola('');
      setCod('');
      toast(r.fara_imprimanta ? `Cont conectat, dar Bambu Lab nu a trimis imprimanta${r.detalii ? ` (${r.detalii})` : ''}. Reîncerc automat pe pagina principală.` : `Conectat: ${r.imprimanta ?? 'imprimanta Bambu'}.`);
    } finally {
      setBusy(false);
    }
  };

  const logout = async () => {
    setBusy(true);
    const r = await callBambu('logout');
    setBusy(false);
    if (!r.ok) return toast(r.eroare ?? 'Nu am putut deconecta contul.', 'error');
    setCont(r);
    onChange?.();
    toast('Contul Bambu Lab a fost deconectat.');
  };

  const expira = cont?.expira_la ? new Date(cont.expira_la) : null;
  const curand = expira && expira.getTime() - Date.now() < 7 * 86_400_000;

  return (
    <Card>
      <CardHeader title="Bambu Lab" sub="imprimanta live" right={<Dot signal={cont?.conectat ? 'ok' : 'neutral'} />} />
      <div className="flex flex-col gap-3 p-4">
        {!isConfigured ? (
          <p className="text-sm text-muted">Disponibil după ce aplicația e legată de Supabase.</p>
        ) : !cont ? (
          <Skeleton className="h-9 w-full" />
        ) : cont.fara_functie || cont.fara_tabel ? (
          <p className="text-sm text-muted">
            {cont.fara_tabel ? 'Lipsește tabelul pentru cont: rulează ' : 'Funcția nu e instalată încă. Rulează '}
            <code className="text-fg">supabase/migrations/0005_bambu.sql</code> și instalează funcția <code className="text-fg">bambu</code>, după pașii din README
            (secțiunea „Imprimanta live”). Apoi reîncarcă pagina.
          </p>
        ) : cont.conectat ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <div className="truncate text-md">{cont.imprimanta ?? 'Nicio imprimantă legată'}</div>
                <div className="truncate text-sm text-muted">
                  {cont.model ? `${cont.model} · ` : ''}
                  {cont.email}
                </div>
              </div>
              <Button variant="danger" size="sm" onClick={logout} loading={busy}>
                Deconectează
              </Button>
            </div>
            {expira && (
              <p className={`text-xs ${curand ? 'text-warning' : 'text-muted'}`}>
                Conexiunea expiră pe {date(expira)}. {curand ? 'Deconectează și conectează din nou contul ca s-o prelungești.' : 'Atunci va trebui să conectezi din nou contul.'}
              </p>
            )}
          </>
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
            {!pas ? (
              <>
                <Field label="Email cont Bambu Lab">
                  <Input type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
                </Field>
                <Field label="Parolă cont Bambu Lab">
                  <Input type="password" autoComplete="off" value={parola} onChange={(e) => setParola(e.target.value)} />
                </Field>
              </>
            ) : (
              <Field label={pas.tip === 'cod' ? 'Codul primit pe email' : 'Codul din aplicația de autentificare'} hint={pas.mesaj}>
                <Input inputMode="numeric" autoComplete="one-time-code" value={cod} onChange={(e) => setCod(e.target.value)} autoFocus />
              </Field>
            )}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="submit" variant="primary" loading={busy} disabled={pas ? !cod.trim() : !email.trim() || !parola}>
                {pas ? 'Confirmă codul' : 'Conectează'}
              </Button>
              {pas && (
                <Button variant="ghost" onClick={() => setPas(null)}>
                  Înapoi
                </Button>
              )}
            </div>
            <p className="text-xs text-muted">
              Emailul și parola merg doar la Bambu Lab. Parola nu se salvează: se păstrează doar un token de acces, valabil cam 3 luni, pe care site-ul nu îl
              poate citi. Funcția îl folosește doar ca să vadă ce printează imprimanta. Dacă primești un cod pe email, îl scrii aici.
            </p>
          </form>
        )}
      </div>
    </Card>
  );
}
