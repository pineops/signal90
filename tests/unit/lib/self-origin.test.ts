import { once } from "node:events";
import { readFileSync, readdirSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, test } from "vitest";
import { selfOrigin } from "@/lib/self-origin";

describe("selfOrigin", () => {
  test("is plain HTTP on the loopback address when the server listens on every address", () => {
    expect(selfOrigin("0.0.0.0", 3000)).toBe("http://127.0.0.1:3000");
    expect(selfOrigin("", 3000)).toBe("http://127.0.0.1:3000");
    expect(selfOrigin("::", 3000)).toBe("http://[::1]:3000");
  });

  test("is plain HTTP on HOST itself otherwise", () => {
    expect(selfOrigin("127.0.0.1", 8080)).toBe("http://127.0.0.1:8080");
    expect(selfOrigin("10.0.0.5", 3000)).toBe("http://10.0.0.5:3000");
    expect(selfOrigin("fd00::5", 3000)).toBe("http://[fd00::5]:3000");
    expect(selfOrigin("web", 3000)).toBe("http://web:3000");
  });

  test("reaches a plain HTTP server listening on 0.0.0.0, as the web container's does", async () => {
    const server = createServer((_req, res) => res.end("ok")).listen(0, "0.0.0.0");
    await once(server, "listening");
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`${selfOrigin("0.0.0.0", port)}/`);
      expect(await res.text()).toBe("ok");
    } finally {
      server.close();
    }
  });
});

describe("the production web server's own address for Next", () => {
  test("src/server.ts gives Next its plain-HTTP address before Next starts", () => {
    const source = readFileSync("src/server.ts", "utf8");
    const set = source.indexOf("process.env.__NEXT_PRIVATE_ORIGIN = selfOrigin(host, port);");
    expect(set).toBeGreaterThan(-1);
    expect(set).toBeLessThan(source.indexOf("next({"));
  });

  // Next fetches a server action's redirect target from this address. If an upgrade stops reading it, the fetch goes
  // back to https on the plain port behind the proxy ("failed to get redirect response"): src/server.ts needs a new fix.
  test("the installed Next still reads __NEXT_PRIVATE_ORIGIN for a server action's redirect", () => {
    const dir = "node_modules/next/dist/compiled/next-server";
    const runtimes = readdirSync(dir).filter((f) => /^app-page.*\.runtime\.prod\.js$/.test(f));
    expect(runtimes.length).toBeGreaterThan(0);
    for (const file of runtimes) {
      const code = readFileSync(`${dir}/${file}`, "utf8");
      const redirect = code.indexOf("failed to get redirect response");
      expect(redirect, file).toBeGreaterThan(-1);
      // The origin is read in the same function, shortly before the fetch whose failure that message reports (969
      // characters before it in the installed runtimes). The read for forwarding an action to another worker is about
      // 2560 characters before it, so the window must stay under that or the guard would pass on the wrong read.
      expect(code.lastIndexOf("process.env.__NEXT_PRIVATE_ORIGIN", redirect), file).toBeGreaterThan(redirect - 1500);
    }
  });
});
