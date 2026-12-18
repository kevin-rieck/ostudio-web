import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { ApiClientError, type OperationOutcome, type Snapshot } from "@ostudio/contracts";
import {
  ReadOnlyControls,
  VariableWrite,
  preventEnterConfirmation,
  writeDataType,
  writeOutcomeMessage,
  writeRequestError,
} from "./VariableWrite.js";

const nodeId = "ns=1;s=WriteFixture";
const snapshot: Snapshot = {
  buildVersion: "test",
  generatedAt: "2026-01-01T00:00:00Z",
  sequence: 1,
  connection: { state: "connected", connectionGeneration: 1 },
  controller: { role: "controller", controllerGeneration: 1 },
  safety: { readOnly: false, safetyGeneration: 3 },
  inspections: {
    [nodeId]: { nodeId, metadata: { nodeId, valueRank: -1, dataType: "Double" }, stale: false, outOfRange: false },
  },
  nodes: [],
  trends: {},
  watchlist: [],
};

const outcome: OperationOutcome = { operationId: "op-test", correlationId: "cor-test", status: "succeeded" };

describe("Variable Node Write controls", () => {
  it("renders separate preparation and deliberate confirmation controls, not submit forms", () => {
    const mode = renderToStaticMarkup(<ReadOnlyControls readOnly disabled={false} onSet={() => {}} />);
    expect(mode).toContain('type="button"');
    expect(mode).toContain("Disable Read-Only Mode…");
    expect(mode).not.toContain("Confirm disable");
    const form = renderToStaticMarkup(
      <VariableWrite
        nodeId={nodeId}
        dataType="Double"
        working={false}
        onPrepare={async () => undefined}
        onConfirm={() => {}}
      />,
    );
    expect(form).toContain("Prepare Variable Node Write");
    expect(form).not.toContain("Confirm Variable Node Write");
    expect(form).not.toContain("<form");
    const preventDefault = vi.fn();
    preventEnterConfirmation({ key: "Enter", preventDefault } as never);
    expect(preventDefault).toHaveBeenCalledOnce();
    preventEnterConfirmation({ key: " ", preventDefault } as never);
    expect(preventDefault).toHaveBeenCalledOnce();
  });

  it("only offers supported inspected scalar types and hides stale selections", () => {
    expect(writeDataType(snapshot, nodeId)).toBe("Double");
    expect(writeDataType(snapshot, "ns=1;s=Other")).toBeUndefined();
    const inspection = snapshot.inspections[nodeId]!;
    for (const updated of [
      { ...inspection, stale: true },
      { ...inspection, metadata: { nodeId, dataType: "Double", valueRank: 1 } },
      { ...inspection, metadata: { nodeId, dataType: "ExtensionObject", valueRank: -1 } },
    ])
      expect(writeDataType({ ...snapshot, inspections: { [nodeId]: updated } }, nodeId)).toBeUndefined();
  });

  it("distinguishes retained, rejected, mismatch and unknown outcomes without inferring completion", () => {
    expect(writeOutcomeMessage(outcome)).toContain("succeeded");
    expect(writeOutcomeMessage({ ...outcome, status: "retained", retainedStatus: "rejected" })).toMatch(
      /Retained result:.*rejected/,
    );
    expect(writeOutcomeMessage({ ...outcome, status: "rejected", code: "write_metadata_mismatch" })).toMatch(
      /rejected:.*metadata mismatch/,
    );
    expect(writeOutcomeMessage({ ...outcome, status: "retained", retainedStatus: "unknown" })).toMatch(
      /Retained result:.*unknown.*Inspect/,
    );
    expect(
      writeRequestError(
        new ApiClientError(409, { code: "challenge_mismatch", message: "Target changed.", correlationId: "cor-test" }),
      ),
    ).toMatch(/mismatch.*Target changed/);
    expect(
      writeRequestError(
        new ApiClientError(502, { code: "operation_failed", message: "Unavailable.", correlationId: "cor-test" }),
      ),
    ).toBeUndefined();
    expect(
      writeRequestError(
        new ApiClientError(409, {
          code: "operation_result_unavailable",
          message: "Unavailable.",
          correlationId: "cor-test",
        }),
      ),
    ).toBeUndefined();
    expect(writeRequestError(new TypeError("Failed to fetch"))).toBeUndefined();
  });
});
