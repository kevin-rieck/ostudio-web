import { describe, expect, it } from "vitest";
import { createControllerLease, type ControllerLeaseOptions } from "./controller-lease.js";

type Scheduled = { callback: () => void; milliseconds: number };

function harness(overrides: Partial<ControllerLeaseOptions> = {}) {
  let timestamp = 0;
  const scheduled: Scheduled[] = [];
  const calls: string[] = [];
  const events: Array<{ role: string; controllerGeneration: number }> = [];
  const options: ControllerLeaseOptions = {
    now: () => timestamp,
    timers: {
      setTimeout: (callback, milliseconds) => {
        const entry = { callback, milliseconds };
        scheduled.push(entry);
        return entry;
      },
      clearTimeout: (handle) => {
        const index = scheduled.indexOf(handle as Scheduled);
        if (index >= 0) scheduled.splice(index, 1);
      },
    },
    leaseMilliseconds: 10,
    graceMilliseconds: 20,
    serializeControl: <T>(operation: () => Promise<T> | T): Promise<T> => Promise.resolve().then(operation),
    sessionValid: () => true,
    commandInFlight: () => false,
    isShuttingDown: () => false,
    publishOwnershipChanged: (role, controllerGeneration) => events.push({ role, controllerGeneration }),
    restoreReadOnly: async () => {
      calls.push("read-only");
    },
    disconnectRuntime: async () => {
      calls.push("disconnect");
    },
    onRevocationFailure: (message) => calls.push(`error:${message}`),
    ...overrides,
  };
  const lease = createControllerLease(options);
  const session = { id: "session-a", createdAt: 0, lastActivityAt: 0, expiresAt: 1_000_000 };
  const fire = async (entry: Scheduled): Promise<void> => {
    entry.callback();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { lease, session, scheduled, calls, events, setTime: (value: number) => (timestamp = value), fire };
}

describe("controller lease", () => {
  it("grants a lease, expires it on the clock, and disconnects after grace", async () => {
    const { lease, session, scheduled, calls, events, setTime, fire } = harness();
    lease.grant(session);
    expect(lease.stateFor(session)).toMatchObject({ role: "controller", controllerGeneration: 1 });
    expect(events).toEqual([{ role: "controller", controllerGeneration: 1 }]);
    expect(scheduled.map((entry) => entry.milliseconds)).toEqual([10]);

    setTime(10);
    await fire(scheduled.shift()!);
    expect(lease.stateFor(session)).toMatchObject({
      role: "observer",
      controllerGeneration: 2,
      recoverable: true,
    });
    expect(events.at(-1)).toEqual({ role: "observer", controllerGeneration: 2 });
    expect(scheduled.map((entry) => entry.milliseconds)).toEqual([20]);

    setTime(20);
    await fire(scheduled.shift()!);
    expect(calls).toEqual(["read-only", "disconnect"]);
    expect(lease.stateFor(session)).not.toMatchObject({ recoverable: true });
  });

  it("schedules expiry no later than the holder's authentication expiry", async () => {
    const { lease, session, scheduled, events, setTime, fire } = harness();
    const holder = { ...session, expiresAt: 8 };
    lease.grant(holder);
    expect(scheduled.map((entry) => entry.milliseconds)).toEqual([8]);

    // The auth-expiry timer fires while the lease itself is still current: re-arm, do not revoke.
    setTime(8);
    await fire(scheduled.shift()!);
    expect(lease.owner()).toBe(holder.id);
    expect(events).toEqual([{ role: "controller", controllerGeneration: 1 }]);
  });

  it("revokes on the expiry timer when the holder's authentication is no longer valid", async () => {
    const { lease, session, scheduled, calls, events, setTime, fire } = harness({
      sessionValid: () => false,
    });
    lease.grant(session);
    setTime(10);
    await fire(scheduled.shift()!);
    expect(lease.owner()).toBeUndefined();
    expect(events.at(-1)).toEqual({ role: "observer", controllerGeneration: 2 });
    expect(calls).toEqual(["read-only"]);
  });

  it("rejects stale renewals and revokes a holder whose lease already expired", async () => {
    const { lease, session, events, setTime } = harness();
    lease.grant(session);
    expect(await lease.renew(session.id, 0)).toBe("conflict");
    expect(lease.owner()).toBe(session.id);

    setTime(10);
    expect(await lease.renew(session.id, 1)).toBe("conflict");
    expect(lease.owner()).toBeUndefined();
    expect(events.at(-1)).toEqual({ role: "observer", controllerGeneration: 2 });
  });

  it("renews the current lease and reschedules a single expiry timer", async () => {
    const { lease, session, scheduled, setTime } = harness();
    lease.grant(session);
    setTime(5);
    expect(await lease.renew(session.id, 1)).toBe("renewed");
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]!.milliseconds).toBe(10);
    expect(lease.isCurrent(session.id, 1)).toBe(true);
    expect(lease.isCurrent(session.id, 2)).toBe(false);
  });

  it("bumps the generation once for a revoke-and-grant takeover", async () => {
    const { lease, session, calls, events } = harness();
    lease.grant(session);
    await lease.revokeState();
    const successor = { ...session, id: "session-b" };
    lease.grant(successor, true);
    expect(lease.generation()).toBe(2);
    expect(lease.stateFor(successor)).toMatchObject({ role: "controller", controllerGeneration: 2 });
    expect(events.map((event) => event.role)).toEqual(["controller", "observer", "controller"]);
    expect(calls).toEqual(["read-only"]);
  });

  it("disconnects immediately when revocation cannot restore Read-Only Mode", async () => {
    let attempts = 0;
    const { lease, session, scheduled, calls, setTime, fire } = harness({
      restoreReadOnly: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error("failed");
      },
    });
    lease.grant(session);
    setTime(10);
    await fire(scheduled.shift()!);
    expect(calls).toEqual(["disconnect", "error:Unable to restore Read-Only Mode after controller expiry."]);
    expect(lease.recoverableSessionId()).toBeUndefined();
    expect(scheduled).toHaveLength(0);
  });

  it("swallows revocation failures reported through the authentication-expiry path", async () => {
    const { lease, session, calls } = harness({
      restoreReadOnly: async () => {
        throw new Error("failed");
      },
    });
    lease.grant(session);
    await expect(lease.revokeIfOwner(session.id)).resolves.toBeUndefined();
    expect(calls).toEqual(["disconnect", "error:Unable to restore Read-Only Mode after authentication expiry."]);
    await expect(lease.revokeIfOwner("session-b")).resolves.toBeUndefined();
    expect(calls).toHaveLength(2);
  });
});
