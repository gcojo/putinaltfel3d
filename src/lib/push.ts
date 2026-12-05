// Notificări push (vin și cu aplicația închisă): abonarea acestui dispozitiv.
import { callBambu } from './bambu';
import { supabase } from './supabase';

export const pushSupported = () =>
  typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function fromB64u(s: string): Uint8Array {
  const p = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(p + '='.repeat((4 - (p.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  const timeout = new Promise<null>((r) => setTimeout(() => r(null), 8000));
  return Promise.race([navigator.serviceWorker.ready, timeout]);
}

/** Abonează dispozitivul. Întoarce un mesaj de eroare sau null dacă a mers. */
export async function enablePush(): Promise<string | null> {
  if (!pushSupported()) return 'Dispozitivul nu suportă notificări push. Pe iPhone, instalează întâi aplicația pe ecranul principal.';
  const reg = await registration();
  if (!reg) return 'Aplicația nu e încă instalată complet (service worker). Reîncarcă pagina și încearcă din nou.';
  const r = await callBambu('push_key');
  if (!r.ok || !r.cheie) return r.eroare ?? 'Pune în Supabase versiunea nouă a funcției (vezi README, secțiunea 12).';
  const key = fromB64u(r.cheie);
  let sub = await reg.pushManager.getSubscription();
  // abonament făcut cu altă cheie: îl refacem
  const old = sub?.options.applicationServerKey;
  if (sub && old && new Uint8Array(old).join() !== key.join()) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key as BufferSource });
  const j = sub.toJSON();
  const { error } = await supabase
    .from('push_subscriptions')
    .upsert({ endpoint: sub.endpoint, p256dh: j.keys?.p256dh ?? '', auth: j.keys?.auth ?? '' }, { onConflict: 'endpoint' });
  if (error) return error.message.includes('push_subscriptions') ? 'Rulează în Supabase migrația 0007_notificari.sql.' : error.message;
  return null;
}

export async function disablePush(): Promise<void> {
  if (!pushSupported()) return;
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await supabase.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
  await sub.unsubscribe();
}

/** Trimite o notificare de test prin server. Întoarce câte dispozitive au primit-o (null = funcția e veche). */
export async function testPush(): Promise<number | null> {
  const r = await callBambu('push_test');
  return r.ok && typeof r.trimise === 'number' ? r.trimise : null;
}
