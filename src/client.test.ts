import { createServer, type RequestListener, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { readReport, requestReport } from "./client.js";

// A real HTTP server on the loopback, since what is tested here is the socket.
let server: Server | null = null;
let calls = 0;

async function serve(handler: RequestListener) {
  calls = 0;
  server = createServer((req, res) => {
    calls += 1;
    handler(req, res);
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return { host: "127.0.0.1", port: (server.address() as AddressInfo).port };
}

afterEach(async () => {
  server?.closeAllConnections();
  await new Promise((r) => (server ? server.close(r) : r(null)));
  server = null;
});

const never = () => new AbortController().signal;

describe("readReport", () => {
  it("asks for the report with a GET, on a connection of its own", async () => {
    let seen = "";
    const target = await serve((req, res) => {
      seen = `${req.method} ${req.url} ${req.headers.connection}`;
      res.end('{"sn":"A"}');
    });
    await expect(readReport(target, never())).resolves.toEqual({ sn: "A" });
    expect(seen).toBe("GET /properties/report close");
  });

  it("tries once more after a dropped connection, a moment later", async () => {
    const at: number[] = [];
    const target = await serve((req, res) => {
      at.push(performance.now());
      if (calls === 1) req.socket.destroy();
      else res.end('{"sn":"A"}');
    });
    await expect(readReport(target, never())).resolves.toEqual({ sn: "A" });
    expect(calls).toBe(2);
    expect(at[1]! - at[0]!).toBeGreaterThan(400);
  });

  it("tries once more after a 431, and only once", async () => {
    const target = await serve((_req, res) => void res.writeHead(431).end());
    await expect(readReport(target, never())).rejects.toMatchObject({ kind: "http" });
    expect(calls).toBe(2);
  });

  it("does not repeat another HTTP error, nor follow a redirect", async () => {
    const target = await serve(
      (_req, res) => void res.writeHead(302, { location: "http://127.0.0.1:1/" }).end(),
    );
    await expect(readReport(target, never())).rejects.toMatchObject({ kind: "http" });
    expect(calls).toBe(1);
  });

  it.each([
    ["not JSON", "<html>"],
    ["cut short", '{"sn":"A","prop'],
    ["huge", "x".repeat(300 * 1024)],
  ])("refuses an answer that is %s", async (_name, body) => {
    const target = await serve((_req, res) => void res.end(body));
    await expect(readReport(target, never())).rejects.toMatchObject({ kind: "invalid" });
  });

  it("says when the port refuses the connection", async () => {
    const target = await serve(() => {});
    await new Promise((r) => server!.close(r));
    server = null;
    await expect(readReport(target, never())).rejects.toMatchObject({ kind: "refused" });
  });

  it("gives up on a silent battery, before or during the answer", async () => {
    const silent = await serve(() => {});
    await expect(requestReport(silent, never(), 50)).rejects.toMatchObject({ kind: "timeout" });
    server!.closeAllConnections();
    server!.close();
    const half = await serve((_req, res) => void res.write('{"sn":'));
    await expect(requestReport(half, never(), 50)).rejects.toMatchObject({ kind: "timeout" });
  });

  it("stops when it is aborted", async () => {
    const target = await serve(() => {});
    const abort = new AbortController();
    const pending = readReport(target, abort.signal);
    abort.abort();
    await expect(pending).rejects.toMatchObject({ kind: "unreachable" });
  });
});
