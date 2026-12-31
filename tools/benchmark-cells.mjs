// Run with Node or Bun. For browsers, bundle this module with Bun and load it
// from a script tag. Measurements include notification delivery after each batch.
import { createCell, createCellScope, cellAssignmentTarget } from "../packages/weiv/src/runtime/cell.ts";

async function measure() {
  const start = performance.now();
  const cells = Array.from({ length: 3000 }, () => createCell(0));
  const created = performance.now();
  const cell = cells[0];
  let updates = 0;
  const scope = createCellScope(() => updates++);
  scope.watch(cell, "value");
  const begin = performance.now();
  for (let i = 0; i < 50000; i++) cell.value++;
  await Promise.resolve();
  const burst = performance.now();
  for (let i = 0; i < 5000; i++) {
    cellAssignmentTarget(() => cell).value++;
    await Promise.resolve();
  }
  const flushed = performance.now();
  if (updates !== 5001 || cell.value !== 55000) throw Error("Unexpected scalar updates");

  cell.value = { count: 0 };
  await Promise.resolve();
  const object = cell.value;
  const nested = performance.now();
  for (let i = 0; i < 5000; i++) object.count++;
  await Promise.resolve();
  const changed = performance.now();
  if (updates !== 5003 || cell.value.count !== 5000) throw Error("Unexpected nested updates");
  cell.value = 0;
  await Promise.resolve();
  const reset = performance.now();
  for (let i = 0; i < 50000; i++) cell.value++;
  await Promise.resolve();
  const end = performance.now();
  scope.dispose();
  if (updates !== 5005 || cell.value !== 50000) throw Error("Unexpected updates after reset");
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
