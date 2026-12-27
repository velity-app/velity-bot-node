const { Client, Intents } = require("velity");
const bot = new Client({ intents: [Intents.Commands] });
const commands = [
  { name: "ping", description: "Check availability" },
  {
    name: "echo",
    description: "Repeat your message",
    options: [
      {
        name: "input",
        type: "STRING",
        required: true,
        description: "Text to repeat",
      },
    ],
  },
  { name: "help", description: "List commands" },
  {
    name: "userinfo",
    description: "Look up a user already seen in this conversation",
    options: [
      {
        name: "user",
        type: "USER",
        required: true,
        description: "Username or ID",
      },
    ],
  },
];
bot.once("ready", async () => {
  await bot.setCommands(commands);
  console.log("Ready as @" + bot.username);
});
bot.on("command", async (command) => {
  const { name, options, channel } = command;
  if (!options.valid)
    return command.reply("Check " + options.errors.join(", "));
  switch (name) {
    case "ping":
      return command.reply("Pong!");
    case "echo":
      return command.reply(options.getString("input"));
    case "help":
      return command.reply(
        commands.map((c) => "/" + c.name + " · " + c.description).join("\n"),
      );
    case "userinfo": {
      const target = options.getUser("user");
      for (const { author } of channel.messages.cache.values()) {
        if (author && (author.id === target || author.username === target)) {
          return command.reply(author.displayName + " · " + author.mention);
        }
      }
      return command.reply("I haven't seen that user in this chat.");
    }
  }
});
process.once("SIGTERM", () => bot.stop());
process.once("SIGINT", () => bot.stop());
async function run() {
  await bot.login(process.env.VELITY_BOT_TOKEN);
}
run().catch((error) => {
  console.error("Bot stopped", error.status ?? error.name);
  process.exitCode = 1;
});
