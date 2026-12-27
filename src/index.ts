import {
  User,
  Channel,
  Message,
  ChannelManager,
  UserManager,
  CommandOptions,
  mask,
  Intents,
  type ClientOptions,
  type CommandDefinition,
  type ChannelData,
  type UserData,
} from "./models.js";
export {
  Intents,
  intents,
  type Intent,
  type UserData,
  type ChannelData,
  type MessageData,
  User,
  Channel,
  Message,
  ChannelManager,
  UserManager,
  MessageManager,
  CommandOptions,
  type ClientOptions,
  type CommandOption,
  type CommandDefinition,
  type HistoryOptions,
} from "./models.js";
import { AsyncLocalStorage } from "node:async_hooks";
import {
  Collector,
  type CollectorOptions,
  type Component,
  encodeComponents,
  decodeComponents,
  validKey,
  visibleText,
  RateQueue,
  RequestSlots,
} from "./controls.js";
export {
  Collector,
  type CollectorOptions,
  type EndReason,
  type Component,
  type Item,
  type ButtonComponent,
  type SelectComponent,
  type FormComponent,
} from "./controls.js";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

type Base = {
  version: 1;
  updateId: string;
  occurredAt: string;
  expiresAt: string;
};
export type Attachment = {
  id: string;
  kind: "image" | "video" | "audio" | "file";
};
type Chat = Base & {
  chatId: string;
  messageId: string;
  senderId: string;
  user?: UserData;
  channel?: ChannelData;
  revision?: number;
  media?: Attachment[];
};
export type Mention = Base & {
  kind: "comment.mention";
  commentId: string;
  text: string;
  post: { id: string; authorId: string; text: string; media: Attachment[] };
};
export type Started = Base & { channel?: ChannelData } & (
    | { kind: "chat.started"; chatId: string }
    | { kind: "group.added"; chatId: string }
  );
export type LoginOptions = (
  | { local: true; port: number; mediaPort?: number; tls?: boolean }
  | { local?: false; port?: never; mediaPort?: never; tls?: never }
) & { receive?: boolean };
export type InteractionData = { custom_id: string } & (
  | { type: "button"; values: Record<string, never> }
  | { type: "select"; values: { choice?: string; choices: string[] } }
  | { type: "form"; values: Record<string, string> }
);
const invalid = () => new Error("Invalid update or unsupported version");
function parseInteraction(a: Record<string, unknown>): InteractionData {
  if (!validKey(a.id) || !record(a.values)) throw invalid();
  const custom_id = a.id,
    v = a.values,
    keys = Object.keys(v);
  if (a.type === "button" && !keys.length)
    return { custom_id, type: "button", values: {} };
  if (a.type === "select" && keys.length === 1) {
    if (validKey(v.choice))
      return {
        custom_id,
        type: "select",
        values: { choice: v.choice, choices: [v.choice] },
      };
    if (
      Array.isArray(v.choices) &&
      v.choices.length > 0 &&
      v.choices.length <= 10 &&
      v.choices.every(validKey) &&
      new Set(v.choices).size === v.choices.length
    )
      return { custom_id, type: "select", values: { choices: v.choices } };
  }
  if (
    a.type === "form" &&
    keys.length >= 1 &&
    keys.length <= 5 &&
    keys.every((k) => validKey(k) && visibleText(v[k], 256))
  )
    return { custom_id, type: "form", values: v as Record<string, string> };
  throw invalid();
}
export type Update = Chat &
  (
    | {
        kind: "interaction";
        interaction: InteractionData;
      }
    | {
        kind: "command";
        command: { name: string; args: string; prefix?: string };
      }
    | {
        kind: "message.created" | "message.mention" | "message.edited";
        text: string;
      }
  );
export interface Receipt {
  updateId: string;
  deliveryId: string;
}
export type SendOptions = {
  components?: readonly Component[];
  idempotencyKey?: string;
  media?: Attachment[];
};

type Change = Base & { chatId: string; channel: ChannelData } & (
    | { kind: "typing"; user: UserData; active: boolean }
    | {
        kind: "reaction.updated";
        messageId: string;
        user: UserData;
        emoji: string;
        added: boolean;
      }
    | { kind: "message.deleted"; messageId: string }
  );
type DeliveryEvent =
  | Update
  | Mention
  | Started
  | Change
  | (Base & { kind: "group.removed"; chatId: string; channel?: never });
type ChatContext<T extends Update | Started> = {
  event: T;
  updateId: string;
  chatId: string;
  channel: Channel;
  send(text: string, options?: SendOptions): Promise<Message>;
};
type MessageContext = Message &
  ChatContext<Extract<Update, { text: string }>> & { author: User; user: User };
type Thread = {
  event: Mention;
  updateId: string;
  text: string;
  post: Mention["post"];
  send(text: string): Promise<{ commentId: string }>;
};
type Typing = { user: User; channel: Channel };
export type Interaction = ChatContext<
  Extract<Update, { kind: "interaction" }>
> &
  InteractionData & { message: Message; user: User; reply: Message["reply"] };
export type Events = {
  interaction: [interaction: Interaction];
  ready: [client: Client];
  error: [error: Error];
  disconnect: [];
  reconnect: [attempt: number];
  command: [
    command: ChatContext<Extract<Update, { kind: "command" }>> & {
      message: Message;
      user: User;
      name: string;
      args: string;
      options: CommandOptions;
      reply: Message["reply"];
    },
  ];
  message: [message: MessageContext];
  mention: [message: MessageContext];
  message_edit: [previous: ReturnType<Message["snapshot"]>, current: Message];
  message_delete: [message: Message];
  reaction_update: [
    reaction: {
      user: User;
      message: Message;
      emoji: { name: string };
      added: boolean;
    },
  ];
  group_added: [group: Channel];
  group_removed: [group: Channel];
  group_join: [group: Channel];
  group_leave: [group: Channel];
  typing_start: [typing: Typing];
  typing_stop: [typing: Typing];
  chatStarted: [ctx: ChatContext<Extract<Started, { kind: "chat.started" }>>];
  groupAdded: [ctx: ChatContext<Extract<Started, { kind: "group.added" }>>];
  commentMention: [ctx: Thread];
};
export type Context<K extends keyof Events> = Events[K][0];
type Handler<K extends keyof Events> = (...args: Events[K]) => unknown;
export class BotError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    public readonly retryAfterMs = 0,
  ) {
    super(`Bot API ${status}: ${code}`);
  }
}
// Bound decoded bytes even when transfer encoding or compression hides the size.
// Avoid JSON parser diagnostics that can contain snippets of private content.
async function readJson(response: Response, limit: number): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing API response");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel().catch(() => {});
        throw new Error("API response too large");
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
  } catch {
    throw new Error("Invalid API response");
  }
}

const uploadHeaders = new Set([
  "content-type",
  "content-length",
  "cache-control",
  "content-disposition",
  "if-match",
  "if-none-match",
  "x-amz-checksum-sha256",
]);

function mediaUrl(value: string, localOrigin?: string) {
  const url = URL.parse(value);
  if (
    !url ||
    (url.protocol !== "https:" &&
      !(url.protocol === "http:" && url.origin === localOrigin)) ||
    url.username ||
    url.password ||
    url.hash
  )
    throw new Error("Invalid media URL");
  return url;
}

// A single async hook keeps context propagation independent of the number
// of live bots. Each client retains its own unforgeable owner and receipts.
const dispatchContext = new AsyncLocalStorage<{ owner: symbol; event: Base }>();
const sessions = new RequestSlots(32);
const receipts = new RequestSlots(32);
const actions = new RequestSlots(48);
function transient(error: unknown) {
  if (error instanceof BotError)
    return (
      error.code !== "system_disabled" &&
      (error.status === 429 || error.status >= 500)
    );
  return (
    error instanceof TypeError ||
    (error instanceof DOMException && error.name === "TimeoutError")
  );
}
function record(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function id(v: unknown): v is string {
  return typeof v === "string" && /^[A-Za-z0-9_-]{1,256}$/.test(v);
}
function onlyFields(value: Record<string, unknown>, fields: readonly string[]) {
  return Object.keys(value).every((field) => fields.includes(field));
}
function attachments(v: unknown, limit = 10): v is Attachment[] {
  if (!Array.isArray(v) || v.length > limit) return false;
  // Array.every skips holes, but JSON encodes them as null.
  for (const m of v) {
    if (
      !record(m) ||
      !onlyFields(m, ["id", "kind"]) ||
      !id(m.id) ||
      typeof m.kind !== "string" ||
      !["image", "video", "audio", "file"].includes(m.kind)
    )
      return false;
  }
  return true;
}
function isUser(v: unknown): v is UserData {
  return (
    record(v) &&
    onlyFields(v, ["id", "username", "displayName"]) &&
    id(v.id) &&
    typeof v.username === "string" &&
    typeof v.displayName === "string"
  );
}
function isChannel(v: unknown): v is ChannelData {
  return (
    record(v) &&
    onlyFields(v, ["id", "kind", "name"]) &&
    id(v.id) &&
    (v.kind === "direct" || v.kind === "group") &&
    typeof v.name === "string"
  );
}
function decode(v: unknown): {
  event: DeliveryEvent;
  receipt: Receipt;
} {
  if (!record(v) || !record(v.receipt) || !record(v.event))
    throw new Error("Invalid delivery");
  const { event: e, receipt: r } = v;

  if (
    !onlyFields(v, ["event", "receipt"]) ||
    !onlyFields(r, ["updateId", "deliveryId"]) ||
    e.version !== 1 ||
    !id(e.updateId) ||
    r.updateId !== e.updateId ||
    !id(r.deliveryId) ||
    typeof e.occurredAt !== "string" ||
    typeof e.expiresAt !== "string" ||
    !Number.isFinite(Date.parse(e.occurredAt)) ||
    !Number.isFinite(Date.parse(e.expiresAt))
  )
    throw invalid();
  const receipt = { updateId: e.updateId, deliveryId: r.deliveryId };
  const base = {
    version: 1 as const,
    updateId: e.updateId,
    occurredAt: e.occurredAt,
    expiresAt: e.expiresAt,
  };
  const fields = ["kind", ...Object.keys(base)];
  if (e.kind === "comment.mention") {
    const p = e.post;
    if (
      !onlyFields(e, [...fields, "post", "commentId", "text"]) ||
      !id(e.commentId) ||
      typeof e.text !== "string" ||
      !record(p) ||
      !onlyFields(p, ["id", "authorId", "text", "media"]) ||
      !id(p.id) ||
      !id(p.authorId) ||
      typeof p.text !== "string" ||
      !attachments(p.media)
    )
      throw invalid();
    return {
      receipt,
      event: {
        ...base,
        kind: e.kind,
        commentId: e.commentId,
        text: e.text,
        post: { id: p.id, authorId: p.authorId, text: p.text, media: p.media },
      },
    };
  }

  if (!id(e.chatId)) throw invalid();
  const allowed = [...fields, "chatId", "channel"];
  if (
    e.channel !== undefined &&
    (!isChannel(e.channel) || e.channel.id !== e.chatId)
  )
    throw invalid();
  const channel = e.channel;
  const ctx = { ...base, chatId: e.chatId, ...(channel ? { channel } : {}) };
  if (e.kind === "interaction") {
    const a = e.interaction;
    if (
      !onlyFields(e, [
        ...allowed,
        "messageId",
        "senderId",
        "user",
        "interaction",
      ]) ||
      !id(e.messageId) ||
      !isUser(e.user) ||
      e.user.id !== e.senderId ||
      !record(a) ||
      !onlyFields(a, ["id", "type", "values"])
    )
      throw invalid();
    return {
      receipt,
      event: {
        ...ctx,
        kind: e.kind,
        messageId: e.messageId,
        senderId: e.user.id,
        user: e.user,
        interaction: parseInteraction(a),
      },
    };
  }
  if (e.kind === "group.removed" && onlyFields(e, [...fields, "chatId"]))
    return { receipt, event: { ...base, kind: e.kind, chatId: e.chatId } };
  if (e.kind === "chat.started" || e.kind === "group.added") {
    if (!onlyFields(e, allowed)) throw invalid();
    return { receipt, event: { ...ctx, kind: e.kind } };
  }
  if (
    e.kind === "typing" &&
    channel &&
    isUser(e.user) &&
    typeof e.active === "boolean" &&
    onlyFields(e, [...allowed, "user", "active"])
  )
    return {
      receipt,
      event: { ...ctx, channel, kind: e.kind, user: e.user, active: e.active },
    };
  if (
    ![
      "message.deleted",
      "reaction.updated",
      "message.edited",
      "message.created",
      "message.mention",
      "command",
    ].includes(String(e.kind))
  )
    throw new Error("Unsupported event");
  if (!id(e.messageId)) throw invalid();
  allowed.push("messageId");
  const target = { ...ctx, messageId: e.messageId };
  if (e.kind === "message.deleted" && channel && onlyFields(e, allowed))
    return { receipt, event: { ...target, kind: e.kind, channel } };
  if (
    e.kind === "reaction.updated" &&
    channel &&
    isUser(e.user) &&
    typeof e.emoji === "string" &&
    typeof e.added === "boolean" &&
    onlyFields(e, [...allowed, "user", "emoji", "added"])
  )
    return {
      receipt,
      event: {
        ...target,
        kind: e.kind,
        channel,
        user: e.user,
        emoji: e.emoji,
        added: e.added,
      },
    };
  if (
    !onlyFields(e, [
      ...allowed,
      "revision",
      "senderId",
      "user",
      "media",
      e.kind === "command" ? "command" : "text",
    ]) ||
    (e.revision !== undefined &&
      (typeof e.revision !== "number" ||
        !Number.isSafeInteger(e.revision) ||
        e.revision < 1)) ||
    !id(e.senderId) ||
    (e.user !== undefined && (!isUser(e.user) || e.user.id !== e.senderId)) ||
    (e.media !== undefined && !attachments(e.media))
  )
    throw invalid();
  const chat = {
    ...target,
    ...(e.user ? { user: e.user } : {}),
    ...(e.revision ? { revision: e.revision } : {}),
    senderId: e.senderId,
    ...(e.media ? { media: e.media } : {}),
  };
  if (
    e.kind === "command" &&
    record(e.command) &&
    onlyFields(e.command, ["name", "args", "prefix"]) &&
    (e.command.prefix === undefined || typeof e.command.prefix === "string") &&
    typeof e.command.name === "string" &&
    typeof e.command.args === "string"
  )
    return {
      receipt,
      event: {
        ...chat,
        kind: e.kind,
        command: {
          name: e.command.name,
          args: e.command.args,
          ...(e.command.prefix !== undefined
            ? { prefix: e.command.prefix }
            : {}),
        },
      },
    };
  if (
    (e.kind === "message.created" ||
      e.kind === "message.mention" ||
      e.kind === "message.edited") &&
    typeof e.text === "string"
  )
    return { receipt, event: { ...chat, kind: e.kind, text: e.text } };
  throw invalid();
}
function describe(bytes: Uint8Array) {
  return {
    bytes: bytes.byteLength,
    checksum: createHash("sha256").update(bytes).digest("hex"),
  };
}
export type CommunityQuery = {
  /** Filter by post or comment author. */
  authorId?: string;
  /** A bot post includes the full public discussion, including human replies. */
  postId?: string;
  /** Page size, from 1 to 50. */
  limit?: number;
  /** Opaque, bound to this account, resource and filters. */
  cursor?: string;
  signal?: AbortSignal;
};
export type CommunityPage<T> = { items: T[]; nextCursor: string | null };
type Publication = {
  id: string;
  author: User;
  content: string;
  createdTimestamp: number;
  revision: number;
};
export type CommunityPost = Publication & {
  commentsEnabled: boolean;
  media: Attachment[];
};
export type CommunityComment = Publication & {
  postId: string;
  replyToId: string | null;
  bot: boolean;
};
type CommunityKind = { posts: CommunityPost; comments: CommunityComment };

export class CommunityManager<T extends Publication> {
  constructor(
    private readonly requestPage: (
      options: CommunityQuery,
    ) => Promise<CommunityPage<T>>,
  ) {}
  fetch(options: CommunityQuery = {}) {
    return this.requestPage(options);
  }
  async *iterate(options: CommunityQuery = {}): AsyncGenerator<T> {
    const query = { ...options };
    for (;;) {
      query.signal?.throwIfAborted();
      const { items, nextCursor } = await this.fetch(query);
      for (const item of items) {
        query.signal?.throwIfAborted();
        yield item;
      }
      if (nextCursor === null) return;
      if (nextCursor === query.cursor)
        throw new Error("Non-advancing community cursor");
      query.cursor = nextCursor;
    }
  }
}

export class Client {
  #base = "https://bot.velity.app/v1";
  #localMediaOrigin?: string;

  #token = "";
  #listeners: { [K in keyof Events]: Set<Handler<K>> } = {
    ready: new Set(),
    error: new Set(),
    disconnect: new Set(),
    reconnect: new Set(),
    interaction: new Set(),
    command: new Set(),
    message: new Set(),
    mention: new Set(),
    message_edit: new Set(),
    message_delete: new Set(),
    reaction_update: new Set(),
    group_join: new Set(),
    group_leave: new Set(),
    group_added: new Set(),
    group_removed: new Set(),
    typing_start: new Set(),
    typing_stop: new Set(),
    chatStarted: new Set(),
    groupAdded: new Set(),
    commentMention: new Set(),
  };
  #definitions = new Map<string, CommandDefinition>();
  #user?: User;
  #readyAt?: Date;
  #configured?: number;
  #sessionMask?: number;
  get intents() {
    if (this.#configured !== undefined) return this.#configured;
    if (this.#sessionMask !== undefined) return this.#sessionMask;
    const subscriptions: Partial<Record<keyof Events, number>> = {
      message: Intents.Messages,
      mention: Intents.Mentions,
      interaction: Intents.Interactions,
      command: Intents.Commands,
      message_edit: Intents.MessageEdits,
      message_delete: Intents.MessageDeletes,
      reaction_update: Intents.Reactions,
      typing_start: Intents.Typing,
      typing_stop: Intents.Typing,
      group_added: Intents.Groups,
      group_removed: Intents.Groups,
      group_join: Intents.Groups,
      group_leave: Intents.Groups,
      groupAdded: Intents.Groups,
      chatStarted: Intents.Chats,
      commentMention: Intents.Comments,
    };
    let bits = 0;
    for (const name of Object.keys(subscriptions) as (keyof Events)[])
      if (this.listenerCount(name)) bits |= subscriptions[name]!;
    return bits;
  }
  #active = new WeakMap<
    Message,
    {
      event: Update;
      send: Message["reply"];
      moderate: (action: "pin" | "delete", days?: 1 | 7 | 30) => Promise<void>;
    }
  >();

  readonly users = new UserManager();
  readonly community = Object.freeze({
    posts: new CommunityManager<CommunityPost>((options) =>
      this.#community("posts", options),
    ),
    comments: new CommunityManager<CommunityComment>((options) =>
      this.#community("comments", options),
    ),
  });
  async #community<K extends keyof CommunityKind>(
    kind: K,
    options: CommunityQuery,
  ): Promise<CommunityPage<CommunityKind[K]>> {
    const { authorId, postId, limit = 20, cursor, signal } = options;
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > 50 ||
      [authorId, postId].some(
        (value) => value !== undefined && (!id(value) || value.length > 128),
      ) ||
      (cursor !== undefined &&
        (typeof cursor !== "string" || !cursor.length || cursor.length > 2048))
    )
      throw new RangeError("Invalid community query");
    const page = await this.#request(
      "/actions/community",
      { kind, authorId, postId, limit, cursor },
      undefined,
      signal,
    );
    if (
      !record(page) ||
      !Array.isArray(page.items) ||
      page.items.length > limit ||
      !(
        page.nextCursor === null ||
        (typeof page.nextCursor === "string" &&
          page.nextCursor.length &&
          page.nextCursor.length <= 2048)
      )
    )
      throw new Error("Invalid community page");
    const items = page.items.map((row: unknown) => {
      if (
        !record(row) ||
        !id(row.id) ||
        !isUser(row.author) ||
        (authorId && authorId !== row.author.id) ||
        typeof row.content !== "string" ||
        typeof row.revision !== "number" ||
        !Number.isSafeInteger(row.revision) ||
        row.revision < 1 ||
        typeof row.createdTimestamp !== "number" ||
        !Number.isSafeInteger(row.createdTimestamp) ||
        (postId && postId !== (kind === "posts" ? row.id : row.postId))
      )
        throw new Error("Invalid publication");
      const fields = {
        id: row.id,
        content: row.content,
        revision: row.revision,
        createdTimestamp: row.createdTimestamp,
      };
      if (kind === "posts") {
        if (
          !attachments(row.media, 4) ||
          typeof row.commentsEnabled !== "boolean"
        )
          throw new Error("Invalid post");
        return {
          ...fields,
          author: this.users.resolveUser(row.author),
          media: row.media,
          commentsEnabled: row.commentsEnabled,
        };
      }
      if (
        !id(row.postId) ||
        typeof row.bot !== "boolean" ||
        (!postId && !row.bot) ||
        (row.replyToId !== null && !id(row.replyToId))
      )
        throw new Error("Invalid comment");
      return {
        ...fields,
        author: this.users.resolveUser(row.author),
        postId: row.postId,
        bot: row.bot,
        replyToId: row.replyToId,
      };
    });
    return { items: items as CommunityKind[K][], nextCursor: page.nextCursor };
  }
  readonly channels: ChannelManager = new ChannelManager({
    collect: (channel, options) =>
      this.createCollector("message", {
        ...options,
        filter: (m) =>
          m.channel.id === channel.id && (options.filter?.(m) ?? true),
      }),
    active: (m) => this.#active.get(m),
    action: async (name, body) => {
      await this.#request("/actions/" + name, body);
    },
    history: async (channel, options) => {
      const {
        limit = 20,
        before,
        messageId,
        after,
        around,
        authorId,
        since,
        until,
        pinned,
        hasMedia,
        query,
      } = options;
      if (
        [before, after, around, messageId].filter((x) => x !== undefined)
          .length > 1 ||
        [after, around, authorId].some((x) => x !== undefined && !id(x)) ||
        [since, until].some(
          (x) => x !== undefined && (!Number.isSafeInteger(x) || x < 0),
        ) ||
        (since !== undefined && until !== undefined && since >= until) ||
        [hasMedia, pinned].some(
          (x) => x !== undefined && typeof x !== "boolean",
        ) ||
        (query !== undefined &&
          (typeof query !== "string" ||
            !query.trim() ||
            Array.from(query).length > 128))
      )
        throw new RangeError("Invalid message query");
      if (
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 50 ||
        (before !== undefined && !id(before)) ||
        (messageId !== undefined && !id(messageId))
      )
        throw new RangeError("Invalid message query");
      const response = await this.#request("/actions/history", {
        chatId: channel.id,
        limit,
        before,
        after,
        around,
        authorId,
        since,
        until,
        pinned,
        hasMedia,
        query,
        messageId,
      });
      if (
        !record(response) ||
        !isChannel(response.channel) ||
        response.channel.id !== channel.id ||
        !Array.isArray(response.messages) ||
        response.messages.length > limit
      )
        throw new Error("Invalid history");
      this.channels.resolveChannel(response.channel);
      return response.messages.map((m: unknown) => {
        if (
          !record(m) ||
          !onlyFields(m, [
            "id",
            "content",
            "revision",
            "user",
            "media",
            "components",
            "createdTimestamp",
            "replyToMessageId",
          ]) ||
          (m.createdTimestamp !== undefined &&
            !Number.isSafeInteger(m.createdTimestamp)) ||
          (m.replyToMessageId != null && !id(m.replyToMessageId)) ||
          (m.components !== undefined && !Array.isArray(m.components)) ||
          !id(m.id) ||
          typeof m.content !== "string" ||
          typeof m.revision !== "number" ||
          !Number.isSafeInteger(m.revision) ||
          m.revision < 1 ||
          !isUser(m.user) ||
          !attachments(m.media)
        )
          throw new Error("Invalid history item");
        return channel.messages.hydrate(
          {
            id: m.id,
            content: m.content,
            revision: m.revision,
            media: m.media,
            createdTimestamp: m.createdTimestamp as number | undefined,
            replyToMessageId: m.replyToMessageId as string | null | undefined,
            components: m.components
              ? decodeComponents(m.components)
              : undefined,
          },
          this.users.resolveUser(m.user),
        );
      });
    },
    send: (channel, text, opts) => this.sendMessage(channel.id, text, opts),
    edit: async (m, text) => {
      await this.editMessage(m.chatId, m.id, text, m.revision);
    },
  });
  constructor(config: ClientOptions = {}) {
    if (
      arguments.length > 1 ||
      !record(config) ||
      !onlyFields(config, ["intents", "concurrency"]) ||
      Object.getPrototypeOf(config) !== Object.prototype ||
      config.intents === null ||
      config.concurrency === null
    )
      throw new TypeError("Invalid Client options");
    this.#concurrency = config?.concurrency ?? 1;
    if (
      !Number.isInteger(this.#concurrency) ||
      this.#concurrency < 1 ||
      this.#concurrency > 16
    )
      throw new RangeError("Invalid concurrency");
    if (config?.intents !== undefined) this.#configured = mask(config);
  }
  #credential(token: string) {
    if (!id(token) || token.length > 128)
      throw new Error("Invalid bot credential");
    if (this.#token && this.#token !== token)
      throw new Error("Create a new client for a different bot");
    this.#token = token;
  }
  get user() {
    return this.#user;
  }
  get username() {
    return this.#user?.username;
  }
  get readyAt() {
    return this.#readyAt;
  }
  get uptime() {
    return this.#readyAt ? Date.now() - this.#readyAt.getTime() : 0;
  }
  isReady() {
    return Boolean(this.#readyAt);
  }
  /** Registers a credential and receives updates until stopped. receive:false binds a REST-only client without polling. */
  login(token: string, options: LoginOptions = {}): Promise<void> {
    if (this.#running)
      return Promise.reject(new Error("Receiver already running"));
    if (
      !record(options) ||
      Object.getPrototypeOf(options) !== Object.prototype ||
      !onlyFields(
        options,
        options.local === true
          ? ["local", "port", "tls", "mediaPort", "receive"]
          : ["local", "receive"],
      ) ||
      [options.local, options.receive, options.tls].some(
        (b) => b !== undefined && typeof b !== "boolean",
      )
    )
      throw new TypeError("Invalid login options");
    let base = "https://bot.velity.app/v1",
      media: string | undefined;
    if (options.local) {
      for (const port of [
        options.port,
        ...(options.mediaPort === undefined ? [] : [options.mediaPort]),
      ])
        if (!Number.isInteger(port) || port < 1 || port > 65535)
          throw new RangeError("Invalid loopback port");
      base =
        (options.tls ? "https" : "http") +
        "://127.0.0.1:" +
        options.port +
        "/v1";
      if (options.mediaPort)
        media = new URL("http://127.0.0.1:" + options.mediaPort).origin;
    }
    if (
      this.#token &&
      (this.#base !== base || this.#localMediaOrigin !== media)
    )
      throw new Error("Create a new client for a different gateway");
    this.#credential(token);
    this.#base = base;
    this.#localMediaOrigin = media;
    return options.receive === false ? Promise.resolve() : this.start();
  }
  destroy() {
    this.stop();
  }
  #handlers<K extends keyof Events>(name: K, handler: Handler<K>) {
    if (!Object.hasOwn(this.#listeners, name) || typeof handler !== "function")
      throw new TypeError("Invalid event or listener");
    return this.#listeners[name];
  }
  /** Listeners run in registration order. A failure stops delivery before acknowledgement. */
  on<K extends keyof Events>(name: K, handler: Handler<K>) {
    this.#handlers(name, handler).add(handler);
    return this;
  }
  off<K extends keyof Events>(name: K, handler: Handler<K>) {
    this.#handlers(name, handler).delete(handler);
    return this;
  }

  once<K extends keyof Events>(name: K, handler: Handler<K>) {
    this.#handlers(name, handler);
    // Concurrent deliveries may have taken snapshots of the same listener.
    let fired = false;
    const wrapper: Handler<K> = (...args) => {
      if (fired) return;
      fired = true;
      this.off(name, wrapper);
      return handler(...args);
    };
    return this.on(name, wrapper);
  }
  listenerCount(name: keyof Events) {
    return this.#listeners[name].size;
  }
  removeAllListeners(name?: keyof Events) {
    if (name) this.#listeners[name].clear();
    else for (const set of Object.values(this.#listeners)) set.clear();
    return this;
  }
  readonly #owner = Symbol();
  #concurrency: number;
  #rates = new RateQueue();
  #shutdown = new Set<() => void>();
  createCollector<
    K extends
      | "message"
      | "command"
      | "mention"
      | "interaction"
      | "reaction_update",
  >(name: K, options: CollectorOptions<Events[K][0]> = {}) {
    if (
      ![
        "message",
        "command",
        "mention",
        "interaction",
        "reaction_update",
      ].includes(name)
    )
      throw new TypeError("Invalid collector event");
    const collector: Collector<Events[K][0]> = new Collector<Events[K][0]>(
      (listen) => {
        const handler = listen as Handler<K>;
        const close = () => collector.stop("cancel");
        this.on(name, handler);
        this.#shutdown.add(close);
        return () => {
          this.off(name, handler);
          this.#shutdown.delete(close);
        };
      },
      options,
    );
    return collector;
  }
  #registration?: Promise<void>[];
  async #emit<K extends keyof Events>(name: K, ...args: Events[K]) {
    for (const listener of [...this.#listeners[name]]) {
      const delivery = dispatchContext.getStore();
      if (delivery?.owner === this.#owner) this.#receipt(delivery.event);
      await listener(...args);
    }
  }
  get commands(): ReadonlyMap<string, CommandDefinition> {
    return this.#definitions;
  }
  async fetchCommands() {
    const result = await this.#request("/actions/commands-list", {});
    if (!Array.isArray(result)) throw new Error("Invalid command list");
    this.#validateCommands(result);
    this.#definitions = new Map(result.map((c) => [c.name, c]));
    return this.commands;
  }
  setCommands(commands: CommandDefinition[]) {
    const registration = this.#replaceCommands(commands);
    if (this.#registration) {
      // A synchronous ready listener can start registration without returning it.
      this.#registration.push(registration);
      void registration.catch(() => {});
    }
    return registration;
  }
  async #replaceCommands(commands: CommandDefinition[]) {
    this.#validateCommands(commands);
    const list = structuredClone(commands);
    await this.#request("/actions/commands", { commands: list });
    this.#definitions = new Map(list.map((c) => [c.name, c]));
  }
  #validateCommands(commands: CommandDefinition[]) {
    if (
      !Array.isArray(commands) ||
      commands.length > 50 ||
      Array.from(commands).some(
        (c) =>
          !record(c) ||
          typeof c.name !== "string" ||
          !/^[a-z][a-z0-9_]{0,31}$/.test(c.name) ||
          typeof c.description !== "string" ||
          !c.description.trim() ||
          /\p{Cc}/u.test(c.description) ||
          Array.from(c.description).length > 100,
      ) ||
      new Set(commands.map((c) => c.name)).size !== commands.length
    )
      throw new Error("Invalid command list");
    for (const cmd of commands) {
      const names = new Set<string>();
      let optional = false;
      if (
        !onlyFields({ ...cmd }, ["name", "description", "options"]) ||
        (cmd.options !== undefined &&
          (!Array.isArray(cmd.options) || cmd.options.length > 25))
      )
        throw new Error("Invalid command options");
      for (const o of cmd.options ?? []) {
        if (
          !record(o) ||
          !onlyFields(o, ["type", "name", "description", "required"]) ||
          typeof o.name !== "string" ||
          !/^[a-z][a-z0-9_]{0,31}$/.test(o.name) ||
          names.has(o.name) ||
          typeof o.description !== "string" ||
          !o.description.trim() ||
          /\p{Cc}/u.test(o.description) ||
          Array.from(o.description).length > 100 ||
          !["STRING", "INTEGER", "USER", "BOOLEAN", "NUMBER"].includes(
            o.type,
          ) ||
          (o.required !== undefined && typeof o.required !== "boolean") ||
          (optional && o.required)
        )
          throw new Error("Invalid command options");
        optional = !o.required;
        names.add(o.name);
      }
    }
  }
  async moderate(
    event: Update,
    action: "delete" | "remove" | "pin",
    days: 1 | 7 | 30 = 1,
  ) {
    if (
      !["delete", "remove", "pin"].includes(action) ||
      ![1, 7, 30].includes(days) ||
      (event?.kind !== "command" &&
        event?.kind !== "message.created" &&
        event?.kind !== "message.mention")
    )
      throw new Error("Invalid moderation request");
    await this.#request("/actions/moderate", {
      chatId: event.chatId,
      ...this.#receipt(event),
      action,
      days,
    });
  }
  /** Recheck the visible public bot post before resolving an attachment. */
  async getPostMedia(
    post: CommunityPost,
    file: Attachment,
    signal?: AbortSignal,
  ) {
    if (
      !id(post.id) ||
      !id(file.id) ||
      !post.media.some((m) => m.id === file.id && m.kind === file.kind)
    )
      throw new Error("Attachment does not belong to post");
    const data = await this.#request(
      "/actions/community",
      { kind: "media", postId: post.id, id: file.id },
      undefined,
      signal,
    );
    if (
      !record(data) ||
      data.id !== file.id ||
      data.kind !== file.kind ||
      typeof data.url !== "string"
    )
      throw new Error("Invalid post media response");
    mediaUrl(data.url, this.#localMediaOrigin);
    return { id: file.id, kind: file.kind, url: data.url };
  }
  async getMedia(event: Update | Mention, file: Attachment) {
    if (
      !(
        event.kind === "comment.mention" ? event.post.media : event.media
      )?.some((m) => m.id === file.id && m.kind === file.kind)
    )
      throw new Error("Attachment does not belong to event");
    const data = await this.#request("/actions/media", {
      id: file.id,
      ...this.#receipt(event),
    });
    if (!record(data) || data.id !== file.id || typeof data.url !== "string")
      throw new Error("Invalid media response");
    mediaUrl(data.url, this.#localMediaOrigin);
    return { id: file.id, kind: file.kind, url: data.url };
  }
  async upload(
    bytes: Uint8Array,
    options: {
      kind: Exclude<Attachment["kind"], "video">;
      mime: string;
      purpose?: "avatar" | "message" | "post";
      signal?: AbortSignal;
    },
  ): Promise<Attachment> {
    const { kind, mime, signal, purpose = "message" } = options;
    signal?.throwIfAborted();
    if (
      !(bytes instanceof Uint8Array) ||
      !bytes.byteLength ||
      bytes.byteLength > (purpose === "avatar" ? 5 : 100) * 1024 * 1024 ||
      !["message", "avatar", "post"].includes(purpose) ||
      !["image", "file", "audio"].includes(kind) ||
      (purpose !== "message" && kind !== "image")
    )
      throw new Error("Invalid upload for this purpose");
    const payload = Buffer.from(bytes);
    return this.#transfer(
      [payload],
      kind,
      { kind, mime, purpose, ...describe(payload) },
      signal,
    );
  }
  /** Accept already segmented fragmented MP4. The SDK does not transcode media. */
  async uploadVideo(
    init: Uint8Array,
    segments: Uint8Array[],
    signal?: AbortSignal,
    purpose: "message" | "post" = "message",
  ): Promise<Attachment> {
    signal?.throwIfAborted();
    if (
      !["message", "post"].includes(purpose) ||
      !(init instanceof Uint8Array) ||
      !init.length ||
      !Array.isArray(segments) ||
      !segments.length ||
      segments.length > 120 ||
      Array.from(segments).some(
        (part) => !(part instanceof Uint8Array) || !part.length,
      ) ||
      segments.reduce(
        (bytes, part) => bytes + part.byteLength,
        init.byteLength,
      ) >
        100 * 1024 * 1024
    )
      throw new Error("Expected HLS initialization and media segments");
    const contents = [init, ...segments].map((bytes) => Buffer.from(bytes));
    const hlsParts = {
      init: describe(contents[0]!),
      segments: contents.slice(1).map(describe),
    };
    const hash = createHash("sha256");
    let bytes = 0;
    for (const part of contents) {
      bytes += part.length;
      hash.update(part);
    }
    return this.#transfer(
      contents,
      "video",
      {
        kind: "video",
        purpose,
        mime: "application/vnd.apple.mpegurl",
        format: "hls_fmp4",
        hlsParts,
        bytes,
        checksum: hash.digest("hex"),
      },
      signal,
    );
  }
  async #transfer(
    contents: Buffer<ArrayBuffer>[],
    kind: Attachment["kind"],
    input: unknown,
    signal?: AbortSignal,
  ): Promise<Attachment> {
    const slot = await this.#request(
      "/actions/reserve",
      input,
      undefined,
      signal,
    );
    if (!record(slot) || !id(slot.id))
      throw new Error("Invalid upload reservation");
    const file = { id: slot.id, kind };
    try {
      const parts = kind === "video" ? slot.parts : [slot];
      if (!Array.isArray(parts) || parts.length !== contents.length)
        throw new Error("Invalid upload reservation");
      const timeout = AbortSignal.timeout(120000);
      const deadline = signal ? AbortSignal.any([timeout, signal]) : timeout;
      for (const [i, bytes] of contents.entries()) {
        const part: unknown = parts[i];
        if (
          !record(part) ||
          typeof part.uploadUrl !== "string" ||
          !record(part.headers) ||
          (kind === "video" &&
            (part.role !== (i ? "segment" : "init") ||
              part.index !== Math.max(0, i - 1)))
        )
          throw new Error("Invalid upload reservation");
        const url = mediaUrl(part.uploadUrl, this.#localMediaOrigin);
        const headers = new Headers();
        for (const [k, value] of Object.entries(part.headers)) {
          if (
            typeof value !== "string" ||
            !uploadHeaders.has(k.toLowerCase()) ||
            headers.has(k) ||
            (k.toLowerCase() === "content-length" &&
              value !== String(bytes.byteLength))
          )
            throw new Error("Invalid upload headers");
          headers.set(k, value);
        }
        const put = await fetch(url, {
          method: "PUT",
          headers,
          body: bytes,
          redirect: "error",
          signal: deadline,
        });
        await put.body?.cancel();
        if (!put.ok) throw new Error("Upload failed");
      }
      await this.#request(
        "/actions/finalize",
        { id: file.id },
        undefined,
        deadline,
      );
      // Small uploads often finish just after the first status read. Back
      // off for longer conversions without holding up short chat replies.
      let pollDelay = 100;
      for (;;) {
        const current = await this.#request(
          "/actions/status",
          { id: file.id },
          undefined,
          deadline,
        );
        if (
          !record(current) ||
          current.id !== file.id ||
          current.kind !== file.kind
        )
          throw new Error("Invalid upload status");
        if (current.state === "ready") return file;
        if (!["reserved", "processing"].includes(String(current.state)))
          throw new Error("Upload rejected");
        await sleep(pollDelay, undefined, { signal: deadline });
        pollDelay = Math.min(1000, pollDelay * 2);
      }
    } catch (error) {
      await this.#request("/actions/cancel", { id: file.id }).catch(() => {});
      throw error;
    }
  }
  async setAvatar(bytes: Uint8Array, mime: string) {
    const file = await this.upload(bytes, {
      mime,
      kind: "image",
      purpose: "avatar",
    });
    await this.#request("/actions/avatar", { id: file.id });
  }

  // A redelivery creates a different event object even when its update ID is unchanged.
  #receipts = new WeakMap<Base, Receipt>();
  #receipt(event: Base) {
    const receipt = this.#receipts.get(event);
    if (!receipt) throw new Error("Event is outside its active handler");
    return receipt;
  }
  #running?: AbortController;
  async #request(
    path: string,
    body?: unknown,
    key?: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const invoke = () => this.#perform(path, body, key, signal);
    if (path === "/updates") return invoke();
    if (path === "/actions/session")
      return sessions.run(this.#base, invoke, signal);
    if (path === "/updates/ack" || path === "/actions/renew")
      return receipts.run(this.#base, invoke, signal);
    return this.#rates.run(
      path.startsWith("/chats/") ? "/messages" : path,
      () => actions.run(this.#base, invoke, signal),
      signal,
    );
  }
  async #perform(
    path: string,
    body?: unknown,
    key?: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    if (!this.#token) throw new Error("Missing bot credential");
    const deadline = AbortSignal.timeout(body === undefined ? 35000 : 10000);
    const res = await fetch(this.#base + path, {
      method: body === undefined ? "GET" : "POST",
      redirect: "error",
      cache: "no-store",
      headers: {
        Authorization: "Bearer " + this.#token,
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (!res.ok) {
      const data: unknown = await readJson(res, 8192).catch(() => null);
      const code =
        record(data) &&
        typeof data.code === "string" &&
        /^[a-z_]{1,64}$/.test(data.code)
          ? data.code
          : "request_failed";
      const retry = res.headers.get("retry-after")?.trim() ?? "";
      const wait = /^\d+(?:\.\d+)?$/.test(retry)
        ? Number(retry)
        : (Date.parse(retry) - Date.now()) / 1000;
      throw new BotError(
        res.status,
        code,
        Number.isFinite(wait) && wait > 0
          ? Math.min(2147483648, Math.ceil(wait * 1000))
          : 0,
      );
    }
    return res.status === 204 ? undefined : readJson(res, 2 * 1024 * 1024);
  }
  /** A single video is a Reel. Reuse the key and identical payload on retry. */
  async publishPost(options: {
    idempotencyKey: string;
    text?: string;
    media?: Attachment[];
    commentsEnabled?: boolean;
  }) {
    const {
      idempotencyKey,
      text = "",
      media = [],
      commentsEnabled = true,
    } = options;
    if (
      !id(idempotencyKey) ||
      typeof text !== "string" ||
      typeof commentsEnabled !== "boolean" ||
      !attachments(media, 4) ||
      (!text.trim() && !media.length) ||
      media.some((m) => m.kind !== "image" && m.kind !== "video") ||
      new Set(media.map((m) => m.id)).size !== media.length
    )
      throw new Error("Invalid post");
    const result = await this.#request(
      "/actions/publish",
      { text, media, commentsEnabled },
      idempotencyKey,
    );
    if (
      !record(result) ||
      !id(result.postId) ||
      typeof result.status !== "string"
    )
      throw new Error("Invalid publication response");
    const interval = result.publicationIntervalSeconds;
    if (
      interval !== undefined &&
      (typeof interval !== "number" ||
        !Number.isSafeInteger(interval) ||
        interval <= 0)
    )
      throw new Error("Invalid publication interval");
    return {
      postId: result.postId,
      status: result.status,
      ...(interval !== undefined
        ? { publicationIntervalSeconds: interval }
        : {}),
    };
  }
  async publishReel(
    video: Attachment,
    options: {
      idempotencyKey: string;
      text?: string;
      commentsEnabled?: boolean;
    },
  ) {
    if (video?.kind !== "video") throw new Error("Expected a video");
    return this.publishPost({ ...options, media: [video] });
  }

  async editMessage(
    chatId: string,
    messageId: string,
    text: string,
    revision = 1,
  ) {
    if (
      !id(chatId) ||
      !id(messageId) ||
      typeof text !== "string" ||
      !text.trim() ||
      text.length > 32000 ||
      text.normalize("NFKC").trimStart().toLowerCase().startsWith("velity:") ||
      !Number.isSafeInteger(revision) ||
      revision < 1 ||
      revision >= Number.MAX_SAFE_INTEGER
    )
      throw new Error("Invalid message edit");
    const result = await this.#request("/actions/edit", {
      chatId,
      messageId,
      text,
      revision,
    });
    if (
      !record(result) ||
      result.messageId !== messageId ||
      typeof result.content !== "string" ||
      result.revision !== revision + 1
    )
      throw new Error("Invalid edit response");
    this.channels.get(chatId).messages.hydrate(
      {
        id: messageId,
        content: result.content,
        revision: revision + 1,
        components: [],
      },
      this.user,
    );
    return { messageId, revision: revision + 1 };
  }
  async sendMessage(
    chatId: string,
    text: string,
    options: {
      idempotencyKey: string;
      components?: readonly Component[];
      replyToMessageId?: string;
      event?: Update | Started;
      media?: Attachment[];
    },
  ) {
    if (
      !id(chatId) ||
      !id(options.idempotencyKey) ||
      (options.replyToMessageId !== undefined &&
        !id(options.replyToMessageId)) ||
      typeof text !== "string" ||
      (!text.trim() && !options.media?.length) ||
      (options.media !== undefined &&
        (!attachments(options.media) ||
          new Set(options.media.map((m) => m.id)).size !==
            options.media.length))
    )
      throw new Error("Invalid message");
    const components =
      options.components === undefined
        ? undefined
        : encodeComponents(options.components);
    const result = await this.#request(
      "/chats/" + chatId + "/messages",
      {
        text,
        components,
        replyToMessageId: options.replyToMessageId,
        ...(options.event ? this.#receipt(options.event) : {}),
        media: options.media,
      },
      options.idempotencyKey,
    );
    if (
      !record(result) ||
      !id(result.messageId) ||
      typeof result.content !== "string" ||
      typeof result.revision !== "number" ||
      !Number.isSafeInteger(result.revision) ||
      result.revision < 1
    )
      throw new Error("Invalid message response");
    return this.channels.get(chatId).messages.hydrate(
      {
        id: result.messageId,
        content: result.content,
        revision: result.revision,
        media: options.media ?? [],
        components: components && decodeComponents(components),
        replyToMessageId: options.replyToMessageId,
      },
      this.user,
    );
  }
  // Lease renewal is idempotent for a given receipt. Bound both attempts so
  // one stalled request cannot consume the entire ten-second lease.
  async #renew(receipt: Receipt, signal: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
      try {
        await this.#request(
          "/actions/renew",
          receipt,
          undefined,
          AbortSignal.any([signal, AbortSignal.timeout(2000)]),
        );
        return;
      } catch (error) {
        if (signal.aborted) return;
        const delay = error instanceof BotError ? error.retryAfterMs : 0;
        if (attempt || !transient(error) || delay > 1000) throw error;
        await sleep(Math.max(delay, 100 + Math.random() * 100), undefined, {
          signal,
        }).catch(() => {});
        if (signal.aborted) return;
      }
    }
  }
  async #dispatch(data: unknown) {
    const { event, receipt } = decode(data);
    if (Date.parse(event.expiresAt) <= Date.now()) return;
    this.#receipts.set(event, receipt);
    return dispatchContext.run({ owner: this.#owner, event }, async () => {
      const renewals = new AbortController();
      let lost: unknown;
      const lease = (async () => {
        while (!renewals.signal.aborted) {
          await sleep(4000, undefined, { signal: renewals.signal }).catch(
            () => {},
          );
          if (renewals.signal.aborted) return;
          await this.#renew(receipt, renewals.signal);
        }
      })().catch((error) => {
        this.#receipts.delete(event);
        lost = error;
      });
      try {
        if (event.kind === "comment.mention") {
          await this.#emit("commentMention", {
            event,
            updateId: receipt.updateId,
            text: event.text,
            post: event.post,
            send: async (text) => {
              const data = await this.#request("/actions/reply-comment", {
                ...this.#receipt(event),
                commentId: event.commentId,
                postId: event.post.id,
                text,
              });
              if (!record(data) || !id(data.commentId))
                throw new Error("Invalid comment response");
              return { commentId: data.commentId };
            },
          });
        } else {
          const chatId = event.chatId;
          const channel = event.channel
            ? this.channels.resolveChannel(event.channel)
            : this.channels.get(chatId);
          const manager = channel.messages;
          let index = 0;
          const send = (text: string, options?: SendOptions) =>
            this.sendMessage(chatId, text, {
              idempotencyKey:
                options?.idempotencyKey ??
                receipt.updateId + "_reply_" + ++index,
              replyToMessageId:
                "messageId" in event ? event.messageId : undefined,
              components: options?.components,
              media: options?.media,
              event: event as Update | Started,
            });
          const ctx = { updateId: event.updateId, chatId, channel, send };
          switch (event.kind) {
            case "interaction":
              await this.#emit("interaction", {
                ...ctx,
                event,
                ...event.interaction,
                user: this.users.resolveUser(event.user!),
                message: manager.get(event.messageId),
                reply: send,
              });
              break;
            case "chat.started":
              await this.#emit("chatStarted", { ...ctx, event });
              break;
            case "group.added":
              await this.#emit("groupAdded", { ...ctx, event });
              await this.#emit("group_added", channel);
              await this.#emit("group_join", channel);
              break;
            case "group.removed":
              manager.clear();
              this.channels.evict(chatId);
              await this.#emit("group_removed", channel);
              await this.#emit("group_leave", channel);
              break;
            case "typing":
              await this.#emit(event.active ? "typing_start" : "typing_stop", {
                channel,
                user: this.users.resolveUser(event.user),
              });
              break;
            case "reaction.updated":
              await this.#emit("reaction_update", {
                message: manager.get(event.messageId),
                user: this.users.resolveUser(event.user),
                emoji: { name: event.emoji },
                added: event.added,
              });
              break;
            case "message.deleted": {
              const m = manager.get(event.messageId);
              m.deleted = true;
              manager.evict(m.id);
              await this.#emit("message_delete", m);
              break;
            }
            default: {
              const user = event.user
                ? this.users.resolveUser(event.user)
                : this.users.reference(event.senderId);
              const content =
                event.kind === "command"
                  ? (event.command.prefix ??
                      "/" +
                        event.command.name +
                        (event.command.args ? " " : "")) + event.command.args
                  : event.text;
              const old = manager.get(event.messageId).snapshot();
              const message = manager.hydrate(
                {
                  id: event.messageId,
                  revision: event.revision ?? 1,
                  content,
                  media: event.media,
                },
                user,
              );
              if (event.kind === "message.edited") {
                await this.#emit("message_edit", old, message);
                break;
              }
              this.#active.set(message, {
                event,
                send,
                moderate: (action, days) => this.moderate(event, action, days),
              });
              try {
                if (event.kind === "command") {
                  const schema =
                    this.#definitions.get(event.command.name)?.options ?? [];
                  await this.#emit("command", {
                    ...ctx,
                    event,
                    ...event.command,
                    user,
                    message,
                    reply: send,
                    options: new CommandOptions(schema, event.command.args),
                  });
                } else {
                  await this.#emit(
                    event.kind === "message.mention" ? "mention" : "message",
                    message as MessageContext,
                  );
                }
              } finally {
                this.#active.delete(message);
              }
            }
          }
        }
      } finally {
        this.#receipts.delete(event);
        renewals.abort();
        await lease;
      }
      if (lost) throw lost;
      // Retrying a receipt must never invoke the handler a second time.
      for (let attempt = 1; ; attempt++) {
        try {
          await this.#request(
            "/updates/ack",
            receipt,
            undefined,
            AbortSignal.timeout(2000),
          );
          return;
        } catch (error) {
          if (!transient(error) || attempt >= 3) throw error;
          const retryAfter = error instanceof BotError ? error.retryAfterMs : 0;
          if (retryAfter > 1000) throw error;
          await sleep(
            Math.max(retryAfter, 100 * attempt + Math.random() * 100),
          );
        }
      }
    });
  }
  stop() {
    for (const close of this.#shutdown) close();
    this.#running?.abort();
  }
  /** Only the transport wait is cancelled. Successful handlers finish and acknowledge. */
  async start() {
    if (!this.#token) throw new Error("Call login first");
    if (this.#running) throw new Error("Receiver already running");
    const controller = new AbortController();
    this.#running = controller;
    const pending = new Set<Promise<void>>();
    let failure: Error | undefined;
    const { signal } = controller;
    try {
      this.#sessionMask = this.intents;
      let attempts = 0;
      let announced = false;
      while (!signal.aborted) {
        let data;
        try {
          if (!this.#readyAt) {
            const session = await this.#request(
              "/actions/session",
              {
                intents: this.intents,
                ...(this.#concurrency > 1
                  ? { concurrency: this.#concurrency }
                  : {}),
              },
              undefined,
              signal,
            );
            if (
              !record(session) ||
              !isUser(session.user) ||
              session.intents !== this.intents
            )
              throw new Error("Invalid session");
            this.#user = this.users.resolveUser(session.user);
            if (Array.isArray(session.commands)) {
              this.#validateCommands(session.commands);
              this.#definitions = new Map(
                session.commands.map((c) => [c.name, c]),
              );
            }
            this.#readyAt = new Date();
          } else {
            data = await this.#request(
              "/updates",
              undefined,
              undefined,
              signal,
            );
            // A fresh session alone cannot prove polling recovered.
            attempts = 0;
          }
        } catch (error) {
          if (signal.aborted) break;
          if (!transient(error)) throw error;
          if (this.#readyAt) {
            this.#readyAt = undefined;
            await this.#emit("disconnect");
          }
          await this.#emit("reconnect", attempts + 1);
          const jitter =
            Math.min(30000, 250 * 2 ** Math.min(7, attempts++)) *
            (0.5 + Math.random() / 2);
          const delay = Math.max(
            jitter,
            error instanceof BotError ? error.retryAfterMs : 0,
          );
          if (delay > 2147483647) throw error;
          await sleep(delay, undefined, { signal }).catch((err) => {
            if (!signal.aborted) throw err;
          });
          continue;
        }
        if (!announced && !signal.aborted) {
          announced = true;
          this.#registration = [];
          try {
            await this.#emit("ready", this);
            await Promise.all(this.#registration);
          } finally {
            this.#registration = undefined;
          }
        }
        if (data !== undefined && !signal.aborted) {
          const task = this.#dispatch(data)
            .catch((e) => {
              failure ??=
                e instanceof Error
                  ? e
                  : new Error("Delivery failed", { cause: e });
              controller.abort();
            })
            .finally(() => pending.delete(task));
          pending.add(task);
          if (pending.size >= this.#concurrency) await Promise.race(pending);
        }
      }
      for (const close of this.#shutdown) close();
      await Promise.all(pending);
      if (failure) throw failure;
    } catch (error) {
      // Transport cancellation is handled inside the poll loop. A listener
      // can itself reject with AbortError, which must reach the caller.
      await this.#emit(
        "error",
        error instanceof Error ? error : new Error("Client failed"),
      );
      throw error;
    } finally {
      for (const close of this.#shutdown) close();
      await Promise.all(pending);
      const ready = !!this.#readyAt;
      this.#readyAt = undefined;
      this.#sessionMask = undefined;
      this.#running = undefined;
      if (ready) await this.#emit("disconnect");
    }
  }
}
