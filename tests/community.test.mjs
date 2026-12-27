import { test } from "node:test";
import assert from "node:assert/strict";
import * as velity from "velity";

const author = { id: "a", username: "atlas", displayName: "Atlas" };
const base = {
  author,
  content: "Merhaba",
  createdTimestamp: 1234567,
  revision: 1,
};
const post = {
  ...base,
  id: "one",
  commentsEnabled: true,
  media: [{ id: "image", kind: "image" }],
};

test("intent arrays and community pagination preserve user identity and filters", async (t) => {
  const client = new velity.Client({
    intents: [velity.intents.Commands, velity.intents.Interactions],
  });
  await client.login("fixture", { receive: false });
  assert.equal(client.intents, 1026);
  assert.equal(velity.intents, velity.Intents);
  const requests = [];
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    assert.equal(new URL(url).pathname, "/v1/actions/community");
    const data = JSON.parse(body);
    requests.push(data);
    if (data.kind === "comments")
      return Response.json({
        items: [
          { ...base, id: "reply", bot: true, postId: "one", replyToId: null },
        ],
        nextCursor: null,
      });
    return Response.json({
      items: [data.cursor ? { ...post, id: "two" } : post],
      nextCursor: data.cursor ? null : "cursor",
    });
  });
  const rows = [];
  for await (const row of client.community.posts.iterate({
    authorId: "a",
    limit: 1,
  }))
    rows.push(row);
  assert.deepEqual(
    rows.map((x) => x.id),
    ["one", "two"],
  );
  assert.deepEqual(requests[1], {
    kind: "posts",
    limit: 1,
    authorId: "a",
    cursor: "cursor",
  });
  const { items } = await client.community.comments.fetch({ postId: "one" });
  assert.equal(items[0].author, client.users.get("a"));
  assert.equal(items[0].author, rows[1].author);
  assert.equal(rows[0].author.mention, "@atlas");
  assert.deepEqual(rows[0].media, post.media);
});
test("rejects malformed filters, unexpected authors, private media fields and stalled cursors", async (t) => {
  const client = new velity.Client();
  await client.login("fixture", { receive: false });
  let n = 0;
  t.mock.method(globalThis, "fetch", async () => {
    n++;
    return Response.json({
      items: [
        n === 2
          ? { ...post, media: [{ id: "x", kind: "image", url: "private" }] }
          : post,
      ],
      nextCursor: "stuck",
    });
  });
  const posts = client.community.posts;
  await assert.rejects(posts.fetch({ limit: 51 }), RangeError);
  await assert.rejects(posts.fetch({ authorId: "" }), RangeError);
  await assert.rejects(posts.fetch({ signal: AbortSignal.abort() }), {
    name: "AbortError",
  });
  assert.equal(n, 0);
  await assert.rejects(
    posts.fetch({ authorId: "other" }),
    /Invalid publication/,
  );
  await assert.rejects(posts.fetch(), /Invalid post/);
  await assert.rejects(async () => {
    for await (const row of posts.iterate()) {
      assert.equal(row.id, "one");
    }
  }, /Non-advancing/);
});
test("post media uses exact public attachment scope and validates the URL", async (t) => {
  const client = new velity.Client();
  await client.login("fixture", { receive: false });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, { body }) => {
    assert.equal(new URL(url).pathname, "/v1/actions/community");
    assert.deepEqual(JSON.parse(body), {
      kind: "media",
      postId: post.id,
      id: "image",
    });
    calls++;
    return Response.json({
      ...post.media[0],
      url:
        calls === 1
          ? "https://cdn.example.invalid/image"
          : "http://localhost/private",
    });
  });
  await assert.rejects(
    client.getPostMedia(post, { id: "another", kind: "image" }),
    /does not belong/,
  );
  assert.equal(calls, 0);
  assert.equal(
    (await client.getPostMedia(post, post.media[0])).url,
    "https://cdn.example.invalid/image",
  );
  await assert.rejects(
    client.getPostMedia(post, post.media[0]),
    /Invalid media URL/,
  );
});
