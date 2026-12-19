# Velity for Node.js

Build a bot in JavaScript or TypeScript. Your code runs on your own infrastructure. The SDK runs on Node.js 22.14+ with ESM and has no runtime dependencies.

```sh
npm i velity
```

## Handle a command

Create a bot under Settings → Bot. Save its one-time token in your secret manager and expose it to your process as `VELITY_BOT_TOKEN`. The [ping example](https://github.com/velity-app/velity-bot-node/blob/main/examples/ping.mjs) registers one command and answers it in the conversation where it was invoked.

```js
import { Client } from "velity"

const client = new Client(process.env.VELITY_BOT_TOKEN)

client.on("command", ctx => {
  if (ctx.name === "ping") return ctx.send("pong")
})

process.once("SIGTERM", () => client.stop())
await client.setCommands([{ name: "ping", description: "Check availability" }])
await client.start()
```

The client connects to `bot.velity.app` over HTTPS on port 443 and receives events by long polling. You need no inbound port. Runtime access depends on the Bot API being enabled and reachable.

Use `setCommands` to replace the command list for your bot. Register up to 50 unique names without the leading slash. Use a lowercase ASCII letter first, then lowercase letters, digits or underscores for a total of at most 32 characters. A group command can target the bot explicitly with `/ping@username`. If several bots register a name, the user selects a recipient.

## Conversations and comments

- A person can start a direct conversation with the Start button or their first message. They can stop or block the bot. A group interaction or comment grants no direct messaging permission.
- Group owners and administrators can add the bot. It can send a greeting immediately. By default it receives mentions, replies to its own messages and selected commands. Administrators can grant broader read access and individual moderation permissions. The API excludes shared profiles, shared posts, stories and voice notes even with full group access.
- A comment mention contains the invoking comment and its public parent post. Reply once in that thread. Access is checked again if the author changes visibility.
- A media reference contains only an ID and kind. View-once messages are excluded. Unknown fields, embedded replies and view-once flags fail validation before dispatch.

## Events

Register listeners with `client.on(name, listener)`. The event name determines the TypeScript type of `ctx`. Every context has `updateId`, the full `event` and a `send` function bound to the current interaction.

| Event | Fields on the context | Where `ctx.send()` goes |
| --- | --- | --- |
| `command` | `name`, `args`, `chatId` | Reply to the selected command |
| `message` | `text`, `chatId` | Reply to the message |
| `chatStarted` | `chatId` | The newly authorized conversation |
| `groupAdded` | `chatId` | The group that added the bot |
| `commentMention` | `text`, `post` | A single reply in the public comment thread |

```js
client.on("groupAdded", ctx => ctx.send("Ready. Try /ping."))

client.on("message", ctx => {
  if (ctx.text === "help") return ctx.send("Use /ping to check availability.")
})

client.on("commentMention", ctx =>
  ctx.send(`This post has ${ctx.post.media.length} attachments.`)
)
```

Register listeners before `start()`. Each event runs a snapshot of its listeners in registration order, once per function reference. Remove a listener with `client.off(name, listener)`. Return or await your asynchronous work. A failed listener stops the remaining listeners and leaves the event unacknowledged.

Use `await client.moderate(ctx.event, "pin", 1)` inside a message or command handler to pin the triggering message for one day. Other allowed durations are 7 and 30 days. The `"delete"` action targets that message and `"remove"` targets its sender. Each action requires its own grant. A missing grant can produce a 403 response.

## Files and avatars

```js
const file = await client.upload(Buffer.from("Report ready"), {
  kind: "file",
  mime: "text/plain",
})
await client.sendMessage(chatId, "report.txt", {
  media: [file],
  idempotencyKey: operationId,
})
```

Inside a chat listener, use `await ctx.send("report.txt", { media: [file] })` instead of addressing a chat manually. For independent sends, use an authorized chat ID and a stable operation ID from your application. Retain the uploaded reference for retries. Each attachment can bind to one message. For inbound attachments use `await client.getMedia(ctx.event, file)` during the handler. Treat returned URLs as sensitive and avoid logging them.

- `upload` accepts bytes for a file, image or audio clip. The server enforces the same media policy as for regular accounts. Each bot has its own quota.
- `uploadVideo(init, segments)` accepts pre-segmented fragmented MP4 bytes. Prepare the initialization segment and ordered media segments before calling it.
- `setAvatar(bytes, mime)` uploads and binds an image. Upload destinations must use HTTPS. Storage PUT requests never carry the bot credential. The client accepts only the upload headers used by Velity, checks a supplied content length against the bytes and cancels invalid reservations. Decoded API responses have a 2 MiB limit. This limit does not apply to file bytes.

## Delivery and recovery

- Run one receiver per bot. Processing is sequential. Calling `stop()` interrupts a waiting poll and lets a running handler finish.
- Use the original event object inside the handler. The SDK attaches the current receipt to replies, moderation and attachment reads. Retained callbacks and copies of the event cannot reuse that receipt. Upgrade the server and SDK together when moving from an earlier preview. The API requires both `updateId` and `deliveryId` on event actions.
- Await each reply. Successful handlers and recognized events without a registered handler are acknowledged. The client renews a running handler’s lease every four seconds within the event lifetime. A thrown error stops the loop without acknowledging the event.
- The service queues up to 128 pending events per bot. When full, it skips new deliveries and preserves the original messages in chat.
- Delivery may repeat before the 15-minute expiry. Replies use stable keys derived from the update ID and reply order. Supply an explicit `idempotencyKey` if your reply order varies. Persist your own record for external effects.
- Polling retries temporary network failures and rate limits with jitter. After a successful handler, the client makes at most three attempts to acknowledge the same receipt, with a two-second timeout each. It stops retrying on a stale receipt or a requested delay above one second. A lost acknowledgement can still cause redelivery. Deduplicate external effects by update ID. A revoked key, incompatible event, failed handler or failed acknowledgement rejects `start()`. Inspect the error without logging credentials or user content.
- Keep tokens outside source control. Rotate a compromised token and restart the receiver with the new one.

## Migrating from velity-bot-node 1.x

Install `velity` and import `Client`. Pass only your token to the constructor. Replace named command handlers with `client.on("command", ctx => …)` and check `ctx.name`. Replace `onStart` with `chatStarted` and `groupAdded`, `onMessage` with `message`, and `onComment` with `commentMention`. Use `ctx.send` for replies. Stop the old receiver before switching.

## Contributing

Run `npm ci --ignore-scripts`, `npm test` and `npm run check:package` in a checkout. Tests use synthetic events. For integration tests only, `Client.local(testToken, port)` connects to IPv4 loopback over HTTP. Pass `{ tls: true }` as a third argument for a trusted local HTTPS server. Never use a real token with a test server.

[Contribution guidelines](https://github.com/velity-app/velity-bot-node/blob/main/CONTRIBUTING.md) · [Community standards](https://github.com/velity-app/velity-bot-node/blob/main/CODE_OF_CONDUCT.md) · [Private security reporting](https://github.com/velity-app/velity-bot-node/security/advisories/new) · [Release notes](https://github.com/velity-app/velity-bot-node/releases) · [MIT license](LICENSE)
