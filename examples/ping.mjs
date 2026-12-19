import { Bot } from "velity-bot-node";
const token = process.env.VELITY_BOT_TOKEN;
const baseUrl = process.env.VELITY_BOT_API;
if (!token || !baseUrl)
  throw new Error("Set VELITY_BOT_TOKEN and VELITY_BOT_API");
const bot = new Bot({ token, baseUrl });
bot.command("ping", (ctx) => ctx.reply("pong"));
process.once("SIGINT", () => bot.stop());
process.once("SIGTERM", () => bot.stop());
await bot.start();
