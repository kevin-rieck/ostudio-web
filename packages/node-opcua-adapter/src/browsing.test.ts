import { describe, expect, it } from "vitest";
import type { BrowseResult, ClientSession } from "node-opcua";
import { browseWithContinuation, MAX_BROWSE_REQUESTS, MAX_REFERENCES_PER_NODE } from "./browsing";
import { NodeOpcuaAdapterError } from "./operations";

const originalLimit = 1_000;
const goodStatus = { name: "Good", value: 0 };
const limits = { maxRequests: 5, maxReferencesPerNode: 7, timeout: 15_000 };

interface FakePage {
  references: Array<ReturnType<typeof reference>>;
  continuationPoint?: Buffer;
}

function reference(id: string) {
  return {
    nodeId: { toString: () => id },
    browseName: { namespaceIndex: 1, name: id },
    displayName: { locale: null, text: id },
    nodeClass: 2,
    isForward: true,
  };
}

function fakeSession(pages: FakePage[], failure?: unknown) {
  const calls: Array<{
    operation: "browse" | "browseNext";
    continuationPoint?: Buffer;
    release?: boolean;
    limit: number;
  }> = [];
  let index = 0;
  const session = {
    requestedMaxReferencesPerNode: originalLimit,
    async browse() {
      calls.push({ operation: "browse", limit: session.requestedMaxReferencesPerNode });
      if (failure) throw failure;
      return pageResult(pages[index] ?? { references: [] });
    },
    async browseNext(continuationPoint: Buffer, release: boolean) {
      calls.push({
        operation: "browseNext",
        continuationPoint,
        release,
        limit: session.requestedMaxReferencesPerNode,
      });
      if (failure) throw failure;
      index += 1;
      return pageResult(pages[index] ?? { references: [] });
    },
  };
  function pageResult(page: FakePage): BrowseResult {
    return {
      references: page.references,
      statusCode: goodStatus,
      continuationPoint: page.continuationPoint,
    } as unknown as BrowseResult;
  }
  return {
    session: session as unknown as ClientSession,
    calls,
    restoredLimit: () => session.requestedMaxReferencesPerNode,
  };
}

describe("browseWithContinuation", () => {
  it("pages continuation points and releases the remaining one after the request bound", async () => {
    const first = Buffer.from("first");
    const second = Buffer.from("second");
    const { session, calls, restoredLimit } = fakeSession([
      { references: [reference("ns=1;s=a")], continuationPoint: first },
      { references: [reference("ns=1;s=b")], continuationPoint: second },
    ]);

    const result = await browseWithContinuation(session, { nodeId: "ns=1;s=Root", maxRequests: 2 }, limits);

    expect(result.requests).toBe(2);
    expect(result.truncated).toBe(true);
    expect(result.references.map((item) => item.nodeId)).toEqual(["ns=1;s=a", "ns=1;s=b"]);
    expect(result.status).toEqual({ name: "Good", value: 0 });
    expect(calls).toEqual([
      { operation: "browse", limit: limits.maxReferencesPerNode },
      { operation: "browseNext", continuationPoint: first, release: false, limit: limits.maxReferencesPerNode },
      { operation: "browseNext", continuationPoint: second, release: true, limit: limits.maxReferencesPerNode },
    ]);
    expect(restoredLimit()).toBe(originalLimit);
  });

  it("treats an explicit zero request bound as one request", async () => {
    const { session, calls } = fakeSession([
      { references: [reference("ns=1;s=a")], continuationPoint: Buffer.from("cp") },
    ]);

    const result = await browseWithContinuation(session, { nodeId: "ns=1;s=Root", maxRequests: 0 }, limits);

    expect(result.requests).toBe(1);
    expect(result.truncated).toBe(true);
    expect(calls.filter((call) => call.operation === "browseNext" && call.release)).toHaveLength(1);
  });

  it("caps stored references at the safety maximum and stops paging", async () => {
    const { session, calls } = fakeSession([
      {
        references: Array.from({ length: MAX_REFERENCES_PER_NODE + 5 }, (_, index) => reference(`ns=1;s=n${index}`)),
        continuationPoint: Buffer.from("cp"),
      },
    ]);

    const result = await browseWithContinuation(
      session,
      { nodeId: "ns=1;s=Root", maxRequests: MAX_BROWSE_REQUESTS },
      limits,
    );

    expect(result.references).toHaveLength(MAX_REFERENCES_PER_NODE);
    expect(result.truncated).toBe(true);
    expect(result.requests).toBe(1);
    expect(calls.filter((call) => call.operation === "browseNext" && !call.release)).toHaveLength(0);
  });

  it("marks a single oversized response as truncated", async () => {
    const { session, calls } = fakeSession([
      {
        references: Array.from({ length: MAX_REFERENCES_PER_NODE + 5 }, (_, index) => reference(`ns=1;s=n${index}`)),
      },
    ]);

    const result = await browseWithContinuation(
      session,
      { nodeId: "ns=1;s=Root", maxRequests: MAX_BROWSE_REQUESTS },
      limits,
    );

    expect(result.references).toHaveLength(MAX_REFERENCES_PER_NODE);
    expect(result.truncated).toBe(true);
    expect(result.requests).toBe(1);
    expect(calls).toHaveLength(1);
  });

  it("restores the per-response reference limit when the transport fails", async () => {
    const { session, restoredLimit } = fakeSession([], new Error("transport closed"));

    await expect(
      browseWithContinuation(session, { nodeId: "ns=1;s=Root", maxReferencesPerNode: 3 }, limits),
    ).rejects.toMatchObject({ code: "operation_failed" });
    expect(restoredLimit()).toBe(originalLimit);
  });

  it("passes adapter errors through unchanged", async () => {
    const failure = new NodeOpcuaAdapterError("invalid_request", "The requested operation bound is invalid.");
    const { session } = fakeSession([], failure);

    await expect(browseWithContinuation(session, { nodeId: "ns=1;s=Root" }, limits)).rejects.toBe(failure);
  });

  it("rejects invalid request bounds without touching the session", async () => {
    const { session } = fakeSession([]);

    await expect(
      browseWithContinuation(session, { nodeId: "ns=1;s=Root", maxRequests: -1 }, limits),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      browseWithContinuation(session, { nodeId: "ns=1;s=Root", maxReferencesPerNode: 0 }, limits),
    ).rejects.toMatchObject({ code: "invalid_request" });
    await expect(
      browseWithContinuation(
        session,
        { nodeId: "ns=1;s=Root", maxReferencesPerNode: MAX_REFERENCES_PER_NODE + 1 },
        limits,
      ),
    ).rejects.toMatchObject({ code: "invalid_request" });
    expect(session.requestedMaxReferencesPerNode).toBe(originalLimit);
  });
});
