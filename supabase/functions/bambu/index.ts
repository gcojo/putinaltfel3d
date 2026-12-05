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
//   • sync    – automatizări: print terminat -> filamentul se scade din stoc, comanda se finalizează, notificare pe telefon.
//               Rulează și singură la 5 minute (cron programat automat), deci merge și cu aplicația închisă.
//   • push_key / push_test – notificările push (cheile se creează singure în baza de date).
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

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Îmbină în adâncime: o diferență ca {ams:{tray_now:"1"}} nu șterge restul lui „ams”. */
function deepMerge(into: Record<string, unknown>, from: Record<string, unknown>): void {
  for (const [k, v] of Object.entries(from)) {
    if (isObj(v) && isObj(into[k])) deepMerge(into[k] as Record<string, unknown>, v);
    else into[k] = v;
  }
}

/** Combină mesajele „print” primite (A1 trimite și diferențe, nu doar starea completă). */
export function mergeReports(msgs: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const m of msgs) {
    try {
      const j = JSON.parse(m);
      if (j && isObj(j.print)) deepMerge(out, j.print);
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
  id?: number | string;
  title?: string;
  designTitle?: string;
  cover?: string;
  startTime?: string;
  endTime?: string;
  costTime?: number;
  weight?: number;
  deviceId?: string;
  status?: number;
  amsDetailMapping?: { filamentType?: string; sourceColor?: string; targetColor?: string; weight?: number }[];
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

/** Un slot de filament: AMS (lite) sau bobina externă. */
export interface Tava {
  /** „A1”…„A4” pentru AMS, „Ext” pentru bobina externă */
  nume: string;
  material: string | null;
  /** #RRGGBB */
  culoare: string | null;
  /** procent rămas (doar dacă AMS-ul îl poate citi, altfel null) */
  ramas: number | null;
  activa: boolean;
}

/** Ce mai trimite imprimanta prin MQTT, pentru pagina „Imprimantă”. */
export interface Extra {
  tinta_duza: number | null;
  tinta_pat: number | null;
  temp_camera: number | null;
  /** ventilatoare, în procente */
  vent_piesa: number | null;
  vent_aux: number | null;
  vent_camera: number | null;
  /** 1 silențios, 2 standard, 3 sport, 4 ludicrous */
  viteza: number | null;
  viteza_procent: number | null;
  /** ex. „-45dBm” */
  wifi: string | null;
  duza: string | null;
  lumina: boolean | null;
  /** codul erorii de print, în hex (null = fără eroare) */
  eroare: string | null;
  /** coduri HMS active (avertizări ale imprimantei) */
  hms: string[];
  ams: Tava[];
}

const hex8 = (n: number) => (n >>> 0).toString(16).toUpperCase().padStart(8, '0');
const color = (v: unknown): string | null => (typeof v === 'string' && /^[0-9a-f]{6}/i.test(v) ? `#${v.slice(0, 6).toUpperCase()}` : null);
/** ventilatoarele vin pe o scară 0–15 */
const fan = (v: unknown): number | null => {
  const n = num(v);
  return n == null ? null : Math.round((Math.min(15, Math.max(0, n)) / 15) * 10) * 10;
};

export function buildExtra(report: Record<string, unknown>): Extra | null {
  if (typeof report.gcode_state !== 'string') return null;
  const amsRoot = isObj(report.ams) ? report.ams : {};
  const trayNow = num(amsRoot.tray_now);
  const ams: Tava[] = [];
  const units = Array.isArray(amsRoot.ams) ? amsRoot.ams : [];
  units.forEach((u: unknown, ui: number) => {
    if (!isObj(u)) return;
    const unitId = num(u.id) ?? ui;
    const trays = Array.isArray(u.tray) ? u.tray : [];
    trays.forEach((t: unknown, ti: number) => {
      if (!isObj(t)) return;
      const trayId = num(t.id) ?? ti;
      const remain = num(t.remain);
      ams.push({
        nume: `${String.fromCharCode(65 + unitId)}${trayId + 1}`,
        material: typeof t.tray_type === 'string' && t.tray_type ? t.tray_type : null,
        culoare: color(t.tray_color),
        ramas: remain != null && remain >= 0 ? remain : null,
        activa: trayNow === unitId * 4 + trayId,
      });
    });
  });
  const vt = isObj(report.vt_tray) ? report.vt_tray : null;
  if (vt && (vt.tray_type || trayNow === 254)) {
    ams.push({ nume: 'Ext', material: typeof vt.tray_type === 'string' && vt.tray_type ? vt.tray_type : null, culoare: color(vt.tray_color), ramas: null, activa: trayNow === 254 });
  }
  const err = num(report.print_error);
  const hms = Array.isArray(report.hms)
    ? report.hms.filter(isObj).map((h) => {
        const x = hex8(num(h.attr) ?? 0) + hex8(num(h.code) ?? 0);
        return `${x.slice(0, 4)}_${x.slice(4, 8)}_${x.slice(8, 12)}_${x.slice(12)}`;
      })
    : [];
  const lights = Array.isArray(report.lights_report) ? report.lights_report.filter(isObj) : [];
  const light = lights.find((l) => l.node === 'chamber_light') ?? lights[0];
  const nozzle = num(report.nozzle_diameter);
  const nozzleType = typeof report.nozzle_type === 'string' && report.nozzle_type ? ` · ${report.nozzle_type.replace(/_/g, ' ')}` : '';
  return {
    tinta_duza: num(report.nozzle_target_temper),
    tinta_pat: num(report.bed_target_temper),
    temp_camera: num(report.chamber_temper) || null, // A1 nu are senzor: trimite 0
    vent_piesa: fan(report.cooling_fan_speed),
    vent_aux: fan(report.big_fan1_speed),
    vent_camera: fan(report.big_fan2_speed),
    viteza: num(report.spd_lvl),
    viteza_procent: num(report.spd_mag),
    wifi: typeof report.wifi_signal === 'string' && report.wifi_signal ? report.wifi_signal : null,
    duza: nozzle ? `${nozzle} mm${nozzleType}` : null,
    lumina: light ? light.mode === 'on' : null,
    eroare: err ? hex8(err) : null,
    hms,
    ams,
  };
}

/** Un print din istoricul Bambu (ultimele lucrări). */
export interface Lucrare {
  id: string;
  titlu: string;
  poza: string | null;
  inceput: string | null;
  sfarsit: string | null;
  minute: number | null;
  greutate_g: number | null;
  /** codul de stare trimis de Bambu (2 = terminat cu succes) */
  stare: number | null;
  filamente: { material: string | null; culoare: string | null; greutate_g: number | null }[];
}

export function buildHistory(list: Task[]): Lucrare[] {
  return list.map((t, i) => {
    const start = t.startTime ? new Date(t.startTime) : null;
    const end = t.endTime ? new Date(t.endTime) : null;
    const real = start && end ? Math.round((end.getTime() - start.getTime()) / 60000) : null;
    const cost = num(t.costTime);
    return {
      id: String(t.id ?? i),
      titlu: (t.title || t.designTitle || 'Print fără nume').replace(/\.(gcode|3mf)$/i, ''),
      poza: t.cover ?? null,
      inceput: start ? start.toISOString() : null,
      sfarsit: end ? end.toISOString() : null,
      minute: real != null && real > 0 ? real : cost != null ? Math.round(cost / 60) : null,
      greutate_g: num(t.weight),
      stare: num(t.status),
      filamente: (Array.isArray(t.amsDetailMapping) ? t.amsDetailMapping : []).map((f) => ({
        material: f.filamentType || null,
        culoare: color(f.sourceColor ?? f.targetColor),
        greutate_g: num(f.weight),
      })),
    };
  });
}

// ------------------------------------------------------------------ automatizări: ce comandă e un print, ce se scade din stoc
// (folosite și de site, din src/lib/autoBambu.ts)

/** Codul Bambu pentru „print terminat cu succes”. */
export const BAMBU_DONE = 2;

export interface Comp {
  material: string;
  culoare: string | null;
  grame: number;
}

/** Câmpurile unei comenzi de care au nevoie automatizările. */
export interface OrderLike {
  id: number;
  titlu: string;
  status: string;
  material: string;
  culoare: string | null;
  grame_filament: number;
  durata_print_ore: number;
  data_start: string | null;
  data_finalizare: string | null;
  pozitie_in_coada: number | null;
  componente?: Comp[] | null;
}

export interface StockLike {
  material: string;
  culoare: string | null;
  grame: number;
}

const strip = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\.(gcode|3mf)$/i, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

/** Cuvintele care nu spun nimic despre model (din numele fișierelor). */
const NOISE = new Set(['plate', 'placa', 'print', 'model', 'copy', 'final', 'v1', 'v2', 'v3', 'pla', 'petg', 'tpu', 'abs', 'asa', 'x', 'buc']);
const words = (s: string) => strip(s).split(' ').filter((w) => w.length > 1 && !NOISE.has(w) && !/^\d+$/.test(w));

/** Numele printului (fișierul din Bambu) se potrivește cu titlul comenzii? */
export function titleMatches(fisier: string | null | undefined, titlu: string | null | undefined): boolean {
  if (!fisier || !titlu) return false;
  const a = words(fisier);
  const b = words(titlu);
  if (!a.length || !b.length) return false;
  const ja = a.join(' ');
  const jb = b.join(' ');
  if (ja.length >= 4 && jb.length >= 4 && (ja.includes(jb) || jb.includes(ja))) return true;
  const sa = new Set(a);
  const common = b.filter((w) => sa.has(w)).length;
  return common / Math.min(a.length, b.length) >= 0.6 && common / Math.max(a.length, b.length) >= 0.5;
}

const NAMED: [string, number, number, number][] = [
  ['Alb', 255, 255, 255],
  ['Negru', 0, 0, 0],
  ['Gri', 128, 128, 128],
  ['Argintiu', 192, 192, 192],
  ['Roșu', 200, 30, 40],
  ['Portocaliu', 255, 130, 0],
  ['Galben', 250, 220, 0],
  ['Verde', 0, 160, 60],
  ['Albastru', 0, 80, 200],
  ['Bleu', 100, 180, 240],
  ['Mov', 130, 50, 170],
  ['Roz', 245, 140, 180],
  ['Maro', 110, 70, 40],
  ['Bej', 225, 200, 160],
  ['Auriu', 210, 170, 60],
];

/** „#FF0000” -> „Roșu” (cea mai apropiată culoare cu nume). */
export function colorName(hex: string | null | undefined): string | null {
  const m = /^#?([0-9a-f]{6})/i.exec(hex ?? '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  let best = NAMED[0];
  let bestD = Infinity;
  for (const c of NAMED) {
    // distanță „redmean”: mai aproape de cum vede ochiul
    const rm = (r + c[1]) / 2;
    const d = (2 + rm / 256) * (r - c[1]) ** 2 + 4 * (g - c[2]) ** 2 + (2 + (255 - rm) / 256) * (b - c[3]) ** 2;
    if (d < bestD) {
      bestD = d;
      best = c;
    }
  }
  return best[0];
}

/** Rola din stoc pentru un filament Bambu (material + culoare hex). */
export function resolveFilament(stock: StockLike[], material: string | null, hex: string | null): { material: string; culoare: string | null } {
  const mat = (material ?? '').trim() || 'PLA';
  const name = colorName(hex);
  const same = stock.filter((s) => strip(s.material) === strip(mat));
  // material „PLA Basic”, „PLA Matte” -> PLA din stoc
  const loose = same.length ? same : stock.filter((s) => strip(mat).split(' ')[0] === strip(s.material).split(' ')[0]);
  const useMat = loose[0]?.material ?? mat;
  if (name) {
    const hit = loose.find((s) => s.culoare && strip(s.culoare).split(' ').includes(strip(name)));
    if (hit) return { material: hit.material, culoare: hit.culoare };
  }
  // o singură rolă din materialul ăsta: e sigur ea
  if (loose.length === 1) return { material: loose[0].material, culoare: loose[0].culoare };
  return { material: useMat, culoare: name };
}

/** Componentele unei comenzi: lista multicoloră sau materialul unic. */
export function componentsOf(o: OrderLike): Comp[] {
  if (o.componente && o.componente.length) return o.componente;
  return Number(o.grame_filament) > 0 ? [{ material: o.material, culoare: o.culoare, grame: Number(o.grame_filament) }] : [];
}

/** Stocul pe material + culoare, din mișcări. */
export function stockFromMoves(moves: { material: string; culoare: string | null; grame: number }[]): (StockLike & { key: string })[] {
  const map = new Map<string, StockLike & { key: string }>();
  for (const m of moves) {
    const key = `${m.material.trim()}|${(m.culoare ?? '').trim().toLowerCase()}`;
    const it = map.get(key) ?? { key, material: m.material, culoare: m.culoare, grame: 0 };
    it.grame = Math.round((it.grame + Number(m.grame)) * 100) / 100;
    map.set(key, it);
  }
  return [...map.values()];
}

export interface PrintPlan<O extends OrderLike> {
  order: O | null;
  filamente: Comp[];
}

const ms = (s: string | null | undefined) => (s ? new Date(s).getTime() : NaN);
const HOUR = 3_600_000;

/** Comanda căreia îi aparține un print terminat (sau null = print fără comandă). */
export function findOrderFor<O extends OrderLike>(p: Lucrare, orders: O[], linked: Set<number>): O | null {
  const end = ms(p.sfarsit);
  const start = ms(p.inceput);
  const free = orders.filter((o) => !linked.has(o.id));

  // 1. comanda marcată „Se printează”, pornită înainte să se termine printul
  const printing = free.filter((o) => o.status === 'se_printeaza' && !(ms(o.data_start) > end));
  const byTitle = printing.find((o) => titleMatches(p.titlu, o.titlu));
  if (byTitle) return byTitle;
  if (printing.length === 1) {
    const o = printing[0];
    // un print scurt de test nu „termină” o comandă lungă
    const realH = (p.minute ?? (end - start) / 60000) / 60;
    const anotherMatches = free.some((x) => x.id !== o.id && x.status === 'in_coada' && titleMatches(p.titlu, x.titlu));
    if (!anotherMatches && (!(o.durata_print_ore > 0) || !Number.isFinite(realH) || realH >= o.durata_print_ore * 0.4)) return o;
  }

  // 2. comandă finalizată manual chiar atunci: corectăm consumul cu gramele reale
  const done = free.filter((o) => (o.status === 'finalizata' || o.status === 'livrata') && Math.abs(ms(o.data_finalizare) - end) <= 6 * HOUR);
  const doneTitle = done.find((o) => titleMatches(p.titlu, o.titlu));
  if (doneTitle) return doneTitle;
  const doneClose = done.filter((o) => Math.abs(ms(o.data_finalizare) - end) <= 1.5 * HOUR);
  if (doneClose.length === 1) return doneClose[0];

  // 3. comandă din coadă cu același nume (n-ai apucat să o pornești din aplicație)
  return free.find((o) => (o.status === 'in_coada' || o.status === 'noua') && titleMatches(p.titlu, o.titlu)) ?? null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function mergeComps(list: Comp[]): Comp[] {
  const m = new Map<string, Comp>();
  for (const c of list) {
    const k = `${c.material}|${(c.culoare ?? '').toLowerCase()}`;
    const prev = m.get(k);
    m.set(k, prev ? { ...prev, grame: round2(Number(prev.grame) + Number(c.grame)) } : c);
  }
  return [...m.values()];
}

/** Ce se scade din stoc pentru un print terminat. */
export function planPrint<O extends OrderLike>(p: Lucrare, orders: O[], stock: StockLike[], linked: Set<number>): PrintPlan<O> {
  const order = findOrderFor(p, orders, linked);
  const fromBambu = p.filamente
    .filter((f) => (f.greutate_g ?? 0) > 0)
    .map((f) => ({ ...resolveFilament(stock, f.material, f.culoare), grame: round2(f.greutate_g!) }));
  const real = fromBambu.length ? fromBambu.reduce((a, f) => a + f.grame, 0) : p.greutate_g ?? 0;

  if (order) {
    const comps = componentsOf(order);
    const est = comps.reduce((a, c) => a + Number(c.grame), 0);
    // materialele/culorile comenzii (cum le-ai scris tu), cu gramele reale ale imprimantei
    if (comps.length && est > 0 && real > 0) {
      return { order, filamente: comps.map((c) => ({ material: c.material, culoare: c.culoare, grame: round2((Number(c.grame) / est) * real) })) };
    }
    if (!comps.length && real > 0 && !fromBambu.length) return { order, filamente: [{ material: order.material, culoare: order.culoare, grame: round2(real) }] };
    return { order, filamente: fromBambu };
  }
  if (fromBambu.length) return { order: null, filamente: mergeComps(fromBambu) };
  // Bambu n-a trimis materialul: dacă ai un singur fel de filament în stoc, e acela
  if (real > 0 && stock.length === 1) return { order: null, filamente: [{ material: stock[0].material, culoare: stock[0].culoare, grame: round2(real) }] };
  return { order: null, filamente: [] };
}

/** Printurile din istoric de procesat: terminate cu succes, după pornirea automatizării, neprocesate. */
export function pendingPrints(history: Lucrare[], since: string | null | undefined, done: Set<string>, now = Date.now()): Lucrare[] {
  if (!since) return [];
  const from = ms(since);
  return history
    .filter((p) => p.stare === BAMBU_DONE && p.sfarsit && ms(p.sfarsit) > from && ms(p.sfarsit) <= now + 60_000 && !done.has(p.id))
    .sort((a, b) => ms(a.sfarsit) - ms(b.sfarsit));
}

/**
 * Comanda din coadă care se potrivește cu ce a pornit imprimanta: doar dacă nimic nu e „Se printează”
 * și comanda n-a mai fost pornită (dacă ai dat-o înapoi în coadă, nu o mai pornim singuri).
 */
export function orderToStart<O extends OrderLike>(fisier: string | null | undefined, orders: O[]): O | null {
  if (!fisier || orders.some((o) => o.status === 'se_printeaza')) return null;
  const hits = orders.filter((o) => o.status === 'in_coada' && !o.data_start && titleMatches(fisier, o.titlu));
  if (!hits.length) return null;
  return hits.sort((a, b) => (a.pozitie_in_coada ?? 1e9) - (b.pozitie_in_coada ?? 1e9))[0];
}

/** Text scurt: „80 g PLA Alb + 20 g PLA Negru”. */
export function describeComps(list: Comp[]): string {
  return list.map((f) => `${Math.round(Number(f.grame) * 10) / 10} g ${f.material}${f.culoare ? ` ${f.culoare}` : ''}`).join(' + ');
}

// ------------------------------------------------------------------ notificări push (Web Push, fără biblioteci)

const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export const fromB64u = (s: string): Uint8Array => {
  const p = s.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(p + '='.repeat((4 - (p.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/** Uint8Array -> BufferSource (pentru tipurile WebCrypto din TypeScript nou). */
const buf = (u: Uint8Array) => u as unknown as BufferSource;

export async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, bytes: number): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', buf(ikm), 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: buf(salt), info: buf(info) }, key, bytes * 8));
}

/** Criptează mesajul pentru un abonament (RFC 8291, aes128gcm). */
export async function encryptPush(payload: Uint8Array, p256dh: string, authSecret: string): Promise<Uint8Array> {
  const uaPub = fromB64u(p256dh);
  const auth = fromB64u(authSecret);
  const eph = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair;
  const asPub = new Uint8Array(await crypto.subtle.exportKey('raw', eph.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', buf(uaPub), { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(auth, shared, concat(enc.encode('WebPush: info\0'), uaPub, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', buf(cek), 'AES-GCM', false, ['encrypt']);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: buf(nonce) }, key, buf(concat(payload, new Uint8Array([2])))));
  const header = new Uint8Array(21 + asPub.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096);
  header[20] = asPub.length;
  header.set(asPub, 21);
  return concat(header, ct);
}

/** Semnătura VAPID (JWT ES256) cu care serviciul de push recunoaște serverul. */
export async function vapidJwt(endpoint: string, key: CryptoKey, now = Date.now()): Promise<string> {
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: 'mailto:notificari@putinaltfel3d.app' })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(`${head}.${body}`)));
  return `${head}.${body}.${b64u(sig)}`;
}

export async function newVapidKeys(): Promise<{ jwk: JsonWebKey; pub: string }> {
  const k = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair;
  return { jwk: await crypto.subtle.exportKey('jwk', k.privateKey), pub: b64u(new Uint8Array(await crypto.subtle.exportKey('raw', k.publicKey))) };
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

async function tasks(token: string, serial: string | null, limit: number): Promise<Task[]> {
  const q = serial ? `deviceId=${encodeURIComponent(serial)}&` : '';
  const r = await bambuGet(`/v1/user-service/my/tasks?${q}limit=${limit}`, token, (j) => Array.isArray(j.hits));
  return Array.isArray(r.json.hits) ? (r.json.hits as Task[]) : [];
}

async function lastTask(token: string, serial: string | null): Promise<Task | null> {
  return (await tasks(token, serial, 1))[0] ?? null;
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

async function live(userId: string, istoric = false): Promise<Out> {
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
  // pagina „Imprimantă” cere și istoricul: îl luăm din același apel
  const recent = await tasks(acc.token, serial, istoric ? 12 : 1);
  const task = recent[0] ?? null;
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
  return {
    ok: true,
    ...info,
    imprimanta: dev?.name ?? acc.nume_imprimanta,
    model: dev?.dev_product_name ?? acc.model,
    status: buildStatus(report, online, task),
    extra: buildExtra(report),
    ...(istoric ? { istoric: buildHistory(recent) } : {}),
    mqtt_eroare: mqttEroare,
  };
}

// ------------------------------------------------------------------ automatizări pe server (merg și cu aplicația închisă)

class NoMigration extends Error {}

/** Cerere către baza de date cu cheia de serviciu (orice tabel). */
async function rest(method: string, path: string, body?: unknown, prefer?: string): Promise<unknown> {
  const res = await fetch(`${env('SUPABASE_URL')}/rest/v1/${path}`, {
    method,
    headers: { ...serviceHeaders(), ...(prefer ? { Prefer: prefer } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    if (text.includes('PGRST205') || text.includes('PGRST202') || text.includes('does not exist') || res.status === 404) throw new NoMigration(text.slice(0, 200));
    throw new Error(`Baza de date: ${text.slice(0, 200)}`);
  }
  return text ? JSON.parse(text) : null;
}

async function secret(name: string): Promise<unknown> {
  const rows = (await rest('GET', `app_secrets?cheie=eq.${name}&select=valoare`)) as { valoare: unknown }[];
  return rows[0]?.valoare ?? null;
}

let vapidCache: { pub: string; key: CryptoKey } | null = null;

/** Cheile VAPID: create o singură dată și ținute în baza de date (site-ul nu le poate citi). */
async function vapid(): Promise<{ pub: string; key: CryptoKey }> {
  if (vapidCache) return vapidCache;
  let v = (await secret('vapid')) as { jwk: JsonWebKey; pub: string } | null;
  if (!v) {
    await rest('POST', 'app_secrets', { cheie: 'vapid', valoare: await newVapidKeys() }, 'resolution=ignore-duplicates');
    v = (await secret('vapid')) as { jwk: JsonWebKey; pub: string };
  }
  const key = await crypto.subtle.importKey('jwk', { ...v.jwk, key_ops: ['sign'] }, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  vapidCache = { pub: v.pub, key };
  return vapidCache;
}

/** Trimite o notificare pe toate dispozitivele abonate ale userului. Întoarce câte au primit-o. */
async function sendPush(userId: string, title: string, body: string, tag: string, url = './'): Promise<number> {
  const subs = (await rest('GET', `push_subscriptions?user_id=eq.${userId}&select=id,endpoint,p256dh,auth`)) as { id: number; endpoint: string; p256dh: string; auth: string }[];
  if (!subs.length) return 0;
  const { pub, key } = await vapid();
  const payload = enc.encode(JSON.stringify({ title, body, tag, url }));
  let sent = 0;
  for (const s of subs) {
    try {
      const res = await fetch(s.endpoint, {
        method: 'POST',
        headers: {
          Authorization: `vapid t=${await vapidJwt(s.endpoint, key)}, k=${pub}`,
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: '86400',
          Urgency: 'high',
        },
        body: buf(await encryptPush(payload, s.p256dh, s.auth)),
      });
      if (res.ok) sent++;
      // abonament expirat (aplicație dezinstalată, notificări oprite): îl ștergem
      else if (res.status === 404 || res.status === 410) await rest('DELETE', `push_subscriptions?id=eq.${s.id}`);
    } catch {
      /* dispozitivul nu răspunde: încercăm la următorul mesaj */
    }
  }
  return sent;
}

interface Eveniment {
  text: string;
  tip: 'ok' | 'info' | 'error';
}

const LOW_STOCK_G = 150;
const ORDER_FIELDS = 'id,titlu,status,material,culoare,grame_filament,durata_print_ore,data_start,data_finalizare,pozitie_in_coada,componente';

/** Tot ce e automat pentru un user: pornire comandă, print terminat -> stoc + finalizare + notificări. */
export async function syncUser(userId: string): Promise<{ evenimente: Eveniment[]; push: number }> {
  const out: Eveniment[] = [];
  let push = 0;
  const settings = (await rest('GET', `settings?user_id=eq.${userId}&select=auto_bambu_de_la`)) as { auto_bambu_de_la: string | null }[];
  const since = settings[0]?.auto_bambu_de_la;
  if (!since) return { evenimente: out, push };
  const acc = await getAccount(userId);
  if (!acc?.serial) return { evenimente: out, push };

  const [devs, recent] = await Promise.all([devices(acc.token), tasks(acc.token, acc.serial, 15)]);
  if (devs.status === 401) return { evenimente: out, push };
  const hist = buildHistory(recent);
  const known = (await rest('GET', `bambu_prints?user_id=eq.${userId}&select=task_id,order_id&order=id.desc&limit=500`)) as { task_id: string; order_id: number | null }[];
  const todo = pendingPrints(hist, since, new Set(known.map((k) => k.task_id)));
  const dev = devs.list.find((d) => d.dev_id === acc.serial);
  const running = /RUNNING|PREPARE|SLICING/i.test(dev?.print_status ?? '') && hist[0] && !hist[0].sfarsit ? hist[0].titlu : null;
  if (!todo.length && !running) return { evenimente: out, push };

  let orders = (await rest('GET', `orders?user_id=eq.${userId}&select=${ORDER_FIELDS}&order=id.desc&limit=400`)) as OrderLike[];

  // imprimanta a pornit un fișier cu numele unei comenzi din coadă -> „Se printează”
  const start = orderToStart(running, orders);
  if (start) {
    await rest('PATCH', `orders?id=eq.${start.id}&user_id=eq.${userId}`, { status: 'se_printeaza' });
    orders = orders.map((o) => (o.id === start.id ? { ...o, status: 'se_printeaza', data_start: new Date().toISOString() } : o));
    out.push({ text: `Imprimanta a pornit „${running}” → #${start.id} e acum „Se printează”.`, tip: 'info' });
  }
  if (!todo.length) return { evenimente: out, push };

  const moves = (await rest('GET', `filament_moves?user_id=eq.${userId}&select=material,culoare,grame`)) as StockLike[];
  const stock = stockFromMoves(moves);
  const linked = new Set(known.map((k) => k.order_id).filter((x): x is number => x != null));
  const touched = new Set<string>();
  for (const p of todo) {
    const plan = planPrint(p, orders, stock, linked);
    const ok = await rest('POST', 'rpc/bambu_print_record', {
      p_user: userId, p_task: p.id, p_titlu: p.titlu, p_sfarsit: p.sfarsit, p_order: plan.order?.id ?? null, p_filamente: plan.filamente,
    });
    if (ok !== true) continue;
    if (plan.order) {
      linked.add(plan.order.id);
      orders = orders.map((o) => (o.id === plan.order!.id && o.status !== 'livrata' ? { ...o, status: 'finalizata' } : o));
    }
    plan.filamente.forEach((f) => touched.add(`${f.material.trim()}|${(f.culoare ?? '').trim().toLowerCase()}`));
    const what = describeComps(plan.filamente);
    const text = plan.order
      ? `#${plan.order.id} „${plan.order.titlu}” e gata și marcată finalizată${what ? ` · scăzut ${what}` : ''}.`
      : what
        ? `„${p.titlu}” e gata · scăzut ${what} din stoc.`
        : `„${p.titlu}” e gata · Bambu n-a trimis gramele, nu s-a scăzut nimic.`;
    out.push({ text: `Print terminat: ${text}`, tip: 'ok' });
    push += await sendPush(userId, 'Print terminat ✔', text, `bambu-${p.id}`, plan.order ? './comenzi' : './filament');
  }

  // rolă pe terminate după scădere
  const after = stockFromMoves((await rest('GET', `filament_moves?user_id=eq.${userId}&select=material,culoare,grame`)) as StockLike[]);
  for (const it of after) {
    if (!touched.has(it.key) || it.grame >= LOW_STOCK_G) continue;
    const name = `${it.material}${it.culoare ? ` ${it.culoare}` : ''}`;
    const text = it.grame <= 0 ? `${name}: rola s-a terminat. Adaugă o rolă nouă în stoc.` : `${name}: mai ai doar ${Math.round(it.grame)} g.`;
    out.push({ text, tip: 'error' });
    push += await sendPush(userId, 'Filament pe terminate', text, `stoc-${it.key}`, './filament');
  }
  return { evenimente: out, push };
}

/** Cron-ul din baza de date: la 5 minute, pentru toate conturile conectate. */
async function runCron(): Promise<Out> {
  const accounts = (await db('GET', '?select=user_id')) as { user_id: string }[];
  let n = 0;
  for (const a of accounts) {
    try {
      n += (await syncUser(a.user_id)).evenimente.length;
    } catch {
      /* un cont cu probleme nu le oprește pe celelalte */
    }
  }
  return { ok: true, conturi: accounts.length, evenimente: n };
}

let cronReady = false;

/** Programează (o singură dată) cron-ul care cheamă funcția la 5 minute. */
async function ensureCron(req: Request): Promise<string | null> {
  if (cronReady) return null;
  const name = new URL(req.url).pathname.split('/').filter(Boolean).pop() || 'swift-responder';
  const anon = env('SUPABASE_ANON_KEY');
  const service = env('SUPABASE_SERVICE_ROLE_KEY');
  const key = anon.startsWith('eyJ') ? anon : service.startsWith('eyJ') ? service : anon;
  try {
    await rest('POST', 'rpc/bambu_cron_setup', { p_url: `${env('SUPABASE_URL')}/functions/v1/${name}`, p_key: key });
    cronReady = true;
    return null;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

export async function handler(req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  const reply = (body: Out, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });
  try {
    // cron-ul din baza de date (la 5 minute): se recunoaște după parola generată de migrația 0007
    const cron = req.headers.get('x-cron-secret');
    if (cron) {
      const ok = cron === (await secret('cron'));
      return ok ? reply(await runCron()) : reply({ ok: false, eroare: 'Parolă cron greșită.' }, 401);
    }
    const userId = await currentUser(req);
    if (!userId) return reply({ ok: false, eroare: 'Sesiunea a expirat. Autentifică-te din nou.' }, 401);
    const p = await req.json().catch(() => ({}));
    switch (p.action) {
      case 'sync': {
        const cronErr = await ensureCron(req);
        return reply({ ok: true, ...(await syncUser(userId)), cron: cronReady, cron_eroare: cronErr });
      }
      case 'push_key': {
        await ensureCron(req);
        return reply({ ok: true, cheie: (await vapid()).pub });
      }
      case 'push_test': {
        const n = await sendPush(userId, 'Test notificare', 'Așa vei fi anunțat când se termină un print. 🖨️', 'test');
        return reply({ ok: true, trimise: n });
      }
      case 'live':
        return reply(await live(userId, p.istoric === true));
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
    if (e instanceof NoMigration) return reply({ ok: false, fara_migratie: true, eroare: 'Rulează în Supabase migrațiile 0006_automatizari.sql și 0007_notificari.sql.' });
    return reply({ ok: false, eroare: e instanceof Error ? e.message : 'Eroare neașteptată.' });
  }
}

// deno-lint-ignore no-explicit-any
const DenoGlobal = (globalThis as any).Deno;
if (DenoGlobal?.serve) DenoGlobal.serve(handler);
