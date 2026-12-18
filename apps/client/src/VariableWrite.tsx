import { useState, type KeyboardEvent } from "react";
import {
  ApiClientError,
  type MutationChallenge,
  type OperationOutcome,
  type ScalarWriteType,
  type Snapshot,
} from "@ostudio/contracts";

const numericTypes = ["SByte", "Byte", "Int16", "UInt16", "Int32", "UInt32", "Float", "Double"];
const scalarTypes = new Set<string>([
  ...numericTypes,
  "Boolean",
  "Int64",
  "UInt64",
  "String",
  "DateTime",
  "ByteString",
]);

export function writeDataType(snapshot: Snapshot, nodeId: string): ScalarWriteType | undefined {
  const inspection = snapshot.inspections[nodeId];
  const type = inspection?.metadata?.dataType;
  if (!inspection?.stale && inspection?.metadata?.valueRank === -1 && type && scalarTypes.has(type))
    return type as ScalarWriteType;
}

export function preventEnterConfirmation(event: KeyboardEvent<HTMLButtonElement>): void {
  if (event.key === "Enter") event.preventDefault();
}

export function writeOutcomeMessage(outcome: OperationOutcome): string {
  const status = outcome.status === "retained" ? outcome.retainedStatus : outcome.status;
  const message =
    status === "succeeded"
      ? "Variable Node Write succeeded."
      : status === "rejected"
        ? outcome.code === "write_metadata_mismatch"
          ? "Variable Node Write rejected: Variable Node metadata mismatch."
          : "Variable Node Write rejected."
        : "Variable Node Write outcome unknown. Inspect the affected Variable Node before making another change.";
  return outcome.status === "retained" ? `Retained result: ${message}` : message;
}

export function writeRequestError(error: unknown): string | undefined {
  if (!(error instanceof ApiClientError) || !error.error || ![400, 401, 403, 409, 410].includes(error.status)) return;
  const code = error.error.code;
  if (
    ![
      "bad_request",
      "authentication_required",
      "origin_rejected",
      "controller_generation_mismatch",
      "connection_required",
      "challenge_mismatch",
      "challenge_expired",
      "write_metadata_mismatch",
      "mutation_not_allowed",
      "safety_generation_mismatch",
      "operation_id_limit_reached",
      "write_inspection_required",
    ].includes(code)
  )
    return;
  const label =
    code === "challenge_mismatch" || code === "write_metadata_mismatch" || code === "safety_generation_mismatch"
      ? "Variable Node Write mismatch"
      : "Variable Node Write rejected";
  return `${label}: ${error.message}`;
}

export function ReadOnlyControls({
  readOnly,
  disabled,
  onSet,
}: {
  readOnly: boolean;
  disabled: boolean;
  onSet(readOnly: boolean): void;
}) {
  const [confirming, setConfirming] = useState(false);
  return !readOnly ? (
    <button type="button" className="secondary" disabled={disabled} onClick={() => onSet(true)}>
      Enable Read-Only Mode
    </button>
  ) : confirming ? (
    <div className="actions" role="group" aria-label="Confirm disabling Read-Only Mode">
      <p>Leaving Read-Only Mode permits deliberate changes on the connected OPC UA Server.</p>
      <button
        type="button"
        disabled={disabled}
        onKeyDown={preventEnterConfirmation}
        onClick={() => {
          setConfirming(false);
          onSet(false);
        }}
      >
        Confirm disable Read-Only Mode
      </button>
      <button type="button" className="secondary" onClick={() => setConfirming(false)}>
        Cancel
      </button>
    </div>
  ) : (
    <button type="button" className="secondary" disabled={disabled} onClick={() => setConfirming(true)}>
      Disable Read-Only Mode…
    </button>
  );
}

export function VariableWrite({
  nodeId,
  dataType,
  working,
  onPrepare,
  onConfirm,
}: {
  nodeId: string;
  dataType: ScalarWriteType;
  working: boolean;
  onPrepare(value: string | number | boolean): Promise<MutationChallenge | undefined>;
  onConfirm(challenge: MutationChallenge, targetNodeId: string): void;
}) {
  const [value, setValue] = useState("");
  const [prepared, setPrepared] = useState<MutationChallenge>();
  const [validation, setValidation] = useState<string>();
  const numeric = numericTypes.includes(dataType);
  async function prepare(): Promise<void> {
    const decimal = value.trim();
    const number = Number(decimal);
    const floating = dataType === "Float" || dataType === "Double";
    const validNumber = floating
      ? /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(decimal) &&
        Number.isFinite(number) &&
        (number !== 0 || !/[1-9]/.test(decimal.split(/[eE]/)[0]!))
      : /^[+-]?\d+$/.test(decimal) && Number.isSafeInteger(number);
    if ((numeric && (!validNumber || Object.is(number, -0))) || (dataType === "Boolean" && !value)) {
      setValidation("Enter a valid scalar value.");
      return;
    }
    setValidation(undefined);
    setPrepared(await onPrepare(numeric ? number : dataType === "Boolean" ? value === "true" : value));
  }
  return (
    <section className="card" aria-labelledby="variable-write-heading">
      <h3 id="variable-write-heading">Variable Node Write</h3>
      <label>
        New value ({dataType})
        {dataType === "Boolean" ? (
          <select value={value} onChange={(event) => setValue(event.target.value)} disabled={working || !!prepared}>
            <option value="" disabled>
              Select a Boolean value
            </option>
            <option value="true">true</option>
            <option value="false">false</option>
          </select>
        ) : (
          <input
            value={value}
            onChange={(event) => setValue(event.target.value)}
            maxLength={4096}
            disabled={working || !!prepared}
            inputMode={numeric ? "decimal" : undefined}
          />
        )}
      </label>
      {dataType === "Float" && <p>Float is stored at 32-bit precision; the OPC UA Server value may be rounded.</p>}
      {dataType === "DateTime" && <p>Use UTC, for example 2026-01-02T03:04:05.000Z.</p>}
      {dataType === "ByteString" && <p>Enter canonical base64.</p>}
      {validation && <p role="alert">{validation}</p>}
      {prepared ? (
        <div className="actions" role="group" aria-label="Confirm Variable Node Write">
          <p>
            Confirm this value for <code>{prepared.targetNodeId}</code>. Preparation expires after 30 seconds.
          </p>
          <button
            type="button"
            disabled={working}
            onKeyDown={preventEnterConfirmation}
            onClick={() => {
              setPrepared(undefined);
              setValue("");
              onConfirm(prepared, nodeId);
            }}
          >
            Confirm Variable Node Write
          </button>
          <button type="button" className="secondary" disabled={working} onClick={() => setPrepared(undefined)}>
            Cancel
          </button>
        </div>
      ) : (
        <button type="button" disabled={working} onClick={() => void prepare()}>
          Prepare Variable Node Write
        </button>
      )}
    </section>
  );
}
