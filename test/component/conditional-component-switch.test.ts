import { test } from "bun:test";
import { emitDirectBrowserModule, installJsdom, loadModules } from "./support";

test("switching child components between conditional branches mounts the next child", async () => {
  const modules = await loadModules({
    "ConditionalCases.mjs": emitDirectBrowserModule("test/examples/basic/ConditionalCases.weiv"),
    "ConditionalOverview.mjs": emitDirectBrowserModule("test/examples/basic/ConditionalOverview.weiv"),
    "conditional-component-switch.mjs": emitDirectBrowserModule(
      "test/examples/basic/conditional-component-switch.weiv",
    ),
  });

  const { document, window } = installJsdom();
  const target = document.createElement("div");
  document.body.append(target);
  modules["conditional-component-switch.mjs"].mount(target, {});

  if (target.querySelector('[data-view="overview"]')?.textContent !== "Overview") {
    throw new Error(`Initial child component did not mount: ${target.innerHTML}`);
  }

  target.querySelector("button")?.dispatchEvent(new window.Event("click"));
  await new Promise<void>(resolve => queueMicrotask(resolve));

  if (target.querySelector('[data-view="overview"]')) {
    throw new Error(`Previous child component survived the branch switch: ${target.innerHTML}`);
  }
  if (target.querySelector('[data-view="cases"]')?.textContent !== "Cases") {
    throw new Error(`Next child component did not mount: ${target.innerHTML}`);
  }
});
