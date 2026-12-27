import * as velity from "velity";

const token = process.env.VELITY_BOT_TOKEN;
if (!token) throw new Error("Set VELITY_BOT_TOKEN");

const bot = new velity.Client({
  intents: [velity.intents.Commands, velity.intents.Interactions],
  concurrency: 4,
});

const stops = [
  { id: "pier", label: "Pier" },
  { id: "park", label: "Park" },
];
const actions = [
  { type: "button", custom_id: "pier", label: "Meeting point" },
  {
    type: "select",
    custom_id: "places",
    label: "Pick stops",
    minValues: 1,
    maxValues: 2,
    options: stops,
  },
  {
    type: "form",
    custom_id: "time",
    label: "Set a duration",
    fields: [{ id: "minutes", label: "Minutes available" }],
  },
] satisfies readonly velity.Component[];

bot.once("ready", () =>
  bot.setCommands([{ name: "trip", description: "Plan a walk together" }]),
);

bot.on("command", (ctx) => {
  if (ctx.name === "trip")
    return ctx.reply("Plan a walk", { components: actions });
});

bot.on("interaction", (ctx) => {
  if (ctx.type === "button" && ctx.custom_id === "pier")
    return ctx.reply("Meet by the ferry terminal.");
  if (ctx.type === "select" && ctx.custom_id === "places") {
    const labels = ctx.values.choices.map(
      (id) => stops.find((stop) => stop.id === id)?.label,
    );
    if (labels.every(Boolean)) return ctx.reply(labels.join(" → "));
    return ctx.reply("Run /trip for the current stops.");
  }
  if (ctx.type === "form" && ctx.custom_id === "time") {
    const raw = ctx.values.minutes ?? "";
    if (!/^\d{1,3}$/.test(raw) || Number(raw) < 15 || Number(raw) > 180)
      return ctx.reply("Enter 15 to 180 minutes.");
    return ctx.reply("Walk duration · " + Number(raw) + " minutes");
  }
});

process.once("SIGINT", () => bot.stop());
process.once("SIGTERM", () => bot.stop());
await bot.login(token);
