import { setTimeout as sleep } from "node:timers/promises";
export type Item = { id: string; label: string };
type Control = { custom_id: string; label: string };
export type ButtonComponent = Control & { type: "button" };
export type SelectComponent = Control & {
  type: "select";
  options: readonly Item[];
  minValues?: number;
  maxValues?: number;
};
export type FormComponent = Control & { type: "form"; fields: readonly Item[] };
export type Component = ButtonComponent | SelectComponent | FormComponent;

export function validKey(key: unknown): key is string {
  return (
    typeof key === "string" &&
    /^[a-zA-Z0-9_-]{1,48}$/.test(key) &&
    !["__proto__", "constructor", "prototype"].includes(key)
  );
}
const segments = new Intl.Segmenter("und", { granularity: "grapheme" });
export function visibleText(s: unknown, max: number): s is string {
  if (
    typeof s !== "string" ||
    s.length > max * 16 ||
    /[\uD800-\uDFFF]/u.test(s) ||
    !/[^\p{White_Space}\p{Cf}\p{Cc}\p{Mn}\p{Me}]/u.test(s) ||
    /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/u.test(
      s,
    )
  )
    return false;
  let i = 0;
  for (const part of segments.segment(s))
    if (++i > max || (part.segment.match(/\p{M}/gu)?.length ?? 0) > 3)
      return false;
  return true;
}
function shape(value: unknown, keys: string[]) {
  if (
    !value ||
    typeof value !== "object" ||
    Object.getPrototypeOf(value) !== Object.prototype ||
    Object.keys(value).some((k) => !keys.includes(k))
  )
    throw new RangeError("Invalid component fields");
}
export function encodeComponents(items: readonly Component[]) {
  const validate = (
    values: readonly unknown[],
    max: number,
    action = false,
  ) => {
    if (!Array.isArray(values) || !values.length || values.length > max)
      throw new RangeError("Invalid component count");
    const seen = new Set<string>();
    for (const item of values) {
      const key = action ? item?.custom_id : item?.id;
      if (
        !validKey(key) ||
        seen.has(key) ||
        !visibleText(item.label, action ? 48 : 60) ||
        /\p{Cc}/u.test(item.label)
      )
        throw new RangeError("Invalid or duplicate component");
      seen.add(key);
      if (!action) shape(item, ["id", "label"]);
    }
  };
  validate(items, 5, true);
  const wire = items.map((item) => {
    const keys = ["type", "custom_id", "label"];
    if (item.type === "select") {
      shape(item, [...keys, "options", "minValues", "maxValues"]);
      validate(item.options, 10);
      const { minValues: min = 1, maxValues: max = 1 } = item;
      if (
        !Number.isInteger(min) ||
        !Number.isInteger(max) ||
        min < 1 ||
        min > max ||
        max > item.options.length
      )
        throw new RangeError("Invalid select limits");
    } else if (item.type === "form") {
      shape(item, [...keys, "fields"]);
      validate(item.fields, 5);
    } else if (item.type === "button") shape(item, keys);
    else throw new RangeError("Invalid component type");
    const { custom_id, ...rest } = item;
    return { ...rest, id: custom_id };
  });
  const json = JSON.stringify(wire);
  if (Buffer.byteLength(json) > 4096)
    throw new RangeError("Components too large");
  return JSON.parse(json) as typeof wire;
}
export function decodeComponents(data: unknown[]): Component[] {
  if (!data.length) return [];
  const list = data.map((item) => {
    if (
      !item ||
      typeof item !== "object" ||
      !("id" in item) ||
      "custom_id" in item
    )
      throw new Error("Invalid history component");
    const { id, ...rest } = item;
    return { ...rest, custom_id: id } as Component;
  });
  encodeComponents(list);
  return list;
}
export type CollectorOptions<T> = {
  filter?: (value: T) => boolean;
  max?: number;
  time?: number;
  signal?: AbortSignal;
  onCollect?: (value: T) => void | Promise<void>;
};
export type EndReason = "limit" | "time" | "cancel" | "stop" | "error";
export class Collector<T> {
  #items: T[] = [];
  get collected(): readonly T[] {
    return this.#items.slice();
  }
  #end?: EndReason;
  get reason() {
    return this.#end;
  }
  #resolve!: (items: T[]) => void;
  readonly done = new Promise<T[]>((resolve) => {
    this.#resolve = resolve;
  });
  #release: () => void;
  constructor(
    subscribe: (collect: (value: T) => Promise<void>) => () => void,
    options: CollectorOptions<T> = {},
  ) {
    const { filter, max = 100, time = 60000, signal, onCollect } = options;
    if (
      !Number.isSafeInteger(max) ||
      max < 1 ||
      max > 10000 ||
      !Number.isSafeInteger(time) ||
      time < 1 ||
      time > 900000
    )
      throw new RangeError("Invalid collector limits");
    if (
      (signal !== undefined && !(signal instanceof AbortSignal)) ||
      (filter !== undefined && typeof filter !== "function") ||
      (onCollect !== undefined && typeof onCollect !== "function")
    )
      throw new TypeError("Invalid collector options");
    const remove = subscribe(async (value) => {
      if (this.#end || this.#items.length >= max) return;
      try {
        if (filter && !filter(value)) return;
        this.#items.push(value);
        const last = this.#items.length >= max;
        await onCollect?.(value);
        if (last) this.stop("limit");
      } catch (error) {
        this.stop("error");
        throw error;
      }
    });
    const timer = setTimeout(() => this.stop("time"), time);
    const cancel = () => this.stop("cancel");
    this.#release = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", cancel);
      remove();
    };
    signal?.addEventListener("abort", cancel, { once: true });
    if (signal?.aborted) cancel();
  }
  stop(reason: EndReason = "stop") {
    if (this.#end) return;
    this.#end = reason;
    this.#release();
    this.#resolve(this.#items.slice());
  }
}
// A hosting process may start hundreds of clients in the same tick. Share
// short-request capacity only within one origin. Long polls never occupy it.
export class RequestSlots {
  #groups = new Map<string, { active: number; waiters: Set<() => void> }>();
  constructor(private readonly capacity: number) {}

  async run<T>(
    origin: string,
    request: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    let group = this.#groups.get(origin);
    if (!group) {
      group = { active: 0, waiters: new Set() };
      this.#groups.set(origin, group);
    }
    if (group.active < this.capacity) group.active++;
    else {
      const { waiters } = group;
      await new Promise<void>((resolve, reject) => {
        const cancel = () => {
          waiters.delete(take);
          reject(signal?.reason);
        };
        const take = () => {
          waiters.delete(take);
          signal?.removeEventListener("abort", cancel);
          resolve();
        };
        waiters.add(take);
        signal?.addEventListener("abort", cancel, { once: true });
      });
    }
    try {
      signal?.throwIfAborted();
      return await request();
    } finally {
      const next = group.waiters.values().next().value;
      if (next) next();
      else if (--group.active === 0) this.#groups.delete(origin);
    }
  }
}

export class RateQueue {
  #queues = new Map<string, Promise<void>>();
  #until = new Map<string, { at: number; error: Error }>();
  #readWindows = new Map<string, number[]>();
  async run<T>(
    route: string,
    request: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    signal?.throwIfAborted();
    const previous = this.#queues.get(route) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    // Keep the next caller behind the head even if this waiter cancels.
    const tail = previous.then(() => current);
    this.#queues.set(route, tail);
    void tail.then(() => {
      if (this.#queues.get(route) === tail) this.#queues.delete(route);
    });
    try {
      if (signal) {
        await new Promise<void>((resolve, reject) => {
          const cancel = () => reject(signal.reason);
          signal.addEventListener("abort", cancel, { once: true });
          void previous.then(() => {
            signal.removeEventListener("abort", cancel);
            resolve();
          });
        });
      } else await previous;
      for (let attempt = 0; ; attempt++) {
        signal?.throwIfAborted();
        const now = Date.now();
        const bounded =
          route === "/actions/history" || route === "/actions/community";
        const recent = (this.#readWindows.get(route) ?? []).filter(
          (t) => t > now - 60000,
        );
        const cooldown = this.#until.get(route);
        if (cooldown && cooldown.at - now > 10000) throw cooldown.error;
        const until = Math.max(
          cooldown?.at ?? 0,
          bounded && recent.length >= 60 ? recent[0]! + 60010 : 0,
        );
        if (until > now) await sleep(until - now, undefined, { signal });
        if (bounded) this.#readWindows.set(route, [...recent, Date.now()]);
        try {
          return await request();
        } catch (error) {
          if (
            !(
              error instanceof Error &&
              "status" in error &&
              error.status === 429 &&
              "retryAfterMs" in error &&
              typeof error.retryAfterMs === "number"
            )
          )
            throw error;
          const wait = error.retryAfterMs || 250 * 2 ** attempt;
          this.#until.set(route, { at: Date.now() + wait, error });
          if (wait > 10000 || attempt >= 2) throw error;
        }
      }
    } finally {
      release();
    }
  }
}
