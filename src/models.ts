import type { Component, Collector, CollectorOptions } from "./controls.js";
import { randomUUID } from "node:crypto";
import type { Events, Attachment, SendOptions, Update } from "./index.js";

export const Intents = Object.freeze({
  Messages: 1,
  Commands: 2,
  Mentions: 4,
  MessageEdits: 8,
  MessageDeletes: 16,
  Reactions: 32,
  Groups: 64,
  Chats: 128,
  Comments: 256,
  Typing: 512,
  Interactions: 1024,
  All: 2047,
});
/** Subscription flags for use with `import * as velity from "velity"`. */
export const intents = Intents;
export type Intent = (typeof intents)[keyof typeof intents];
export type ClientOptions = {
  concurrency?: number;
  intents?: number | readonly Intent[];
};
export function mask(options: ClientOptions) {
  const bits = options.intents ?? 0;
  if (typeof bits !== "number" && !Array.isArray(bits))
    throw new RangeError("Invalid intents");
  return (typeof bits === "number" ? [bits] : Array.from(bits)).reduce(
    (acc, n) => {
      if (
        !Number.isInteger(n) ||
        n < 0 ||
        n > Intents.All ||
        (Array.isArray(bits) && !Object.values(Intents).includes(n as Intent))
      )
        throw new RangeError("Invalid intents");
      return acc | n;
    },
    0,
  );
}

export type UserData = { id: string; username: string; displayName: string };
export type ChannelData = {
  id: string;
  name: string;
  kind: "direct" | "group";
};
export type MessageData = {
  createdTimestamp?: number;
  replyToMessageId?: string | null;
  components?: Component[];
  id: string;
  content: string;
  revision: number;
  user?: UserData;
  media?: Attachment[];
};
export type HistoryOptions = {
  limit?: number;
  before?: string;
  after?: string;
  around?: string;
  authorId?: string;
  query?: string;
  since?: number;
  until?: number;
  pinned?: boolean;
  hasMedia?: boolean;
  messageId?: string;
};
export type CommandOption = {
  name: string;
  description: string;
  required?: boolean;
  type: "STRING" | "USER" | "INTEGER" | "NUMBER" | "BOOLEAN";
};
export type CommandDefinition = {
  name: string;
  description: string;
  options?: CommandOption[];
};

export class CommandOptions {
  readonly #values = new Map<string, string | number | boolean>();
  readonly errors: string[] = [];
  constructor(schema: CommandOption[], raw: string) {
    const parts = (raw.match(/"(?:[^"\\]|\\.)*"|\S+/gu) ?? []).map((s) =>
      s.startsWith('"') && s.endsWith('"')
        ? s.slice(1, -1).replace(/\\(["\\])/g, "$1")
        : s,
    );
    for (const [i, o] of schema.entries()) {
      const v =
        o.type === "STRING" && i === schema.length - 1
          ? parts.splice(0).join(" ")
          : parts.shift();
      if (!v) {
        if (o.required) this.errors.push(o.name);
        continue;
      }
      let value: string | boolean | number | undefined;
      switch (o.type) {
        case "STRING":
          value = v;
          break;
        case "USER":
          if (/^@?[a-zA-Z0-9_-]{1,128}$/.test(v)) value = v.replace(/^@/, "");
          break;
        case "BOOLEAN":
          if (["true", "false"].includes(v)) value = v === "true";
          break;
        case "INTEGER":
          if (/^-?\d+$/.test(v) && Number.isSafeInteger(Number(v)))
            value = Number(v);
          break;
        case "NUMBER":
          if (/^-?(?:\d+\.?\d*|\.\d+)$/.test(v) && Number.isFinite(Number(v)))
            value = Number(v);
          break;
      }
      if (value === undefined) this.errors.push(o.name);
      else this.#values.set(o.name, value);
    }
  }
  get valid() {
    return this.errors.length === 0;
  }
  get(name: string) {
    return this.#values.get(name);
  }
  getString(name: string) {
    const v = this.get(name);
    return typeof v === "string" ? v : undefined;
  }
  getUser(name: string) {
    return this.getString(name);
  }
  getBoolean(name: string) {
    const v = this.get(name);
    return typeof v === "boolean" ? v : undefined;
  }
  getNumber(name: string) {
    const v = this.get(name);
    return typeof v === "number" ? v : undefined;
  }
  getInteger(name: string) {
    const n = this.getNumber(name);
    return Number.isSafeInteger(n) ? n : undefined;
  }
  toJSON() {
    return Object.fromEntries(this.#values);
  }
}

interface Operations {
  collect: (
    channel: Channel,
    options: CollectorOptions<Message>,
  ) => Collector<Events["message"][0]>;
  active: (message: Message) =>
    | {
        event: Update;
        send: (text: string, options?: SendOptions) => Promise<Message>;
        moderate: (
          action: "delete" | "pin",
          days?: 1 | 7 | 30,
        ) => Promise<void>;
      }
    | undefined;
  action: (name: string, body: Record<string, unknown>) => Promise<void>;
  history: (channel: Channel, options: HistoryOptions) => Promise<Message[]>;
  send: (
    channel: Channel,
    text: string,
    options: SendOptions & {
      idempotencyKey: string;
      replyToMessageId?: string;
    },
  ) => Promise<Message>;
  edit: (message: Message, text: string) => Promise<void>;
}
function checkId(id: string) {
  if (typeof id !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(id))
    throw new TypeError("Invalid resource ID");
}

class Manager<T> {
  #items = new Map<string, T>();
  constructor(private readonly capacity: number) {}
  get cache(): ReadonlyMap<string, T> {
    return this.#items;
  }
  get size() {
    return this.#items.size;
  }
  has(id: string) {
    return this.#items.has(id);
  }
  clear() {
    this.#items.clear();
  }
  evict(id: string) {
    return this.#items.delete(id);
  }
  protected resolve(id: string, make: () => T): T {
    checkId(id);
    const item = this.#items.get(id) ?? make();
    this.#items.delete(id);
    this.#items.set(id, item);
    if (this.size > this.capacity)
      this.#items.delete(this.#items.keys().next().value!);
    return item;
  }
}

export class User {
  username = "";
  displayName = "";
  constructor(readonly id: string) {}
  get mention() {
    return "@" + this.username;
  }
  toJSON() {
    return {
      id: this.id,
      username: this.username,
      displayName: this.displayName,
    };
  }
}
export class UserManager extends Manager<User> {
  constructor() {
    super(2000);
  }
  get(id: string) {
    return this.cache.get(id);
  }
  reference(id: string) {
    return this.resolve(id, () => new User(id));
  }
  resolveUser(data: UserData) {
    const u = this.reference(data.id);
    u.username = data.username;
    u.displayName = data.displayName;
    return u;
  }
}

export class ChannelManager extends Manager<Channel> {
  #ops: Operations;
  constructor(ops: Operations) {
    super(200);
    this.#ops = ops;
  }
  get(id: string): Channel {
    return this.resolve(id, () => new Channel(id, this.#ops));
  }
  resolveChannel(data: ChannelData) {
    const c = this.get(data.id);
    c.name = data.name;
    c.kind = data.kind;
    return c;
  }
  async fetch(id: string) {
    const c = this.get(id);
    await c.fetchMessages({ limit: 1 });
    return c;
  }
}
export class Channel {
  name = "";
  kind: "direct" | "group" | undefined;
  readonly messages: MessageManager;
  #ops: Operations;
  constructor(
    readonly id: string,
    ops: Operations,
  ) {
    this.#ops = ops;
    this.messages = new MessageManager(this, ops);
  }
  get isGroup() {
    return this.kind === "group";
  }
  send(text: string, options: SendOptions = {}) {
    return this.#ops.send(this, text, {
      ...options,
      idempotencyKey: options.idempotencyKey ?? randomUUID(),
    });
  }
  createMessageCollector(options: CollectorOptions<Message> = {}) {
    return this.#ops.collect(this, options);
  }
  awaitMessages(options: CollectorOptions<Message> = {}) {
    return this.createMessageCollector({ max: 1, ...options }).done;
  }
  fetchMessages(options: HistoryOptions = {}) {
    return this.#ops.history(this, options);
  }
  typing() {
    return this.#ops.action("typing", { chatId: this.id, active: true });
  }
  stopTyping() {
    return this.#ops.action("typing", { chatId: this.id, active: false });
  }
  async leaveGroup() {
    if (this.kind === "direct") throw new Error("Cannot leave a direct chat");
    await this.#ops.action("leave", { chatId: this.id, direct: false });
    this.messages.clear();
  }
  async leave() {
    await this.#ops.action("leave", { chatId: this.id });
    this.messages.clear();
  }
  toJSON() {
    return { id: this.id, name: this.name, kind: this.kind };
  }
}
export class MessageManager extends Manager<Message> {
  #ops: Operations;
  constructor(
    private readonly channel: Channel,
    ops: Operations,
  ) {
    super(100);
    this.#ops = ops;
  }
  get(id: string): Message {
    return this.resolve(id, () => new Message(id, this.channel, this.#ops));
  }
  search(options: HistoryOptions) {
    return this.channel.fetchMessages(options);
  }
  fetchPinned() {
    return this.search({ pinned: true });
  }
  fetch(id: string): Promise<Message>;
  fetch(options?: Omit<HistoryOptions, "messageId">): Promise<Message[]>;
  async fetch(id: string | Omit<HistoryOptions, "messageId"> = {}) {
    if (typeof id !== "string") return this.channel.fetchMessages(id);
    checkId(id);
    const [m] = await this.channel.fetchMessages({ messageId: id });
    if (!m || m.id !== id) throw new Error("Message unavailable");
    return m;
  }
  /** Newest first. Only fetch the next page when the consumer requests it. */
  async *iterate({
    before,
    limit = 50,
    ...filters
  }: Omit<
    HistoryOptions,
    "messageId" | "around" | "after"
  > = {}): AsyncGenerator<Message> {
    if (!Number.isSafeInteger(limit) || limit < 1)
      throw new RangeError("Invalid history limit");
    const seen = new Set<string>();
    while (seen.size < limit) {
      const count = Math.min(50, limit - seen.size);
      const page = await this.fetch({
        ...filters,
        limit: count,
        ...(before === undefined ? {} : { before }),
      });
      for (const message of page) {
        if (message.id === before || seen.has(message.id))
          throw new Error("Non-advancing history cursor");
        seen.add(message.id);
        yield message;
      }
      if (page.length < count) return;
      before = page.at(-1)?.id;
    }
  }
  hydrate(data: MessageData, user?: User) {
    const m = this.get(data.id);
    if (m.partial || data.revision >= m.revision) {
      if (data.createdTimestamp !== undefined)
        m.createdTimestamp = data.createdTimestamp;
      if (data.replyToMessageId !== undefined)
        m.replyToMessageId = data.replyToMessageId;
      if (data.components) m.components = data.components;
      m.content = data.content;
      m.revision = data.revision;
      m.author = user ?? m.author;
      m.partial = false;
      if (data.media) m.media = data.media;
    }
    return m;
  }
}
export class Message {
  createdTimestamp?: number;
  get createdAt() {
    return this.createdTimestamp === undefined
      ? undefined
      : new Date(this.createdTimestamp);
  }
  replyToMessageId?: string | null;
  components: Component[] = [];
  async fetchReference() {
    return this.replyToMessageId
      ? this.channel.messages.fetch(this.replyToMessageId)
      : null;
  }
  content = "";
  revision = 1;
  partial = true;
  deleted = false;
  author?: User;
  media: Attachment[] = [];
  #ops: Operations;
  constructor(
    readonly id: string,
    readonly channel: Channel,
    ops: Operations,
  ) {
    this.#ops = ops;
  }
  get event() {
    return this.#ops.active(this)?.event;
  }
  get updateId() {
    return this.event?.updateId;
  }
  get message(): Message {
    return this;
  }
  send(text: string, options?: SendOptions) {
    return this.reply(text, options);
  }
  get messageId() {
    return this.id;
  }
  get chatId() {
    return this.channel.id;
  }
  get user() {
    return this.author;
  }
  get text() {
    return this.content;
  }
  get attachments() {
    return this.media;
  }
  fetch() {
    return this.channel.messages.fetch(this.id);
  }
  snapshot() {
    return Object.freeze({
      ...this.toJSON(),
      media: this.media.map((m) => ({ ...m })),
    });
  }
  async edit(text: string) {
    await this.#ops.edit(this, text);
    return this;
  }
  async delete() {
    const active = this.#ops.active(this);
    if (active) await active.moderate("delete");
    else await this.#action("delete");
    this.deleted = true;
    this.components = [];
    this.channel.messages.evict(this.id);
  }
  react(emoji: string) {
    return this.#action("reaction", { emoji, added: true });
  }
  unreact(emoji: string) {
    return this.#action("reaction", { emoji, added: false });
  }
  pin(days: 1 | 7 | 30 = 1) {
    const active = this.#ops.active(this);
    return active && this.channel.isGroup
      ? active.moderate("pin", days)
      : this.#action("pin", { days });
  }
  unpin() {
    return this.#action("unpin");
  }
  reply(text: string, options: SendOptions = {}) {
    const active = this.#ops.active(this);
    if (active) return active.send(text, options);
    return this.#ops.send(this.channel, text, {
      ...options,
      replyToMessageId: this.id,
      idempotencyKey: options.idempotencyKey ?? randomUUID(),
    });
  }
  #action(name: string, body: Record<string, unknown> = {}) {
    return this.#ops.action(name, {
      chatId: this.chatId,
      messageId: this.id,
      ...body,
    });
  }
  toJSON() {
    return {
      id: this.id,
      chatId: this.chatId,
      content: this.content,
      revision: this.revision,
      partial: this.partial,
      deleted: this.deleted,
      ...(this.createdTimestamp !== undefined
        ? { createdTimestamp: this.createdTimestamp }
        : {}),
      ...(this.replyToMessageId !== undefined
        ? { replyToMessageId: this.replyToMessageId }
        : {}),
      ...(this.components.length ? { components: this.components } : {}),
      author: this.author?.toJSON(),
      media: this.media,
    };
  }
}
