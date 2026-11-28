import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:net';
import mqtt, { type MqttClient } from 'mqtt';
import { Aedes } from 'aedes';
import { startTestApp, until } from './helpers.ts';
import { redactUrl } from '../src/mqtt.ts';

type App = Awaited<ReturnType<typeof startTestApp>>;
let broker: Aedes;
let server: Server;
let url: string;
let t: App;
let ha: MqttClient;
const retained = new Map<string, string>();

beforeEach(async () => {
  broker = await Aedes.createBroker();
  server = createServer(broker.handle);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  url = `mqtt://127.0.0.1:${(server.address() as { port: number }).port}`;
  retained.clear();
  // A stand-in for Home Assistant: records discovery and state messages.
  ha = mqtt.connect(url);
  await new Promise<void>((r) => ha.on('connect', () => r()));
  ha.on('message', (topic, payload) => retained.set(topic, payload.toString()));
  await ha.subscribeAsync(['homeassistant/#', 'roofline/#']);
  t = await startTestApp({ mqttUrl: url });
});

afterEach(async () => {
  await t.close();
  await ha.endAsync();
  await new Promise<void>((r) => broker.close(() => r()));
  await new Promise<void>((r) => server.close(() => r()));
});

const config = (component: string, id: string) => {
  const raw = retained.get(`homeassistant/${component}/roofline/${id}/config`);
  return raw ? JSON.parse(raw) : null;
};

describe('Home Assistant over MQTT', () => {
  it('publishes discovery for every entity', async () => {
    await until(() => !!config('select', 'look'));
    expect(config('light', 'house')).toMatchObject({ name: 'House lights', brightness: true });
    expect(config('light', 'upper_roofline')).toMatchObject({ name: 'Upper roofline' });
    expect(config('light', 'lower_roofline')).toMatchObject({ name: 'Lower roofline' });
    expect(config('switch', 'follow_schedule')).toBeTruthy();
    expect(config('sensor', 'current_look')).toBeTruthy();
    expect(config('switch', 'trigger_game_day')).toMatchObject({ name: 'Game day' });
    expect(config('select', 'look').options).toContain('Candy cane over warm white');
    expect(config('select', 'look').options).toContain('Fall rotation (playlist)');
    expect(retained.get('roofline/status')).toBe('online');
    expect(t.engine.snapshot().mqtt).toEqual({ configured: true, connected: true });
  });

  it('picking a look from Home Assistant is a manual pick, and Follow schedule returns', async () => {
    await until(() => !!config('select', 'look'));
    ha.publish('roofline/look/set', 'Harvest');
    await until(() => t.mockState().on === true && t.mockState().seg[0].fx === 80);
    expect(t.engine.snapshot().runtime.manual).not.toBeNull();
    await until(() => retained.get('roofline/look/state') === 'Harvest');
    expect(retained.get('roofline/follow/state')).toBe('OFF');
    ha.publish('roofline/follow/set', 'ON');
    await until(() => t.engine.snapshot().runtime.manual === null);
    await until(() => retained.get('roofline/follow/state') === 'ON');
  });

  it('turns the house and single rooflines on and off', async () => {
    await until(() => !!config('light', 'house'));
    ha.publish('roofline/house/set', JSON.stringify({ state: 'ON', brightness: 40 }));
    await until(() => t.mockState().on === true);
    expect(t.engine.snapshot().runtime.brightness).toBe(40);
    ha.publish('roofline/roofline/lower/set', JSON.stringify({ state: 'OFF' }));
    await until(() => t.mockState().seg[0].on === false);
    expect(t.mockState().seg[1].on).toBe(true);
    ha.publish('roofline/house/set', JSON.stringify({ state: 'OFF' }));
    await until(() => t.mockState().on === false);
    await until(() => JSON.parse(retained.get('roofline/house/state') ?? '{}').state === 'OFF');
  });

  it('flips a schedule trigger', async () => {
    await until(() => !!config('switch', 'trigger_game_day'));
    ha.publish('roofline/trigger/game-day/set', 'ON');
    await until(() => t.engine.snapshot().runtime.triggers.includes('game-day'));
    expect(t.engine.snapshot().schedule.ruleId).toBe('game-day');
  });

  it('updates the look list when a look is renamed, without stale entities', async () => {
    await until(() => !!config('select', 'look'));
    const look = t.engine.snapshot().looks.find((l) => l.id === 'harvest')!;
    await t.api('POST', '/api/looks', { ...look, name: 'Autumn' });
    await until(() => config('select', 'look').options.includes('Autumn'));
    expect(config('select', 'look').options).not.toContain('Harvest');
  });

  it('removes entities left over from a previous run', async () => {
    await until(() => !!config('select', 'look'));
    const stale = 'homeassistant/light/roofline/garage_roofline/config';
    ha.publish(stale, JSON.stringify({ name: 'Garage roofline' }), { retain: true });
    await until(() => retained.get(stale) === '');
  });

  it('keeps the select state to valid options and reports the current look separately', async () => {
    await until(() => retained.has('roofline/current/state'));
    expect(retained.get('roofline/current/state')).toBe('Off');
  });

  it('never logs broker credentials', () => {
    expect(redactUrl('mqtt://ha:secret@broker.local:1883')).toBe('mqtt://broker.local:1883');
  });
});
