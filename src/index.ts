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
  senderId?: string;
  media?: Attachment[];
};
export type Mention = Base & {
  kind: "comment.mention";
  commentId: string;
  text: string;
  post: { id: string; authorId: string; text: string; media: Attachment[] };
};
export type Started = Base &
  (
    | { kind: "chat.started"; chatId: string }
    | { kind: "group.added"; chatId: string }
  );
export type Update = Chat &
  (
    | { kind: "command"; command: { name: string; args: string } }
    | { kind: "message.created"; text: string }
  );
export interface Receipt {
  updateId: string;
  deliveryId: string;
}
export type SendOptions = { idempotencyKey?: string; media?: Attachment[] };
type ChatContext<T extends Update | Started> = {
  event: T;
  updateId: string;
  chatId: string;
  send(text: string, options?: SendOptions): Promise<{ messageId: string }>;
};
export type Events = {
  command: ChatContext<Extract<Update, { kind: "command" }>> & {
    name: string;
    args: string;
  };
  message: ChatContext<Extract<Update, { kind: "message.created" }>> & {
    text: string;
  };
  chatStarted: ChatContext<Extract<Started, { kind: "chat.started" }>>;
  groupAdded: ChatContext<Extract<Started, { kind: "group.added" }>>;
  commentMention: {
    event: Mention;
    updateId: string;
    text: string;
    post: Mention["post"];
    send(text: string): Promise<{ commentId: string }>;
  };
};
export type Context<K extends keyof Events> = Events[K];
type Handler<K extends keyof Events> = (
  ctx: Context<K>,
) => void | Promise<unknown>;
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

function mediaUrl(value: string) {
  const url = URL.parse(value);
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash
  )
    throw new Error("Invalid media URL");
  return url;
}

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
function attachments(v: unknown): v is Attachment[] {
  return (
    Array.isArray(v) &&
    v.every(
      (m) =>
        record(m) &&
        onlyFields(m, ["id", "kind"]) &&
        id(m.id) &&
        typeof m.kind === "string" &&
        ["image", "video", "audio", "file"].includes(m.kind),
    )
  );
}
function decode(v: unknown): {
  event: Update | Mention | Started;
  receipt: Receipt;
} {
  if (!record(v) || !record(v.receipt) || !record(v.event))
    throw new Error("Invalid delivery");
  const { event: e, receipt: r } = v;
  const invalid = () => new Error("Invalid update or unsupported version");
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
  if (e.kind === "chat.started" || e.kind === "group.added") {
    if (!onlyFields(e, [...fields, "chatId"])) throw invalid();
    return { receipt, event: { ...base, kind: e.kind, chatId: e.chatId } };
  }
  if (e.kind !== "command" && e.kind !== "message.created")
    throw new Error("Unsupported event");
  if (
    !onlyFields(e, [
      ...fields,
      "chatId",
      "messageId",
      "senderId",
      "media",
      e.kind === "command" ? "command" : "text",
    ]) ||
    !id(e.messageId) ||
    (e.senderId !== undefined && !id(e.senderId)) ||
    (e.media !== undefined && !attachments(e.media))
  )
    throw invalid();
  const chat = {
    ...base,
    chatId: e.chatId,
    messageId: e.messageId,
    ...(e.senderId ? { senderId: e.senderId } : {}),
    ...(e.media ? { media: e.media } : {}),
  };
  if (
    e.kind === "command" &&
    record(e.command) &&
    onlyFields(e.command, ["name", "args"]) &&
    typeof e.command.name === "string" &&
    typeof e.command.args === "string"
  )
    return {
      receipt,
      event: {
        ...chat,
        kind: e.kind,
        command: { name: e.command.name, args: e.command.args },
      },
    };
  if (e.kind === "message.created" && typeof e.text === "string")
    return { receipt, event: { ...chat, kind: e.kind, text: e.text } };
  throw invalid();
}
function describe(bytes: Uint8Array) {
  return {
    bytes: bytes.byteLength,
    checksum: createHash("sha256").update(bytes).digest("hex"),
  };
}
export class Client {
  #base = "https://bot.velity.app/v1";
  #token: string;
  #listeners: { [K in keyof Events]: Set<Handler<K>> } = {
    command: new Set(),
    message: new Set(),
    chatStarted: new Set(),
    groupAdded: new Set(),
    commentMention: new Set(),
  };
  constructor(token: string) {
    if (!id(token) || token.length > 128)
      throw new Error("Invalid bot credential");
    this.#token = token;
  }
  /** Use only with a test credential and a gateway on this machine. */
  static local(token: string, port: number, options: { tls?: boolean } = {}) {
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new RangeError("Invalid loopback port");
    const client = new Client(token);
    client.#base =
      (options.tls ? "https" : "http") + "://127.0.0.1:" + port + "/v1";
    return client;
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
  async #emit<K extends keyof Events>(name: K, ctx: Events[K]) {
    for (const listener of [...this.#listeners[name]]) {
      this.#receipt(ctx.event);
      await listener(ctx);
    }
  }
  async setCommands(commands: { name: string; description: string }[]) {
    if (
      commands.length > 50 ||
      commands.some(
        (c) =>
          !/^[a-z][a-z0-9_]{0,31}$/.test(c.name) ||
          !c.description.trim() ||
          Array.from(c.description).length > 100,
      ) ||
      new Set(commands.map((c) => c.name)).size !== commands.length
    )
      throw new Error("Invalid command list");
    await this.#request("/actions/commands", { commands });
  }
  async moderate(
    event: Update,
    action: "delete" | "remove" | "pin",
    days: 1 | 7 | 30 = 1,
  ) {
    await this.#request("/actions/moderate", {
      chatId: event.chatId,
      ...this.#receipt(event),
      action,
      days,
    });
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
    mediaUrl(data.url);
    return { id: file.id, kind: file.kind, url: data.url };
  }
  async upload(
    bytes: Uint8Array,
    options: {
      kind: Exclude<Attachment["kind"], "video">;
      mime: string;
      purpose?: "avatar" | "message";
      signal?: AbortSignal;
    },
  ): Promise<Attachment> {
    const { kind, mime, signal, purpose = "message" } = options;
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
  ): Promise<Attachment> {
    if (
      !init.length ||
      !segments.length ||
      segments.some((part) => !part.length)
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
        purpose: "message",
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
        const url = mediaUrl(part.uploadUrl);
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
        await sleep(750, undefined, { signal: deadline });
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
      const wait = Number(res.headers.get("retry-after"));
      throw new BotError(
        res.status,
        code,
        Number.isFinite(wait) && wait > 0 ? wait * 1000 : 0,
      );
    }
    return res.status === 204 ? undefined : readJson(res, 2 * 1024 * 1024);
  }
  async sendMessage(
    chatId: string,
    text: string,
    options: {
      idempotencyKey: string;
      replyToMessageId?: string;
      event?: Update | Started;
      media?: Attachment[];
    },
  ) {
    if (
      !id(chatId) ||
      !id(options.idempotencyKey) ||
      (options.replyToMessageId !== undefined && !options.event) ||
      (!text.trim() && !options.media?.length) ||
      (options.media !== undefined && !attachments(options.media))
    )
      throw new Error("Invalid message");
    const result = await this.#request(
      "/chats/" + chatId + "/messages",
      {
        text,
        replyToMessageId: options.replyToMessageId,
        ...(options.event ? this.#receipt(options.event) : {}),
        media: options.media,
      },
      options.idempotencyKey,
    );
    if (!record(result) || !id(result.messageId))
      throw new Error("Invalid message response");
    return { messageId: result.messageId };
  }
  async #dispatch(data: unknown) {
    const { event, receipt } = decode(data);
    if (Date.parse(event.expiresAt) <= Date.now()) return;
    this.#receipts.set(event, receipt);
    const renewals = new AbortController();
    let lost: unknown;
    const lease = (async () => {
      while (!renewals.signal.aborted) {
        await sleep(4000, undefined, { signal: renewals.signal }).catch(
          () => {},
        );
        if (renewals.signal.aborted) return;
        await this.#request("/actions/renew", receipt);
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
        let index = 0;
        const { chatId } = event;
        const messageId = "messageId" in event ? event.messageId : undefined;
        const context = {
          updateId: receipt.updateId,
          chatId,
          send: (text: string, options?: SendOptions) =>
            this.sendMessage(chatId, text, {
              idempotencyKey:
                options?.idempotencyKey ??
                receipt.updateId + "_reply_" + ++index,
              replyToMessageId: messageId,
              media: options?.media,
              event,
            }),
        };
        switch (event.kind) {
          case "chat.started":
            await this.#emit("chatStarted", { ...context, event });
            break;
          case "group.added":
            await this.#emit("groupAdded", { ...context, event });
            break;
          case "command":
            await this.#emit("command", {
              ...context,
              event,
              ...event.command,
            });
            break;
          case "message.created":
            await this.#emit("message", {
              ...context,
              event,
              text: event.text,
            });
            break;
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
        await sleep(Math.max(retryAfter, 100 * attempt + Math.random() * 100));
      }
    }
  }
  stop() {
    this.#running?.abort();
  }
  /** Only the transport wait is cancelled. Successful handlers finish and acknowledge. */
  async start() {
    if (this.#running) throw new Error("Receiver already running");
    const controller = new AbortController();
    this.#running = controller;
    const { signal } = controller;
    try {
      let attempts = 0;
      while (!signal.aborted) {
        let data;
        try {
          data = await this.#request("/updates", undefined, undefined, signal);
          attempts = 0;
        } catch (error) {
          if (signal.aborted) break;
          if (!transient(error)) throw error;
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
        if (data !== undefined && !signal.aborted) await this.#dispatch(data);
      }
    } finally {
      this.#running = undefined;
    }
  }
}
