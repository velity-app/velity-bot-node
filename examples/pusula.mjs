import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { Client } from "velity";

const commands = [
  { name: "yardim", description: "Komutları göster" },
  { name: "ping", description: "Bağlantıyı dene" },
  { name: "yanki", description: "Yazdığını tekrarla" },
  { name: "saat", description: "İstanbul saatini göster" },
  { name: "rota", description: "Örnek bir rota öner" },
];
const menu = commands.map((c) => `/${c.name} · ${c.description}`).join("\n");
const clock = new Intl.DateTimeFormat("tr-TR", {
  timeZone: "Europe/Istanbul",
  timeStyle: "short",
});

export async function configure(client) {
  client.on("chatStarted", (ctx) =>
    ctx.send(`Merhaba, ben Pusula!\n\n${menu}`),
  );
  client.on("groupAdded", (ctx) =>
    ctx.send("Merhaba! Komutlarım için\n/yardim"),
  );
  client.on("command", (ctx) => {
    switch (ctx.name) {
      case "ping":
        return ctx.send("Pong! Bağlantı çalışıyor.");
      case "yanki":
        return ctx.send(
          ctx.args.trim()
            ? `Yankı · ${ctx.args.trim()}`
            : "Şöyle dene\n/yanki Merhaba!",
        );
      case "saat":
        return ctx.send(
          `İstanbul’da saat ${clock.format(new Date(ctx.event.occurredAt))}.`,
        );
      case "rota":
        return ctx.send(
          "Kadıköy’den Moda’ya 👟\n\n1. Vapur iskelesinden başla.\n2. Sahil boyunca yürüyüp küçük balıkçı teknelerinin yanından geç.\n3. Moda İskelesi’nde gün batımını izle.\n\nDönüşte çay molası vermeyi unutma!",
        );
      default:
        return ctx.send(menu);
    }
  });
  client.on("message", (ctx) => {
    if (ctx.event.media?.length)
      return ctx.send(`${ctx.event.media.length} ek aldım.`);
    if (/^(merhaba|selam|yardım)$/iu.test(ctx.text.trim()))
      return ctx.send(menu);
  });
  client.on("commentMention", (ctx) =>
    ctx.send(`Gönderideki ek sayısı · ${ctx.post.media.length}`),
  );
  client.once("ready", () => client.setCommands(commands));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href
) {
  const client = new Client();
  process.once("SIGINT", () => client.stop());
  process.once("SIGTERM", () => client.stop());
  await configure(client);
  await client.login(process.env.VELITY_BOT_TOKEN);
}
