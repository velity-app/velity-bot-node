import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "../dist/index.js";

// Node reads NODE_EXTRA_CA_CERTS at startup. Only trust the disposable certificate
// inside a fresh test process. Never disable TLS verification.
if (process.argv[2] !== "--fixture") {
  const dir = mkdtempSync(join(tmpdir(), "bot-upload-"));
  try {
    const cert = join(dir, "cert.pem");
    const key = join(dir, "key.pem");
    const config = join(dir, "openssl.cnf");
    writeFileSync(
      config,
      `[req]
distinguished_name = dn
prompt = no
x509_extensions = extensions
[dn]
CN = 127.0.0.1
[extensions]
subjectAltName = IP:127.0.0.1
basicConstraints = critical,CA:FALSE
`,
    );
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-nodes",
        "-newkey",
        "rsa:2048",
        "-days",
        "1",
        "-config",
        config,
        "-keyout",
        key,
        "-out",
        cert,
      ],
      { stdio: "pipe" },
    );
    execFileSync(
      process.execPath,
      [fileURLToPath(import.meta.url), "--fixture", key, cert],
      {
        env: { NODE_EXTRA_CA_CERTS: cert },
        stdio: "inherit",
        timeout: 20000,
      },
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
} else {
  const tls = {
    key: readFileSync(process.argv[3]),
    cert: readFileSync(process.argv[4]),
  };
  const file = Buffer.from("bot attachment");
  const token = randomUUID();
  let redirect = false;
  const steps = [];
  const store = createServer(tls, async (req, res) => {
    assert.equal(req.url, "/upload?signature=fixture");
    assert.equal(req.method, "PUT");
    assert.equal(req.headers.authorization, undefined);
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers["content-type"], "text/plain");
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    assert.deepEqual(Buffer.concat(chunks), file);
    steps.push("put");
    if (redirect) res.writeHead(307, { location: "/unexpected" });
    else res.writeHead(204);
    res.end();
  });
  const api = createServer(tls, async (req, res) => {
    assert.equal(req.method, "POST");
    assert.equal(req.headers.authorization, "Bearer " + token);
    const action = req.url.split("/").at(-1);
    steps.push(action);
    let body = "";
    for await (const chunk of req) body += chunk;
    const input = JSON.parse(body);
    if (action === "reserve") {
      assert.equal(input.bytes, file.length);
      return res.end(
        JSON.stringify({
          id: "upload",
          uploadUrl:
            "https://127.0.0.1:" +
            store.address().port +
            "/upload?signature=fixture",
          headers: { "content-type": "text/plain" },
        }),
      );
    }
    assert.deepEqual(input, { id: "upload" });
    if (action === "status")
      return res.end(
        JSON.stringify({ id: "upload", kind: "file", state: "ready" }),
      );
    res.writeHead(204).end();
  });
  try {
    for (const server of [store, api]) {
      server.listen(0, "127.0.0.1");
      await once(server, "listening");
    }
    const bot = new Client();
    await bot.login(token, {
      local: true,
      port: api.address().port,
      tls: true,
      receive: false,
    });
    const upload = () => bot.upload(file, { kind: "file", mime: "text/plain" });
    assert.deepEqual(await upload(), { id: "upload", kind: "file" });
    redirect = true;
    await assert.rejects(upload(), TypeError);
    assert.deepEqual(steps, [
      "reserve",
      "put",
      "finalize",
      "status",
      "reserve",
      "put",
      "cancel",
    ]);
    console.log(
      "Verified HTTPS upload, credential isolation and redirect cancellation",
    );
  } finally {
    for (const server of [api, store]) {
      server.closeAllConnections();
      server.close();
    }
  }
}
