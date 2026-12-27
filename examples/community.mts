import { Client } from "velity";

const token = process.env.VELITY_BOT_TOKEN;
if (!token) throw new Error("Set VELITY_BOT_TOKEN");
const client = new Client({ intents: [] });
await client.login(token, { receive: false });

// Bound both the request count and the data logged by this sample.
const signal = AbortSignal.timeout(15000);
const page = await client.community.posts.fetch({ limit: 5, signal });
for (const post of page.items) {
  const replies = await client.community.comments.fetch({
    postId: post.id,
    limit: 20,
    signal,
  });
  console.log(post.author.mention, {
    repliesOnFirstPage: replies.items.length,
    hasMore: replies.nextCursor !== null,
  });
}
