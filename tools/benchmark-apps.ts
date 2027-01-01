// Run with Bun from the repository root after building the compiler and runtime.
// Measure mounted example apps in the same DOM fixture as the component tests.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  FakeDocument,
  byClass,
  byTag,
  click,
  emitApp,
  findElement,
  findElements,
  importModule,
  installDocument,
  installRouterWindow,
  keydown,
} from "../test/component/support";

for (const name of ["todomvc", "kanib"]) {
  const dir = mkdtempSync(join(tmpdir(), "weiv-bench-"));
  try {
    emitApp("test/examples/" + name + "/App.weiv", dir);
    const app = await importModule(join(dir, "bundle.mjs"));
    const mounts: number[] = [];
    const actions: number[] = [];
    for (let i = 0; i < 35; i++) {
      // Let queued teardown work finish between independent mounts.
      await new Promise(resolve => setTimeout(resolve, 0));
      const document = new FakeDocument();
      const target = document.createElement("div");
      document.body.append(target);
      installDocument(document);
      installRouterWindow("/");
      const start = performance.now();
      const handle = app.mount(target, {});
      await Promise.resolve();
      const mounted = performance.now();
      const todo = name === "todomvc";
      const control = todo
        ? findElement(target, byClass("newtodo"))
        : findElements(target, byTag("button")).find(button =>
            button.textContent.includes("Open notifications"),
          );
      if (!control) throw new Error(name + " missing action");
      const title = "Benchmark task " + i;
      const begin = performance.now();
      if (todo) {
        control.value = title;
        keydown(control, "Enter");
      } else {
        click(control);
      }
      await Promise.resolve();
      await Promise.resolve();
      const end = performance.now();
      if (!target.textContent.includes(todo ? title : "unread")) throw new Error(name + " action failed");
      handle.destroy();
      if (i >= 5) {
        mounts.push(mounted - start);
        actions.push(end - begin);
      }
    }
    console.log(name, { mountMs: median(mounts), actionMs: median(actions) });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function median(times: number[]) {
  times.sort((a, b) => a - b);
  const middle = times.length / 2;
  return (times[middle - 1] + times[middle]) / 2;
}
