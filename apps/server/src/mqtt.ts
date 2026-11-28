// Home Assistant integration over MQTT discovery. No custom Home Assistant code needed:
// HA creates the entities from the retained config messages below.
//
// Entities: House lights (light, brightness), one light per roofline, Look (select over looks
// and playlists), Follow schedule (switch), Current look (sensor), and one switch per schedule
// trigger (e.g. "Game day").

import mqtt, { type MqttClient } from 'mqtt';
import type { Engine } from './engine.ts';
import type { Logger } from './log.ts';
import type { TargetRef } from '@roofline/shared';

export interface MqttBridgeOptions {
  url: string;
  prefix?: string;
  discoveryPrefix?: string;
  engine: Engine;
  log: Logger;
  /** Override for tests. */
  client?: MqttClient;
}

export interface MqttBridge {
  client: MqttClient;
  publishAll(): void;
  close(): Promise<void>;
}

/** Broker URL without credentials, for logs. */
export function redactUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.host}`;
  } catch {
    return '(invalid MQTT URL)';
  }
}

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'x';

export function selectOptions(engine: Engine): Array<{ label: string; target: TargetRef }> {
  const used = new Map<string, number>();
  const label = (name: string) => {
    const n = (used.get(name) ?? 0) + 1;
    used.set(name, n);
    return n === 1 ? name : `${name} (${n})`;
  };
  return [
    ...engine.db.listLooks().map((l) => ({ label: label(l.name), target: { kind: 'look', id: l.id } as TargetRef })),
    ...engine.db.listPlaylists().map((p) => ({ label: label(`${p.name} (playlist)`), target: { kind: 'playlist', id: p.id } as TargetRef })),
  ];
}

export function startMqttBridge(opts: MqttBridgeOptions): MqttBridge {
  const { engine, log } = opts;
  const base = opts.prefix ?? 'roofline';
  const disc = opts.discoveryPrefix ?? 'homeassistant';
  const avail = `${base}/status`;
  const client =
    opts.client ??
    mqtt.connect(opts.url, {
      clientId: `roofline-${Math.random().toString(16).slice(2, 8)}`,
      will: { topic: avail, payload: Buffer.from('offline'), retain: true, qos: 1 },
      reconnectPeriod: 5000,
    });
  const device = {
    identifiers: ['roofline_main'],
    name: 'Roofline',
    manufacturer: 'Roofline',
    model: 'Companion app for WLED',
  };
  const common = { availability_topic: avail, device };
  let publishedConfigs = new Set<string>();
  let lastState = '';

  const pub = (topic: string, payload: unknown, retain = true) =>
    client.publish(topic, typeof payload === 'string' ? payload : JSON.stringify(payload), { retain, qos: 1 });

  function triggers(): string[] {
    const names = new Set<string>();
    for (const r of engine.db.listRules()) if (r.match.kind === 'trigger') names.add(r.match.name);
    return [...names];
  }

  function publishConfigs() {
    const next = new Set<string>();
    const cfg = (component: string, objectId: string, body: Record<string, unknown>) => {
      const topic = `${disc}/${component}/roofline/${objectId}/config`;
      next.add(topic);
      pub(topic, { ...common, unique_id: `roofline_${objectId}`, default_entity_id: `${component}.roofline_${objectId}`, ...body });
    };
    cfg('light', 'house', {
      name: 'House lights',
      schema: 'json',
      command_topic: `${base}/house/set`,
      state_topic: `${base}/house/state`,
      brightness: true,
      brightness_scale: 100,
      supported_color_modes: ['brightness'],
    });
    for (const r of engine.db.listRooflines()) {
      cfg('light', `${slug(r.id)}_roofline`, {
        name: `${r.name} roofline`,
        schema: 'json',
        command_topic: `${base}/roofline/${r.id}/set`,
        state_topic: `${base}/roofline/${r.id}/state`,
        supported_color_modes: ['onoff'],
      });
    }
    cfg('select', 'look', {
      name: 'Look',
      command_topic: `${base}/look/set`,
      state_topic: `${base}/look/state`,
      options: selectOptions(engine).map((o) => o.label),
      icon: 'mdi:palette',
    });
    cfg('switch', 'follow_schedule', {
      name: 'Follow schedule',
      command_topic: `${base}/follow/set`,
      state_topic: `${base}/follow/state`,
      icon: 'mdi:calendar-clock',
    });
    cfg('sensor', 'current_look', { name: 'Current look', state_topic: `${base}/current/state`, icon: 'mdi:home-lightbulb' });
    for (const t of triggers()) {
      cfg('switch', `trigger_${slug(t)}`, {
        name: t.replace(/-/g, ' ').replace(/^\w/, (c) => c.toUpperCase()),
        command_topic: `${base}/trigger/${t}/set`,
        state_topic: `${base}/trigger/${t}/state`,
        icon: 'mdi:calendar-star',
      });
    }
    // Remove entities that no longer exist (deleted roofline or trigger), so none go stale.
    for (const old of publishedConfigs) if (!next.has(old)) pub(old, '');
    publishedConfigs = next;
  }

  /** Select option for what shows now (null if it is not one of the options), and a display name. */
  function current(): { option: string | null; name: string } {
    const snap = engine.snapshot();
    const first = [...snap.rooflines].sort((a, b) => a.order - b.order)[0];
    const showing = first ? snap.showing[first.id] : undefined;
    const opt = selectOptions(engine).find((o) => showing?.target && o.target.kind === showing.target.kind && o.target.id === showing.target.id);
    const look = snap.looks.find((l) => l.id === showing?.lookId);
    if (!snap.lightsOn) return { option: opt?.label ?? null, name: 'Off' };
    return { option: opt?.label ?? null, name: opt?.label ?? look?.name ?? 'Nothing' };
  }

  function publishState() {
    const snap = engine.snapshot();
    const rt = snap.runtime;
    const state = {
      house: { state: snap.lightsOn ? 'ON' : 'OFF', brightness: rt.brightness },
      rooflines: snap.rooflines.map((r) => ({ id: r.id, on: snap.lightsOn && !(rt.dark ?? []).includes(r.id) })),
      look: current(),
      follow: rt.manual ? 'OFF' : 'ON',
      triggers: triggers().map((t) => ({ t, on: rt.triggers.includes(t) })),
    };
    const key = JSON.stringify(state);
    if (key === lastState) return;
    lastState = key;
    pub(`${base}/house/state`, state.house);
    for (const r of state.rooflines) pub(`${base}/roofline/${r.id}/state`, { state: r.on ? 'ON' : 'OFF' });
    // A select's state must be one of its options; the sensor can show anything.
    if (state.look.option) pub(`${base}/look/state`, state.look.option);
    pub(`${base}/current/state`, state.look.name);
    pub(`${base}/follow/state`, state.follow);
    for (const t of state.triggers) pub(`${base}/trigger/${t.t}/state`, t.on ? 'ON' : 'OFF');
  }

  let lastConfigKey = '';
  function publishAll(force = false) {
    if (!client.connected) return;
    const snap = engine.snapshot();
    const configKey = JSON.stringify([snap.rooflines.map((r) => [r.id, r.name]), selectOptions(engine).map((o) => o.label), triggers()]);
    if (force || configKey !== lastConfigKey) {
      lastConfigKey = configKey;
      publishConfigs();
      lastState = '';
    }
    publishState();
  }

  async function handle(topic: string, payload: string) {
    log.info(`MQTT ${topic} ${payload}`);
    const parseOn = () => {
      try {
        const j = JSON.parse(payload);
        return { on: j.state === 'ON', brightness: typeof j.brightness === 'number' ? j.brightness : undefined };
      } catch {
        return { on: payload.toUpperCase() === 'ON', brightness: undefined };
      }
    };
    if (topic === `${base}/house/set`) {
      const { on, brightness } = parseOn();
      if (brightness !== undefined) await engine.setBrightness(brightness);
      await engine.setPower(on);
    } else if (topic.startsWith(`${base}/roofline/`) && topic.endsWith('/set')) {
      const id = topic.slice(`${base}/roofline/`.length, -'/set'.length);
      await engine.setRooflineDark(id, !parseOn().on);
    } else if (topic === `${base}/look/set`) {
      const opt = selectOptions(engine).find((o) => o.label === payload);
      if (opt) await engine.show(opt.target);
      else log.warn(`MQTT: no look or playlist called "${payload}"`);
    } else if (topic === `${base}/follow/set`) {
      if (payload.toUpperCase() === 'ON') await engine.followSchedule();
      else await engine.holdCurrent();
    } else if (topic.startsWith(`${base}/trigger/`) && topic.endsWith('/set')) {
      const name = topic.slice(`${base}/trigger/`.length, -'/set'.length);
      await engine.setTrigger(name, payload.toUpperCase() === 'ON');
    }
  }

  engine.mqtt = { configured: true, connected: false };
  const setConnected = (c: boolean) => {
    if (engine.mqtt.connected !== c) {
      engine.mqtt = { configured: true, connected: c };
      engine.emit('change');
    }
  };
  client.on('close', () => setConnected(false));
  client.on('connect', () => {
    setConnected(true);
    log.info(`MQTT connected to ${redactUrl(opts.url)}`);
    pub(avail, 'online');
    publishAll(true);
    // Retained configs from a previous run that no longer exist (removed while we were down) are cleared.
    client.subscribe([`${base}/+/set`, `${base}/roofline/+/set`, `${base}/trigger/+/set`, `${disc}/status`, `${disc}/+/roofline/+/config`]);
  });
  client.on('message', (topic, buf) => {
    const payload = buf.toString('utf8');
    if (topic.startsWith(`${disc}/`) && topic.endsWith('/config')) {
      if (payload && publishedConfigs.size > 0 && !publishedConfigs.has(topic)) {
        log.info(`MQTT: removing stale Home Assistant entity ${topic}`);
        pub(topic, '');
      }
      return;
    }
    // Home Assistant restarted: send discovery again.
    if (topic === `${disc}/status`) {
      if (payload === 'online') publishAll(true);
      return;
    }
    handle(topic, payload).catch((e) => log.warn(`MQTT command failed: ${(e as Error).message}`));
  });
  client.on('error', (e) => log.warn(`MQTT error: ${e.message}`));
  engine.on('change', () => publishAll());

  return {
    client,
    publishAll: () => publishAll(true),
    async close() {
      if (client.connected) await client.publishAsync(avail, 'offline', { retain: true, qos: 1 }).catch(() => {});
      await client.endAsync();
    },
  };
}
