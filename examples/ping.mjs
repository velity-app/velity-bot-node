import { Client } from "velity";

const client = new Client(process.env.VELITY_BOT_TOKEN);
client.on("command", (ctx) => {
  if (ctx.name === "ping") return ctx.send("pong");
});
process.once("SIGINT", () => client.stop());
process.once("SIGTERM", () => client.stop());
await client.setCommands([{ name: "ping", description: "Check availability" }]);
await client.start();
