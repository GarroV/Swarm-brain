/* eslint-disable sonarjs/no-hardcoded-ip -- Isolated IPAM fixtures never connect to these addresses. */
import Docker from "dockerode";
import { describe, expect, it, vi } from "vitest";

import { DockerodeEngine } from "./docker-engine.ts";

const POOL = "10.246.0.0/24";
const labels = { "scriba.egress-of": "scriba-prod", "scriba.run": "probe-test" };
const overlap = () =>
  Object.assign(new Error("Pool overlaps with other one on this address space"), {
    statusCode: 403,
  });

function fixture(pool?: string) {
  const createNetwork = vi
    .fn<(spec: Docker.NetworkCreateOptions) => Promise<{ id: string }>>()
    .mockResolvedValue({ id: "network-id" });
  const docker = { createNetwork } as unknown as Docker;
  return { createNetwork, engine: new DockerodeEngine(docker, pool) };
}

describe("reserved meeting network pool", () => {
  it("uses an explicit isolated subnet without consuming Docker's exhausted default pool", async () => {
    const { createNetwork, engine } = fixture(POOL);
    await engine.createInternalNetwork("scriba-prod-meeting-probe-test", labels);
    const spec = createNetwork.mock.calls[0]?.[0];
    expect(spec?.Internal).toBe(true);
    expect(spec?.Driver).toBe("bridge");
    expect(spec?.Labels).toEqual(labels);
    expect(spec?.IPAM?.Config?.[0]?.Subnet).toMatch(/^10\.246\.0\.(?:\d+)\/28$/u);
  });

  it("tries a different subnet on overlap while retaining meeting isolation", async () => {
    const { createNetwork, engine } = fixture(POOL);
    createNetwork.mockRejectedValueOnce(overlap());
    await engine.createInternalNetwork("scriba-prod-meeting-probe-test", labels);
    const subnets = createNetwork.mock.calls.map(([spec]) => spec.IPAM?.Config?.[0]?.Subnet);
    expect(subnets).toHaveLength(2);
    expect(new Set(subnets).size).toBe(2);
    expect(createNetwork.mock.calls.every(([spec]) => spec.Internal)).toBe(true);
  });

  it("fails after the sixteen reserved slots without using the global pool", async () => {
    const { createNetwork, engine } = fixture(POOL);
    createNetwork.mockRejectedValue(overlap());
    await expect(
      engine.createInternalNetwork("scriba-prod-meeting-probe-test", labels),
    ).rejects.toThrow(/reserved/u);
    expect(createNetwork).toHaveBeenCalledTimes(16);
    const subnets = createNetwork.mock.calls.map(([spec]) => spec.IPAM?.Config?.[0]?.Subnet);
    expect(new Set(subnets).size).toBe(16);
  });

  it("does not retry permission failures or other Docker errors", async () => {
    const { createNetwork, engine } = fixture(POOL);
    const error = new Error("permission denied");
    createNetwork.mockRejectedValue(error);
    await expect(engine.createInternalNetwork("meeting-test", labels)).rejects.toBe(error);
    expect(createNetwork).toHaveBeenCalledTimes(1);
  });

  it("keeps existing adapters compatible when the reserved pool is not configured", async () => {
    const { createNetwork, engine } = fixture();
    await engine.createInternalNetwork("meeting-test", labels);
    expect(createNetwork).toHaveBeenCalledWith({
      Name: "meeting-test",
      Driver: "bridge",
      Internal: true,
      Labels: labels,
    });
  });

  it.each(["8.8.8.0/24", "10.246.0.16/24", "10.246.0.0/16", "10.246.256.0/24", "invalid"])(
    "rejects an unsafe or invalid pool %s before Docker is called",
    (pool) => {
      expect(() => fixture(pool)).toThrow(/pool/u);
    },
  );
});
