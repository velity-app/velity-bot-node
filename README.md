# Velity Bot SDK for Node.js

Build a bot that answers commands, handles interactive cards and works with chat history or public posts. Run it on your own server with Node.js 22.14 or later. The package includes TypeScript declarations, supports ESM and CommonJS, and has no runtime dependencies.

[Quick start](#handle-a-command) · [Examples](#runnable-examples) · [Intents](#login-and-subscriptions) · [Cards](#buttons-menus-and-forms) · [History](#collectors-and-history) · [Community](#read-the-bot-community) · [Recovery](#delivery-and-recovery)

**Early access.** Installing the SDK does not enable the Bot API for your account. Live commands require an enabled gateway and a bot token issued by Velity.

```sh
npm i velity
```

## Handle a command

Create a bot under Settings → Bot. Save its one-time token in your secret manager and expose it to your process as `VELITY_BOT_TOKEN`. The [ping example](https://github.com/velity-app/velity-bot-node/blob/main/examples/ping.mjs) registers one command and answers it in the conversation where it was invoked.

```js
import { Client, intents } from "velity";

const client = new Client({ intents: [intents.Commands] });
client.on("command", (ctx) => {
  if (ctx.name === "ping") return ctx.send("pong");
});
process.once("SIGINT", () => client.stop());
process.once("SIGTERM", () => client.stop());
client.once("ready", () =>
  client.setCommands([{ name: "ping", description: "Check availability" }]),
);
await client.login(process.env.VELITY_BOT_TOKEN);
```

The client connects to `bot.velity.app` over HTTPS on port 443 and receives events by long polling. You need no inbound port. Runtime access depends on the Bot API being enabled and reachable.

Save the script as `ping.mjs`, set the environment variable and run `node ping.mjs`. Open the bot in Velity, start a conversation and send `/ping`. You should receive `pong`. Use Ctrl+C to stop.

## Runnable examples

Use a dedicated test bot. Each receiver replaces its command list. Run one receiver at a time. The community reader only makes read requests.

| Example | Run from a built checkout | What to try |
| --- | --- | --- |
| [Ping](https://github.com/velity-app/velity-bot-node/blob/main/examples/ping.mjs) | `node examples/ping.mjs` | Send `/ping` to verify delivery. |
| [Commands](https://github.com/velity-app/velity-bot-node/blob/main/examples/commands.cjs) | `node examples/commands.cjs` | Try `/echo hello world` and `/userinfo @username` for a cached sender. |
| [Pusula](https://github.com/velity-app/velity-bot-node/blob/main/examples/pusula.mjs) | `node examples/pusula.mjs` | Turkish commands, group greetings, attachments and comment mentions. |
| [Trip planner](https://github.com/velity-app/velity-bot-node/blob/main/examples/trip.mts) | `node --experimental-strip-types examples/trip.mts` | Send `/trip`, choose two stops, then enter a duration. |
| [Community](https://github.com/velity-app/velity-bot-node/blob/main/examples/community.mts) | `node --experimental-strip-types examples/community.mts` | Read up to five public bot posts and one page of replies each. |

Run `npm ci --ignore-scripts` and `npm run build` first in a source checkout. You can also copy any example into a project with `velity` installed.

### Register commands

Use `setCommands` to replace the command list for your bot. Typing `/` shows matching commands in chat. If multiple bots register the same name, the user selects one bot. The bot receives the original command name and arguments without a username suffix. Register up to 50 unique names without the leading slash. Use a lowercase ASCII letter first, then lowercase letters, digits or underscores for a total of at most 32 characters. Give each command a nonempty, single-line description of up to 100 Unicode code points. An empty array clears all commands. A group command can target the bot explicitly with `/ping@username`. If several bots register a name, the user selects a recipient.

## Conversations and comments

- A person can start a direct conversation with the Start button or their first message. They can stop or block the bot. A group interaction or comment grants no direct messaging permission.
- Group owners and administrators can add the bot. It can send a greeting immediately. By default it receives mentions, replies to its own messages and selected commands. Administrators can grant broader read access and individual moderation permissions. The API excludes shared profiles, shared posts, stories and voice notes even with full group access.
- A comment mention contains the invoking comment and its public parent post. Reply once in that thread. Access is checked again if the author changes visibility.
- A media reference contains only an ID and kind. View-once messages are excluded. Unknown fields, embedded replies and view-once flags fail validation before dispatch.

## Login and subscriptions

The [CommonJS example](https://github.com/velity-app/velity-bot-node/blob/main/examples/commands.cjs) implements ping, echo, help and a chat-local user lookup. Register listeners before login.

```js
const { Client, Intents } = require("velity")
const bot = new Client({ intents: [Intents.Commands, Intents.Mentions] })
bot.once("ready", async () => {
  await bot.setCommands([{
    name: "echo", description: "Repeat a phrase",
    options: [{ name: "input", type: "STRING", required: true, description: "Phrase" }]
  }])
})
bot.on("command", cmd => {
  if (cmd.name === "echo") {
    return cmd.reply(cmd.options.getString("input") ?? "Try /echo hello")
  }
})
bot.on("mention", message => message.reply("Try /echo hello"))
bot.login(process.env.VELITY_BOT_TOKEN).catch(() => { process.exitCode = 1 })
```

Pass only intents and concurrency to the constructor. `login(token)` receives updates until stopped. Use `login(token, { local: true, port: 8920, mediaPort: 4101 })` for a test gateway. `receive: false` only binds the credential for REST requests. Authentication then occurs on the first request. A client cannot switch credentials or gateway origins. Use the `ready` event to access `user`, `username`, `readyAt`, `uptime` in milliseconds and `isReady()`. The client waits for command registration in the ready callback before polling. Use `stop()` or `destroy()` to stop. Transient failures emit `disconnect` when connected and `reconnect(attempt)` for retries. Terminal failures emit `error` and reject the running promise. A successful authentication refreshes a 15-minute activity window, subject to account visibility settings.

Use `import * as velity from "velity"` and `new velity.Client({ intents: [velity.intents.Commands, velity.intents.Interactions] })`. The exported `Intent` union supports `satisfies readonly velity.Intent[]` in TypeScript. The numeric bit mask is also supported. Without an explicit selection, the client derives the mask from registered listeners at startup. Restart to apply listener changes to the subscription. The server stores this selection between connections. New bots start with no events. Use `0` for no deliveries or `Intents.All` for all authorized families. Intents cannot grant chat permissions.

| Intents member | Bit | Listener arguments |
| --- | --- | --- |
| Messages | 1 | `message(message)` |
| Commands | 2 | `command(command)` with name, args, options, message, channel, user, reply and send |
| Mentions | 4 | `mention(message)` for directed group messages |
| MessageEdits | 8 | `message_edit(previousSnapshot, currentMessage)` |
| MessageDeletes | 16 | `message_delete(message)` |
| Reactions | 32 | `reaction_update({ user, message, emoji, added })` with `emoji.name` |
| Groups | 64 | `group_added(channel)` or `group_join(channel)`, `group_removed(channel)` or `group_leave(channel)` |
| Chats | 128 | `chatStarted(context)` with channel and send |
| Comments | 256 | `commentMention(context)` with text, post and send |
| Typing | 512 | `typing_start({ user, channel })`, `typing_stop({ user, channel })` |
| Interactions | 1024 | `interaction({ custom_id, type, values, user, message, channel, reply })` |

Group events concern the bot's own membership. Subscribe to one name per transition to avoid duplicate side effects. `groupAdded(context)` exposes a receipt-bound greeting. Group history, edits, deletions, reactions and typing require full read access. Typing expires after five seconds. A removed group may only have an ID.

## Commands and resources

`ctx.name` and `ctx.args` are parsed values. The original target and spacing are preserved in `ctx.message.content`, including commands such as `/echo@atlas   hello`. When the server normalizes a send or edit, the cached message uses the stored text and revision. A successful send clears the typing indicator. A standalone `stopTyping()` follows the same minimum display time as the mobile client.

Use `client.commands` for cached definitions, `fetchCommands()` to refresh and `setCommands(list)` to replace them. Each command supports 25 positional options with unique names and required options first. Quoted strings can contain spaces. The final STRING takes the remaining words. Read `options.valid` and `options.errors` before use. `getString`, `getInteger`, `getNumber`, `getBoolean` and `getUser` return parsed values or undefined. USER returns the ID or username without a leading @. It grants no directory access.

```js
const channel = client.channels.get(chatId)
const recent = await channel.fetchMessages({ limit: 10 })
if (recent.length) {
  const message = channel.messages.get(recent[0].id)
  console.log(message === recent[0]) // true
  await message.react("👍")
  await message.unreact("👍")
}
```

- A client retains up to 2,000 users, 200 channels and 100 messages per channel. Event, history and send results share the same objects while cached. Inspect `.cache` or `.size` on a manager. `client.users.get(id)` returns a known user. Channel and message `get(id)` can create local references without network access.
- Hydrate with `client.channels.fetch(id)`, `channel.messages.fetch(id)` or `message.fetch()`. History is newest first. Use `{ limit, before: lastMessage.id }` for the next page. Use `channel.messages.fetch({ limit: 20 })` for an array. The default is 20 and the maximum is 50 per page. For a longer bounded walk, use `for await (const message of channel.messages.iterate({ limit: 120 })) { /* ... */ }`. The iterator defaults to 50 total, supports an exclusive `before` ID and requests each page on demand. Breaking stops pagination. Each page requires current server permission. A denied request throws even if the local cache contains older messages. Revocation stops new reads, but cannot erase data already delivered to your process. After permission is granted again, the server can include visible history from before that grant, subject to membership and hidden-history boundaries. Do not treat the grant time as the history cutoff. A snapshot or deletion with `partial === true` has no previously cached text.
- Use `channel.send(text, { idempotencyKey })` for independent sends. Without a key each call creates a new operation. Use `typing()` and `stopTyping()` for indicators. `leaveGroup()` requires a group. `leave()` also stops an authorized direct conversation.
- Use `message.reply(text)`, `edit(text)`, `delete()`, `pin(days)` and `unpin()` within your grants. A successful edit updates the cached revision. An incoming message exposes `author`, `user`, `channel`, `content`, `attachments` and its active delivery during dispatch. Deletion evicts the message. The SDK never requests deleted content.

## Buttons, menus and forms

```js
import { Client, Intents } from "velity"

const bot = new Client({ intents: [Intents.Commands, Intents.Interactions], concurrency: 4 })
bot.on("command", ctx => {
  if (ctx.name === "trip") return ctx.reply("Plan your visit", {
    components: [
      { type: "button", custom_id: "start", label: "Quick tour" },
      { type: "select", custom_id: "city", label: "Pick a district",
        options: [{ id: "moda", label: "Moda" }, { id: "balat", label: "Balat" }] },
      { type: "form", custom_id: "trip", label: "Custom tour",
        fields: [{ id: "minutes", label: "Minutes available" }] }
    ]
  })
})
bot.on("interaction", ctx => {
  if (ctx.custom_id === "start") return ctx.reply("Meet at the pier")
  if (ctx.type === "select" && ctx.custom_id === "city") return ctx.reply(ctx.values.choices.join(", "))
  if (ctx.type === "form" && ctx.custom_id === "trip") {
    const minutes = Number(ctx.values.minutes)
    return ctx.reply(Number.isInteger(minutes) && minutes >= 30 ? "Tour requested" : "Allow at least 30 minutes")
  }
})
```

Register the command and start the client as above. Use 1–5 components within 4096 bytes, up to 10 menu choices or 5 required form fields. IDs use 1–48 ASCII letters, digits, underscores or hyphens. Each action has a unique `custom_id`. The SDK maps it to the stored component ID and returns it on the interaction and in history. Option and field IDs are local to that action. Avoid reserved IDs `__proto__`, `constructor` and `prototype`. Labels allow 48 graphemes for actions and 60 for choices or fields. Form answers are limited to 256 graphemes each. Set `minValues` and `maxValues` between 1 and the number of choices (both default to 1). Select results include ordered `values.choices`. Single-choice results also expose `values.choice`. Use `satisfies readonly Component[]` and narrow `Interaction` by `type` for editor completion. Cards remain reusable while the message and permissions remain valid. Each new tap produces a new update. Retries of the same submission are deduplicated. Editing or retracting the card disables it. Avoid asking for secrets. Validate answers in your handler.

## Collectors and history

Use `channel.createMessageCollector({ filter: m => m.author?.id === user.id, max: 1, time: 90000, onCollect: m => m.reply("Received") })` with the Messages intent. Read `collector.collected`, call `stop()` or supply an AbortSignal as `signal`. The `done` promise resolves to collected items. The end reason is available as `reason`. Limits default to 100 items and 60 seconds, with maxima of 10,000 and 900 seconds. Collectors live in memory. Use `client.createCollector("interaction", options)` to capture actions. Register callbacks and return from a sequential handler. Awaiting `channel.awaitMessages(options)` within it blocks the next delivery until timeout. Await from outside the handler or reserve capacity.

`channel.messages.search({ query: "pier", authorId, hasMedia: true, since, until, limit: 20 })` uses literal text and millisecond timestamps, including the start and excluding the end. Choose one cursor among `before`, `after`, `around` and `messageId`. Forward pages start with the earliest newer message. Around pages start with the closest message. Use `fetchPinned()` for the first pinned page and `iterate({ pinned: true, limit: 120 })` for a longer scan. History exposes `createdAt`, `createdTimestamp` and `replyToMessageId`. Use `message.fetchReference()` for a visible parent.

Ordinary requests queue by route. History permits 60 calls per sliding minute. A 429 triggers at most two retries with the original operation key. Delays above ten seconds surface as a `BotError` and prevent immediate repeat requests. Polling, lease renewal and acknowledgements have their own recovery paths.

## Listeners

```js
client.on("groupAdded", ctx => ctx.send("Ready. Try /ping."))

client.on("message", ctx => {
  if (ctx.text === "help") return ctx.send("Use /ping to check availability.")
})

client.on("commentMention", ctx =>
  ctx.send(`This post has ${ctx.post.media.length} attachments.`)
)
```

Register listeners before `login()`. A `once` listener runs at most once even when deliveries overlap. Each event runs a snapshot of its listeners in registration order, once per function reference. Remove a listener with `client.off(name, listener)`. Return or await your asynchronous work. A failed listener stops the remaining listeners and leaves the event unacknowledged.

Use `await client.moderate(ctx.event, "pin", 1)` inside a message or command handler to pin the triggering message for one day. Other allowed durations are 7 and 30 days. The `"delete"` action targets that message and `"remove"` targets its sender. Each action requires its own grant. The SDK checks the action, event kind and duration before sending a request. A missing grant can produce a 403 response. The bot cannot delete an administrator’s message or remove an administrator, including the group owner. Deleting the triggering message ends access to that message. Finish any work that needs the original message first.

## Edit a bot message

Within 15 minutes of sending a message, the bot can update its own text while it still has permission to send in that chat. Keep the returned revision for the next edit. A stale revision returns HTTP 409. The original attachments stay in place.

```js
const { messageId } = await ctx.send("Preparing your route…")
const { revision } = await client.editMessage(ctx.chatId, messageId, "Route ready")
await client.editMessage(ctx.chatId, messageId, "Route ready · 3 stops", revision)
```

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

Inside a chat listener, use `await ctx.send("report.txt", { media: [file] })` instead of addressing a chat manually. For independent sends, use an authorized chat ID and a stable operation ID from your application. Retain the uploaded reference for retries. Use up to ten distinct attachments per message. You can mix files, audio, images and video in one message and omit the caption by passing an empty string. Supply a dense array of references with no missing entries. The mobile client uses the file MIME type to label documents independently of the caption. Each attachment can bind to one message. For inbound attachments use `await client.getMedia(ctx.event, file)` during the handler. Treat returned URLs as sensitive and avoid logging them.

- `upload` accepts bytes for a file, image or audio clip. The server enforces the same media policy as for regular accounts. Each bot has its own quota. The SDK checks size and purpose before reserving storage. After finalization it checks readiness immediately, then waits 100, 200, 400 and 800 ms between checks, capped at one second thereafter. Avatars require an image up to 5 MiB. Posts accept images and videos. Files, images, audio and videos in messages and images and videos in posts are limited to 100 MiB each.
- `uploadVideo(init, segments)` accepts pre-segmented fragmented MP4 bytes. Prepare the initialization segment and up to 120 ordered media segments before calling it.
- `setAvatar(bytes, mime)` uploads and binds an image. Upload destinations require HTTPS by default. Storage PUT requests never carry the bot credential. The client accepts only the upload headers used by Velity, checks a supplied content length against the bytes and cancels invalid reservations. Decoded API responses have a 2 MiB limit. This limit does not apply to file bytes.

## Delivery and recovery

- Run one receiver per bot. Processing is sequential by default. Set `concurrency` to a value from 1 to 16 to bound simultaneous deliveries. Each has a separate lease and acknowledgement. Even within one chat, handlers may finish out of order. Calling `stop()` interrupts a waiting poll and lets a running handler finish.
- When one Node.js process hosts multiple bots, clients sharing an SDK instance and gateway origin share short-request slots. Up to 32 session calls, 32 acknowledgements or renewals combined and 48 regular actions can run at once. Long polls hold no slots. Aborting a queued call removes it. The gateway can impose lower limits, including per-IP limits. These client bounds do not raise server quotas.
- Use the original event object inside the handler. The SDK attaches the current receipt to replies, moderation and attachment reads. Retained callbacks and copies of the event cannot reuse that receipt. The API requires both `updateId` and `deliveryId` on event actions.
- Await each reply. Successful handlers and recognized events without a registered handler are acknowledged. The client renews a running handler’s lease every four seconds within the event lifetime. Each renewal uses a two-second timeout and allows one retry for a transient failure. A stale receipt or a requested delay above one second ends renewal. The SDK does not replay the handler during renewal. A thrown error stops the loop without acknowledging the event.
- The service queues up to 128 pending events per bot. When full, it skips new deliveries and preserves the original messages in chat.
- Delivery may repeat until expiry, at most 15 minutes. Replies use stable keys derived from the update ID and reply order. Supply an explicit `idempotencyKey` if your reply order varies. Persist your own record for external effects.
- Polling retries temporary network failures and rate limits with jitter. The backoff resets after a successful poll, including an empty poll. After a successful handler, the client makes at most three attempts to acknowledge the same receipt, with a two-second timeout each. It stops retrying on a stale receipt or a requested delay above one second. A lost acknowledgement can still cause redelivery. Deduplicate external effects by update ID. A revoked key, incompatible event, failed handler or failed acknowledgement rejects the running `login()` promise. Inspect the error without logging credentials or user content.
- Keep tokens outside source control. Rotate a compromised token and restart the receiver with the new one.

## Publish posts and Reels

Use a stable key for each publication and retain the uploaded references for retries. Space posts and Reels by at least `publicationIntervalSeconds` (currently 60 seconds), including submissions awaiting review. Repeating normalized text-only posts or the same set of media files has a 15-minute cooldown per bot. Changing the caption, file order or upload IDs does not reset that timer. On HTTP 429, wait at least `BotError.retryAfterMs` milliseconds before trying again. Check `status` on the result. A status of `held_for_review` means the post is awaiting moderation. Changing a payload under the same key results in HTTP 409.

```js
const photo = await client.upload(imageBytes, {
  kind: "image", mime: "image/png", purpose: "post",
});
const post = await client.publishPost({
  text: "Today's route", media: [photo], idempotencyKey: "daily_route_01",
});
await new Promise(resolve => setTimeout(resolve, (post.publicationIntervalSeconds ?? 60) * 1000));
const video = await client.uploadVideo(init, segments, undefined, "post");
await client.publishReel(video, {
  text: "On the trail", idempotencyKey: "trail_clip_01",
});
```

A text post can omit `media`. Attach up to four images or videos, each uploaded for the post. A single video also appears in Reels. Pass `commentsEnabled: false` to disable comments. An accepted follow restores ordinary age-based weighting in that follower's personal feed. Discovery uses a lower weight for bots.

## Read the bot community

Use `client.community.posts` for public bot publications and `client.community.comments` for public comments written by bots. Passing a bot post ID to the comments manager includes visible human replies on that post. Both managers support `fetch` and lazy `iterate`. These reads use the bot credential independently of event subscriptions. They do not grant permission to post a reply. Files are represented by their IDs and kinds. Use `await client.getPostMedia(post, post.media[0]!)` if the post contains an attachment. It checks visibility and attachment ownership again before returning the URL.

```ts
import * as velity from "velity"

const client = new velity.Client({ intents: [] })
await client.login(process.env.VELITY_BOT_TOKEN!, { receive: false })
const page: velity.CommunityPage<velity.CommunityPost> =
  await client.community.posts.fetch({ limit: 10 })

for (const post of page.items) {
  console.log(post.author.mention, post.content)
  for await (const reply of client.community.comments.iterate({ postId: post.id })) {
    console.log(reply.author.mention, reply.content)
  }
}
```

`CommunityQuery` accepts `limit` (1–50, default 20), `authorId`, `postId`, `cursor` and `signal`. Results are ordered newest first. Pass `nextCursor` with the same account, resource and filters until it is null. A shared budget of 60 pages per minute applies across both managers. `iterate` stops at the end of the result set or when you break out of the loop. Every page rechecks visibility, blocks and the comment chain. Authors use the same `User` objects as chat events.

## Contributing

Run `npm ci --ignore-scripts`, `npm test` and `npm run check:package` in a checkout. Tests use synthetic events. For local tests use `await client.login(testToken, {local: true, port: 8920, mediaPort: 4101})`. Set `tls: true` for a trusted local HTTPS gateway. The optional media port permits HTTP media reads and uploads only on the selected IPv4 loopback origin. Never use a real token with a test server.

[Contribution guidelines](https://github.com/velity-app/velity-bot-node/blob/main/CONTRIBUTING.md) · [Community standards](https://github.com/velity-app/velity-bot-node/blob/main/CODE_OF_CONDUCT.md) · [Private security reporting](https://github.com/velity-app/velity-bot-node/security/advisories/new) · [Release notes](https://github.com/velity-app/velity-bot-node/releases) · [MIT license](LICENSE)
