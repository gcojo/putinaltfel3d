import { describe, expect, it } from 'vitest';
import { encryptPush, fromB64u, hkdf, newVapidKeys, vapidJwt } from '../../supabase/functions/bambu/index';

const enc = new TextEncoder();
const B = (u: Uint8Array) => u as unknown as BufferSource;
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const cat = (...p: Uint8Array[]) => {
  const o = new Uint8Array(p.reduce((a, x) => a + x.length, 0));
  let i = 0;
  for (const x of p) {
    o.set(x, i);
    i += x.length;
  }
  return o;
};

describe('Web Push (funcția bambu)', () => {
  it('mesajul criptat se decriptează cu cheile telefonului (RFC 8291)', async () => {
    // „telefonul”: perechea lui de chei + secretul auth
    const ua = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
    const uaPub = new Uint8Array(await crypto.subtle.exportKey('raw', ua.publicKey));
    const auth = crypto.getRandomValues(new Uint8Array(16));
    const msg = JSON.stringify({ title: 'Print terminat', body: 'Suport telefon · scăzut 80 g PLA Alb' });

    const out = await encryptPush(enc.encode(msg), b64u(uaPub), b64u(auth));

    const salt = out.slice(0, 16);
    expect(new DataView(out.buffer).getUint32(16)).toBe(4096);
    const idlen = out[20];
    const asPub = out.slice(21, 21 + idlen);
    const ct = out.slice(21 + idlen);
    const asKey = await crypto.subtle.importKey('raw', B(asPub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
    const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: asKey }, ua.privateKey, 256));
    const ikm = await hkdf(auth, shared, cat(enc.encode('WebPush: info\0'), uaPub, asPub), 32);
    const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
    const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
    const k = await crypto.subtle.importKey('raw', B(cek), 'AES-GCM', false, ['decrypt']);
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: B(nonce) }, k, B(ct)));
    expect(plain[plain.length - 1]).toBe(2); // ultimul record
    expect(new TextDecoder().decode(plain.slice(0, -1))).toBe(msg);
  });

  it('semnătura VAPID se verifică cu cheia publică', async () => {
    const { jwk, pub } = await newVapidKeys();
    const key = await crypto.subtle.importKey('jwk', { ...jwk, key_ops: ['sign'] }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
    const jwt = await vapidJwt('https://fcm.googleapis.com/fcm/send/abc', key, Date.UTC(2026, 11, 5));
    const [h, b, s] = jwt.split('.');
    const claims = JSON.parse(new TextDecoder().decode(fromB64u(b)));
    expect(claims.aud).toBe('https://fcm.googleapis.com');
    expect(claims.exp).toBe(Date.UTC(2026, 11, 5) / 1000 + 12 * 3600);
    const verify = await crypto.subtle.importKey('raw', B(fromB64u(pub)), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    expect(fromB64u(pub).length).toBe(65);
    expect(await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, verify, B(fromB64u(s)), enc.encode(`${h}.${b}`))).toBe(true);
  });
});
