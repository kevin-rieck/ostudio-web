import type { Snapshot } from "@ostudio/contracts";
import { authConstants, type AuthSession } from "./auth.js";

export interface TimeoutScheduler {
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ControllerLeaseOptions {
  now(): number;
  timers: TimeoutScheduler;
  leaseMilliseconds: number;
  graceMilliseconds: number;
  serializeControl<T>(operation: () => Promise<T> | T): Promise<T>;
  sessionValid(sessionId: string): boolean;
  commandInFlight(): boolean;
  isShuttingDown(): boolean;
  publishOwnershipChanged(role: "controller" | "observer", generation: number): void;
  restoreReadOnly(): Promise<void>;
  disconnectRuntime(message: string): Promise<void>;
  onRevocationFailure(message: string): void;
}

export interface ControllerLease {
  stateFor(session: AuthSession): Snapshot["controller"];
  owner(): string | undefined;
  recoverableSessionId(): string | undefined;
  generation(): number;
  isCurrent(sessionId: string, generation: number): boolean;
  noteOwnerActivity(sessionId: string): void;
  extendForOwner(sessionId: string): void;
  grant(session: AuthSession, generationAlreadyChanged?: boolean): void;
  revokeState(): Promise<void>;
  revokeIfOwner(sessionId: string | undefined): Promise<void>;
  revokeIfExpired(sessionId: string): Promise<void>;
  renew(sessionId: string, generation: number): Promise<"renewed" | "conflict">;
  onExpiryTimer(): Promise<void>;
  clearRecovery(): void;
  clearTimers(): void;
  reset(): void;
}

/**
 * Coordinates the single controller lease: ownership, generations, expiry
 * timers, and the disconnect grace period (ADR 0003). Except for
 * `revokeIfOwner` and `onExpiryTimer`, operations run in the caller's
 * control-queue context; callers that do not already hold the queue must use
 * the self-serializing operations.
 */
export function createControllerLease(options: ControllerLeaseOptions): ControllerLease {
  const {
    now,
    timers,
    leaseMilliseconds,
    graceMilliseconds,
    serializeControl,
    sessionValid,
    commandInFlight,
    isShuttingDown,
    publishOwnershipChanged,
    restoreReadOnly,
    disconnectRuntime,
    onRevocationFailure,
  } = options;
  let owner: string | undefined;
  let controllerSession: AuthSession | undefined;
  let recoverableSessionId: string | undefined;
  let generation = 0;
  let leaseExpiresAt: number | undefined;
  let expiryTimer: unknown;
  let graceTimer: unknown;

  const clearGrace = (): void => {
    if (graceTimer !== undefined) timers.clearTimeout(graceTimer);
    graceTimer = undefined;
  };
  const scheduleExpiry = (): void => {
    if (expiryTimer !== undefined) timers.clearTimeout(expiryTimer);
    expiryTimer = undefined;
    if (leaseExpiresAt === undefined) return;
    // The lease cannot outlive its holder's authentication session.
    const authenticationExpiresAt = controllerSession
      ? Math.min(controllerSession.expiresAt, controllerSession.lastActivityAt + authConstants.inactivityMs)
      : Number.POSITIVE_INFINITY;
    const expiresAt = Math.min(leaseExpiresAt, authenticationExpiresAt);
    expiryTimer = timers.setTimeout(
      () =>
        void onExpiryTimer().catch(() =>
          onRevocationFailure("Unable to restore Read-Only Mode after controller expiry."),
        ),
      Math.max(0, expiresAt - now()),
    );
  };
  const disconnectAfterGrace = (): void => {
    graceTimer = undefined;
    void serializeControl(async () => {
      if (isShuttingDown() || owner !== undefined || recoverableSessionId === undefined) return;
      recoverableSessionId = undefined;
      await disconnectRuntime("Unable to disconnect the runtime after controller loss.");
    });
  };
  const scheduleGrace = (): void => {
    clearGrace();
    graceTimer = timers.setTimeout(disconnectAfterGrace, graceMilliseconds);
  };
  const revokeState = async (): Promise<void> => {
    if (owner === undefined) return;
    recoverableSessionId = owner;
    owner = undefined;
    controllerSession = undefined;
    leaseExpiresAt = undefined;
    if (expiryTimer !== undefined) timers.clearTimeout(expiryTimer);
    expiryTimer = undefined;
    generation += 1;
    scheduleGrace();
    publishOwnershipChanged("observer", generation);
    try {
      await restoreReadOnly();
    } catch (error) {
      // Fail safe: without Read-Only Mode the runtime connection must not survive.
      clearGrace();
      recoverableSessionId = undefined;
      await disconnectRuntime("Unable to disconnect the runtime after Read-Only Mode restoration failed.");
      throw error;
    }
  };
  const revoke = (): Promise<void> =>
    commandInFlight() && owner !== undefined ? revokeState() : serializeControl(revokeState);
  const onExpiryTimer = async (): Promise<void> => {
    const authenticationExpired = owner !== undefined && !sessionValid(owner);
    if (commandInFlight() && (authenticationExpired || (leaseExpiresAt !== undefined && now() >= leaseExpiresAt)))
      await revokeState();
    return serializeControl(async () => {
      if (owner === undefined) return;
      if (!sessionValid(owner)) {
        await revokeState();
        return;
      }
      if (leaseExpiresAt === undefined || now() < leaseExpiresAt) {
        scheduleExpiry();
        return;
      }
      await revokeState();
    });
  };
  const revokeIfOwner = async (sessionId: string | undefined): Promise<void> => {
    if (sessionId === undefined || sessionId !== owner) return;
    try {
      await revoke();
    } catch {
      onRevocationFailure("Unable to restore Read-Only Mode after authentication expiry.");
    }
  };
  const revokeIfExpired = async (sessionId: string): Promise<void> => {
    if (owner === sessionId && leaseExpiresAt !== undefined && now() >= leaseExpiresAt) await revokeState();
  };
  const renew = async (sessionId: string, requestedGeneration: number): Promise<"renewed" | "conflict"> => {
    if (
      !Number.isSafeInteger(requestedGeneration) ||
      requestedGeneration !== generation ||
      owner !== sessionId ||
      leaseExpiresAt === undefined ||
      now() >= leaseExpiresAt
    ) {
      await revokeIfExpired(sessionId);
      return "conflict";
    }
    leaseExpiresAt = now() + leaseMilliseconds;
    scheduleExpiry();
    return "renewed";
  };

  const clearTimers = (): void => {
    if (expiryTimer !== undefined) timers.clearTimeout(expiryTimer);
    expiryTimer = undefined;
    clearGrace();
  };

  return {
    stateFor(session) {
      return {
        role: owner === session.id ? "controller" : "observer",
        controllerGeneration: generation,
        ...(owner === session.id && leaseExpiresAt ? { leaseExpiresAt: new Date(leaseExpiresAt).toISOString() } : {}),
        ...(recoverableSessionId === session.id ? { recoverable: true } : {}),
      };
    },
    owner: () => owner,
    recoverableSessionId: () => recoverableSessionId,
    generation: () => generation,
    isCurrent(sessionId, requestedGeneration) {
      return (
        sessionValid(sessionId) &&
        owner === sessionId &&
        Number.isSafeInteger(requestedGeneration) &&
        requestedGeneration === generation &&
        leaseExpiresAt !== undefined &&
        now() < leaseExpiresAt
      );
    },
    noteOwnerActivity(sessionId) {
      if (owner === sessionId) scheduleExpiry();
    },
    extendForOwner(sessionId) {
      if (owner !== sessionId) return;
      leaseExpiresAt = now() + leaseMilliseconds;
      scheduleExpiry();
    },
    grant(session, generationAlreadyChanged = false) {
      recoverableSessionId = undefined;
      clearGrace();
      owner = session.id;
      controllerSession = session;
      if (!generationAlreadyChanged) generation += 1;
      leaseExpiresAt = now() + leaseMilliseconds;
      scheduleExpiry();
      publishOwnershipChanged("controller", generation);
    },
    revokeState,
    revokeIfOwner,
    revokeIfExpired,
    renew,
    onExpiryTimer,
    clearRecovery() {
      clearGrace();
      recoverableSessionId = undefined;
    },
    clearTimers,
    reset() {
      clearTimers();
      owner = undefined;
      controllerSession = undefined;
      recoverableSessionId = undefined;
      leaseExpiresAt = undefined;
      generation += 1;
    },
  };
}
