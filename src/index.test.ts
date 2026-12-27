import { expect, it, vi } from "vitest";
import { createPlugin, INTEGRATION_ID } from "./index.js";
import type { PluginDeps } from "./sowel-api.js";

const plugin = () => createPlugin({ logger: { info: vi.fn() } } as unknown as PluginDeps);

it("declares the zendure identity", () => {
  expect(plugin()).toMatchObject({ id: INTEGRATION_ID, apiVersion: 2 });
});

it("stays not configured until a battery can be declared", async () => {
  const p = plugin();
  await p.start();
  expect(p.isConfigured()).toBe(false);
  expect(p.getStatus()).toBe("not_configured");
  await p.stop();
});

it("takes no order", async () => {
  await expect(plugin().executeOrder({ sourceDeviceId: "x" }, "charge", 1)).rejects.toThrow(
    /no order/,
  );
});
