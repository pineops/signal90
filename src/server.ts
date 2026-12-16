/**
 * The production web server (ROLE=web): Next.js behind a plain Node HTTP server, so the client address is settled
 * before Next sees the request. X-Forwarded-For is believed only from TRUSTED_PROXY (the reverse proxy, Caddy);
 * without it the connection's own address is used and a client-supplied header is replaced.
 */
import "./bootstrap/clean-env";
import { createServer } from "node:http";
import next from "next";
import { parseTrustedProxies, setForwardedFor } from "./lib/client-ip";
import { selfOrigin } from "./lib/self-origin";

const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? "0.0.0.0";
const trusted = parseTrustedProxies(process.env.TRUSTED_PROXY);
// When a server action redirects, Next fetches the new page from this server to send it with the action's response.
// `next start` gives it this server's own plain-HTTP address; a custom server must, or Next builds the address from
// the request, which is https behind the HTTPS proxy (X-Forwarded-Proto) on this plain-HTTP port. That fetch fails
// ("failed to get redirect response ... ERR_SSL_WRONG_VERSION_NUMBER") and the browser makes a second round trip.
process.env.__NEXT_PRIVATE_ORIGIN = selfOrigin(host, port);

const app = next({ dev: false, hostname: host, port });
const handle = app.getRequestHandler();
await app.prepare();

const server = createServer((req, res) => {
  setForwardedFor(req, trusted);
  void handle(req, res);
});
server.listen(port, host, () => {
  console.log(`Signal 90 web listening on http://${host}:${port}${trusted ? " (trusting X-Forwarded-For from TRUSTED_PROXY)" : ""}`);
});

const shutdown = () => server.close(() => process.exit(0));
process.once("SIGTERM", shutdown);
process.once("SIGINT", shutdown);
