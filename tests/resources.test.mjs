import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { Client, Intents, Message, CommandOptions } from "velity";

const me = { id: "bot", username: "atlas", displayName: "Atlas" };
const channel = { id: "room", name: "Cafe", kind: "group" };
const user = { id: "u", username: "ada", displayName: "Ada" };
const command = {
  name: "echo",
  description: "Reply",
  options: [
    { name: "input", required: true, type: "STRING", description: "Text" },
  ],
};
function harness(t, bot, events, expected) {
  const actions = [];
  let index = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const path = new URL(url).pathname.slice(3);
    const data = opts.body ? JSON.parse(opts.body) : null;
    assert.equal(opts.headers.Authorization, "Bearer fixture");
    if (path === "/actions/session") {
      assert.deepEqual(data, { intents: expected });
      return Response.json({
        user: me,
        intents: expected,
        commands: [command],
      });
    }
    if (path === "/updates") {
      if (index === events.length) {
        bot.stop();
        return new Response(null, { status: 204 });
      }
      const e = events[index++];
      const updateId = "u" + index;
      return Response.json({
        event: {
          ...e,
          chatId: channel.id,
          updateId,
          version: 1,
          occurredAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 900000).toISOString(),
        },
        receipt: { updateId, deliveryId: "a" + index },
      });
    }
    actions.push([path, data]);
    if (path === "/actions/history")
      return Response.json({
        channel,
        messages: [{ id: "m", content: "one", revision: 1, user, media: [] }],
      });
    if (path === "/actions/edit")
      return Response.json({
        messageId: data.messageId,
        revision: data.revision + 1,
        content: data.text.trimEnd(),
      });
    if (path === "/chats/room/messages")
      return Response.json({
        messageId: "sent",
        content: data.text.trimEnd(),
        revision: 1,
      });
    return new Response(null, { status: 204 });
  });
  return actions;
}

test("CommonJS login, shared channels, users and message identity across deliveries", async (t) => {
  const Velity = createRequire(import.meta.url)("velity");
  assert.equal(Velity.Client, Client);
  const bot = new Velity.Client();
  const log = [];
  const base = { channel, user, senderId: user.id, messageId: "m" };
  const actions = harness(
    t,
    bot,
    [
      { kind: "group.added", channel },
      { kind: "message.created", ...base, text: "one", revision: 1 },
      { kind: "message.edited", ...base, text: "two", revision: 2 },
      {
        kind: "reaction.updated",
        messageId: "m",
        channel,
        user,
        emoji: "👍",
        added: true,
      },
      { kind: "message.deleted", messageId: "m", channel },
      { kind: "typing", channel, user, active: true },
      { kind: "typing", channel, user, active: false },
      { kind: "group.removed" },
    ],
    Intents.Groups |
      Intents.Messages |
      Intents.MessageEdits |
      Intents.MessageDeletes |
      Intents.Reactions |
      Intents.Typing,
  );
  const room = bot.channels.get("room");
  let original;
  bot.once("ready", () => {
    assert.equal(bot.username, "atlas");
    log.push("ready");
  });
  for (const name of [
    "group_join",
    "group_added",
    "group_removed",
    "group_leave",
  ])
    bot.on(name, (c) => {
      assert.equal(c, room);
      log.push(name);
    });
  bot.on("message", async (m) => {
    assert.ok(m instanceof Message);
    assert.equal(m.author, bot.users.get("u"));
    assert.equal(m, room.messages.get("m"));
    original = m;
    assert.equal((await room.fetchMessages({ limit: 1 }))[0], m);
    await m.reply("confirmed");
  });
  bot.on("message_edit", (before, after) => {
    assert.equal(before.content, "one");
    assert.equal(after, original);
    assert.equal(after.content, "two");
    log.push("edit");
  });
  bot.on("reaction_update", (r) => {
    assert.equal(r.message, original);
    assert.equal(r.user, original.author);
    log.push(r.emoji.name);
  });
  bot.on("message_delete", (m) => {
    assert.equal(m, original);
    assert.equal(m.content, "two");
    assert.ok(m.deleted);
    log.push("delete");
  });
  for (const name of ["typing_start", "typing_stop"])
    bot.on(name, (x) => {
      assert.equal(x.user, original.author);
      assert.equal(x.channel, room);
      log.push(name);
    });
  bot.on("disconnect", () => log.push("stop"));
  await bot.login("fixture");
  assert.deepEqual(log, [
    "ready",
    "group_added",
    "group_join",
    "edit",
    "👍",
    "delete",
    "typing_start",
    "typing_stop",
    "group_removed",
    "group_leave",
    "stop",
  ]);
  assert.equal(actions.filter(([p]) => p === "/updates/ack").length, 8);
  assert.equal(bot.channels.size, 0);
  assert.equal(bot.isReady(), false);
});
test("command schema, scoped replies, actions and cache hydration", async (t) => {
  const bot = new Client({ intents: [Intents.Commands] });
  const log = harness(
    t,
    bot,
    [
      {
        kind: "command",
        channel,
        user,
        senderId: user.id,
        messageId: "m",
        command: {
          name: "echo",
          args: "hello world",
          prefix: "/echo@atlas   ",
        },
      },
    ],
    2,
  );
  bot.on("command", async (c) => {
    assert.equal(c.options.getString("input"), "hello world");
    assert.equal(c.user, c.message.author);
    assert.equal(c.message.content, "/echo@atlas   hello world");
    const m = await c.message.reply("ok   ");
    assert.equal(m.text, "ok");
    assert.equal(m.author, bot.user);
    assert.equal(m, c.channel.messages.get("sent"));
    assert.equal(await m.edit("new   "), m);
    assert.equal(m.text, "new");
    assert.equal(m.revision, 2);
    await m.react("👍");
    await m.unreact("👍");
    await m.pin();
    await m.unpin();
    await c.channel.typing();
    await c.channel.stopTyping();
    await m.delete();
    await c.channel.leaveGroup();
  });
  await bot.login("fixture");
  assert.equal(log[0][1].deliveryId, "a1");
  assert.deepEqual(
    log.map(([path]) => path.split("/").at(-1)),
    [
      "messages",
      "edit",
      "reaction",
      "reaction",
      "pin",
      "unpin",
      "typing",
      "typing",
      "delete",
      "leave",
      "ack",
    ],
  );
});
test("invalid options, masks and rejected session", async (t) => {
  for (const intents of [-1, 1.5, 2048, [2, -1], "1", {}])
    assert.throws(() => new Client({ intents }));
  const bot = new Client();
  await assert.rejects(
    bot.setCommands([
      { ...command, options: [...command.options, ...command.options] },
    ]),
    /Invalid command/,
  );
  const schema = ["USER", "BOOLEAN", "NUMBER", "INTEGER", "STRING"].map(
    (type) => ({ name: type, type, required: true, description: "test" }),
  );
  const parsed = new CommandOptions(schema, '@ada false 0.5 2 "hello world"');
  assert.equal(parsed.getUser("USER"), "ada");
  assert.equal(parsed.getBoolean("BOOLEAN"), false);
  assert.equal(parsed.getNumber("NUMBER"), 0.5);
  assert.equal(parsed.getInteger("INTEGER"), 2);
  assert.equal(parsed.getString("STRING"), "hello world");
  assert.equal(new CommandOptions(schema, "").valid, false);
  let code;
  bot.once("error", (err) => {
    code = err.status;
  });
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 401 }),
  );
  await assert.rejects(bot.login("fixture"), { status: 401 });
  assert.equal(code, 401);
});

test("ready waits for command registration even when the listener returns nothing", async (t) => {
  const bot = new Client();
  const steps = [];
  t.mock.method(globalThis, "fetch", async (url) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/session"))
      return Response.json({ user: me, intents: 0 });
    if (path.endsWith("/commands")) {
      await new Promise((resolve) => setImmediate(resolve));
      steps.push("registered");
      return new Response(null, { status: 204 });
    }
    steps.push("poll");
    bot.stop();
    return new Response(null, { status: 204 });
  });
  bot.once("ready", () => {
    bot.setCommands([command]);
  });
  await bot.login("fixture");
  assert.deepEqual(steps, ["registered", "poll"]);
});

test("history walks lazily, caps page size and rejects repeated cursors", async (t) => {
  const bot = new Client();
  await bot.login("fixture", { local: true, port: 8920, receive: false });
  const room = bot.channels.get(channel.id);
  const requests = [];
  let repeat = false;
  t.mock.method(globalThis, "fetch", async (_url, opts) => {
    const { before, limit } = JSON.parse(opts.body);
    requests.push([before, limit]);
    const start = before && !repeat ? Number(before.slice(1)) + 1 : 0;
    const messages = Array.from(
      { length: Math.min(limit, 53 - start) },
      (_, i) => ({
        id: "m" + (start + i),
        content: "row",
        revision: 1,
        user,
        media: [],
      }),
    );
    return Response.json({ channel, messages });
  });
  const first = await room.messages.fetch({ limit: 1 });
  assert.equal(first[0], room.messages.get("m0"));
  const list = await Array.fromAsync(room.messages.iterate({ limit: 75 }));
  assert.equal(list.length, 53);
  assert.equal(first[0], list[0]);
  assert.deepEqual(requests, [
    [undefined, 1],
    [undefined, 50],
    ["m49", 25],
  ]);
  for await (const m of room.messages.iterate({ limit: 100, before: "m0" })) {
    assert.equal(m.id, "m1");
    break;
  }
  assert.equal(requests.length, 4);
  repeat = true;
  await assert.rejects(
    Array.fromAsync(room.messages.iterate({ limit: 51 })),
    /cursor/,
  );
  await assert.rejects(
    Array.fromAsync(room.messages.iterate({ limit: 0 })),
    RangeError,
  );
});
