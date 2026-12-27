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
