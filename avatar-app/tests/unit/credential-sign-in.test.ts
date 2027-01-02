/**
 * A bundle's credentials filled by signing in to their service on the chosen Host (review of
 * 33f674ef, the LiveKit CLI sign-in): what the Host offers read with the variables the bundle's
 * parts declare for it; the sign-in asked once, written down first, taken up again by a page shown
 * again or the App restarted; its step read as its operation moves on (the link, then the
 * projects); the project chosen only as confirmed, once; and what earlier sign-ins left cleaned up
 * or let go as asked. Nothing here reaches LiveKit: the Host is a stand-in.
 */
import { describe, expect, it } from "@jest/globals";

import type { EndedOperationView, OperationView, SignInStep } from "../../src/protocol";
import type { HeldOperation } from "../../src/services/hosts/host/operations/held-operations";
import { type CredentialSignIn, fillsOf, signInEnded } from "../../src/services/hosts/host/setup/credentials/credential-sign-in";
import { FILLS, HOST, METHOD, SignInDevice as Device, SignInHost as Host, need, until } from "../support/sign-in-host";

async function opened(device: Device, host: Host): Promise<CredentialSignIn> {
  const page = device.page(host);
  page.open();
  await until(() => page.snapshot().offer.state !== "reading" && page.snapshot().history.state !== "reading");
  return page;
}

describe("credentials filled by signing in on the Host", () => {
  it("reads what the Host offers with the variables the bundle declares for it, a method missing a role offering nothing to sign in with", async () => {
    expect(fillsOf([need("LIVEKIT_URL", "url"), need("LIVEKIT_API_KEY", "api_key")], METHOD)).toBeNull();
    const host = new Host();
    const page = await opened(new Device(), host);
    expect(page.snapshot().offer).toMatchObject({ state: "read", method: METHOD, fills: FILLS, saved: false, pending: [] });
    expect(page.snapshot().offer).toHaveProperty("needs", host.needs);

    host.offered = { methods: [{ ...METHOD, available: false, reason: "no build here" }], pending: [{ operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "demo", left: { key: "unknown", session: "confirmed" } }] };
    await page.read();
    expect(page.snapshot().offer).toMatchObject({ state: "read", method: { available: false, reason: "no build here" }, pending: [{ project: "demo" }] });
    await page.start(); // Not offered: nothing asked
    expect(host.asked).toEqual([]);
  });

  it("asks once, reads its step as it moves on, and sends the project only as confirmed, once", async () => {
    const host = new Host();
    const device = new Device();
    const page = await opened(device, host);
    void page.start(); // Followed to its end: not awaited
    await until(() => host.asked.length === 1);
    expect(host.asked).toEqual([{ endpoint: "credentials.sign_in", body: { method: "livekit_cloud" } }]);
    expect(await device.held.scope("entry-1", "remembered").list()).toHaveLength(1); // Written down first
    await until(() => page.snapshot().asked.step === "accepted");
    expect(page.snapshot().step).toEqual({ state: "none" }); // Preparing: nothing to read yet

    host.steps.set("op1", { operation: "op1", phase: "signing_in", link: "https://cloud.livekit.io/cli/claim?t=x", account: null, projects: null, existing: null, chosen: null });
    host.move("op1", { phase: "signing_in" });
    await until(() => page.snapshot().step.state === "read");
    expect(page.snapshot().step).toMatchObject({ step: { link: "https://cloud.livekit.io/cli/claim?t=x" } });

    const projects = [{ id: "p1", name: "alpha_avatar_demo", url: "wss://alpha-demo.livekit.cloud" }];
    host.steps.set("op1", { operation: "op1", phase: "choosing", link: null, account: { name: "Ada", email: "ada@example.org" }, projects, existing: [{ name: "LIVEKIT_URL", source: "stored", stored: true }], chosen: null });
    host.move("op1", { phase: "choosing" });
    await until(() => page.snapshot().step.state === "read" && (page.snapshot().step as { step: SignInStep }).step.projects !== null);
    await page.choose(); // Nothing picked: nothing sent
    expect(host.chosen).toEqual([]);
    page.pick("p1");
    await page.choose();
    expect(host.chosen).toEqual(["p1"]);
    expect(page.snapshot().step).toMatchObject({ step: { chosen: "p1" } });

    host.move("op1", { state: "succeeded", phase: "done", result: { project: { name: "alpha_avatar_demo", url: "wss://alpha-demo.livekit.cloud" }, set: Object.values(FILLS).sort(), cleanup: { key: "kept", session: "confirmed", home: "confirmed" } } });
    await until(() => page.snapshot().asked.step === "ended");
    expect(signInEnded(page.snapshot().asked)).toMatchObject({ state: "succeeded", code: null, result: { cleanup: { key: "kept" } } });
    await page.done();
    expect(page.snapshot().asked).toEqual({ step: "idle" });
    expect(await device.held.scope("entry-1", "remembered").list()).toHaveLength(0);
    expect(host.asked).toHaveLength(1);
  });

  it("takes a sign-in up again after the page was left or the App restarted, and reads back one whose answer was lost, never sending it again", async () => {
    const host = new Host();
    const device = new Device();
    host.lose = true;
    const page = await opened(device, host);
    void page.start();
    await until(() => page.snapshot().asked.step !== "sending" && page.snapshot().asked.step !== "idle");
    expect(["unknown", "accepted"]).toContain(page.snapshot().asked.step);
    void page.checkAsked();
    await until(() => page.snapshot().asked.step === "accepted");
    page.leave();

    // Shown again (the App restarted): the same request taken up, not a second one.
    host.lose = false;
    const again = await opened(device, host);
    await until(() => again.snapshot().asked.step === "accepted");
    expect(host.asked).toHaveLength(1);
    host.move("op1", { state: "failed", phase: "done", error: { code: "sign_in_denied", message: "declined" }, result: { cleanup: { key: "not_needed", session: "not_needed", home: "confirmed" } } });
    await until(() => again.snapshot().asked.step === "ended");
    expect(signInEnded(again.snapshot().asked)).toMatchObject({ state: "failed", code: "sign_in_denied" });
  });

  it("stops tracking a sign-in no reading can tell only as asked, keeping it unknown, then reads the Host's credentials before a new action", async () => {
    const host = new Host();
    const device = new Device();
    host.lose = true;
    host.forgotten = true;
    const page = await opened(device, host);
    void page.start();
    await until(() => page.snapshot().asked.step === "unknown");
    void page.checkAsked();
    await until(() => (page.snapshot().asked as { final?: boolean }).final === true);

    // Stopped as confirmed: its unknown result kept first, then let go; nothing sent.
    await page.stopTracking();
    expect(page.snapshot()).toMatchObject({ asked: { step: "idle" }, history: { state: "read", stopped: { names: Object.values(FILLS) } }, kept: true });
    expect(host.asked).toHaveLength(1);

    // Shown again (the App restarted): still stopped, the Host read only as asked.
    const again = await opened(device, host);
    await until(() => again.snapshot().history.state === "read");
    expect(again.snapshot().history).toMatchObject({ stopped: { names: Object.values(FILLS) } });

    // Nothing new is asked, nor the record let go, before the Host's credentials are read.
    await again.start();
    expect(await again.newAction()).toBe(false);
    expect(host.asked).toHaveLength(1);
    host.credentials = [{ name: "LIVEKIT_URL", source: "stored", stored: true }];
    await again.readCurrent();
    expect(again.snapshot().current).toEqual({ state: "read", complete: false });
    host.credentials = Object.values(FILLS).map((name) => ({ name, source: "stored", stored: true }));
    await again.readCurrent();
    expect(again.snapshot().current).toEqual({ state: "read", complete: true });

    // A new action confirmed: the record let go here, then connecting is offered again.
    expect(await again.newAction()).toBe(true);
    expect(again.snapshot()).toMatchObject({ history: { state: "read", stopped: null }, current: { state: "none" } });
    const third = await opened(device, host);
    expect(third.snapshot().history).toEqual({ state: "read", stopped: null });
  });

  it("is refused before anything ran as the Host stops, cancels as asked, and cleans up or lets go what earlier sign-ins left", async () => {
    const host = new Host();
    const device = new Device();
    const page = await opened(device, host);
    host.stopping = true; // Read first; the sign-in then refused as the Host stops
    void page.start();
    await until(() => page.snapshot().asked.step !== "idle" && page.snapshot().asked.step !== "sending");
    expect(page.snapshot().asked).toMatchObject({ step: "refused", code: "host_stopping" });
    expect(page.snapshot().asked).toMatchObject({ code: "host_stopping" });
    await page.done();
    host.stopping = false;
    await page.read(); // Let go: what the Host offers read again first
    void page.start();
    await until(() => page.snapshot().asked.step === "accepted");
    expect(await page.cancel()).toBe(true);
    const asked = page.snapshot().asked as { readonly operation: OperationView };
    host.move(asked.operation.id, { state: "canceled", phase: "done", error: { code: "canceled", message: "Canceled" }, result: { cleanup: { key: "not_needed", session: "confirmed", home: "confirmed" } } });
    await until(() => page.snapshot().asked.step === "ended");
    expect(signInEnded(page.snapshot().asked)?.state).toBe("canceled");
    await page.done();
    await until(() => page.snapshot().offer.state === "read");

    // Only a record the page shows is let go: one it does not show is refused, nothing sent.
    await page.cleanUp(["0123456789abcdef"]);
    expect(host.asked).toHaveLength(1); // The refused one never reached the Host
    host.offered = { ...host.offered, pending: [{ operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "demo", left: { key: "kept", session: "unknown" } }] };
    await page.read();
    void page.cleanUp(["0123456789abcdef"]);
    await until(() => host.asked.length === 2);
    expect(host.asked.at(-1)).toEqual({ endpoint: "credentials.sign_in_cleanup", body: { forget: ["0123456789abcdef"] } });
  });

  it("review of 154e78a3 (A4): asks nothing while this device's record of a sign-in stopped unknown is being read or cannot be read, until it is read again", async () => {
    const host = new Host();
    const device = new Device();
    await device.corruptHistory();
    const page = await opened(device, host);
    expect(page.snapshot().history).toEqual({ state: "failed" });
    await page.start(); // Asked anyway, past the page: refused here too
    expect(host.asked).toEqual([]);

    await device.clearHistory();
    await page.readHistory();
    expect(page.snapshot().history).toEqual({ state: "read", stopped: null });
    void page.start();
    await until(() => host.asked.length === 1);
  });

  it("review of 154e78a3 (A1): retries what an ended sign-in left as a cleanup of its own, its shown end let go first; not let go, nothing is asked", async () => {
    const host = new Host();
    const device = new Device();
    const page = await opened(device, host);
    void page.start();
    await until(() => page.snapshot().asked.step === "accepted");
    host.move("op1", { state: "succeeded", phase: "done", result: { project: { name: "demo", url: "wss://demo" }, set: [], cleanup: { key: "kept", session: "unknown", home: "kept" } } });
    await until(() => page.snapshot().asked.step === "ended");

    // This device cannot write the end let go: kept and said; no cleanup asked over it.
    device.records.faults.fail("set");
    await page.retryCleanup();
    expect(page.snapshot().asked).toMatchObject({ step: "storage" });
    expect(host.asked).toHaveLength(1);

    // The letting go alone written again (nothing read from the Host or asked of it), then the
    // cleanup it was let go for (review of 171becca, P2).
    expect(page.snapshot().asked).toMatchObject({ step: "storage", finishing: { step: "ended" } });
    void page.finish(); // Followed to its end: not awaited
    await until(() => host.asked.length === 2);
    expect(host.asked.at(-1)).toEqual({ endpoint: "credentials.sign_in_cleanup", body: { forget: [] } });
    const held = await device.held.scope("entry-1", "remembered").list();
    expect(held.map((one) => one.endpoint)).toEqual(["credentials.sign_in_cleanup"]); // The sign-in's let go first
  });

  it("review of 2e350a83: follow-up stopped reads the Host's current credentials in the one step, while the offer is being read again", async () => {
    const host = new Host();
    const device = new Device();
    host.offered = { ...host.offered, pending: [{ operation: "0123456789abcdef", readable: true, method: "livekit_cloud", project: "demo", left: { key: "unknown", session: "held" } }] };
    const page = await opened(device, host);
    void page.cleanUp(["0123456789abcdef"]);
    await until(() => page.snapshot().asked.step === "accepted");
    host.offered = { ...host.offered, pending: [] };
    host.move("op1", { state: "succeeded", phase: "done", result: { cleanups: [{ operation: "0123456789abcdef", readable: true, project: "demo", key: "forgotten", session: "forgotten", home: "removed" }] } });
    await until(() => page.snapshot().asked.step === "ended");
    let release: () => void = () => undefined;
    host.holdOffer = new Promise<void>((done) => (release = done)); // What the Host offers, read again slowly
    await page.afterForgotten(); // Once
    expect(page.snapshot().offer.state).toBe("reading");
    expect(page.snapshot().current).toEqual({ state: "read", complete: false });
    release();
    expect(page.snapshot().history).toMatchObject({ state: "read", stopped: { names: Object.values(FILLS) } });
  });

  it("review of 2e350a83: a check letting A go while B is left keeps A's unknown first; B checked again and settled, A's unknown stays, and a new sign-in still needs the current details read and a new action confirmed", async () => {
    const host = new Host();
    const device = new Device();
    host.offered = { ...host.offered, pending: [{ operation: "aaaaaaaaaaaaaaaa", readable: true, method: "livekit_cloud", project: "Family", left: { key: "unknown", session: "held" } }] };
    const page = await opened(device, host);
    void page.cleanUp(["aaaaaaaaaaaaaaaa"]);
    await until(() => page.snapshot().asked.step === "accepted");
    const mixed = { cleanups: [
      { operation: "aaaaaaaaaaaaaaaa", readable: true, project: "Family", key: "forgotten", session: "forgotten", home: "removed" },
      { operation: "bbbbbbbbbbbbbbbb", readable: true, project: "Team", key: "kept", session: "unknown", home: "kept" },
    ] };
    host.move("op1", { state: "succeeded", phase: "done", result: mixed });
    await until(() => page.snapshot().history.state === "read" && (page.snapshot().history as { stopped: unknown }).stopped !== null);
    expect(await device.drafts.stopped("entry-1", "remembered").get("sign_in")).toMatchObject({ names: Object.values(FILLS) });

    void page.retryCleanup();
    await until(() => host.asked.length === 2);
    expect(host.asked[1]).toEqual({ endpoint: "credentials.sign_in_cleanup", body: { forget: [] } });
    host.move("op2", { state: "succeeded", phase: "done", result: { cleanups: [{ operation: "bbbbbbbbbbbbbbbb", readable: true, project: "Team", key: "kept", session: "confirmed", home: "removed" }] } });
    await until(() => page.snapshot().asked.step === "ended");
    await page.done();
    page.leave();

    // Opened again: A's unknown is still kept; nothing is asked until the Host is read and a new
    // action confirmed.
    host.offered = { ...host.offered, pending: [] };
    const again = await opened(device, host);
    expect(again.snapshot().history).toMatchObject({ state: "read", stopped: { names: Object.values(FILLS) } });
    await again.start();
    expect(await again.newAction()).toBe(false);
    expect(host.asked).toHaveLength(2);
    await again.readCurrent();
    expect(await again.newAction()).toBe(true);
    void again.start();
    await until(() => host.asked.length === 3);
    expect(host.asked[2]).toEqual({ endpoint: "credentials.sign_in", body: { method: "livekit_cloud" } });
  });

  it("review of 2e350a83: what was let go not kept here (this device cannot write it): the result kept as it is, nothing let go or asked, until kept", async () => {
    const host = new Host();
    const device = new Device();
    host.offered = { ...host.offered, pending: [{ operation: "aaaaaaaaaaaaaaaa", readable: true, method: "livekit_cloud", project: "Family", left: { key: "unknown", session: "held" } }] };
    const page = await opened(device, host);
    void page.cleanUp(["aaaaaaaaaaaaaaaa"]);
    await until(() => page.snapshot().asked.step === "accepted");
    device.secrets.faults.fail("set", 3); // Seen, then the retry, then letting the end go
    host.move("op1", { state: "succeeded", phase: "done", result: { cleanups: [
      { operation: "aaaaaaaaaaaaaaaa", readable: true, project: "Family", key: "forgotten", session: "forgotten", home: "removed" },
      { operation: "bbbbbbbbbbbbbbbb", readable: true, project: "Team", key: "kept", session: "unknown", home: "kept" },
    ] } });
    await until(() => page.snapshot().asked.step === "ended" && !page.snapshot().kept);
    await page.retryCleanup();
    await page.done();
    expect(page.snapshot().asked).toMatchObject({ step: "ended", change: "cleanup" });
    expect(host.asked).toHaveLength(1);

    await page.keepLetGo();
    expect(page.snapshot()).toMatchObject({ kept: true, history: { state: "read", stopped: { names: Object.values(FILLS) } } });
    void page.retryCleanup();
    await until(() => host.asked.length === 2);
  });

  it("review of 2e350a83: a reading of this device's record begun before what was let go is kept never puts back the older record it found", async () => {
    const host = new Host();
    const device = new Device();
    host.offered = { ...host.offered, pending: [{ operation: "aaaaaaaaaaaaaaaa", readable: true, method: "livekit_cloud", project: "Family", left: { key: "unknown", session: "held" } }] };
    let slow: Promise<void> = Promise.resolve();
    const page = device.page(host, METHOD.method, () => slow);
    page.open();
    await until(() => page.snapshot().offer.state !== "reading" && page.snapshot().history.state !== "reading");
    void page.cleanUp(["aaaaaaaaaaaaaaaa"]);
    await until(() => page.snapshot().asked.step === "accepted");

    let release: () => void = () => undefined;
    slow = new Promise<void>((done) => (release = done)); // A reading of the record, slow
    const reading = page.readHistory();
    host.move("op1", { state: "succeeded", phase: "done", result: { cleanups: [{ operation: "aaaaaaaaaaaaaaaa", readable: true, project: "Family", key: "forgotten", session: "forgotten", home: "removed" }] } });
    await new Promise((done) => setTimeout(done, 20));
    expect(await device.drafts.stopped("entry-1", "remembered").get("sign_in")).toBeNull(); // Merged only over the record read to its end (review of fcbc9198)
    release();
    await reading;
    await until(() => page.snapshot().kept && page.snapshot().history.state === "read" && (page.snapshot().history as { stopped: { records?: unknown[] } | null }).stopped?.records !== undefined);
    expect(page.snapshot().history).toMatchObject({ state: "read", stopped: { records: [{ operation: "aaaaaaaaaaaaaaaa", project: "Family" }] } });
    expect(await device.drafts.stopped("entry-1", "remembered").get("sign_in")).toMatchObject({ records: [{ operation: "aaaaaaaaaaaaaaaa", project: "Family" }] });
  });

  describe("review of fcbc9198 (P2): an ended check taken up again never writes over this device's record of earlier sign-ins unread", () => {
    const A = { operation: "a".repeat(16), project: "alpha" };
    const B = { operation: "b".repeat(16), project: "beta" };
    const RECORD = { names: Object.values(FILLS), at: 7, records: [A, B] };
    const ENDED: EndedOperationView = { created_at: "", ended_at: "", error: null, id: "op9", key: null, kind: "credentials.sign_in_cleanup", requested_by: { kind: "device", device: "d" }, state: "succeeded" };

    /** This device after a restart: A and B kept unknown; B's check ended, how it ended written
     * down, its letting go not done; the Host not reached. */
    async function restarted() {
      const device = new Device();
      const host = new Host();
      const record = device.drafts.stopped("entry-1", "remembered");
      await record.put("sign_in", RECORD);
      const held = device.held.scope("entry-1", "remembered");
      const check: HeldOperation = { hostId: HOST, key: "c".repeat(22), endpoint: "credentials.sign_in_cleanup", bodySha256: "0".repeat(64), reading: null, operationId: "op9", copies: 1, askedAt: 1, purpose: "sign_in.setup.studio" };
      await held.hold(check, "{}");
      await held.conclude(check.key, { end: { step: "ended", summary: ENDED, kept: { cleanups: [{ ...B, forgotten: true }] } }, then: "return" });
      host.offline = true;
      const untouched = () => expect(host.unreached.filter((one) => one !== "signIns" && one !== "setupForm")).toEqual([]);
      return { device, host, record, held, untouched };
    }

    it("its record read slowly: nothing written over it meanwhile; read, A and B both kept with the credentials they name, then the check let go and back where it was asked from", async () => {
      const { device, host, record, held, untouched } = await restarted();
      let release!: () => void;
      const slow = new Promise<void>((done) => (release = done));
      const page = device.page(host, "livekit_cloud", () => slow);
      page.open();
      await until(() => page.snapshot().asked.step === "storage"); // Taken up from its record first
      const finished = page.finish();
      await new Promise((done) => setTimeout(done, 20));
      expect(await record.get("sign_in")).toEqual(RECORD); // Still being read: nothing written
      expect(await held.list()).toHaveLength(1);
      release();
      expect(await finished).toEqual({ from: "setup", bundle: "studio" });
      expect(await record.get("sign_in")).toEqual(RECORD);
      expect(await held.list()).toEqual([]);
      expect(host.asked).toEqual([]);
      untouched();
    });

    it("its record not readable at first: nothing written and the check kept, as it was; readable again, merged and let go", async () => {
      const { device, host, record, held, untouched } = await restarted();
      let locked = true;
      const page = device.page(host, "livekit_cloud", async () => {
        if (locked) throw new Error("Keychain locked");
      });
      page.open();
      await until(() => page.snapshot().asked.step === "storage" && page.snapshot().history.state === "failed");
      expect(await page.finish()).toBeNull(); // Read again, still not: kept as it was
      expect(await held.list()).toHaveLength(1);
      expect(page.snapshot().asked).toMatchObject({ step: "storage", finishing: { step: "ended" } });
      locked = false;
      expect(await record.get("sign_in")).toEqual(RECORD);
      expect(await page.finish()).toEqual({ from: "setup", bundle: "studio" });
      expect(await record.get("sign_in")).toEqual(RECORD);
      expect(await held.list()).toEqual([]);
      expect(host.asked).toEqual([]);
      untouched();
    });

    it("a record holding none, read as such: the let-go record kept there alone, with the credentials this page reads", async () => {
      const { device, host, record } = await restarted();
      await record.put("sign_in", null);
      host.offline = false;
      const page = device.page(host);
      page.open();
      await until(() => page.snapshot().asked.step === "storage" && page.snapshot().history.state === "read" && page.snapshot().offer.state === "read");
      expect(await page.finish()).toEqual({ from: "setup", bundle: "studio" });
      expect(await record.get("sign_in")).toMatchObject({ names: Object.values(FILLS), records: [B] });
    });
  });
});
