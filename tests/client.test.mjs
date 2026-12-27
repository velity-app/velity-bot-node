import { test } from "node:test";
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { Client, BotError } from "../dist/index.js";

function fixtureClient(token, port, extra = {}) {
  const c = new Client();
  void c.login(token, {
    receive: false,
    ...(port !== undefined ? { local: true, port, ...extra } : {}),
  });
  return c;
}
const event = {
  kind: "command",
  version: 1,
  command: { name: "ping", args: "" },
  chatId: "c1",
  messageId: "msg",
  senderId: "alice",
  updateId: "upd",
  occurredAt: new Date().toISOString(),
  expiresAt: new Date(Date.now() + 900000).toISOString(),
};
function delivery(n = 1) {
  return { event, receipt: { updateId: "upd", deliveryId: "attempt_" + n } };
}
async function fixture(t, respond) {
  const token = randomUUID();
  const server = createServer(async (req, res) => {
    assert.equal(req.headers.authorization, "Bearer " + token);
    let raw = "";
    for await (const chunk of req) raw += chunk;
    if (req.url === "/v1/actions/session") {
      res.end(
        JSON.stringify({
          user: { id: "test", username: "test", displayName: "Test" },
          intents: JSON.parse(raw).intents,
        }),
      );
      return;
    }
    const [status, body, headers] = respond(
      req,
      raw ? JSON.parse(raw) : undefined,
    );
    res.writeHead(status, headers);
    res.end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return fixtureClient(token, server.address().port);
}
test("a redelivery has a stable reply key and a fresh receipt", async (t) => {
  const actions = [],
    keys = new Set();
  let attempts = 0;
  const bot = await fixture(t, (req, body) => {
    actions.push(req.url);
    if (req.url === "/v1/updates") return [200, delivery(++attempts)];
    if (req.url === "/v1/chats/c1/messages") {
      assert.deepEqual(body, {
        text: "pong",
        replyToMessageId: "msg",
        updateId: "upd",
        deliveryId: "attempt_" + attempts,
      });
      assert.equal(req.headers["idempotency-key"], "upd_reply_1");
      keys.add(req.headers["idempotency-key"]);
      return [200, { messageId: "sent", content: body.text, revision: 1 }];
    }
    assert.deepEqual(body, delivery(attempts).receipt);
    if (attempts === 2) bot.stop();
    return [204];
  });
  bot.on("command", (ctx) => ctx.send("pong"));
  await bot.start();
  assert.equal(keys.size, 1);
  const steps = ["/v1/updates", "/v1/chats/c1/messages", "/v1/updates/ack"];
  assert.deepEqual(actions, [...steps, ...steps]);
});
test("failed handlers are not acknowledged", async (t) => {
  const calls = [];
  const bot = await fixture(t, (req) => {
    calls.push(req.url);
    return [200, delivery()];
  });
  bot.on("command", () => {
    throw new Error("handler interrupted");
  });
  await assert.rejects(bot.start(), /handler interrupted/);
  assert.deepEqual(calls, ["/v1/updates"]);
});
test("unknown event types cannot invoke handlers", async (t) => {
  const bot = await fixture(t, () => [
    200,
    { ...delivery(), event: { ...event, command: undefined, kind: "unknown" } },
  ]);
  bot.on("message", () => assert.fail("wrong handler"));
  await assert.rejects(bot.start(), /Unsupported event/);
});
test("retries a transient read, then stops when the key is revoked", async (t) => {
  let n = 0;
  const bot = await fixture(t, () =>
    ++n === 1
      ? [429, { code: "busy" }, { "Retry-After": "0.01" }]
      : [401, { code: "key_revoked" }],
  );
  await assert.rejects(
    bot.start(),
    (e) => e instanceof BotError && e.status === 401,
  );
  assert.equal(n, 2);
});
test("can stop a waiting receiver and rejects a concurrent start", async (t) => {
  const bot = await fixture(t, () => [204]);
  const first = bot.start();
  await assert.rejects(bot.start(), /already running/);
  bot.stop();
  await first;
});
test("only a numeric loopback port can override the built-in origin", async (t) => {
  const token = randomUUID();
  for (const port of [0, -1, 65536, 443.5, "443@example.org", "443", NaN]) {
    assert.throws(() => fixtureClient(token, port), /port/);
  }
  for (const key of [undefined, "", { token }, "line\nbreak"])
    assert.throws(
      () => new Client().login(key, { receive: false }),
      /credential/,
    );
  const client = fixtureClient(token);
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url === "https://bot.velity.app/v1/actions/session")
      return Response.json({
        user: { id: "test", username: "test", displayName: "Test" },
        intents: 0,
      });
    assert.equal(url, "https://bot.velity.app/v1/updates");
    assert.equal(options.headers.Authorization, "Bearer " + token);
    assert.equal(options.redirect, "error");
    client.stop();
    return new Response(null, { status: 204 });
  });
  await client.start();
});
test("rejects view-once flags, media and embedded content before dispatch", async (t) => {
  const { command, ...base } = event;
  for (const unsafe of [
    { ...event, viewOnce: true },
    { ...event, command: { ...command, media: [{ viewOnce: true }] } },
    { ...base, kind: "message.created", text: "hi", reply: { viewOnce: true } },
    { ...base, kind: "message.created", text: "hi", media: [{ id: "m" }] },
  ]) {
    const bot = await fixture(t, (req) => {
      assert.equal(req.url, "/v1/updates");
      return [200, { ...delivery(), event: unsafe }];
    });
    const fail = () => assert.fail("unexpected dispatch");
    bot.on("command", fail).on("message", fail);
    await assert.rejects(bot.start(), /Invalid update|Unsupported event/);
  }
});
test("accepts a text-only delivery and acknowledges after the handler finishes", async (t) => {
  const { command, ...base } = event;
  let text;
  const bot = await fixture(t, (req, body) => {
    if (req.url === "/v1/updates")
      return [
        200,
        {
          ...delivery(),
          event: { ...base, kind: "message.created", text: "hello" },
        },
      ];
    assert.equal(req.url, "/v1/updates/ack");
    assert.equal(text, "hello");
    assert.deepEqual(body, delivery().receipt);
    return [204];
  });
  bot.on("message", (ctx) => {
    text = ctx.event.text;
    bot.stop();
  });
  await bot.start();
});

test("one comment reply stays attached to the mentioned public post", async (t) => {
  const { command, chatId, messageId, senderId, ...base } = event;
  const mention = {
    ...base,
    kind: "comment.mention",
    commentId: "c",
    text: "hey",
    post: { id: "post", authorId: "a", text: "hello", media: [] },
  };
  const bot = await fixture(t, (req, body) => {
    if (req.url === "/v1/updates")
      return [200, { ...delivery(), event: mention }];
    if (req.url === "/v1/actions/reply-comment") {
      assert.deepEqual(body, {
        postId: "post",
        commentId: "c",
        text: "hi",
        updateId: "upd",
        deliveryId: "attempt_1",
      });
      return [200, { commentId: "r" }];
    }
    assert.equal(req.url, "/v1/updates/ack");
    return [204];
  });
  bot.on("commentMention", async (ctx) => {
    assert.deepEqual(ctx.event, mention);
    await ctx.send("hi");
    bot.stop();
  });
  await bot.start();
});
test("group installation, command registration and explicit moderation", async (t) => {
  const { command, messageId, senderId, ...base } = event;
  let step = 0;
  const bot = await fixture(t, (req, body) => {
    switch (req.url) {
      case "/v1/actions/commands":
        assert.equal(body.commands[0].name, "ping");
        return [204];
      case "/v1/updates":
        return [
          200,
          step++
            ? delivery()
            : { ...delivery(), event: { ...base, kind: "group.added" } },
        ];
      case "/v1/actions/moderate":
        assert.equal(body.action, "pin");
        assert.equal(body.updateId, "upd");
        assert.equal(body.deliveryId, "attempt_1");
        return [204];
      case "/v1/updates/ack":
        return [204];
      default:
        assert.fail(req.url);
    }
  });
  await bot.setCommands([{ name: "ping", description: "ping" }]);
  await assert.rejects(
    bot.setCommands([{ name: "/bad", description: "ping" }]),
  );
  for (const command of [
    { description: "ping" },
    { name: "ping", description: "first\nsecond" },
    { name: "ping", description: null },
  ]) {
    await assert.rejects(bot.setCommands([command]), /Invalid command list/);
  }
  let joined = false;
  bot.on("groupAdded", (ctx) => {
    joined = ctx.event.kind === "group.added";
  });
  bot.on("command", async (ctx) => {
    assert.ok(joined);
    await assert.rejects(
      bot.moderate(ctx.event, "pin", 2),
      /Invalid moderation request/,
    );
    await assert.rejects(
      bot.moderate(ctx.event, "ban"),
      /Invalid moderation request/,
    );
    await bot.moderate(ctx.event, "pin");
    bot.stop();
  });
  await bot.start();
});
test("files and video parts use signed PUTs without a bot token", async (t) => {
  const bytes = Uint8Array.of(1, 2, 3);
  let current,
    videoChecks = 0,
    puts = 0;
  const token = randomUUID();
  const bot = fixtureClient(token);
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const u = new URL(url);
    if (u.hostname === "storage.example.org") {
      assert.equal(opts.method, "PUT");
      assert.equal(opts.headers.has("authorization"), false);
      assert.equal(opts.redirect, "error");
      puts++;
      return new Response(null, { status: 204 });
    }
    assert.equal(u.hostname, "bot.velity.app");
    assert.equal(opts.headers.Authorization, "Bearer " + token);
    const body = JSON.parse(opts.body);
    if (u.pathname.endsWith("/reserve")) {
      current = body.kind;
      const part = {
        uploadUrl: "https://storage.example.org/data",
        headers: { "Content-Type": body.mime },
      };
      if (current === "video") {
        assert.equal(body.hlsParts.segments.length, 2);
        return Response.json({
          id: "video",
          parts: [
            { ...part, role: "init", index: 0 },
            { ...part, role: "segment", index: 0 },
            { ...part, role: "segment", index: 1 },
          ],
        });
      }
      assert.match(body.checksum, /^[0-9a-f]{64}$/);
      return Response.json({ id: current, ...part });
    }
    if (u.pathname.endsWith("/finalize"))
      return Response.json({ state: "processing" });
    if (u.pathname.endsWith("/status")) {
      const state =
        current === "video" && ++videoChecks <= 2 ? "processing" : "ready";
      return Response.json({ id: current, kind: current, state });
    }
    if (u.pathname.endsWith("/avatar")) {
      assert.equal(body.id, "image");
      return new Response(null, { status: 204 });
    }
    if (u.pathname.endsWith("/messages")) {
      assert.equal(body.media[0].kind, "file");
      return Response.json({ messageId: "yes", content: "", revision: 1 });
    }
    assert.fail(u.pathname);
  });
  const file = await bot.upload(bytes, { mime: "text/plain", kind: "file" });
  await bot.sendMessage("chat", "", { media: [file], idempotencyKey: "op" });
  await bot.setAvatar(bytes, "image/png");
  await bot.uploadVideo(bytes, [bytes, bytes]);
  assert.equal(puts, 5);
  assert.equal(videoChecks, 3);
});
test("a view-once marker nested in a media reference stops dispatch", async (t) => {
  const bot = await fixture(t, () => [
    200,
    {
      ...delivery(),
      event: { ...event, media: [{ id: "x", kind: "image", viewOnce: true }] },
    },
  ]);
  await assert.rejects(bot.start(), /Invalid update/);
});

test("transient ACK errors retry only the same receipt", async (t) => {
  let handled = 0,
    attempts = 0;
  const bot = await fixture(t, (req, body) => {
    if (req.url === "/v1/updates") return [200, delivery()];
    assert.equal(req.url, "/v1/updates/ack");
    assert.deepEqual(body, delivery().receipt);
    return [[502], [429], [204]][attempts++];
  });
  bot.on("command", () => {
    handled++;
    bot.stop();
  });
  await bot.start();
  assert.equal(handled, 1);
  assert.equal(attempts, 3);
});
for (const [status, code, attempts] of [
  [409, "stale", 1],
  [503, "system_disabled", 1],
  [503, "busy", 3],
]) {
  test("ACK retry limit for " + code, async (t) => {
    let count = 0;
    const bot = await fixture(t, (req) => {
      if (req.url === "/v1/updates") return [200, delivery()];
      count++;
      return [status, { code }];
    });
    bot.on("command", () => bot.stop());
    await assert.rejects(bot.start(), { status, code });
    assert.equal(count, attempts);
  });
}

test("rejects oversized and malformed responses without echoing private content", async (t) => {
  const bot = fixtureClient(randomUUID());
  const replies = ["private payload", "x".repeat(2 * 1024 * 1024 + 1)];
  t.mock.method(globalThis, "fetch", async () => new Response(replies.shift()));
  await assert.rejects(bot.start(), { message: "Invalid API response" });
  await assert.rejects(bot.start(), { message: "API response too large" });
});

test("unrecognized or conflicting storage headers cancel before any file leaves", async (t) => {
  const bot = fixtureClient(randomUUID());
  const requests = [];
  const headers = [
    { "X-Private": "unexpected" },
    { "Content-Length": "2" },
    { "Content-Type": "image/png", "content-type": "image/png" },
  ];
  t.mock.method(globalThis, "fetch", async (url) => {
    requests.push(new URL(url).pathname);
    if (url.endsWith("/cancel")) return new Response(null, { status: 204 });
    return Response.json({
      id: "fixture",
      uploadUrl: "https://example.invalid/file",
      headers: headers.shift(),
    });
  });
  for (let i = 0; i < 3; i++)
    await assert.rejects(
      bot.upload(Uint8Array.of(1), { kind: "file", mime: "text/plain" }),
      /Invalid upload headers/,
    );
  assert.deepEqual(
    requests,
    Array(3).fill(["/v1/actions/reserve", "/v1/actions/cancel"]).flat(),
  );
});

test("stale callbacks cannot borrow the next delivery's receipt", async (t) => {
  let calls = 0,
    stale;
  const file = { id: "photo", kind: "image" };
  const bot = await fixture(t, (req, body) => {
    if (req.url === "/v1/updates")
      return [
        200,
        { ...delivery(++calls), event: { ...event, media: [file] } },
      ];
    if (req.url === "/v1/actions/media") {
      assert.deepEqual(body, {
        id: "photo",
        updateId: "upd",
        deliveryId: "attempt_2",
      });
      return [200, { id: "photo", url: "https://example.invalid/media" }];
    }
    assert.equal(req.url, "/v1/updates/ack");
    return [204];
  });
  bot.on("command", async (ctx) => {
    if (!stale) {
      stale = ctx;
      return;
    }
    await assert.rejects(stale.send("late"), /outside/);
    await assert.rejects(bot.moderate(stale.event, "pin"), /outside/);
    await assert.rejects(bot.getMedia(stale.event, file), /outside/);
    await bot.getMedia(ctx.event, file);
    bot.stop();
  });
  await bot.start();
});

test("listeners run once in order using a snapshot and a shared reply sequence", async (t) => {
  const calls = [];
  let count = 0;
  const client = await fixture(t, (req, body) => {
    if (req.url === "/v1/updates") return [200, delivery(++count)];
    if (req.url === "/v1/updates/ack") {
      calls.push("ack");
      if (count === 2) client.stop();
      return [204];
    }
    assert.equal(req.url, "/v1/chats/c1/messages");
    calls.push(req.headers["idempotency-key"]);
    assert.equal(body.deliveryId, "attempt_" + count);
    return [200, { messageId: "sent", content: body.text, revision: 1 }];
  });
  const second = (ctx) => ctx.send("second");
  const first = async (ctx) => {
    assert.equal(ctx.name, "ping");
    assert.equal(ctx.args, "");
    assert.equal(ctx.chatId, "c1");
    client.off("command", second);
    await ctx.send("first");
  };
  client.on("command", first).on("command", first).on("command", second);
  await client.start();
  assert.deepEqual(calls, [
    "upd_reply_1",
    "upd_reply_2",
    "ack",
    "upd_reply_1",
    "ack",
  ]);
});
test("a chat start can send an attachment without referencing a message", async (t) => {
  const { command, messageId, senderId, ...base } = event;
  const file = { id: "a", kind: "file" };
  const client = await fixture(t, (req, body) => {
    if (req.url === "/v1/updates")
      return [200, { ...delivery(), event: { ...base, kind: "chat.started" } }];
    if (req.url === "/v1/updates/ack") {
      client.stop();
      return [204];
    }
    assert.equal(req.url, "/v1/chats/c1/messages");
    assert.deepEqual(body, { ...delivery().receipt, text: "", media: [file] });
    return [200, { messageId: "sent", content: body.text, revision: 1 }];
  });
  client.on("groupAdded", () => assert.fail("unexpected group event"));
  client.on("chatStarted", (ctx) => ctx.send("", { media: [file] }));
  await client.start();
});
test("invalid event names and listeners fail during registration", () => {
  const client = fixtureClient(randomUUID());
  for (const name of ["constructor", "__proto__", "unknown", "Command"])
    assert.throws(() => client.on(name, () => {}), TypeError);
  assert.throws(() => client.on("message", null), TypeError);
});

test(
  "a transient lease failure retries the receipt without rerunning the handler",
  { timeout: 10000 },
  async (t) => {
    let renewals = 0,
      acknowledgements = 0,
      handled = 0;
    const renewed = Promise.withResolvers();
    const bot = await fixture(t, (req, body) => {
      if (req.url === "/v1/updates") return [200, delivery()];
      assert.deepEqual(body, delivery().receipt);
      if (req.url === "/v1/actions/renew") {
        if (++renewals === 1) return [502];
        renewed.resolve();
        return [204];
      }
      assert.equal(req.url, "/v1/updates/ack");
      acknowledgements++;
      return [204];
    });
    bot.on("command", async () => {
      handled++;
      await renewed.promise;
      bot.stop();
    });
    await bot.start();
    assert.deepEqual([handled, renewals, acknowledgements], [1, 2, 1]);
  },
);

test("rate limit delays are exposed to callers without replaying a send", async (t) => {
  let sent = 0;
  const bot = await fixture(t, () => {
    sent++;
    return [429, undefined, { "retry-after": "42" }];
  });
  await assert.rejects(
    bot.sendMessage("c1", "pong", { idempotencyKey: "one" }),
    { status: 429, retryAfterMs: 42000 },
  );
  assert.equal(sent, 1);
});

test("publication uses one stable operation header and one video for Reels", async (t) => {
  const calls = [];
  const client = await fixture(t, (req, body) => {
    calls.push([req.url, req.headers["idempotency-key"], body]);
    return [
      200,
      {
        postId: "p",
        status: "held_for_review",
        publicationIntervalSeconds: 60,
      },
    ];
  });
  const video = { id: "v", kind: "video" };
  assert.deepEqual(
    await client.publishReel(video, { idempotencyKey: "clip", text: "hey" }),
    { postId: "p", status: "held_for_review", publicationIntervalSeconds: 60 },
  );
  await client.publishPost({
    idempotencyKey: "news",
    text: "today",
    commentsEnabled: false,
  });
  await assert.rejects(
    client.publishReel({ id: "i", kind: "image" }, { idempotencyKey: "bad" }),
  );
  await assert.rejects(
    client.publishPost({ idempotencyKey: "bad", media: [video, video] }),
  );
  assert.deepEqual(calls, [
    [
      "/v1/actions/publish",
      "clip",
      { text: "hey", media: [video], commentsEnabled: true },
    ],
    [
      "/v1/actions/publish",
      "news",
      { text: "today", media: [], commentsEnabled: false },
    ],
  ]);
});
test("publication cooldowns carry the server's retry time", async (t) => {
  const client = await fixture(t, () => [429, null, { "Retry-After": "3601" }]);
  await assert.rejects(
    client.publishPost({ text: "a", idempotencyKey: "p" }),
    (err) => err.status === 429 && err.retryAfterMs === 3601000,
  );
});

test("rejects invalid upload scopes, sizes and duplicate bindings before I/O", async (t) => {
  const bot = fixtureClient(randomUUID());
  const network = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("unexpected I/O");
  });
  const data = Uint8Array.of(1);
  for (const purpose of ["avatar", "post"]) {
    await assert.rejects(
      bot.upload(data, { kind: "file", mime: "text/plain", purpose }),
      /Invalid upload/,
    );
  }
  await assert.rejects(
    bot.setAvatar(new Uint8Array(5 * 1024 * 1024 + 1), "image/png"),
    /Invalid upload/,
  );
  await assert.rejects(
    bot.uploadVideo(data, Array(121).fill(data)),
    /Expected HLS/,
  );
  await assert.rejects(
    bot.uploadVideo(data, Array(100).fill(new Uint8Array(1024 * 1024))),
    /Expected HLS/,
  );
  await assert.rejects(
    bot.upload(data, {
      kind: "image",
      mime: "image/png",
      signal: AbortSignal.abort(),
    }),
    { name: "AbortError" },
  );
  const media = Array.from({ length: 11 }, (_, i) => ({
    id: "item" + i,
    kind: "file",
  }));
  for (const items of [media, [media[0], media[0]]]) {
    await assert.rejects(
      bot.sendMessage("test", "", { idempotencyKey: "valid", media: items }),
      /Invalid message/,
    );
  }
  assert.equal(network.mock.calls.length, 0);
});

test("rejects sparse command, attachment and video arrays before I/O", async (t) => {
  const bot = fixtureClient(randomUUID());
  const network = t.mock.method(globalThis, "fetch", async () => {
    throw new Error("unexpected I/O");
  });
  const hole = Array(1);
  await assert.rejects(bot.setCommands(hole), /Invalid command list/);
  await assert.rejects(
    bot.publishPost({ idempotencyKey: "post", media: hole }),
    /Invalid post/,
  );
  await assert.rejects(
    bot.sendMessage("test", "", { idempotencyKey: "chat", media: hole }),
    /Invalid message/,
  );
  await assert.rejects(bot.uploadVideo(Uint8Array.of(1), hole), /Expected HLS/);
  assert.equal(network.mock.calls.length, 0);
});

test("edits use a matching message and next revision", async (t) => {
  let calls = 0;
  const bot = await fixture(t, (req, body) => {
    calls++;
    assert.equal(req.url, "/v1/actions/edit");
    assert.equal(body.chatId, "chat");
    assert.equal(body.messageId, "msg");
    assert.equal(body.text, "done");
    return [200, { messageId: "msg", revision: 2, content: "done" }];
  });
  for (const text of [" ", "velity:poll:{}", " ｖｅｌｉｔｙ：x"])
    await assert.rejects(bot.editMessage("chat", "msg", text));
  await assert.rejects(bot.editMessage("chat", "msg", "done", 0));
  assert.deepEqual(await bot.editMessage("chat", "msg", "done"), {
    messageId: "msg",
    revision: 2,
  });
  await assert.rejects(bot.editMessage("chat", "msg", "done", 2));
  assert.equal(calls, 2);
});

test("HTTP media needs explicit local opt-in and exact loopback port", async (t) => {
  const token = randomUUID();
  const local = fixtureClient(token, 8920, { mediaPort: 4101 });
  assert.throws(
    () => fixtureClient(token, 8920, { mediaPort: -1 }),
    RangeError,
  );
  let dest = "http://127.0.0.1:4101/file";
  let puts = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (opts.method === "PUT") {
      puts++;
      assert.equal(String(url), "http://127.0.0.1:4101/file");
      assert.equal(opts.headers.has("authorization"), false);
      return new Response(null, { status: 204 });
    }
    if (String(url).endsWith("/reserve"))
      return Response.json({ id: "file", uploadUrl: dest, headers: {} });
    return Response.json({ id: "file", kind: "file", state: "ready" });
  });
  const run = (bot) =>
    bot.upload(Buffer.from("test"), { kind: "file", mime: "text/plain" });
  await assert.rejects(run(fixtureClient(token)), /Invalid media URL/);
  await assert.rejects(run(fixtureClient(token, 8920)), /Invalid media URL/);
  await run(local);
  for (const url of [
    "http://127.0.0.1:4102/file",
    "http://example.org:4101/file",
    "http://user@127.0.0.1:4101/file",
  ]) {
    dest = url;
    await assert.rejects(run(local), /Invalid media URL/);
  }
  assert.equal(puts, 1);
});

test("retry uses the same key and body and a long cooldown suppresses extra sends", async (t) => {
  const calls = [];
  const client = await fixture(t, (req, body) => {
    calls.push([req.headers["idempotency-key"], body]);
    if (calls.length === 1) return [429, {}, { "retry-after": "0.01" }];
    if (calls.length === 2)
      return [200, { messageId: "m1", content: "ok", revision: 1 }];
    return [
      429,
      {},
      { "retry-after": new Date(Date.now() + 60000).toUTCString() },
    ];
  });
  const send = (key) =>
    client.sendMessage("c1", "ok", {
      idempotencyKey: key,
      components: [{ type: "button", custom_id: "b", label: "Go" }],
    });
  await send("k1");
  assert.deepEqual(calls[0], calls[1]);
  assert.equal(calls[0][0], "k1");
  for (const key of ["k2", "k3"])
    await assert.rejects(
      send(key),
      (e) => e.status === 429 && e.retryAfterMs > 10000,
    );
  assert.equal(calls.length, 3);
});

test("component validation and collector cancellation", async (t) => {
  const bot = await fixture(t, () => assert.fail("invalid component sent"));
  const item = { type: "button", custom_id: "b", label: "Go" };
  for (const components of [
    [item, item],
    [{ ...item, type: "form", fields: [] }],
    [{ ...item, type: "select", options: [item, item] }],
  ]) {
    await assert.rejects(
      bot.sendMessage("c1", "ok", { idempotencyKey: "k1", components }),
      RangeError,
    );
  }
  const ctrl = new AbortController();
  const collector = bot.createCollector("interaction", {
    signal: ctrl.signal,
    max: 2,
  });
  ctrl.abort();
  assert.deepEqual(await collector.done, []);
  assert.equal(collector.reason, "cancel");
  assert.throws(() => new Client({ concurrency: 17 }), RangeError);
});

test("login is the only credential and endpoint boundary", () => {
  for (const options of [
    "fixture",
    { port: 8920 },
    { token: "fixture" },
    { local: true },
    { intents: [3] },
    { intents: null },
    { concurrency: null },
  ])
    assert.throws(() => new Client(options));
  const bot = new Client();
  for (const options of [
    { port: 8920 },
    { local: true },
    { local: false, port: 8920 },
    { local: "true" },
    { mediaPort: 1 },
    { receive: 0 },
    { base: "example" },
    { local: true, port: 1, tls: "no" },
  ])
    assert.throws(() => bot.login("fixture", options));
  void bot.login("fixture", { receive: false });
  assert.throws(() =>
    bot.login("fixture", { local: true, port: 8920, receive: false }),
  );
  assert.throws(() => bot.login("changed", { receive: false }));
});
test("menu limits and reserved fields fail before any request", async (t) => {
  const bot = await fixture(t, () => assert.fail("invalid menu sent"));
  const item = {
    type: "select",
    custom_id: "city",
    label: "Choose",
    options: [
      { id: "a", label: "A" },
      { id: "b", label: "B" },
    ],
  };
  const many = Array.from({ length: 11 }, (_, i) => ({
    id: "x" + i,
    label: "y".repeat(60),
  }));
  for (const patch of [
    { custom_id: "constructor" },
    { id: "legacy" },
    { label: "\u200b" },
    { label: "a".repeat(49) },
    { label: "a\nb" },
    { maxValues: null },
    { maxValues: 3 },
    { minValues: 2 },
    { minValues: 0 },
    { maxValues: 1.2 },
    { maxValues: "2" },
    { options: many },
    { options: [...item.options, ...item.options] },
    { fields: [] },
    { options: [{ id: "a", label: "foo", value: "unexpected" }] },
  ]) {
    await assert.rejects(
      bot.sendMessage("c", "go", {
        idempotencyKey: "key",
        components: [{ ...item, ...patch }],
      }),
      RangeError,
    );
  }
  for (const components of [
    Array(6).fill(item),
    Array.from({ length: 5 }, (_, i) => ({
      ...item,
      custom_id: "k" + i,
      options: many.slice(0, 10),
    })),
    [{ type: "form", custom_id: "x", label: "x", fields: many.slice(0, 6) }],
  ])
    await assert.rejects(
      bot.sendMessage("c", "go", { idempotencyKey: "key", components }),
      RangeError,
    );
});

test("a cancelled handler or falsy rejection fails the receiver without ack", async (t) => {
  for (const reason of [
    new DOMException("handler", "AbortError"),
    undefined,
    0,
  ]) {
    const bot = await fixture(t, (req) => {
      assert.equal(req.url, "/v1/updates");
      return [200, delivery()];
    });
    let errors = 0;
    bot.on("error", () => {
      errors++;
    });
    bot.on("command", async () => {
      throw reason;
    });
    await assert.rejects(bot.start(), /handler|Delivery failed/);
    assert.equal(errors, 1);
  }
});

test("invalid collectors leave no subscriptions", () => {
  const bot = new Client();
  assert.throws(() => bot.createCollector("ready"), TypeError);
  for (const options of [{ signal: {} }, { filter: 1 }, { onCollect: "bad" }])
    assert.throws(() => bot.createCollector("message", options), TypeError);
  assert.equal(bot.listenerCount("message"), 0);
});

test("poll failures keep their backoff across successful session renewals", async (t) => {
  const bot = await fixture(t, () => [503, {}]);
  const attempts = [];
  bot.on("reconnect", (n) => {
    attempts.push(n);
    if (attempts.length === 3) bot.stop();
  });
  await bot.start();
  assert.deepEqual(attempts, [1, 2, 3]);
});

test("overlapping listener snapshots run once only once", async (t) => {
  const bot = new Client({ concurrency: 2 });
  let index = 0,
    count = 0;
  const barrier = Promise.withResolvers();
  const both = Promise.withResolvers();
  let finished = 0;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const path = new URL(url).pathname;
    if (path === "/v1/actions/session")
      return Response.json({
        user: { id: "bot", username: "bot", displayName: "Bot" },
        intents: bot.intents,
      });
    if (path === "/v1/updates/ack") {
      if (++finished === 2) bot.stop();
      return new Response(null, { status: 204 });
    }
    if (index >= 2) {
      await both.promise;
      return new Response(null, { status: 204 });
    }
    const id = "u" + ++index;
    return Response.json({
      event: { ...event, updateId: id, messageId: id },
      receipt: { updateId: id, deliveryId: id },
    });
  });
  bot.on("command", async () => {
    if (index === 2) barrier.resolve();
    await barrier.promise;
  });
  bot.once("command", () => {
    count++;
  });
  bot.on("command", () => {
    both.resolve();
  });
  await bot.login("fixture");
  assert.equal(count, 1);
  assert.equal(finished, 2);
});
