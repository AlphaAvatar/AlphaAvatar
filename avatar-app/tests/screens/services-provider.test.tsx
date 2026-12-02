/**
 * The services screens borrow: one set, from one runtime, started once and never closed by a
 * screen or by the provider, so moving between screens (or rendering twice, as development
 * does) never ends anything, on the device or on a Host.
 */
import { StrictMode } from "react";
import { Text } from "react-native";

import { describe, expect, it } from "@jest/globals";
import { render } from "@testing-library/react-native";

import { runtimeLock } from "../../src/platform/storage/lock";
import { AppServicesProvider, useServices } from "../../src/services/react";
import { AppRuntime, type AppServices } from "../../src/services/runtime";
import { FakeClock, settle } from "../support/clock";
import { FakeActivity, FakeDeviceNetwork, FakeNetwork, counterKey, sha256Hex, testCrypto } from "../support/fake-hosts";
import { MemoryRecords, MemorySecrets } from "../support/stores";

describe("the services provider", () => {
  it("lends every screen the same services, starts the runtime once, and never closes it", async () => {
    const clock = new FakeClock();
    const network = new FakeNetwork(clock);
    const secrets = new MemorySecrets();
    let ids = 0;
    const runtime = new AppRuntime({
      records: new MemoryRecords(),
      secrets,
      lock: runtimeLock("provider"),
      transport: network,
      activity: new FakeActivity(),
      network: new FakeDeviceNetwork(),
      newId: () => `id-${(ids += 1)}`,
      newKey: counterKey(),
      sha256: async (text) => sha256Hex(text),
      crypto: testCrypto,
      clock,
    });
    const lent: AppServices[] = [];
    function Screen({ name }: { readonly name: string }) {
      lent.push(useServices());
      return <Text>{name}</Text>;
    }
    const tree = (name: string) => (
      <StrictMode>
        <AppServicesProvider runtime={runtime}>
          <Screen name={name} />
        </AppServicesProvider>
      </StrictMode>
    );

    const shown = await render(tree("Start"));
    await settle();
    await shown.rerender(tree("Pairing")); // Another screen.
    await shown.rerender(tree("Start"));
    await shown.unmount();
    await settle();

    expect(new Set(lent).size).toBe(1);
    expect(lent[0]).toBe(runtime.services);
    expect(network.opened).toBe(1);
    expect([network.closes, secrets.closed]).toEqual([0, 0]);
    expect(runtime.services.supervisor.snapshot().supervision).not.toBe("stopped");
    expect(network.received.filter((request) => request.method !== "GET")).toEqual([]);
  });
});
