// Run with Node or Bun. For browsers, bundle this module with Bun and load it
// from a script tag. Measurements include notification delivery after each batch.
import { createBox, createBoxScope, boxAssignmentTarget } from "../packages/weiv/src/runtime/box.ts";

async function measure() {
  const start = performance.now();
  const boxes = Array.from({ length: 3000 }, () => createBox(0));
  const created = performance.now();
  const box = boxes[0];
  let updates = 0;
  const scope = createBoxScope(() => updates++);
  scope.watch(box, "value");
  const begin = performance.now();
  for (let i = 0; i < 50000; i++) box.value++;
  await Promise.resolve();
  const burst = performance.now();
  for (let i = 0; i < 5000; i++) {
    boxAssignmentTarget(() => box).value++;
    await Promise.resolve();
  }
  const flushed = performance.now();
  if (updates !== 5001 || box.value !== 55000) throw Error("Unexpected scalar updates");

  box.value = { count: 0 };
  await Promise.resolve();
  const object = box.value;
  const nested = performance.now();
  for (let i = 0; i < 5000; i++) object.count++;
  await Promise.resolve();
  const changed = performance.now();
  if (updates !== 5003 || box.value.count !== 5000) throw Error("Unexpected nested updates");
  box.value = 0;
  await Promise.resolve();
  const reset = performance.now();
  for (let i = 0; i < 50000; i++) box.value++;
  await Promise.resolve();
  const end = performance.now();
  scope.dispose();
  if (updates !== 5005 || box.value !== 50000) throw Error("Unexpected updates after reset");
  return {
    create: created - start,
    batched: burst - begin,
    flushed: flushed - burst,
    nested: changed - nested,
    afterReset: end - reset,
  };
}

const samples = [];
for (let i = 0; i < 14; i++) {
  const result = await measure();
  if (i >= 3) samples.push(result);
}
const medianMs = {};
for (const name of Object.keys(samples[0])) {
  const times = samples.map(sample => sample[name]).sort((a, b) => a - b);
  medianMs[name] = Number(times[5].toFixed(3));
}
console.log(medianMs);
if (typeof document !== "undefined") document.body.textContent = JSON.stringify(medianMs);
