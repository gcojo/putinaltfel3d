// =====================================================================
// Funcția Supabase „bambu”: citește prin cloud-ul Bambu Lab ce printează imprimanta acum.
//
// Instalare (o singură dată): Supabase → Edge Functions → Deploy a new function → Via Editor,
// numele „bambu”, lipești TOT acest fișier și apeși Deploy. Detalii în README (secțiunea 12).
//
// Ce face:
//   • login   – te conectezi cu contul Bambu (email + parolă, apoi eventual codul primit pe email);
//               tokenul se salvează în tabelul bambu_cont, pe care site-ul NU îl poate citi.
//   • live    – ia starea imprimantei: API-ul Bambu (online, ultimul print) + MQTT (procent, timp rămas, strat).
//   • logout  – șterge tokenul.
// Funcția doar CITEȘTE. Singurul mesaj trimis imprimantei e „pushall” (cere starea completă),
// exact ce face și aplicația Bambu Handy când o deschizi.
// Fără importuri externe: merge lipită direct în editorul din Supabase.
// =====================================================================

const API = 'https://api.bambulab.com';
const MQTT_HOST = 'us.mqtt.bambulab.com';
const MQTT_PORT = 8883;

const BAMBU_HEADERS: Record<string, string> = {
  'User-Agent': 'bambu_network_agent/01.09.05.01',
  'X-BBL-Client-Name': 'OrcaSlicer',
  'X-BBL-Client-Type': 'slicer',
  'X-BBL-Client-Version': '01.09.05.51',
  'X-BBL-Language': 'en-US',
  'X-BBL-OS-Type': 'linux',
  'X-BBL-OS-Version': '6.2.0',
  'X-BBL-Agent-Version': '01.09.05.01',
  'X-BBL-Executable-info': '{}',
  'X-BBL-Agent-OS-Type': 'linux',
  accept: 'application/json',
  'Content-Type': 'application/json',
};

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

// ------------------------------------------------------------------ MQTT minimal (3.1.1, QoS 0)

const enc = new TextEncoder();
const dec = new TextDecoder();

export function encodeLength(n: number): number[] {
  const out: number[] = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return out;
}

function str(s: string): number[] {
  const b = enc.encode(s);
  return [b.length >> 8, b.length & 0xff, ...b];
}

function packet(type: number, body: number[]): Uint8Array {
  return new Uint8Array([type, ...encodeLength(body.length), ...body]);
}

export function connectPacket(clientId: string, username: string, password: string, keepAlive = 30): Uint8Array {
  // „MQTT”, nivel 4, flags: username + password + clean session
  return packet(0x10, [...str('MQTT'), 4, 0xc2, keepAlive >> 8, keepAlive & 0xff, ...str(clientId), ...str(username), ...str(password)]);
}

export function subscribePacket(topic: string, id = 1): Uint8Array {
  return packet(0x82, [id >> 8, id & 0xff, ...str(topic), 0]);
}

export function publishPacket(topic: string, payload: string): Uint8Array {
  return packet(0x30, [...str(topic), ...enc.encode(payload)]);
}

export interface MqttPacket {
  type: number;
  flags: number;
  body: Uint8Array;
}

/** Desparte un buffer în pachete MQTT complete; `rest` = ce a rămas incomplet. */
export function splitPackets(buf: Uint8Array): { packets: MqttPacket[]; rest: Uint8Array } {
  const packets: MqttPacket[] = [];
  let i = 0;
  while (i < buf.length) {
    let len = 0;
    let mult = 1;
    let j = i + 1;
    let complete = false;
    while (j < buf.length && j - i <= 4) {
      const b = buf[j++];
      len += (b & 0x7f) * mult;
      mult *= 128;
      if ((b & 0x80) === 0) {
        complete = true;
        break;
      }
    }
    if (!complete || j + len > buf.length) break;
    packets.push({ type: buf[i] >> 4, flags: buf[i] & 0x0f, body: buf.slice(j, j + len) });
    i = j + len;
  }
  return { packets, rest: buf.slice(i) };
}

/** Topic + payload dintr-un PUBLISH. */
export function readPublish(p: MqttPacket): { topic: string; payload: string } {
  const tlen = (p.body[0] << 8) | p.body[1];
  const topic = dec.decode(p.body.slice(2, 2 + tlen));
  const qos = (p.flags >> 1) & 3;
  const start = 2 + tlen + (qos > 0 ? 2 : 0);
  return { topic, payload: dec.decode(p.body.slice(start)) };
}

/** Combină mesajele „print” primite (A1 trimite și diferențe, nu doar starea completă). */
export function mergeReports(msgs: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of msgs) {
    try {
      const j = JSON.parse(m);
      if (j && typeof j.print === 'object') Object.assign(out, j.print);
    } catch {
      /* mesaj incomplet sau alt format: îl ignorăm */
    }
  }
  return out;
}

/** Conectare MQTT la cloud-ul Bambu, cere starea completă și o întoarce. */
async function readPrinter(uid: string, token: string, serial: string, timeoutMs = 7000): Promise<Record<string, unknown>> {
  // deno-lint-ignore no-explicit-any
  const D = (globalThis as any).Deno;
  const conn = await D.connectTls({ hostname: MQTT_HOST, port: MQTT_PORT });
  const msgs: string[] = [];
  let buf: Uint8Array = new Uint8Array(0);
  const deadline = Date.now() + timeoutMs;
  try {
    await conn.write(connectPacket(`putinaltfel3d_${crypto.randomUUID().slice(0, 8)}`, `u_${uid}`, token));
    let connected = false;
    let lastFullAt = 0;
    const chunk = new Uint8Array(16384);
    while (Date.now() < deadline) {
      const left = deadline - Date.now();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const n: number | null = await Promise.race([
        conn.read(chunk),
        new Promise<number | null>((r) => (timer = setTimeout(() => r(-1), left))),
      ]).finally(() => clearTimeout(timer));
      if (n === -1 || n === null) break;
      const merged = new Uint8Array(buf.length + n);
      merged.set(buf);
      merged.set(chunk.subarray(0, n), buf.length);
      const { packets, rest } = splitPackets(merged);
      buf = rest;
      for (const p of packets) {
        if (p.type === 2) {
          // CONNACK
          const rc = p.body[1];
          if (rc === 4 || rc === 5) throw new Error('token_invalid');
          if (rc !== 0) throw new Error(`mqtt_refuz_${rc}`);
          connected = true;
          await conn.write(subscribePacket(`device/${serial}/report`));
          await conn.write(
            publishPacket(`device/${serial}/request`, JSON.stringify({ pushing: { sequence_id: '0', command: 'pushall', version: 1, push_target: 1 } })),
          );
        } else if (p.type === 3) {
          const { payload } = readPublish(p);
          msgs.push(payload);
          if (payload.includes('"gcode_state"') && payload.includes('"mc_percent"')) lastFullAt = Date.now();
        }
      }
      // după starea completă mai așteptăm puțin pentru eventuale diferențe, apoi gata
      if (connected && lastFullAt && Date.now() - lastFullAt > 400) break;
    }
    if (!connected) throw new Error('mqtt_timeout');
    try {
      await conn.write(new Uint8Array([0xe0, 0]));
    } catch {
      /* conexiunea s-a închis deja */
    }
  } finally {
    try {
      conn.close();
    } catch {
      /* deja închisă */
    }
  }
  return mergeReports(msgs);
}

// ------------------------------------------------------------------ starea finală (ce primește site-ul)

const num = (v: unknown): number | null => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : null;
};

export interface LiveStatus {
  online: boolean;
  /** RUNNING / PAUSE / FINISH / FAILED / IDLE / PREPARE / SLICING / OFFLINE */
  stare: string;
  fisier: string | null;
  procent: number | null;
  minute_ramase: number | null;
  strat: number | null;
  straturi: number | null;
  temp_duza: number | null;
  temp_pat: number | null;
  inceput: string | null;
  poza: string | null;
  greutate_g: number | null;
  /** true = procent/timp vin direct de la imprimantă (MQTT); false = estimare din ultimul print */
  exact: boolean;
  citit_la: string;
}

interface Task {
  title?: string;
  designTitle?: string;
  cover?: string;
  startTime?: string;
  endTime?: string;
  costTime?: number;
  weight?: number;
  deviceId?: string;
}

export function buildStatus(report: Record<string, unknown>, online: boolean, task: Task | null, now = new Date()): LiveStatus {
  const has = typeof report.gcode_state === 'string';
  const start = task?.startTime ? new Date(task.startTime) : null;
  const cost = num(task?.costTime);
  // estimare fără MQTT: început + durata estimată de Bambu Studio
  const estLeft = start && cost != null && !task?.endTime ? Math.max(0, Math.round((start.getTime() + cost * 1000 - now.getTime()) / 60000)) : null;
  const estPct = start && cost ? Math.min(99, Math.max(0, Math.round(((now.getTime() - start.getTime()) / (cost * 1000)) * 100))) : null;
  const stare = !online ? 'OFFLINE' : has ? String(report.gcode_state) : estLeft != null && estLeft > 0 ? 'RUNNING' : 'IDLE';
  const name = (typeof report.subtask_name === 'string' && report.subtask_name) || task?.title || task?.designTitle || null;
  return {
    online,
    stare,
    fisier: name ? name.replace(/\.(gcode|3mf)$/i, '') : null,
    procent: has ? num(report.mc_percent) : stare === 'RUNNING' ? estPct : null,
    minute_ramase: has ? num(report.mc_remaining_time) : stare === 'RUNNING' ? estLeft : null,
    strat: num(report.layer_num),
    straturi: num(report.total_layer_num),
    temp_duza: num(report.nozzle_temper),
    temp_pat: num(report.bed_temper),
    inceput: start ? start.toISOString() : null,
    poza: task?.cover ?? null,
    greutate_g: num(task?.weight),
    exact: has,
    citit_la: now.toISOString(),
  };
}

// ------------------------------------------------------------------ API Bambu (HTTP)

async function bambu(path: string, opts: { token?: string; body?: unknown } = {}): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`${API}${path}`, {
    method: opts.body ? 'POST' : 'GET',
    headers: { ...BAMBU_HEADERS, ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const text = await res.text();
  let json: Record<string, unknown> = {};
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = { raw: text.slice(0, 200) };
  }
  return { status: res.status, json };
}

function jwtPayload(token: string): Record<string, unknown> {
  try {
    const p = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(p + '='.repeat((4 - (p.length % 4)) % 4)));
  } catch {
    return {};
  }
}

/** Caută „uid” oriunde în răspuns (uneori e în `data`, alteori ca text sau „uidStr”). */
export function findUid(j: unknown, depth = 0): string | null {
  if (!j || typeof j !== 'object' || depth > 3) return null;
  const o = j as Record<string, unknown>;
  for (const k of ['uid', 'uidStr', 'userId', 'user_id']) {
    const v = o[k];
    if ((typeof v === 'number' && v > 0) || (typeof v === 'string' && /^\d+$/.test(v))) return String(v);
  }
  for (const v of Object.values(o)) {
    const f = typeof v === 'object' ? findUid(v, depth + 1) : null;
    if (f) return f;
  }
  return null;
}

const BROWSER_HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
  accept: 'application/json',
};

/**
 * ID-ul contului (necesar pentru MQTT). Nu aruncă eroare: dacă Bambu nu-l dă, întoarce uid null
 * și `incercari` (ce a răspuns fiecare adresă), iar site-ul merge mai departe cu estimarea.
 */
async function accountUid(token: string): Promise<{ uid: string | null; incercari: string }> {
  // tokenurile vechi (JWT) au ID-ul înăuntru
  const u = jwtPayload(token).username;
  if (typeof u === 'string' && u.startsWith('u_')) return { uid: u.slice(2), incercari: '' };
  // tokenurile noi nu: îl cerem de la API, din mai multe locuri și cu două seturi de antete
  const tried: string[] = [];
  const hosts = [API, 'https://makerworld.com/api'];
  for (const host of hosts) {
    for (const path of ['/v1/design-user-service/my/preference', '/v1/user-service/my/profile']) {
      for (const headers of [BAMBU_HEADERS, BROWSER_HEADERS]) {
        try {
          const res = await fetch(`${host}${path}`, { headers: { ...headers, Authorization: `Bearer ${token}` } });
          const text = await res.text();
          let json: unknown = null;
          try {
            json = JSON.parse(text);
          } catch {
            /* nu e JSON (ex. pagină Cloudflare) */
          }
          const uid = findUid(json);
          if (uid) return { uid, incercari: '' };
          const cf = /cloudflare|cf-ray|just a moment/i.test(text) ? ' cloudflare' : '';
          tried.push(`${host.includes('makerworld') ? 'mw/' : ''}${path.split('/').pop()}${headers === BROWSER_HEADERS ? '(b)' : ''}: ${res.status}${cf}`);
        } catch (e) {
          tried.push(`${path.split('/').pop()}: ${e instanceof Error ? e.message : 'eroare'}`);
        }
      }
    }
  }
  return { uid: null, incercari: tried.join(', ') };
}

interface Device {
  dev_id: string;
  name?: string;
  online?: boolean;
  print_status?: string;
  dev_product_name?: string;
  dev_model_name?: string;
}

/** GET cu tokenul: întâi cu antetele de slicer, apoi ca browser (Cloudflare blochează uneori una din ele). */
async function bambuGet(path: string, token: string, ok: (j: Record<string, unknown>) => boolean): Promise<{ status: number; json: Record<string, unknown>; note: string }> {
  const notes: string[] = [];
  let last = { status: 0, json: {} as Record<string, unknown> };
  for (const headers of [BAMBU_HEADERS, BROWSER_HEADERS]) {
    try {
      const res = await fetch(`${API}${path}`, { headers: { ...headers, Authorization: `Bearer ${token}` } });
      const text = await res.text();
      let json: Record<string, unknown> = {};
      try {
        json = text ? JSON.parse(text) : {};
      } catch {
        /* nu e JSON */
      }
      last = { status: res.status, json };
      if (res.ok && ok(json)) return { ...last, note: '' };
      notes.push(`${res.status}${/cloudflare|cf-ray|just a moment/i.test(text) ? ' cloudflare' : ''}`);
    } catch (e) {
      notes.push(e instanceof Error ? e.message : 'eroare');
    }
  }
  return { ...last, note: notes.join('/') };
}

async function devices(token: string): Promise<{ status: number; list: Device[]; note: string }> {
  const r = await bambuGet('/v1/iot-service/api/user/bind', token, (j) => Array.isArray(j.devices));
  return { status: r.status, list: Array.isArray(r.json.devices) ? (r.json.devices as Device[]) : [], note: r.note };
}

async function lastTask(token: string, serial: string | null): Promise<Task | null> {
  const q = serial ? `deviceId=${encodeURIComponent(serial)}&` : '';
  const r = await bambuGet(`/v1/user-service/my/tasks?${q}limit=1`, token, (j) => Array.isArray(j.hits));
  const hits = Array.isArray(r.json.hits) ? (r.json.hits as Task[]) : [];
  return hits[0] ?? null;
}

const pickA1 = (list: Device[]) => list.find((d) => /A1/i.test(`${d.dev_product_name ?? ''} ${d.dev_model_name ?? ''} ${d.name ?? ''}`)) ?? list[0];

/** Imprimanta contului: din lista legată, iar dacă Bambu nu o dă, din ultimul print. */
async function findPrinter(token: string): Promise<{ dev: Device | null; note: string; status: number }> {
  const d = await devices(token);
  const dev = pickA1(d.list);
  if (dev) return { dev, note: '', status: d.status };
  const t = await lastTask(token, null);
  if (t?.deviceId) return { dev: { dev_id: t.deviceId }, note: '', status: d.status };
  return { dev: null, note: `lista imprimante: ${d.note || `${d.status}, goală`}`, status: d.status };
}

// ------------------------------------------------------------------ Supabase (fără biblioteci)

function env(name: string): string {
  // deno-lint-ignore no-explicit-any
  return (globalThis as any).Deno?.env.get(name) ?? '';
}

function serviceHeaders(): Record<string, string> {
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  // cheile noi (sb_secret_...) merg doar în „apikey”; cele vechi (JWT) și în Authorization
  return { apikey: key, ...(key.startsWith('eyJ') ? { Authorization: `Bearer ${key}` } : {}), 'Content-Type': 'application/json' };
}

async function currentUser(req: Request): Promise<string | null> {
  const auth = req.headers.get('Authorization') ?? '';
  if (!auth.startsWith('Bearer ')) return null;
  const res = await fetch(`${env('SUPABASE_URL')}/auth/v1/user`, {
    headers: { apikey: env('SUPABASE_ANON_KEY') || req.headers.get('apikey') || '', Authorization: auth },
  });
  if (!res.ok) return null;
  const u = await res.json();
  return typeof u?.id === 'string' ? u.id : null;
}

interface Account {
  user_id: string;
  email: string | null;
  token: string;
  uid: string;
  serial: string | null;
  nume_imprimanta: string | null;
  model: string | null;
  expira_la: string | null;
}

class NoTable extends Error {}

async function db(method: string, query: string, body?: unknown): Promise<unknown> {
  const res = await fetch(`${env('SUPABASE_URL')}/rest/v1/bambu_cont${query}`, {
    method,
    headers: { ...serviceHeaders(), Prefer: 'resolution=merge-duplicates,return=representation' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) {
    if (text.includes('PGRST205') || text.includes('does not exist') || res.status === 404) throw new NoTable();
    throw new Error(`Baza de date: ${text.slice(0, 200)}`);
  }
  return text ? JSON.parse(text) : null;
}

async function getAccount(userId: string): Promise<Account | null> {
  const rows = (await db('GET', `?user_id=eq.${userId}&select=*`)) as Account[];
  return rows[0] ?? null;
}

// ------------------------------------------------------------------ acțiuni

type Out = Record<string, unknown>;

async function saveLogin(userId: string, email: string, token: string, expiresIn: unknown): Promise<Out> {
  const { uid } = await accountUid(token);
  const { dev, note } = await findPrinter(token);
  const secs = num(expiresIn) ?? 90 * 86400;
  await db('POST', '', {
    user_id: userId,
    email,
    token,
    uid: uid ?? '', // gol = nu l-am aflat încă; „live” mai încearcă
    serial: dev?.dev_id ?? null,
    nume_imprimanta: dev?.name ?? null,
    model: dev?.dev_product_name ?? null,
    expira_la: new Date(Date.now() + secs * 1000).toISOString(),
    actualizat_la: new Date().toISOString(),
  });
  return { ok: true, conectat: true, imprimanta: dev?.name ?? null, model: dev?.dev_product_name ?? null, fara_imprimanta: !dev, detalii: note || undefined };
}

async function login(userId: string, p: { email?: string; parola?: string; cod?: string; tfaKey?: string }): Promise<Out> {
  const email = String(p.email ?? '').trim();
  if (!email) return { ok: false, eroare: 'Scrie emailul contului Bambu Lab.' };

  // pasul 3 (rar): autentificare în doi pași cu aplicație
  if (p.tfaKey && p.cod) {
    const res = await fetch('https://bambulab.com/api/sign-in/tfa', {
      method: 'POST',
      headers: BAMBU_HEADERS,
      body: JSON.stringify({ tfaKey: p.tfaKey, tfaCode: String(p.cod).trim() }),
    });
    const cookies = (res.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''];
    const tok = cookies.map((c) => /(?:^|;\s*)token=([^;]+)/.exec(c)?.[1]).find(Boolean);
    if (!tok) return { ok: false, eroare: 'Codul de autentificare nu a fost acceptat. Încearcă din nou.' };
    return saveLogin(userId, email, tok, null);
  }

  // pasul 2: codul primit pe email
  const body = p.cod ? { account: email, code: String(p.cod).trim() } : { account: email, password: String(p.parola ?? ''), apiError: '' };
  if (!p.cod && !p.parola) return { ok: false, eroare: 'Scrie parola contului Bambu Lab.' };
  const r = await bambu('/v1/user-service/user/login', { body });
  const token = typeof r.json.accessToken === 'string' ? r.json.accessToken : '';
  if (token) return saveLogin(userId, email, token, r.json.expiresIn);

  if (r.json.loginType === 'verifyCode') {
    await bambu('/v1/user-service/user/sendemail/code', { body: { email, type: 'codeLogin' } });
    return { ok: true, pas: 'cod', mesaj: `Bambu Lab a trimis un cod pe ${email}. Scrie-l mai jos.` };
  }
  if (r.json.loginType === 'tfa') {
    return { ok: true, pas: 'tfa', tfaKey: r.json.tfaKey, mesaj: 'Contul are autentificare în doi pași. Scrie codul din aplicația de autentificare.' };
  }
  if (p.cod) return { ok: false, eroare: 'Codul nu e corect sau a expirat. Cere altul (apasă din nou „Conectează”).' };
  if (r.status === 403 && String(r.json.raw ?? '').toLowerCase().includes('cloudflare')) {
    return { ok: false, eroare: 'Bambu Lab a blocat temporar cererea. Mai încearcă peste câteva minute.' };
  }
  return { ok: false, eroare: 'Email sau parolă greșită pentru contul Bambu Lab.' };
}

async function live(userId: string): Promise<Out> {
  const acc = await getAccount(userId);
  if (!acc) return { ok: true, conectat: false };
  const info = { conectat: true, imprimanta: acc.nume_imprimanta, model: acc.model, email: acc.email, expira_la: acc.expira_la };
  if (!acc.serial) {
    // la conectare Bambu nu ne-a dat imprimanta: mai încercăm acum
    const f = await findPrinter(acc.token);
    if (!f.dev) {
      if (f.status === 401) return { ok: true, ...info, token_expirat: true, eroare: 'Conexiunea cu Bambu Lab a expirat. Conectează din nou contul din Setări.' };
      return { ok: true, ...info, eroare: `Bambu Lab nu a trimis imprimanta contului (${f.note}). Încearcă din nou peste câteva minute.` };
    }
    acc.serial = f.dev.dev_id;
    acc.nume_imprimanta = f.dev.name ?? acc.nume_imprimanta;
    acc.model = f.dev.dev_product_name ?? acc.model;
    await db('PATCH', `?user_id=eq.${userId}`, { serial: acc.serial, nume_imprimanta: acc.nume_imprimanta, model: acc.model, actualizat_la: new Date().toISOString() });
  }
  const serial = acc.serial;

  const { status, list, note } = await devices(acc.token);
  // 401 = token expirat; 403 poate fi și blocare Cloudflare, nu-l tratăm ca expirare
  if (status === 401) return { ok: true, ...info, token_expirat: true, eroare: 'Conexiunea cu Bambu Lab a expirat. Conectează din nou contul din Setări.' };
  const dev = list.find((d) => d.dev_id === serial);
  const task = await lastTask(acc.token, serial);
  // dacă lista nu a venit, presupunem pornită când ultimul print pare în desfășurare (MQTT confirmă)
  const online = dev ? dev.online ?? false : !!note && !!task && !task.endTime;

  let report: Record<string, unknown> = {};
  let mqttEroare: string | null = null;
  if (online && !acc.uid) {
    // la conectare Bambu nu ne-a dat ID-ul contului: mai încercăm; fără el rămâne estimarea
    const { uid, incercari } = await accountUid(acc.token);
    if (uid) {
      acc.uid = uid;
      await db('PATCH', `?user_id=eq.${userId}`, { uid, actualizat_la: new Date().toISOString() });
    } else mqttEroare = `fara_uid (${incercari})`;
  }
  if (online && acc.uid) {
    try {
      report = await readPrinter(acc.uid, acc.token, serial);
    } catch (e) {
      mqttEroare = e instanceof Error ? e.message : String(e);
      if (mqttEroare === 'token_invalid') {
        return { ok: true, ...info, token_expirat: true, eroare: 'Conexiunea cu Bambu Lab a expirat. Conectează din nou contul din Setări.' };
      }
    }
  }
  return { ok: true, ...info, imprimanta: dev?.name ?? acc.nume_imprimanta, status: buildStatus(report, online, task), mqtt_eroare: mqttEroare };
}

export async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const reply = (body: Out, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
  try {
    const userId = await currentUser(req);
    if (!userId) return reply({ ok: false, eroare: 'Sesiunea a expirat. Autentifică-te din nou.' }, 401);
    const p = await req.json().catch(() => ({}));
    switch (p.action) {
      case 'live':
        return reply(await live(userId));
      case 'cont': {
        const acc = await getAccount(userId);
        return reply(
          acc
            ? { ok: true, conectat: true, imprimanta: acc.nume_imprimanta, model: acc.model, email: acc.email, expira_la: acc.expira_la }
            : { ok: true, conectat: false },
        );
      }
      case 'login':
        return reply(await login(userId, p));
      case 'logout':
        await db('DELETE', `?user_id=eq.${userId}`);
        return reply({ ok: true, conectat: false });
      default:
        return reply({ ok: false, eroare: 'Acțiune necunoscută.' }, 400);
    }
  } catch (e) {
    if (e instanceof NoTable) return reply({ ok: false, fara_tabel: true, eroare: 'Lipsește tabelul bambu_cont: rulează migrația 0005_bambu.sql în Supabase.' });
    return reply({ ok: false, eroare: e instanceof Error ? e.message : 'Eroare neașteptată.' });
  }
}

// deno-lint-ignore no-explicit-any
const DenoGlobal = (globalThis as any).Deno;
if (DenoGlobal?.serve) DenoGlobal.serve(handler);
