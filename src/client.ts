/**
 * The battery's local HTTP server: `GET /properties/report`, and
 * `POST /properties/write` for the power alone (spec 003).
 *
 * `node:http` with a fresh connection each time, not `fetch`: the device
 * closes idle keep-alive connections, and a pooled one then fails on its next
 * use. Nothing else opens a socket.
 */

import { request } from "node:http";

export type FailureKind = "unreachable" | "refused" | "timeout" | "http" | "invalid";

export class BatteryRequestError extends Error {
  constructor(
    readonly kind: FailureKind,
    message: string,
    /** A dropped connection or a 431: the same request passes a moment later. */
    readonly retryable = false,
  ) {
    super(message);
    this.name = "BatteryRequestError";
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

/**
 * All this plugin may ever write. The battery's settings (ceilings, level
 * limits, grid standard) are not in it, so they cannot be written by mistake.
 */
export interface PowerWrite {
  /** 1 to charge, 2 to discharge. Left out at rest: the direction stays. */
  acMode?: 1 | 2;
  inputLimit: number;
  outputLimit: number;
  /** 1 keeps the limits in RAM; 0 lets the battery sleep, and writes its flash. */
  smartMode: 0 | 1;
}

export type ReadReport = (target: Target, signal: AbortSignal) => Promise<unknown>;
export type WritePower = (
  target: Target,
  serial: string,
  write: PowerWrite,
  signal: AbortSignal,
) => Promise<void>;

export const readReport: ReadReport = (target, signal) =>
  twice(signal, () => requestReport(target, signal));

/**
 * Resolves when the battery accepts the request. That is not a proof: only a
 * later report shows whether it holds the setpoint.
 */
export const writePower: WritePower = async (target, serial, write, signal) => {
  // Field by field, whatever the caller holds.
  const { acMode, inputLimit, outputLimit, smartMode } = write;
  const body = JSON.stringify({
    sn: serial,
    properties: { ...(acMode && { acMode }), inputLimit, outputLimit, smartMode },
  });
  // The values are absolute: sent again after a drop, they change nothing more.
  await twice(signal, () => send(target, "/properties/write", body, signal, TIMEOUT_MS));
};

async function twice<T>(signal: AbortSignal, attempt: () => Promise<T>): Promise<T> {
  try {
    return await attempt();
  } catch (err) {
    if (!(err instanceof BatteryRequestError) || !err.retryable || signal.aborted) throw err;
    await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    return attempt();
  }
}

export async function requestReport(
  target: Target,
  signal: AbortSignal,
  timeoutMs = TIMEOUT_MS,
): Promise<unknown> {
  const text = await send(target, "/properties/report", null, signal, timeoutMs);
  try {
    return JSON.parse(text);
  } catch {
    throw new BatteryRequestError("invalid", "The answer is not JSON");
  }
}

/** A POST with a body, a GET without. */
function send(
  target: Target,
  path: string,
  body: string | null,
  signal: AbortSignal,
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const deadline = AbortSignal.timeout(timeoutMs);
    const fail = (err: unknown) =>
      reject(
        deadline.aborted && !signal.aborted
          ? new BatteryRequestError("timeout", `No answer within ${timeoutMs / 1000} s`)
          : toReadError(err),
      );
    const req = request(
      {
        method: body === null ? "GET" : "POST",
        host: target.host,
        port: target.port,
        path,
        agent: false,
        headers: {
          accept: "application/json",
          ...(body !== null && {
            "content-type": "application/json",
            "content-length": Buffer.byteLength(body),
          }),
        },
        signal: AbortSignal.any([signal, deadline]),
      },
      (res) => {
        if (res.statusCode !== 200) {
          res.resume();
          reject(new BatteryRequestError("http", `HTTP ${res.statusCode}`, res.statusCode === 431));
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > MAX_BODY_BYTES) {
            reject(new BatteryRequestError("invalid", "The answer is too large for a battery"));
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on("error", fail);
        res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
      },
    );
    req.on("error", fail);
    req.end(body ?? undefined);
  });
}

function toReadError(err: unknown): BatteryRequestError {
  if (err instanceof BatteryRequestError) return err;
  const code = (err as NodeJS.ErrnoException)?.code ?? "";
  const message = code || (err instanceof Error ? err.message : String(err));
  if (code === "ECONNREFUSED") return new BatteryRequestError("refused", message);
  return new BatteryRequestError("unreachable", message, code === "ECONNRESET" || code === "EPIPE");
}
