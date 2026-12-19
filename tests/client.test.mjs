import { test } from "node:test";
import { strict as assert } from "node:assert";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { Bot, BotError } from "../dist/index.js";

const event = {
  kind: "command",
  version: 1,
  command: { name: "ping", args: "" },
  chatId: "c1",
  messageId: "msg",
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
  return new Bot({
    token,
    baseUrl: "http://127.0.0.1:" + server.address().port + "/v1",
  });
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
      return [200, { messageId: "sent" }];
    }
    assert.deepEqual(body, delivery(attempts).receipt);
    if (attempts === 2) bot.stop();
    return [204];
  });
  bot.command("ping", (ctx) => ctx.reply("pong"));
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
  bot.command("ping", () => {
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
  bot.onMessage(() => assert.fail("wrong handler"));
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
test("does not allow plaintext remote endpoints", () => {
  assert.throws(
    () => new Bot({ token: randomUUID(), baseUrl: "http://example.org/v1" }),
    /HTTPS/,
  );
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
    bot.command("ping", fail).onMessage(fail);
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
  bot.onMessage((ctx) => {
    text = ctx.event.text;
    bot.stop();
  });
  await bot.start();
});

test("one comment reply stays attached to the mentioned public post", async (t) => {
  const { command, chatId, messageId, ...base } = event;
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
  bot.onComment(async (ctx) => {
    assert.deepEqual(ctx.event, mention);
    await ctx.reply("hi");
    bot.stop();
  });
  await bot.start();
});
test("group installation, command registration and explicit moderation", async (t) => {
  const { command, messageId, ...base } = event;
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
  let joined = false;
  bot.onStart((ctx) => {
    joined = ctx.event.kind === "group.added";
  });
  bot.command("ping", async (ctx) => {
    assert.ok(joined);
    await bot.moderate(ctx.event, "pin");
    bot.stop();
  });
  await bot.start();
});
test("files and video parts use signed PUTs without a bot token", async (t) => {
  const bytes = Uint8Array.of(1, 2, 3);
  let current,
    puts = 0;
  const token = randomUUID();
  const bot = new Bot({ baseUrl: "https://api.example.org/v1", token });
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const u = new URL(url);
    if (u.hostname === "storage.example.org") {
      assert.equal(opts.method, "PUT");
      assert.equal(opts.headers.has("authorization"), false);
      assert.equal(opts.redirect, "error");
      puts++;
      return new Response(null, { status: 204 });
    }
    assert.equal(u.hostname, "api.example.org");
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
    if (u.pathname.endsWith("/status"))
      return Response.json({ id: current, kind: current, state: "ready" });
    if (u.pathname.endsWith("/avatar")) {
      assert.equal(body.id, "image");
      return new Response(null, { status: 204 });
    }
    if (u.pathname.endsWith("/messages")) {
      assert.equal(body.media[0].kind, "file");
      return Response.json({ messageId: "yes" });
    }
    assert.fail(u.pathname);
  });
  const file = await bot.upload(bytes, { mime: "text/plain", kind: "file" });
  await bot.sendMessage("chat", "", { media: [file], idempotencyKey: "op" });
  await bot.setAvatar(bytes, "image/png");
  await bot.uploadVideo(bytes, [bytes, bytes]);
  assert.equal(puts, 5);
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
  bot.command("ping", () => {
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
    bot.command("ping", () => bot.stop());
    await assert.rejects(bot.start(), { status, code });
    assert.equal(count, attempts);
  });
}

test("rejects oversized and malformed responses without echoing private content", async (t) => {
  const bot = new Bot({
    baseUrl: "https://example.invalid/v1",
    token: randomUUID(),
  });
  const replies = ["private payload", "x".repeat(2 * 1024 * 1024 + 1)];
  t.mock.method(globalThis, "fetch", async () => new Response(replies.shift()));
  await assert.rejects(bot.start(), { message: "Invalid API response" });
  await assert.rejects(bot.start(), { message: "API response too large" });
});

test("unrecognized or conflicting storage headers cancel before any file leaves", async (t) => {
  const bot = new Bot({
    baseUrl: "https://example.invalid/v1",
    token: randomUUID(),
  });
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
  bot.command("ping", async (ctx) => {
    if (!stale) {
      stale = ctx;
      return;
    }
    await assert.rejects(stale.reply("late"), /outside/);
    await assert.rejects(bot.moderate(stale.event, "pin"), /outside/);
    await assert.rejects(bot.getMedia(stale.event, file), /outside/);
    await bot.getMedia(ctx.event, file);
    bot.stop();
  });
  await bot.start();
});
