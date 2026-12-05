import { describe, expect, it } from 'vitest';
import {
  buildExtra, buildHistory, buildStatus, connectPacket, encodeLength, mergeReports, publishPacket, readPublish, splitPackets, subscribePacket,
} from '../../supabase/functions/bambu/index';
import { minute, stareInfo } from './bambu';

const bytes = (...a: number[]) => new Uint8Array(a);

describe('MQTT (funcția bambu)', () => {
  it('lungimea variabilă', () => {
    expect(encodeLength(0)).toEqual([0]);
    expect(encodeLength(127)).toEqual([127]);
    expect(encodeLength(128)).toEqual([0x80, 1]);
    expect(encodeLength(16384)).toEqual([0x80, 0x80, 1]);
  });

  it('CONNECT cu utilizator și parolă', () => {
    const p = connectPacket('c', 'u_1', 'tok', 30);
    expect(p[0]).toBe(0x10);
    expect(p[1]).toBe(p.length - 2);
    // „MQTT”, nivel 4, flags 0xC2, keepalive 30
    expect(Array.from(p.slice(2, 12))).toEqual([0, 4, 77, 81, 84, 84, 4, 0xc2, 0, 30]);
    expect(new TextDecoder().decode(p.slice(-3))).toBe('tok');
  });

  it('SUBSCRIBE și PUBLISH', () => {
    expect(subscribePacket('a/b')[0]).toBe(0x82);
    const pub = publishPacket('t', '{}');
    const { packets } = splitPackets(pub);
    expect(readPublish(packets[0])).toEqual({ topic: 't', payload: '{}' });
  });

  it('desparte pachete lipite și păstrează restul incomplet', () => {
    const a = publishPacket('device/X/report', '{"print":{"mc_percent":10}}');
    const b = publishPacket('device/X/report', '{"print":{"mc_percent":11}}');
    const all = new Uint8Array([...bytes(0x20, 2, 0, 0), ...a, ...b.slice(0, 5)]);
    const { packets, rest } = splitPackets(all);
    expect(packets.map((p) => p.type)).toEqual([2, 3]);
    expect(rest.length).toBe(5);
    const again = splitPackets(new Uint8Array([...rest, ...b.slice(5)]));
    expect(readPublish(again.packets[0]).payload).toContain('11');
  });

  it('mesaj mare (lungime pe 2 octeți)', () => {
    const big = JSON.stringify({ print: { subtask_name: 'x'.repeat(500), gcode_state: 'RUNNING' } });
    const { packets, rest } = splitPackets(publishPacket('t', big));
    expect(rest.length).toBe(0);
    expect(readPublish(packets[0]).payload).toBe(big);
  });
});

describe('starea imprimantei', () => {
  const now = new Date('2026-11-30T12:00:00Z');

  it('combină starea completă cu diferențele', () => {
    const r = mergeReports([
      '{"print":{"gcode_state":"RUNNING","mc_percent":40,"mc_remaining_time":90,"subtask_name":"Vaza.3mf"}}',
      '{"print":{"mc_percent":41}}',
      'nu e json',
      '{"info":{"x":1}}',
    ]);
    expect(r).toMatchObject({ gcode_state: 'RUNNING', mc_percent: 41, mc_remaining_time: 90 });
  });

  it('date exacte de la imprimantă', () => {
    const s = buildStatus({ gcode_state: 'RUNNING', mc_percent: 64, mc_remaining_time: 83, subtask_name: 'Vaza spirala.gcode', layer_num: 210, total_layer_num: 340, nozzle_temper: 219.6, bed_temper: 65 }, true, null, now);
    expect(s).toMatchObject({ stare: 'RUNNING', fisier: 'Vaza spirala', procent: 64, minute_ramase: 83, strat: 210, straturi: 340, exact: true });
  });

  it('fără MQTT: estimare din ultimul print (început + durată)', () => {
    const task = { title: 'Breloc', startTime: '2026-11-30T11:00:00Z', costTime: 2 * 3600, cover: 'https://img' };
    const s = buildStatus({}, true, task, now);
    expect(s).toMatchObject({ stare: 'RUNNING', fisier: 'Breloc', procent: 50, minute_ramase: 60, exact: false, poza: 'https://img' });
  });

  it('print terminat sau imprimantă oprită', () => {
    const done = { title: 'Breloc', startTime: '2026-11-30T08:00:00Z', endTime: '2026-11-30T10:00:00Z', costTime: 7200 };
    expect(buildStatus({}, true, done, now).stare).toBe('IDLE');
    expect(buildStatus({}, false, done, now)).toMatchObject({ stare: 'OFFLINE', procent: null, minute_ramase: null });
  });
});

describe('detalii pentru pagina Imprimantă', () => {
  it('diferențele nu șterg AMS-ul', () => {
    const r = mergeReports([
      JSON.stringify({ print: { gcode_state: 'RUNNING', mc_percent: 5, ams: { tray_now: '0', ams: [{ id: '0', tray: [{ id: '0', tray_type: 'PLA', tray_color: 'FF0000FF', remain: 80 }] }] } } }),
      JSON.stringify({ print: { ams: { tray_now: '1' } } }),
    ]);
    expect(r.ams).toMatchObject({ tray_now: '1', ams: [{ id: '0' }] });
  });

  it('AMS, ventilatoare, viteză, erori', () => {
    const x = buildExtra({
      gcode_state: 'RUNNING',
      nozzle_target_temper: 220,
      bed_target_temper: 65,
      chamber_temper: 0,
      cooling_fan_speed: '15',
      big_fan1_speed: '0',
      big_fan2_speed: '7',
      spd_lvl: 2,
      spd_mag: 100,
      wifi_signal: '-48dBm',
      nozzle_diameter: '0.4',
      nozzle_type: 'stainless_steel',
      lights_report: [{ node: 'chamber_light', mode: 'on' }],
      print_error: 0,
      hms: [{ attr: 0x07000200, code: 0x00020001 }],
      ams: {
        tray_now: '1',
        ams: [{ id: '0', tray: [{ id: '0', tray_type: 'PLA', tray_color: 'FF0000FF', remain: 80 }, { id: '1', tray_type: 'PETG', tray_color: '00FF00FF', remain: -1 }, { id: '2' }] }],
      },
      vt_tray: { id: '254', tray_type: '' },
    })!;
    expect(x).toMatchObject({ tinta_duza: 220, temp_camera: null, vent_piesa: 100, vent_aux: 0, vent_camera: 50, viteza: 2, wifi: '-48dBm', duza: '0.4 mm · stainless steel', lumina: true, eroare: null });
    expect(x.hms).toEqual(['0700_0200_0002_0001']);
    expect(x.ams).toEqual([
      { nume: 'A1', material: 'PLA', culoare: '#FF0000', ramas: 80, activa: false },
      { nume: 'A2', material: 'PETG', culoare: '#00FF00', ramas: null, activa: true },
      { nume: 'A3', material: null, culoare: null, ramas: null, activa: false },
    ]);
    expect(buildExtra({})).toBeNull();
  });

  it('istoric', () => {
    const [a] = buildHistory([
      { id: 9, title: 'Vaza.3mf', startTime: '2026-11-30T08:00:00Z', endTime: '2026-11-30T09:30:00Z', costTime: 3600, weight: 42.5, status: 2, amsDetailMapping: [{ filamentType: 'PLA', sourceColor: 'FFFFFFFF', weight: 42.5 }] },
    ]);
    expect(a).toMatchObject({ id: '9', titlu: 'Vaza', minute: 90, greutate_g: 42.5, stare: 2, filamente: [{ material: 'PLA', culoare: '#FFFFFF', greutate_g: 42.5 }] });
  });
});

describe('afișare', () => {
  it('minute', () => {
    expect(minute(45)).toBe('45 min');
    expect(minute(83)).toBe('1h 23min');
    expect(minute(120)).toBe('2h');
    expect(minute(null)).toBe('—');
  });
  it('stări', () => {
    expect(stareInfo('RUNNING')).toMatchObject({ label: 'Printează', activ: true });
    expect(stareInfo('CEVA').label).toBe('CEVA');
  });
});
