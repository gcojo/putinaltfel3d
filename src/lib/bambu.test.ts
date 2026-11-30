import { describe, expect, it } from 'vitest';
import {
  buildStatus, connectPacket, encodeLength, mergeReports, publishPacket, readPublish, splitPackets, subscribePacket,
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
