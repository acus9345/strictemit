/**
 * Tiny, fully typed event emitter.
 *
 * @example
 * import { Emitter } from "strictemit";
 *
 * const chat = new Emitter<{ message: [text: string, from: string]; close: [] }>();
 * chat.on("message", (text, from) => console.log(`${from}: ${text}`));
 * chat.emit("message", "hi", "ada");
 */

/**
 * Arguments of an event, from its entry in the event map:
 * a tuple (`[text: string]`), a function type (`(text: string) => void`),
 * `void`/`undefined` for no arguments, or any other type for a single argument.
 */
export type EventArgs<T> = T extends (...args: infer A) => unknown
  ? A
  : T extends readonly unknown[]
    ? T
    : [T] extends [void]
      ? []
      : [T];

/** A listener for one event. */
export type Listener<Events, K extends keyof Events> = (...args: EventArgs<Events[K]>) => unknown;

/** A listener for every event: gets the event name, then its arguments. */
export type AnyListener<Events> = (...args: { [K in keyof Events]: [event: K, ...args: EventArgs<Events[K]>] }[keyof Events]) => unknown;

export interface ListenOptions {
  /** Remove the listener when this signal aborts. */
  signal?: AbortSignal;
  /** Remove the listener after its first call. */
  once?: boolean;
}

export interface WaitOptions<A extends readonly unknown[]> {
  /** Reject with the signal's reason when it aborts. */
  signal?: AbortSignal;
  /** Reject with a `TimeoutError` after this many milliseconds. */
  timeout?: number;
  /** Only resolve for emissions whose arguments pass this test. */
  filter?: (...args: A) => boolean;
}

interface Entry {
  fn: (...args: never[]) => unknown;
  once: boolean;
  fired: boolean;
  cleanup: (() => void) | undefined;
}

const ANY: unique symbol = Symbol("any");

/** A typed event emitter. `Events` maps each event name to its arguments. */
export class Emitter<Events extends object = Record<string, unknown[]>> {
  #listeners = new Map<PropertyKey, Entry[]>();

  /** Listen to an event. Returns a function that removes the listener. */
  on<K extends keyof Events>(event: K, listener: Listener<Events, K>, options: ListenOptions = {}): () => void {
    return this.#add(event, listener as Entry["fn"], options);
  }

  /** Listen to the next emission of an event only. */
  once<K extends keyof Events>(event: K, listener: Listener<Events, K>, options: Omit<ListenOptions, "once"> = {}): () => void {
    return this.#add(event, listener as Entry["fn"], { ...options, once: true });
  }

  /** Listen to every event. The listener gets the event name first. */
  onAny(listener: AnyListener<Events>, options: ListenOptions = {}): () => void {
    return this.#add(ANY, listener as Entry["fn"], options);
  }

  /** Remove a listener, or every listener of the event when none is given. */
  off<K extends keyof Events>(event: K, listener?: Listener<Events, K>): void {
    this.#remove(event, listener as Entry["fn"] | undefined);
  }

  /** Remove a wildcard listener, or all of them. */
  offAny(listener?: AnyListener<Events>): void {
    this.#remove(ANY, listener as Entry["fn"] | undefined);
  }

  /**
   * Call every listener of the event, in the order they were added, then the wildcard listeners.
   * Returns `true` if anything was listening. A listener that throws stops the emit and the error propagates.
   */
  emit<K extends keyof Events>(event: K, ...args: EventArgs<Events[K]>): boolean {
    const own = this.#listeners.get(event);
    const any = this.#listeners.get(ANY);
    if (!own?.length && !any?.length) return false;
    // Snapshot both lists up front, so listeners added or removed during the emit don't change this round.
    const ownSnapshot = own ? [...own] : [];
    const anySnapshot = any ? [...any] : [];
    for (const entry of ownSnapshot) {
      if (!this.#claim(event, entry)) continue;
      (entry.fn as (...a: unknown[]) => unknown)(...args);
    }
    for (const entry of anySnapshot) {
      if (!this.#claim(ANY, entry)) continue;
      (entry.fn as (...a: unknown[]) => unknown)(event, ...args);
    }
    return true;
  }

  /**
   * Like {@link emit}, but awaits every listener (in parallel) and rejects if any of them
   * throws or rejects. Returns `true` if anything was listening.
   */
  async emitAsync<K extends keyof Events>(event: K, ...args: EventArgs<Events[K]>): Promise<boolean> {
    const own = this.#listeners.get(event);
    const any = this.#listeners.get(ANY);
    if (!own?.length && !any?.length) return false;
    const ownSnapshot = own ? [...own] : [];
    const anySnapshot = any ? [...any] : [];
    const calls: Promise<unknown>[] = [];
    for (const entry of ownSnapshot) {
      if (!this.#claim(event, entry)) continue;
      calls.push(Promise.resolve().then(() => (entry.fn as (...a: unknown[]) => unknown)(...args)));
    }
    for (const entry of anySnapshot) {
      if (!this.#claim(ANY, entry)) continue;
      calls.push(Promise.resolve().then(() => (entry.fn as (...a: unknown[]) => unknown)(event, ...args)));
    }
    await Promise.all(calls);
    return true;
  }

  /** A promise of the next emission's arguments. */
  waitFor<K extends keyof Events>(event: K, options: WaitOptions<EventArgs<Events[K]>> = {}): Promise<EventArgs<Events[K]>> {
    return new Promise((resolve, reject) => {
      const { signal, timeout, filter } = options;
      if (signal?.aborted) return reject(signal.reason);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const done = () => {
        off();
        if (timer !== undefined) clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
      };
      const off = this.on(event, ((...args: EventArgs<Events[K]>) => {
        if (filter) {
          let match: boolean;
          try {
            match = filter(...args);
          } catch (error) {
            done();
            reject(error);
            return;
          }
          if (!match) return;
        }
        done();
        resolve(args);
      }) as Listener<Events, K>);
      const onAbort = () => {
        done();
        reject(signal!.reason);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      if (timeout !== undefined) {
        timer = setTimeout(() => {
          done();
          const error = new Error(`Timed out after ${timeout} ms waiting for "${String(event)}".`);
          error.name = "TimeoutError";
          reject(error);
        }, timeout);
      }
    });
  }

  /**
   * Iterate over emissions with `for await`. Emissions are buffered, so none are missed
   * between iterations. Ends when the signal aborts or the loop breaks.
   */
  events<K extends keyof Events>(event: K, options: { signal?: AbortSignal } = {}): AsyncIterableIterator<EventArgs<Events[K]>> {
    const buffer: EventArgs<Events[K]>[] = [];
    const waiters: ((result: IteratorResult<EventArgs<Events[K]>>) => void)[] = [];
    let finished = Boolean(options.signal?.aborted);
    const finish = () => {
      if (finished) return;
      finished = true;
      off();
      options.signal?.removeEventListener("abort", finish);
      while (waiters.length > 0) waiters.shift()!({ value: undefined, done: true });
    };
    const off = finished
      ? () => {}
      : this.on(event, ((...args: EventArgs<Events[K]>) => {
          const waiter = waiters.shift();
          if (waiter) waiter({ value: args, done: false });
          else buffer.push(args);
        }) as Listener<Events, K>);
    if (!finished) options.signal?.addEventListener("abort", finish, { once: true });
    const iterator: AsyncIterableIterator<EventArgs<Events[K]>> = {
      next: async () => {
        if (buffer.length > 0) return { value: buffer.shift()!, done: false };
        if (finished) return { value: undefined, done: true };
        return new Promise((resolve) => waiters.push(resolve));
      },
      return: async () => {
        finish();
        buffer.length = 0;
        return { value: undefined, done: true };
      },
      [Symbol.asyncIterator]() {
        return iterator;
      },
    };
    return iterator;
  }

  /** Number of listeners for an event, or for all events (wildcards included) when none is given. */
  listenerCount(event?: keyof Events): number {
    if (event !== undefined) return this.#listeners.get(event)?.length ?? 0;
    let total = 0;
    for (const list of this.#listeners.values()) total += list.length;
    return total;
  }

  /** Names of the events that have listeners. */
  eventNames(): (keyof Events)[] {
    return [...this.#listeners.keys()].filter((k) => k !== ANY) as (keyof Events)[];
  }

  /** Remove every listener of an event, or of all events. */
  clear(event?: keyof Events): void {
    const keys = event === undefined ? [...this.#listeners.keys()] : [event];
    for (const key of keys) {
      for (const entry of this.#listeners.get(key) ?? []) entry.cleanup?.();
      this.#listeners.delete(key);
    }
  }

  #add(key: PropertyKey, fn: Entry["fn"], options: ListenOptions): () => void {
    if (typeof fn !== "function") throw new TypeError(`The listener for "${String(key)}" must be a function.`);
    const { signal } = options;
    const entry: Entry = { fn, once: options.once === true, fired: false, cleanup: undefined };
    if (signal?.aborted) return () => {};
    if (signal) {
      const onAbort = () => this.#removeEntry(key, entry);
      signal.addEventListener("abort", onAbort, { once: true });
      entry.cleanup = () => signal.removeEventListener("abort", onAbort);
    }
    const list = this.#listeners.get(key);
    if (list) list.push(entry);
    else this.#listeners.set(key, [entry]);
    return () => this.#removeEntry(key, entry);
  }

  #remove(key: PropertyKey, fn: Entry["fn"] | undefined): void {
    const list = this.#listeners.get(key);
    if (!list) return;
    if (fn === undefined) return this.clear(key as keyof Events);
    // Remove the most recently added match, like Node's EventEmitter.
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i]!.fn === fn) {
        this.#removeEntry(key, list[i]!);
        return;
      }
    }
  }

  #claim(key: PropertyKey, entry: Entry): boolean {
    if (!entry.once) return true;
    if (entry.fired) return false;
    entry.fired = true;
    this.#removeEntry(key, entry);
    return true;
  }

  #removeEntry(key: PropertyKey, entry: Entry): void {
    const list = this.#listeners.get(key);
    if (!list) return;
    const i = list.indexOf(entry);
    if (i === -1) return;
    list.splice(i, 1);
    entry.cleanup?.();
    if (list.length === 0) this.#listeners.delete(key);
  }
}

/** Same as `new Emitter<Events>()`. */
export function createEmitter<Events extends object = Record<string, unknown[]>>(): Emitter<Events> {
  return new Emitter<Events>();
}

export default Emitter;
