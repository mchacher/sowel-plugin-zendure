/**
 * The battery's local HTTP server: one request, `GET /properties/report`.
 *
 * `node:http` with a fresh connection each time, not `fetch`: the device
 * closes idle keep-alive connections, and a pooled one then fails on its next
 * use. This file never writes to the battery, and nothing else opens a socket.
 */

import { get } from "node:http";

export type FailureKind = "unreachable" | "refused" | "timeout" | "http" | "invalid";

export class BatteryReadError extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
    /** A dropped connection or a 431: the same request passes a moment later. */
    readonly retryable = false,
  ) {
    super(message);
    this.name = "BatteryReadError";
  }
}

const TIMEOUT_MS = 8_000;
const RETRY_DELAY_MS = 500;
/** A report is about 2 KB. Anything far larger is not a battery. */
const MAX_BODY_BYTES = 256 * 1024;

export interface Target {
  host: string;
  port: number;
}

export type ReadReport = (target: Target, signal: AbortSignal) => Promise<unknown>;

export const readReport: ReadReport = async (target, signal) => {
  try {
    return await requestReport(target, signal);
  } catch (err) {
    if (!(err instanceof BatteryReadError) || !err.retryable || signal.aborted) throw err;
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    return requestReport(target, signal);
  }
};

export function requestReport(
  target: Target,
  signal: AbortSignal,
  timeoutMs = TIMEOUT_MS,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const fail = (err: unknown) =>
      reject(
        deadline.aborted && !signal.aborted
          ? new BatteryReadError("timeout", `No answer within ${timeoutMs / 1000} s`)
          : toReadError(err),
      );
    const req = get(
      {
        host: target.host,
        port: target.port,
        path: "/properties/report",
        agent: false,
        headers: { accept: "application/json" },
        signal: AbortSignal.any([signal, deadline]),
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new BatteryReadError("http", `HTTP ${res.statusCode}`, res.statusCode === 431));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) {
            reject(new BatteryReadError("invalid", "The answer is too large for a battery"));
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on("error", fail);
        res.on("end", () => {
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            reject(new BatteryReadError("invalid", "The answer is not JSON"));
          }
        });
      },
    );
    req.on("error", fail);
  });
}

function toReadError(err: unknown): BatteryReadError {
  if (err instanceof BatteryReadError) return err;
  const code = (err as NodeJS.ErrnoException)?.code ?? "";
  const message = code || (err instanceof Error ? err.message : String(err));
  if (code === "ECONNREFUSED") return new BatteryReadError("refused", message);
  return new BatteryReadError("unreachable", message, code === "ECONNRESET" || code === "EPIPE");
}
