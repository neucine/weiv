import {
  captureListeners,
  type Listener,
  reactiveScheduler,
  registerListener,
  ScalarSubscriptions,
  scalarSubscriptions,
  sharedRuntime,
} from "./reactive-core.ts";

type RootState = {
  owner?: ScalarSubscriptions;
  pending: Map<NodeState, Set<string> | null>;
};

type NodeState = {
  root: RootState;
  target: object;
  proxy: object;
  listeners: Set<Listener>;
  parents: Map<WeakRef<NodeState>, Set<PropertyKey>>;
  parentRefs: WeakMap<NodeState, WeakRef<NodeState>>;
};

// Scalar-only bundles can discard the entire graph, including its registry.
function initializeGraph() {
  const WEIV_OBSERVABLE = Symbol.for("weiv.observable");
  const registry = sharedRuntime("weiv.reactivity.observable.v1", () => ({
    rawToNode: new WeakMap<object, NodeState>(),
    proxyToNode: new WeakMap<object, NodeState>(),
    snapshots: new WeakSet<object>(),
  }));
  return { ...registry, brand: WEIV_OBSERVABLE };
}

let registry: ReturnType<typeof initializeGraph> | undefined;
function graph() {
  return (registry ??= initializeGraph());
}

function isObject(value: unknown): value is object {
  return typeof value === "object" && value !== null;
}

function validateObservableValue(value: unknown, seen = new WeakSet<object>()) {
  if (
    !isObject(value) ||
    graph().snapshots.has(value) ||
    seen.has(value) ||
    graph().rawToNode.has(value) ||
    graph().proxyToNode.has(value)
  )
    return;
  if (getObservableNode(value)) return;
  seen.add(value);
  const prototype = Object.getPrototypeOf(value);
  if (
    prototype !== Object.prototype &&
    prototype !== null &&
    !(Array.isArray(value) && prototype === Array.prototype)
  ) {
    throw new TypeError(
      "Weiv observable state supports only plain objects and arrays; adapt native or class values into plain data",
    );
  }
  if (!Object.isExtensible(value)) {
    throw new TypeError("Weiv observable state requires extensible objects and arrays");
  }
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Reflect.getOwnPropertyDescriptor(value, key)!;
    if (!("value" in descriptor) || !descriptor.writable) {
      throw new TypeError(
        "Weiv observable state requires writable data properties; accessors and read-only properties are unsupported",
      );
    }
    validateObservableValue(descriptor.value, seen);
  }
}

function defineObservableBrand(target: object, node: NodeState) {
  Object.defineProperty(target, graph().brand, {
    value: node,
    enumerable: false,
    configurable: node.root.owner !== undefined && target === node.proxy,
    writable: false,
  });
}

function getObservableNode(value: unknown): NodeState | undefined {
  if (!isObject(value)) return undefined;
  const direct = graph().proxyToNode.get(value) ?? graph().rawToNode.get(value);
  if (direct) return direct;
  const scalar = scalarSubscriptions.get(value);
  if (scalar) return promoteCell(value, scalar);
  if (Reflect.get(value, graph().brand) != null) {
    throw new TypeError(
      "Incompatible Weiv observable runtime or realm; use one compatible runtime or snapshot() to transfer read-only data",
    );
  }
  return undefined;
}

function unwrapValue<T>(value: T): T {
  if (!isObject(value)) return value;
  const node = getObservableNode(value);
  return (node?.target ?? value) as T;
}

function scheduleFlush(root: RootState) {
  reactiveScheduler.notify(root.owner ?? root, () => {
    const deliveries = Array.from(root.pending, ([node, paths]) => {
      if (root.owner && node.proxy === node.target) releaseScalarGraph(node, root.owner);
      return captureListeners(node.listeners, paths);
    });
    root.pending.clear();
    return () => {
      const errors: unknown[] = [];
      for (const deliver of deliveries) deliver(errors);
      if (errors.length) throw new AggregateError(errors, "Weiv observable subscribers failed");
    };
  });
}

function linkParent(child: NodeState, parent: NodeState, key: PropertyKey) {
  let reference = child.parentRefs.get(parent);
  if (!reference) {
    reference = new WeakRef(parent);
    child.parentRefs.set(parent, reference);
  }
  let keys = child.parents.get(reference);
  if (!keys) child.parents.set(reference, (keys = new Set()));
  keys.add(key);
}

function unlinkParent(child: NodeState, parent: NodeState, key: PropertyKey) {
  const reference = child.parentRefs.get(parent);
  if (!reference) return;
  const keys = child.parents.get(reference);
  keys?.delete(key);
  if (keys?.size === 0) {
    child.parents.delete(reference);
    child.parentRefs.delete(parent);
  }
}

function unlinkRemovedChildren(previous: unknown, next: unknown, parent: NodeState, key: PropertyKey) {
  if (!isObject(previous)) return;
  if (Object.is(unwrapValue(previous), unwrapValue(next))) return;

  const previousNode = graph().rawToNode.get(previous) ?? graph().proxyToNode.get(previous);
  if (!previousNode) return;

  unlinkParent(previousNode, parent, key);
}

function recordChange(node: NodeState, path: string | null) {
  const pending = node.root.pending;
  const existing = pending.get(node);
  if (!pending.has(node)) {
    pending.set(node, path === null ? null : new Set([path]));
  } else if (path === null) {
    pending.set(node, null);
  } else {
    existing?.add(path);
  }
}

type ChangePath = {
  node: NodeState;
  path: string | null;
  child?: ChangePath;
};

function containsNode(path: ChangePath | undefined, node: NodeState) {
  while (path) {
    if (path.node === node) return true;
    path = path.child;
  }
  return false;
}

function markChanged(node: NodeState, key: PropertyKey) {
  const path = typeof key === "symbol" ? null : String(key);
  if (!node.parents.size) {
    recordChange(node, path);
    scheduleFlush(node.root);
    return;
  }

  // Share the path prefix across aliases. Cycle detection must stay local to
  // each path so two keys pointing to the same child both reach subscribers.
  let otherRoots: Set<RootState> | undefined;
  const queue: ChangePath[] = [{ node, path }];
  while (queue.length) {
    const current = queue.pop()!;
    recordChange(current.node, current.path);
    for (const [reference, keys] of current.node.parents) {
      const parent = reference.deref();
      if (!parent) {
        current.node.parents.delete(reference);
        continue;
      }
      if (containsNode(current, parent)) {
        parent.root.pending.set(parent, null);
        continue;
      }
      for (const parentKey of keys) {
        queue.push({
          node: parent,
          path:
            current.path === null || typeof parentKey === "symbol" ? null : `${parentKey}.${current.path}`,
          child: current,
        });
      }
    }
    if (current.node.root !== node.root) (otherRoots ??= new Set()).add(current.node.root);
  }
  scheduleFlush(node.root);
  if (otherRoots) for (const root of otherRoots) scheduleFlush(root);
}

function createNode(target: object, root: RootState, listeners = new Set<Listener>()): NodeState {
  return {
    root,
    target,
    proxy: undefined as unknown as object,
    listeners,
    parents: new Map(),
    parentRefs: new WeakMap(),
  };
}

// Reuse the scheduler key and registrations so a queued scalar change and
// nested writes in the same turn are delivered together, in the original order.
function promoteCell(cell: object, scalar: ScalarSubscriptions): NodeState {
  const node = createNode(cell, { pending: new Map(), owner: scalar }, scalar.listeners);
  node.proxy = cell;

  defineObservableBrand(cell, node);
  graph().proxyToNode.set(cell, node);
  scalarSubscriptions.delete(cell);
  if (scalar.pending) {
    scalar.pending = false;
    recordChange(node, "value");
    scheduleFlush(node.root);
  }
  return node;
}

// Detach only after capturing this wave's paths. An embedded cell still
// needs its graph to propagate future writes to its parents.
function releaseScalarGraph(node: NodeState, scalar: ScalarSubscriptions) {
  const cell = node.target as { value: unknown };
  if (node.parents.size || isObject(cell.value)) return;
  if (!Reflect.deleteProperty(cell, graph().brand)) return;
  graph().proxyToNode.delete(cell);
  scalarSubscriptions.set(cell, scalar);
  node.root.owner = undefined;
}

export function createObservableCell<T>(initial: T): { value: T } {
  let current = initial;
  const scalar = new ScalarSubscriptions();
  const cell = {
    get value() {
      return current;
    },
    set value(next: T) {
      if (Object.is(current, next)) return;
      if (!isObject(next) && scalarSubscriptions.has(cell)) {
        current = next;
        scalar.notify();
        return;
      }
      validateObservableValue(next);
      const node = getObservableNode(cell)!;
      if (isObject(next) && !graph().snapshots.has(next)) {
        next = ensureObservableNode(next, node.root, node, "value").proxy as T;
        if (Object.is(current, next)) return;
      }
      unlinkRemovedChildren(current, next, node, "value");
      current = next;
      markChanged(node, "value");
    },
  };
  scalarSubscriptions.set(cell, scalar);
  if (isObject(initial) && !graph().snapshots.has(initial)) {
    validateObservableValue(initial);
    const node = promoteCell(cell, scalar);
    current = ensureObservableNode(initial, node.root, node, "value").proxy as T;
  }
  return cell;
}

function ensureObservableNode(
  target: object,
  root: RootState,
  parent: NodeState | null,
  key?: PropertyKey,
): NodeState {
  const existing = graph().rawToNode.get(target) ?? graph().proxyToNode.get(target);
  if (existing) {
    if (parent && key !== undefined) linkParent(existing, parent, key);
    return existing;
  }

  const node = createNode(target, root);
  if (parent && key !== undefined) linkParent(node, parent, key);

  const proxy = new Proxy(target, {
    get(currentTarget, prop, receiver) {
      const value = Reflect.get(currentTarget, prop, receiver);
      if (prop === graph().brand) return value;
      if (!isObject(value) || graph().snapshots.has(value)) return value;
      return ensureObservableNode(value, root, node, prop).proxy;
    },

    set(currentTarget, prop, value, receiver) {
      // An existing writable scalar slot has no child edges to update. Write
      // directly to avoid re-entering both descriptor traps on this proxy.
      if (
        receiver === node.proxy &&
        !isObject(value) &&
        !(prop === "length" && Array.isArray(currentTarget))
      ) {
        const previous = Reflect.getOwnPropertyDescriptor(currentTarget, prop);
        if (previous?.writable && !isObject(previous.value)) {
          const updated = Reflect.set(currentTarget, prop, value);
          if (updated && !Object.is(previous.value, value)) markChanged(node, prop);
          return updated;
        }
      }
      // Ordinary receiver semantics delegate a write back through defineProperty
      // when this proxy receives it. Another receiver must keep its own identity
      // and validation rules, and must not dirty this target.
      return Reflect.set(currentTarget, prop, value, receiver);
    },

    getOwnPropertyDescriptor(currentTarget, prop) {
      const descriptor = Reflect.getOwnPropertyDescriptor(currentTarget, prop);
      if (
        descriptor &&
        prop !== graph().brand &&
        isObject(descriptor.value) &&
        !graph().snapshots.has(descriptor.value)
      ) {
        descriptor.value = ensureObservableNode(descriptor.value, root, node, prop).proxy;
      }
      return descriptor;
    },

    defineProperty(currentTarget, prop, descriptor) {
      const previous = Reflect.getOwnPropertyDescriptor(currentTarget, prop);
      if (
        "get" in descriptor ||
        "set" in descriptor ||
        !(descriptor.writable ?? previous?.writable ?? false)
      ) {
        throw new TypeError(
          "Weiv observable state requires writable data properties; use snapshot() for immutable views",
        );
      }
      const normalized = { ...descriptor };
      if ("value" in descriptor) {
        if (Array.isArray(currentTarget) && prop === "length") {
          // Length stores a number, not the coercion input. Let the engine
          // perform its native conversions before capturing removed children:
          // valueOf may itself insert new children that must later detach.
          if (typeof descriptor.value !== "number") {
            const length = [];
            Reflect.defineProperty(length, "length", { value: descriptor.value });
            normalized.value = length.length;
          }
        } else {
          normalized.value = unwrapValue(descriptor.value);
          validateObservableValue(normalized.value);
        }
      }
      const oldLength = Array.isArray(currentTarget) ? currentTarget.length : undefined;
      // Length reduction can remove many child edges, including non-enumerable
      // indices. A failed reduction may still delete a suffix before hitting a
      // non-configurable index, so inspect the actual result in finally.
      const truncating =
        oldLength !== undefined &&
        prop === "length" &&
        "value" in descriptor &&
        !(typeof normalized.value === "number" && normalized.value >= oldLength);
      const indices = truncating
        ? Reflect.ownKeys(currentTarget)
            .filter(isArrayIndex)
            .map(key => [key, Reflect.getOwnPropertyDescriptor(currentTarget, key)!.value] as const)
        : [];
      try {
        return Reflect.defineProperty(currentTarget, prop, normalized);
      } finally {
        const actual = Reflect.getOwnPropertyDescriptor(currentTarget, prop);
        const next = actual?.value;
        unlinkRemovedChildren(previous?.value, next, node, prop);
        if (isObject(next) && !graph().snapshots.has(next)) ensureObservableNode(next, root, node, prop);
        const changed =
          previous === undefined
            ? actual !== undefined
            : actual === undefined ||
              !Object.is(unwrapValue(previous.value), unwrapValue(next)) ||
              previous.enumerable !== actual.enumerable ||
              previous.configurable !== actual.configurable ||
              previous.writable !== actual.writable;
        if (changed) markChanged(node, prop);
        for (const [key, child] of indices) {
          if (Reflect.getOwnPropertyDescriptor(currentTarget, key)) continue;
          unlinkRemovedChildren(child, undefined, node, key);
          markChanged(node, key);
        }
        if (Array.isArray(currentTarget) && currentTarget.length !== oldLength && prop !== "length")
          markChanged(node, "length");
      }
    },

    deleteProperty(currentTarget, prop) {
      const previous = Reflect.getOwnPropertyDescriptor(currentTarget, prop);
      const updated = Reflect.deleteProperty(currentTarget, prop);
      if (updated && previous) {
        unlinkRemovedChildren(previous.value, undefined, node, prop);
        markChanged(node, prop);
        if (Array.isArray(currentTarget) && prop !== "length") markChanged(node, "length");
      }
      return updated;
    },

    setPrototypeOf(currentTarget, prototype) {
      if (
        prototype !== null &&
        prototype !== Object.prototype &&
        !(Array.isArray(currentTarget) && prototype === Array.prototype)
      ) {
        throw new TypeError("Weiv observable state supports only plain object and array prototypes");
      }
      if (Reflect.getPrototypeOf(currentTarget) === prototype) return true;
      const updated = Reflect.setPrototypeOf(currentTarget, prototype);
      if (updated) markChanged(node, graph().brand); // Unknown property path.
      return updated;
    },

    preventExtensions() {
      throw new TypeError(
        "Weiv observable state must remain extensible; use snapshot() for an immutable view",
      );
    },
  });

  node.proxy = proxy;
  defineObservableBrand(target, node);
  graph().rawToNode.set(target, node);
  graph().proxyToNode.set(proxy, node);
  // An already-observable child can be mutated through another owner before
  // this parent is ever read. Register every initial edge, including cycles,
  // before publishing the graph; lazy getters alone would lose that change.
  for (const childKey of Reflect.ownKeys(target)) {
    if (childKey === graph().brand) continue;
    const child = Reflect.getOwnPropertyDescriptor(target, childKey)?.value;
    if (isObject(child) && !graph().snapshots.has(child)) ensureObservableNode(child, root, node, childKey);
  }
  return node;
}

function isArrayIndex(key: PropertyKey): key is string {
  if (typeof key !== "string") return false;
  const index = Number(key);
  return Number.isInteger(index) && index >= 0 && index < 0xffffffff && String(index) === key;
}

export function observable<T extends object>(value: T): T {
  if (isObject(value) && graph().snapshots.has(value))
    throw new TypeError(
      "observable() cannot make an explicit snapshot mutable; store it as a read-only cell value instead",
    );
  if (!isObject(value)) throw new TypeError("observable() expects a plain object or array");
  const existing = getObservableNode(value);
  if (existing) {
    return existing.proxy as T;
  }

  validateObservableValue(value);

  const root: RootState = {
    pending: new Map(),
  };

  return ensureObservableNode(value, root, null).proxy as T;
}

export function subscribe<T extends object>(value: T, listener: Listener): () => void {
  const listeners = scalarSubscriptions.get(value)?.listeners ?? getObservableNode(value)?.listeners;
  if (!listeners) throw new Error("subscribe() expects a value created by observable()");
  return registerListener(listeners, listener);
}

export function snapshot<T>(value: T): T {
  const seen = new WeakMap<object, object>();

  function clone(current: unknown): unknown {
    if (!isObject(current)) return current;

    // A snapshot is the explicit data-transfer adapter. It may read a foreign
    // proxy's enumerable data without trusting that runtime's private metadata.
    const node = graph().proxyToNode.get(current) ?? graph().rawToNode.get(current);
    const source = node?.target ?? current;

    const existing = seen.get(source);
    if (existing) return existing;

    const out: Record<string | symbol, unknown> | unknown[] = Array.isArray(source)
      ? new Array(source.length)
      : Object.create(Object.getPrototypeOf(source) === null ? null : Object.prototype);
    seen.set(source, out);

    for (const key of Reflect.ownKeys(source)) {
      if (key === graph().brand) continue;
      const descriptor = Reflect.getOwnPropertyDescriptor(source, key);
      if (!descriptor || !descriptor.enumerable) continue;
      Object.defineProperty(out, key, {
        value: clone(Reflect.get(source, key)),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }

    graph().snapshots.add(out);
    return Object.freeze(out);
  }

  return clone(value) as T;
}

export function isObservable(value: unknown): boolean {
  return (
    isObject(value) &&
    (scalarSubscriptions.has(value) || graph().proxyToNode.has(value) || graph().rawToNode.has(value))
  );
}

export function observableBrandSymbol(): symbol {
  return graph().brand;
}
