// Internal runtime API. Component integration uses this queue rather than
// introducing an independent scheduler for each kind of state.
type Task = () => void;
type PrepareNotification = (() => Task) & { discard?: Task };

function reportErrors(errors: unknown[]) {
  const error = new AggregateError(errors, "Weiv reactive update failed");
  const report = (globalThis as typeof globalThis & { reportError?: (error: unknown) => void }).reportError;
  if (report) report.call(globalThis, error);
  else
    queueMicrotask(() => {
      throw error;
    });
}

export function createReactiveScheduler(
  options: {
    enqueue?: (task: Task) => void;
    reportErrors?: (errors: unknown[]) => void;
    maxWaves?: number;
  } = {},
) {
  const enqueue = options.enqueue ?? ((task: Task) => queueMicrotask(task));
  const report = options.reportErrors ?? reportErrors;
  const maxWaves = options.maxWaves ?? 100;
  if (!Number.isInteger(maxWaves) || maxWaves < 1)
    throw new RangeError("maxWaves must be a positive integer");
  const notifications = new Map<object, PrepareNotification>();
  const jobs = new Map<object, { run: Task }>();
  let scheduled = false;
  let waves = 0;

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    enqueue(flush);
  }

  function flush() {
    const errors: unknown[] = [];
    if (++waves > maxWaves) {
      // Reset pending flags even when the wave limit drops queued work.
      for (const prepare of notifications.values()) prepare.discard?.();
      notifications.clear();
      jobs.clear();
      scheduled = false;
      waves = 0;
      report([new Error(`Weiv reactive updates exceeded ${maxWaves} consecutive waves`)]);
      return;
    }
    // Capture and clear every root before invoking any user listener. Writes
    // during delivery therefore belong to a subsequent wave, even across roots.
    const preparing = Array.from(notifications.values());
    notifications.clear();
    const deliveries: Task[] = [];
    for (const prepare of preparing) {
      try {
        deliveries.push(prepare());
      } catch (error) {
        errors.push(error);
      }
    }
    for (const deliver of deliveries) {
      try {
        deliver();
      } catch (error) {
        errors.push(error);
      }
    }
    // Notifications from multiple roots merge into one component job.
    const running = Array.from(jobs);
    for (const [owner, job] of running) {
      if (jobs.get(owner) !== job) continue;
      jobs.delete(owner);
      try {
        job.run();
      } catch (error) {
        errors.push(error);
      }
    }
    scheduled = false;
    if (notifications.size || jobs.size) schedule();
    else waves = 0;
    if (errors.length) report(errors);
  }

  return {
    notify(owner: object, prepare: PrepareNotification) {
      notifications.set(owner, prepare);
      schedule();
    },
    queueJob(owner: object, job: Task) {
      jobs.set(owner, { run: job });
      schedule();
    },
    cancelJob(owner: object) {
      jobs.delete(owner);
    },
  };
}

// The versioned keys are an internal wire contract. Independently bundled
// compatible copies in one realm must share graph identity and one queue.
export function sharedRuntime<T>(name: string, create: () => T): T {
  const key = Symbol.for(name);
  const existing = Reflect.getOwnPropertyDescriptor(globalThis, key);
  if (existing) return existing.value as T;
  const value = create();
  Object.defineProperty(globalThis, key, { value, enumerable: false, configurable: false, writable: false });
  return value;
}

export const reactiveScheduler = sharedRuntime("weiv.reactivity.scheduler.v1", () =>
  createReactiveScheduler(),
);

export type Listener = (paths: ReadonlySet<string> | null) => void;

export function registerListener(listeners: Set<Listener>, listener: Listener) {
  // Resubscribing the same callback must not revive a captured registration.
  const registration: Listener = paths => listener(paths);
  listeners.add(registration);
  return () => {
    listeners.delete(registration);
  };
}

export function captureListeners(listeners: Set<Listener>, paths: ReadonlySet<string> | null) {
  const captured = Array.from(listeners);
  return (errors: unknown[]) => {
    for (const listener of captured) {
      if (!listeners.has(listener)) continue;
      try {
        listener(paths);
      } catch (error) {
        errors.push(error);
      }
    }
  };
}

export class ScalarSubscriptions {
  private registrations?: Set<Listener>;
  private prepare?: PrepareNotification;

  get listeners() {
    return (this.registrations ??= new Set<Listener>());
  }

  pending = false;

  notify() {
    if (this.pending) return;
    this.pending = true;
    if (!this.prepare) {
      this.prepare = () => this.capture();
      this.prepare.discard = () => {
        this.pending = false;
      };
    }
    reactiveScheduler.notify(this, this.prepare);
  }

  private capture(): Task {
    this.pending = false;
    if (!this.registrations?.size) return () => {};
    const listeners = this.registrations;
    const paths = new Set(["value"]);
    // Capture the registration before any listener runs, including other roots.
    if (listeners.size === 1) {
      const listener = listeners.values().next().value!;
      return () => {
        if (!listeners.has(listener)) return;
        try {
          listener(paths);
        } catch (error) {
          throw new AggregateError([error], "Weiv cell subscribers failed");
        }
      };
    }
    const deliver = captureListeners(listeners, paths);
    return () => {
      const errors: unknown[] = [];
      deliver(errors);
      if (errors.length) throw new AggregateError(errors, "Weiv cell subscribers failed");
    };
  }
}

export const scalarSubscriptions = sharedRuntime(
  "weiv.reactivity.scalars.v1",
  () => new WeakMap<object, ScalarSubscriptions>(),
);
