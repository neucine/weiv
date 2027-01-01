import { createObservableBox, observable, subscribe } from "./observable.ts";
import { reactiveScheduler } from "./reactive-core.ts";
export { isObservable } from "./observable.ts";
export { bindingObject, bindingIterator } from "./binding.ts";

// Scalar bindings share the scheduler with object graphs and acquire a graph on demand.
export type Box<T> = { value: T };

const classNameDescriptor = Object.getOwnPropertyDescriptor;
const defineClassName = Object.defineProperty;

// Box calls and assignment adapters remove native binding-name inference.
// Run before user static initialization; never replace a user name method/getter.
export function initializeClassName(value: Function, name: string): void {
  const descriptor = classNameDescriptor(value, "name");
  if (
    descriptor?.value === "" &&
    descriptor.configurable === true &&
    descriptor.enumerable === false &&
    descriptor.writable === false
  ) {
    defineClassName(value, "name", { value: name });
  }
}

// Keep native assignment/destructuring in control of GetValue/PutValue timing.
// Creating a target must not read a binding that may still be uninitialized.
export function assignmentTarget<T>(read: () => T, write: (value: T) => unknown): Box<T> {
  return {
    get value() {
      return read();
    },
    set value(value: T) {
      write(value);
    },
  };
}

export function boxAssignmentTarget<T>(box: () => Box<T>): Box<T> {
  return assignmentTarget(
    () => box().value,
    value => {
      box().value = value;
    },
  );
}

// Keep an identifier call's undefined receiver after lowering it to box.value.
// Do not check callability here: arguments must still evaluate before a call to
// a non-callable value throws. Nullish values retain optional-call short circuiting.
export function unbindBoxValue<T>(value: T): T {
  if (value == null) return value;
  return ((...args: unknown[]) =>
    Reflect.apply(value as unknown as (...args: unknown[]) => unknown, undefined, args)) as unknown as T;
}

export function createBox<T>(value: T): Box<T> {
  return createObservableBox(value);
}

// Normalize before a root assignment, so its expression result and subsequent
// reads of the binding refer to the same tracked object. Frozen values go through
// the box's snapshot validation; mutable objects use the graph directly.
export function normalizeBoxValue<T>(value: T): T {
  if (value === null || typeof value !== "object") return value;
  if (Object.isFrozen(value)) return createBox(value).value;
  return observable(value) as T;
}

// One instance lives in each build-generated companion module. Public ESM
// bindings remain in their source module; these slots only publish changes.
// A placeholder box allows cyclic consumers to subscribe before initialization.
export function createModuleState() {
  const boxes = new Map<string, Box<unknown>>();
  function getBox(name: string): Box<unknown> {
    let box = boxes.get(name);
    if (!box) {
      box = createBox<unknown>(undefined);
      boxes.set(name, box);
    }
    return box;
  }
  return {
    getBox,
    getCell: getBox, // Older generated modules use this name.
    publish(name: string, value: unknown) {
      const existing = boxes.get(name);
      if (existing) {
        existing.value = value;
        void existing.value;
      } else boxes.set(name, createBox(value));
    },
  };
}

export function afterModuleWrite<T>(
  module: () => ReturnType<typeof createModuleState>,
  name: string,
  result: T,
  read: () => unknown,
): T {
  // Both lookups occur after the original write expression succeeds. In
  // particular, a throwing RHS must not read a binding or publish a change.
  module().publish(name, read());
  return result;
}

export function initialModuleValue<T>(
  module: ReturnType<typeof createModuleState>,
  name: string,
  value: T,
): T {
  module.publish(name, value);
  return value;
}

// The scope owns subscriptions and a component job, never shared values.
export function createBoxScope<Key>(update: (dirty: ReadonlySet<Key>) => void) {
  const owner = {};
  const registrations = new Set<() => void>();
  const dirty = new Set<Key>();
  let disposed = false;
  const run = () => {
    if (disposed) return;
    const changes = new Set(dirty);
    dirty.clear();
    if (changes.size) update(changes);
  };

  return {
    watch<T>(box: Box<T>, key: Key, active?: () => boolean) {
      if (disposed) throw new Error("Cannot subscribe through a disposed Weiv box scope");
      const unsubscribe = subscribe(box, () => {
        if (disposed) return;
        if (active && !active()) return;
        dirty.add(key);
        reactiveScheduler.queueJob(owner, run);
      });
      const stop = () => {
        unsubscribe();
        registrations.delete(stop);
      };
      registrations.add(stop);
      return stop;
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      reactiveScheduler.cancelJob(owner);
      for (const stop of registrations) stop();
      dirty.clear();
    },
  };
}

// Compatibility for modules emitted before the Box rename.
export {
  boxAssignmentTarget as cellAssignmentTarget,
  createBox as createCell,
  createBoxScope as createCellScope,
  normalizeBoxValue as normalizeCellValue,
  unbindBoxValue as unbindCellValue,
};
