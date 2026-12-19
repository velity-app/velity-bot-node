# Velity Bot SDK for Node.js

Build a bot in TypeScript or JavaScript and run it on infrastructure you control. The client uses native Node.js HTTP APIs with no runtime dependencies.

Use Node.js 22.14+ with ESM. The [separate release tools](CONTRIBUTING.md#releases) run on Node.js 26.15.1. This SDK uses long polling. You need access to a Velity Bot API endpoint and a bot token to run your own bot. Install the public package with npm.

```sh
npm install velity-bot-node
```

[API examples](#handle-a-command) · [Release notes](https://github.com/velity-app/velity-bot-node/releases) · [npm](https://www.npmjs.com/package/velity-bot-node)

## Try it locally

```sh
npm ci
npm test
npm run check:package
```

Tests supply a local server and synthetic events. No account or credentials are required. To use this checkout from another project, run `npm pack` after building and install the resulting tarball there.

## Handle a command

Set `VELITY_BOT_API` to the API root supplied by your operator including `/v1`. Supply `VELITY_BOT_TOKEN` through your environment. Use HTTPS outside local tests. Register the command on the server before running the [ping example](examples/ping.mjs).

```js
import { Bot } from "velity-bot-node"

const bot = new Bot({
  token: process.env.VELITY_BOT_TOKEN,
  baseUrl: process.env.VELITY_BOT_API,
})
await bot.setCommands([{ name: "ping", description: "Check whether the bot is available" }])
bot.command("ping", async ctx => {
  await ctx.reply("pong")
})
process.once("SIGTERM", () => bot.stop())
await bot.start()
```

Use `setCommands` to replace the command list for your bot. Register up to 50 unique names without the leading slash. Use a lowercase ASCII letter first, then lowercase letters, digits or underscores for a total of at most 32 characters. A group command can target the bot explicitly with `/ping@username`. If several bots register a name, the user selects a recipient.

## Conversations and comments

- A person can start a direct conversation with the Start button or their first message. They can stop or block the bot. A group interaction or comment grants no direct messaging permission.
- Group owners and administrators can add the bot. It can send a greeting immediately. By default it receives mentions, replies to its own messages and selected commands. Administrators can grant broader read access and individual moderation permissions. The API excludes shared profiles, shared posts, stories and voice notes even with full group access.
- A comment mention contains the invoking comment and its public parent post. Reply once in that thread. Access is checked again if the author changes visibility.
- A media reference contains only an ID and kind. View-once messages are excluded. Unknown fields, embedded replies and view-once flags fail validation before dispatch.

Register handlers before calling `start()`.

```js
bot.onStart(async ({ event, reply }) => {
  if (event.kind === "group.added") await reply("Ready. Try /ping.")
})
bot.onMessage(async ({ event, reply }) => {
  if (event.text === "help") await reply("Use /ping to check my status.")
})
bot.onComment(async ({ event, reply }) => {
  if (event.text.includes("count")) {
    await reply(`This post has ${event.post.media.length} attachments.`)
  }
})
```

Use `await bot.moderate(event, "pin", 1)` inside a message or command handler to pin the triggering message for one day. Other allowed durations are 7 and 30 days. The `"delete"` action targets that message and `"remove"` targets its sender. Each action requires its own grant. A missing grant can produce a 403 response.

## Files and avatars

```js
const file = await bot.upload(Buffer.from("Report ready"), {
  kind: "file",
  mime: "text/plain",
})
await bot.sendMessage(chatId, "report.txt", {
  media: [file],
  idempotencyKey: operationId,
})
```

Use an authorized chat ID and a stable operation ID from your application. Retain the uploaded reference for retries. Each attachment can bind to one message. For inbound attachments use `await bot.getMedia(event, file)` during the handler. Treat returned URLs as sensitive and avoid logging them.

- `upload` accepts bytes for a file, image or audio clip. The server enforces the same media policy as for regular accounts. Each bot has its own quota.
- `uploadVideo(init, segments)` accepts pre-segmented fragmented MP4 bytes. Prepare the initialization segment and ordered media segments before calling it.
- `setAvatar(bytes, mime)` uploads and binds an image. Upload destinations must use HTTPS. Storage PUT requests never carry the bot credential. The client accepts only the upload headers used by Velity, checks a supplied content length against the bytes and cancels invalid reservations. Decoded API responses have a 2 MiB limit. This limit does not apply to file bytes.

## Delivery and recovery

- Run one receiver per bot. Processing is sequential. Calling `stop()` interrupts a waiting poll and lets a running handler finish.
- Use the original event object inside the handler. The SDK attaches the current receipt to replies, moderation and attachment reads. Retained callbacks and copies of the event cannot reuse that receipt. Upgrade the server and SDK together when moving from an earlier preview. The API now requires both `updateId` and `deliveryId` on event actions.
- Await each reply. Successful handlers and recognized events without a registered handler are acknowledged. The client renews a running handler’s lease every four seconds within the event lifetime. A thrown error stops the loop without acknowledging the event.
- The service queues up to 128 pending events per bot. When full, it skips new deliveries and preserves the original messages in chat.
- Delivery may repeat before the 15-minute expiry. Replies use stable keys derived from the update ID and reply order. Supply an explicit `idempotencyKey` if your reply order varies. Persist your own record for external effects.
- Polling retries temporary network failures and rate limits with jitter. After a successful handler, the client makes at most three attempts to acknowledge the same receipt, with a two-second timeout each. It stops on a stale receipt, explicit shutdown or a requested delay above one second. A lost acknowledgement can still cause redelivery. Deduplicate external effects by update ID. A revoked key, incompatible event, failed handler or failed acknowledgement rejects `start()`. Inspect the error without logging credentials or user content.
- Keep tokens outside source control. Rotate a compromised token and restart the receiver with the new one.

## Contributing

See [contribution guidelines](CONTRIBUTING.md), [community standards](CODE_OF_CONDUCT.md) and [private security reporting](SECURITY.md). Released under the [MIT license](LICENSE).
