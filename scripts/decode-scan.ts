// Decode the frames the last scan saved (DATA_DIR/scan-debug) and report what the decoder finds
// in each pass. For tuning the decoder against real camera captures.
//
//   node scripts/decode-scan.ts [scan-debug dir] [decode options as JSON]
//   node scripts/decode-scan.ts data/scan-debug '{"minBitConfidence":0.2}'

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { decodePass, makeScanPlan, type DecodeOptions, type GrayImage } from '../packages/shared/src/index.ts';

const dir = process.argv[2] ?? 'data/scan-debug';
const opts: DecodeOptions = JSON.parse(process.argv[3] ?? '{}');
const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
const entries = readFileSync(join(dir, 'frames.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l) as { k: number; x: number; y: number; w: number; h: number; step: number; gz: boolean; file: string });
const byK = new Map(entries.map((e) => [e.k, e]));

const load = (k: number): GrayImage | null => {
  const e = byK.get(k);
  if (!e) return null;
  let buf = readFileSync(join(dir, e.file));
  if (e.gz) buf = gunzipSync(buf);
  return { width: e.w, height: e.h, data: Float32Array.from(buf) };
};

console.log('camera:', JSON.stringify(meta.camera));
console.log('timing (ms):', (meta.timing ?? []).map((t: { settle: number | null }) => (t.settle === null ? 'none' : Math.round(t.settle))).join(', '), '-> settle', meta.settleMs);
if (meta.error) console.log('error:', meta.error);
if (!meta.plan) process.exit(0);

const plan = makeScanPlan(meta.plan.ledCount, meta.plan.passes);
const perPass = 2 + 2 * plan.totalBits;
let total = 0;
for (let pass = 0; pass < plan.passes; pass++) {
  const base = pass * perPass;
  const off = load(base);
  const on = load(base + 1);
  if (!off || !on) {
    console.log(`pass ${pass}: frames missing`);
    continue;
  }
  const bits = [];
  for (let b = 0; b < plan.totalBits; b++) bits.push({ pos: load(base + 2 + 2 * b)!, neg: load(base + 3 + 2 * b)! });
  const r = decodePass(plan, { pass, off, on, bits }, opts);
  total += r.leds.length;
  const e = byK.get(base)!;
  console.log(`pass ${pass}: ${r.candidates} lit spots, ${r.leds.length} decoded, ${r.rejected} rejected (crop ${e.w}x${e.h} at ${e.x},${e.y}, step ${e.step})`);
}
console.log(`decoded ${total} of ${plan.ledCount}; the phone reported`, JSON.stringify(meta.result ?? null));
