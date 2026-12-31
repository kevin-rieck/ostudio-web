import { BrowseDirection } from "node-opcua";
import type { BrowseResult, ClientSession } from "node-opcua";
import type { OpcUaBrowseRequest, OpcUaBrowseResult, OpcUaReference } from "@ostudio/application";
import { NodeOpcuaAdapterError, boundedLimit, positiveBoundedLimit, withDeadline } from "./operations";
import { projectReference, projectStatusCode } from "./projection";

export const MAX_BROWSE_REQUESTS = 250;
export const MAX_REFERENCES_PER_NODE = 10_000;

export interface BrowseLimits {
  maxRequests: number;
  maxReferencesPerNode: number;
  timeout: number;
}

function browseDirection(value: OpcUaBrowseRequest["direction"]): BrowseDirection {
  return value === "inverse"
    ? BrowseDirection.Inverse
    : value === "both"
      ? BrowseDirection.Both
      : BrowseDirection.Forward;
}

export async function browseWithContinuation(
  session: ClientSession,
  request: OpcUaBrowseRequest,
  limits: BrowseLimits,
): Promise<OpcUaBrowseResult> {
  const maxRequests = boundedLimit(request.maxRequests, limits.maxRequests, MAX_BROWSE_REQUESTS) || 1;
  const maxReferencesPerNode = positiveBoundedLimit(
    request.maxReferencesPerNode,
    limits.maxReferencesPerNode,
    MAX_REFERENCES_PER_NODE,
  );
  const description = {
    nodeId: request.nodeId,
    browseDirection: browseDirection(request.direction),
    includeSubtypes: request.includeSubtypes ?? true,
    nodeClassMask: request.nodeClassMask ?? 0,
    resultMask: 0x3f,
    ...(request.referenceTypeId ? { referenceTypeId: request.referenceTypeId } : {}),
  };
  const previousLimit = session.requestedMaxReferencesPerNode;
  session.requestedMaxReferencesPerNode = maxReferencesPerNode;

  let requests = 0;
  let result: BrowseResult;
  let truncated = false;
  const references: OpcUaReference[] = [];
  const appendReferences = (rawReferences: typeof result.references): void => {
    const remaining = MAX_REFERENCES_PER_NODE - references.length;
    references.push(...(rawReferences ?? []).slice(0, remaining).map(projectReference));
    if ((rawReferences?.length ?? 0) > remaining) truncated = true;
  };
  try {
    result = await withDeadline(session.browse(description), limits.timeout);
    requests += 1;
    appendReferences(result.references);
    while (result.continuationPoint?.length && requests < maxRequests && references.length < MAX_REFERENCES_PER_NODE) {
      result = await withDeadline(session.browseNext(result.continuationPoint, false), limits.timeout);
      requests += 1;
      appendReferences(result.references);
    }
    if (result.continuationPoint?.length) {
      truncated = true;
      await withDeadline(session.browseNext(result.continuationPoint, true), limits.timeout);
    }
    return {
      nodeId: request.nodeId,
      references,
      status: projectStatusCode(result.statusCode),
      requests,
      truncated,
    };
  } catch (error) {
    if (error instanceof NodeOpcuaAdapterError) throw error;
    throw new NodeOpcuaAdapterError("operation_failed", "The OPC UA browse operation failed.");
  } finally {
    session.requestedMaxReferencesPerNode = previousLimit;
  }
}
