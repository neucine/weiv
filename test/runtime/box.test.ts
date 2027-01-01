import { expect, test } from "bun:test";
import {
  createBox,
  createBoxScope,
  createModuleState,
  afterModuleWrite,
  assignmentTarget,
  boxAssignmentTarget,
} from "../../packages/weiv/src/runtime/box";
import { observable, subscribe } from "../../packages/weiv/src/runtime/observable";

const tick = () => new Promise<void>(resolve => queueMicrotask(resolve));

test("assignment adapters defer reads until GetValue and writes until PutValue", () => {
  const trace: string[] = [];
  const box = createBox(0);
  const target = boxAssignmentTarget(() => {
    trace.push("box");
    return box;
  });
  expect(trace).toEqual([]);
  const source = {
    get count() {
      trace.push("get");
      return 2;
    },
  };
  ({ count: target.value } = source);
  expect(trace).toEqual(["get", "box"]);
  expect(box.value).toBe(2);
  trace.length = 0;
  target.value += (trace.push("rhs"), 3);
  expect(trace).toEqual(["box", "rhs", "box"]);
  expect(box.value).toBe(5);
  const writeOnly = assignmentTarget(
    () => {
      throw Error("read");
    },
    value => {
      trace.push("write-" + value);
    },
  );
  expect((writeOnly.value = 7)).toBe(7);
  expect(() => writeOnly.value++).toThrow("read");
  expect(trace.at(-1)).toBe("write-7");
});

test("module publishers retain subscriptions established before initialization", async () => {
  const module = createModuleState();
  const first = module.getBox("state");
  let updates = 0;
  const scope = createBoxScope(() => {
    updates++;
  });
  scope.watch(first, "state");
  const shared = observable({ count: 0 });
  module.publish("state", shared);
  expect(first).toBe(module.getBox("state"));
  expect(first.value).toBe(shared);
  await tick();
  expect(updates).toBe(1);
  shared.count++;
  await tick();
  expect(updates).toBe(2);
  scope.dispose();
  shared.count++;
  await tick();
  expect(updates).toBe(2);
});

test("successful module writes publish the current binding and retain expression results", async () => {
  const module = createModuleState();
  let value = 0,
    lookups = 0;
  module.publish("value", value);
  const getModule = () => {
    lookups++;
    return module;
  };
  expect(afterModuleWrite(getModule, "value", value++, () => value)).toBe(0);
  expect(module.getBox("value").value).toBe(1);
  expect(lookups).toBe(1);
  expect(() =>
    afterModuleWrite(
      getModule,
      "value",
      (() => {
        throw Error("rhs");
      })(),
      () => value,
    ),
  ).toThrow("rhs");
  expect(lookups).toBe(1);
  await tick();
});

test("scalar boxes batch with object boxes and shared observables in one scope", async () => {
  const count = createBox(0);
  const object = createBox({ label: "first" });
  const shared = observable({ count: 0 });
  const imported = createBox(shared);
  const updates: string[][] = [];
  const scope = createBoxScope<string>(dirty => {
    updates.push([...dirty]);
  });
  scope.watch(count, "count");
  scope.watch(object, "object");
  scope.watch(imported, "shared");
  try {
    expect(imported.value).toBe(shared);
    count.value++;
    count.value++;
    object.value.label = "second";
    shared.count++;
    await tick();
    expect(updates).toHaveLength(1);
    expect(new Set(updates[0])).toEqual(new Set(["count", "object", "shared"]));
    expect(count.value).toBe(2);
  } finally {
    scope.dispose();
  }
});

test("object replacement normalizes new values and detaches old aliases", async () => {
  const box = createBox({ nested: { count: 0 } });
  const old = box.value;
  const oldNested = old.nested;
  let updates = 0;
  const scope = createBoxScope(() => {
    updates++;
  });
  scope.watch(box, "value");
  try {
    box.value = { nested: { count: 10 } };
    await tick();
    expect(updates).toBe(1);
    oldNested.count++;
    await tick();
    expect(updates).toBe(1);
    expect(box.value.nested.count).toBe(10);
    box.value.nested.count++;
    await tick();
    expect(updates).toBe(2);
    expect(box.value.nested.count).toBe(11);
  } finally {
    scope.dispose();
  }
});

test("shared object identity and aliases survive independent box lifetimes", async () => {
  const shared = observable({ count: 0 });
  const a = createBox(shared),
    b = createBox(shared);
  let updatesA = 0,
    updatesB = 0,
    sharedCalls = 0;
  const scopeA = createBoxScope(() => {
    updatesA++;
  });
  const scopeB = createBoxScope(() => {
    updatesB++;
  });
  scopeA.watch(a, "a");
  scopeB.watch(b, "b");
  const off = subscribe(shared, () => {
    sharedCalls++;
  });
  try {
    expect(a.value).toBe(shared);
    expect(b.value).toBe(shared);
    scopeA.dispose();
    shared.count++;
    await tick();
    expect(updatesA).toBe(0);
    expect(updatesB).toBe(1);
    expect(sharedCalls).toBe(1);
  } finally {
    scopeA.dispose();
    scopeB.dispose();
    off();
  }
});

test("shared changes notify a box before its first consumer read", async () => {
  const shared = observable({ count: 0 });
  const box = createBox(shared);
  let calls = 0;
  const scope = createBoxScope(() => {
    calls++;
  });
  scope.watch(box, "value");
  try {
    shared.count++;
    await tick();
    expect(calls).toBe(1);
  } finally {
    scope.dispose();
  }
});

test("disposing after notification cancels a queued scope job", async () => {
  const box = createBox(0);
  let calls = 0;
  const scope = createBoxScope(() => {
    calls++;
  });
  scope.watch(box, "value");
  const off = subscribe(box, () => scope.dispose());
  try {
    box.value++;
    await tick();
    expect(calls).toBe(0);
    expect(() => scope.watch(box, "again")).toThrow("disposed");
    box.value++;
    await tick();
    expect(calls).toBe(0);
  } finally {
    off();
    scope.dispose();
  }
});

test("callback origin, await and detached Promise do not change box notification", async () => {
  const box = createBox(0);
  const seen: number[] = [];
  const scope = createBoxScope(() => {
    seen.push(box.value);
  });
  scope.watch(box, "count");
  try {
    const callback = () => {
      box.value++;
    };
    callback();
    await tick();
    callback();
    await tick();
    void Promise.resolve().then(callback);
    await tick();
    await tick();
    expect(seen).toEqual([1, 2, 3]);
  } finally {
    scope.dispose();
  }
});

test("reentrant scope updates run in a later wave", async () => {
  const box = createBox(0);
  const seen: number[] = [];
  const scope = createBoxScope(() => {
    seen.push(box.value);
    if (box.value === 1) box.value = 2;
  });
  scope.watch(box, "value");
  try {
    box.value = 1;
    await tick();
    await tick();
    expect(seen).toEqual([1, 2]);
  } finally {
    scope.dispose();
  }
});

test("scalar equality, expression values and primitive replacements follow JavaScript", async () => {
  const box = createBox<number | null>(NaN);
  let calls = 0;
  const scope = createBoxScope(() => {
    calls++;
  });
  scope.watch(box, "value");
  try {
    box.value = NaN;
    await tick();
    expect(calls).toBe(0);
    box.value = 0;
    expect(box.value++).toBe(0);
    expect(++box.value).toBe(2);
    box.value = null;
    await tick();
    expect(calls).toBe(1);
    expect(box.value).toBeNull();
  } finally {
    scope.dispose();
  }
});

test("unsupported values fail before initial wrapping or replacement mutates state", async () => {
  const unsupported = [new Map(), new Set(), new Date(), Object.freeze({ n: 0 }), new (class Model {})()];
  for (const value of unsupported) {
    expect(() => createBox(value)).toThrow("Weiv observable state");
    expect(() => observable({ nested: value })).toThrow("Weiv observable state");
  }
  let getterCalls = 0;
  expect(() =>
    createBox({
      get value() {
        getterCalls++;
        return 1;
      },
    }),
  ).toThrow("data properties");
  expect(getterCalls).toBe(0);
  const box = createBox<any>({ count: 0 });
  const old = box.value;
  let calls = 0;
  const scope = createBoxScope(() => {
    calls++;
  });
  scope.watch(box, "value");
  try {
    expect(() => {
      box.value = new Map();
    }).toThrow("plain objects");
    expect(box.value).toBe(old);
    await tick();
    expect(calls).toBe(0);
    old.count++;
    await tick();
    expect(calls).toBe(1);
    expect(() => {
      old.bad = new Date();
    }).toThrow("plain objects");
    expect("bad" in old).toBe(false);
  } finally {
    scope.dispose();
  }
});

test("box construction supports cyclic records and arrays", async () => {
  const record: any = { items: [] };
  record.self = record;
  const box = createBox(record);
  let calls = 0;
  const scope = createBoxScope(() => {
    calls++;
  });
  scope.watch(box, "value");
  try {
    expect(box.value.self).toBe(box.value);
    box.value.items.push({ count: 1 });
    await tick();
    expect(calls).toBe(1);
    box.value.items[0].count++;
    await tick();
    expect(calls).toBe(2);
  } finally {
    scope.dispose();
  }
});

test("shared values do not retain disposed component boxes", () => {
  const source = `
    import { createBox, createBoxScope } from "./packages/weiv/src/runtime/box.ts";
    import { observable } from "./packages/weiv/src/runtime/observable.ts";
    const shared = observable({ count: 0 });
    function construct() {
      const box = createBox(shared);
      const scope = createBoxScope(() => {});
      scope.watch(box, "value");
      scope.dispose();
      return new WeakRef(box);
    }
    const ref = construct();
    await new Promise(resolve => setTimeout(resolve, 0));
    Bun.gc(true);
    if (ref.deref() !== undefined) throw new Error("Shared state retained disposed box");
    shared.count++;
    await Promise.resolve();
    console.log("released");
  `;
  const result = Bun.spawnSync([process.execPath, "--eval", source], { cwd: process.cwd() });
  expect(new TextDecoder().decode(result.stderr)).toBe("");
  expect(result.exitCode).toBe(0);
  expect(new TextDecoder().decode(result.stdout).trim()).toBe("released");
});

test("explicit snapshots stay immutable and can be replaced in boxes", async () => {
  const { snapshot } = await import("../../packages/weiv/src/runtime/observable");
  const source = observable({ nested: { count: 1 } });
  const captured = snapshot(source);
  const box = createBox(captured);
  let calls = 0;
  const scope = createBoxScope(() => {
    calls++;
  });
  scope.watch(box, "value");
  try {
    expect(box.value).toBe(captured);
    expect(box.value.nested).toBe(captured.nested);
    expect(Object.isFrozen(box.value.nested)).toBe(true);
    source.nested.count = 2;
    await tick();
    expect(box.value.nested.count).toBe(1);
    expect(calls).toBe(0);
    box.value = snapshot(source);
    await tick();
    expect(box.value.nested.count).toBe(2);
    expect(calls).toBe(1);
    expect(() => observable(captured)).toThrow("snapshot");
  } finally {
    scope.dispose();
  }
});

test("scalar boxes retain subscriptions across object assignments and detach old aliases", async () => {
  const box = createBox<number | { count: number }>(0);
  const raw = { count: 0 };
  const shared = observable(raw);
  const changes: string[][] = [];
  const stop = subscribe(box, paths => changes.push(Array.from(paths ?? [])));
  try {
    box.value = 1;
    box.value = raw;
    shared.count++;
    await tick();
    expect(box.value).toBe(shared);
    expect(changes).toEqual([["value", "value.count"]]);

    box.value = raw;
    expect(() => Reflect.set(box, "value", new Date())).toThrow();
    await tick();
    expect(changes).toHaveLength(1);
    shared.count++;
    await tick();
    expect(changes[1]).toEqual(["value.count"]);

    box.value = 2;
    await tick();
    shared.count++;
    await tick();
    expect(changes).toEqual([["value", "value.count"], ["value.count"], ["value"]]);
  } finally {
    stop();
  }
});

test("embedding a queued scalar preserves delivery order and existing subscriptions", async () => {
  const box = createBox(0);
  const other = createBox(0);
  const events: string[] = [];
  const stop = subscribe(box, () => events.push("box"));
  const stopOther = subscribe(other, () => events.push("other"));
  box.value++;
  other.value++;
  const parent = observable({ box });
  const stopParent = subscribe(parent, paths => events.push(...(paths ?? [])));
  try {
    expect(parent.box).toBe(box);
    box.value++;
    await tick();
    expect(events).toEqual(["box", "other", "box.value"]);
    stop();
    parent.box.value++;
    await tick();
    expect(events).toEqual(["box", "other", "box.value", "box.value"]);
  } finally {
    stop();
    stopOther();
    stopParent();
  }
});

test("object boxes release their graph after reset and can reattach during delivery", async () => {
  const { scalarSubscriptions } = await import("../../packages/weiv/src/runtime/reactive-core");
  const first = observable({ count: 0 });
  const second = observable({ count: 0 });
  const box = createBox<number | typeof first>(first);
  const changes: string[][] = [];
  const stop = subscribe(box, paths => {
    changes.push(Array.from(paths ?? []));
    if (changes.length === 1) box.value = second;
  });
  try {
    first.count++;
    box.value = 0;
    await tick();
    await tick();
    expect(changes).toEqual([["value.count", "value"], ["value"]]);
    second.count++;
    await tick();
    expect(changes[2]).toEqual(["value.count"]);
    box.value = 1;
    await tick();
    expect(scalarSubscriptions.has(box)).toBe(true);
    first.count++;
    second.count++;
    await tick();
    expect(changes).toHaveLength(4);
    box.value = 2;
    box.value = 3;
    await tick();
    expect(changes[4]).toEqual(["value"]);
  } finally {
    stop();
  }
});

test("a captured scalar listener stays cancelled when another box resubscribes it", async () => {
  const first = createBox(0);
  const second = createBox(0);
  let calls = 0;
  const listener = () => calls++;
  let stopSecond = subscribe(second, listener);
  const stopFirst = subscribe(first, () => {
    stopSecond();
    stopSecond = subscribe(second, listener);
  });
  try {
    first.value++;
    second.value++;
    await tick();
    expect(calls).toBe(0);
    second.value++;
    await tick();
    expect(calls).toBe(1);
  } finally {
    stopFirst();
    stopSecond();
  }
});
