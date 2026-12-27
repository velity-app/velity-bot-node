// Loaded only by the package check in an isolated consumer process.
import assert from "node:assert/strict";
import { basename } from "node:path";
const example = basename(process.argv[1]);
const command = example === "trip.mjs" ? "trip" : "ping";
let acknowledged = false;
let replied = false;
let registered = false;
let delivered = false;
let read = false;
process.on("exit", () => {
  assert.ok(
    example === "community.mjs" ? read : registered && replied && acknowledged,
  );
});
globalThis.fetch = async (url, options) => {
  const { origin, pathname } = new URL(url);
  assert.equal(origin, "https://bot.velity.app");
  assert.equal(options.headers.Authorization, "Bearer fixture");
  const data = options.body && JSON.parse(options.body);
  switch (pathname) {
    case "/v1/actions/community":
      read = true;
      return Response.json({ items: [], nextCursor: null });
    case "/v1/actions/session":
      return Response.json({
        user: { id: "bot", username: "demo", displayName: "Demo" },
        intents: data.intents,
      });
    case "/v1/actions/commands":
      registered = data.commands.some((c) => c.name === command);
      return new Response(null, { status: 204 });
    case "/v1/updates":
      if (delivered) {
        if (!acknowledged)
          await new Promise((resolve) => setImmediate(resolve));
        process.emit("SIGTERM");
        return new Response(null, { status: 204 });
      }
      delivered = true;
      return Response.json({
        event: {
          kind: "command",
          version: 1,
          command: { name: command, args: "" },
          chatId: "chat",
          messageId: "msg",
          senderId: "alice",
          updateId: "upd",
          occurredAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 30000).toISOString(),
        },
        receipt: { updateId: "upd", deliveryId: "attempt" },
      });
    case "/v1/chats/chat/messages":
      if (command === "trip") assert.equal(data.components.length, 3);
      else assert.match(data.text, /pong/i);
      replied = true;
      return Response.json({
        messageId: "reply",
        revision: 1,
        content: data.text,
      });
    case "/v1/updates/ack":
      acknowledged = true;
      return new Response(null, { status: 204 });
    default:
      assert.fail(pathname);
  }
};
