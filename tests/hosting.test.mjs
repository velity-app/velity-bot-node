import { test } from "node:test";
import { strict as assert } from "node:assert";
import { RateQueue, RequestSlots } from "../dist/controls.js";

test("capacity is per origin, queued cancellations release their listeners and failures hand off in order", async () => {
  const slots = new RequestSlots(1);
  const held = Promise.withResolvers();
  const starts = [];
  const first = slots.run("a", () => held.promise);
  const controller = new AbortController();
  const cancelled = slots.run(
    "a",
    async () => starts.push("cancelled"),
    controller.signal,
  );
  const second = slots.run("a", async () => {
    starts.push("second");
    throw Error("offline");
  });
  const third = slots.run("a", async () => starts.push("third"));
  await slots.run("b", async () => starts.push("other"));
  controller.abort();
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.deepEqual(starts, ["other"]);
  held.resolve();
  await first;
  await assert.rejects(second, /offline/);
  await third;
  assert.deepEqual(starts, ["other", "second", "third"]);
});

test("a cancelled handoff does not strand the next request", async () => {
  const slots = new RequestSlots(1);
  const controller = new AbortController();
  const first = slots.run("a", async () => {});
  const cancelled = slots.run(
    "a",
    async () => assert.fail(),
    controller.signal,
  );
  const next = slots.run("a", async () => 42);
  queueMicrotask(() => controller.abort());
  await first;
  await assert.rejects(cancelled, { name: "AbortError" });
  assert.equal(await next, 42);
});

test("cancelling a queued read is immediate and preserves the route order", async () => {
  const queue = new RateQueue();
  const held = Promise.withResolvers();
  const ctrl = new AbortController();
  const first = queue.run("/actions/community", () => held.promise);
  const second = queue.run(
    "/actions/community",
    async () => assert.fail(),
    ctrl.signal,
  );
  let started = false;
  const last = queue.run("/actions/community", async () => {
    started = true;
  });
  ctrl.abort();
  await assert.rejects(second, { name: "AbortError" });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started, false);
  held.resolve();
  await Promise.all([first, last]);
  assert.equal(started, true);
});
