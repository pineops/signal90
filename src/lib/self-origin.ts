import { isIP } from "node:net";

/**
 * The plain-HTTP address this server reaches itself at, from the HOST and PORT it listens on: the loopback address
 * when it listens on every address (0.0.0.0 or ::), else HOST itself.
 */
export function selfOrigin(host: string, port: number): string {
  if (host === "" || host === "0.0.0.0") return `http://127.0.0.1:${port}`;
  if (host === "::") return `http://[::1]:${port}`;
  const name = isIP(host) === 6 ? `[${host}]` : host;
  return `http://${name}:${port}`;
}
