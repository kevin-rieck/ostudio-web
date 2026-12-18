import { normalizeScalarWrite, normalizeWriteNodeId } from "./variable-write.js";

export interface Clock {
  now(): Date;
}

export interface EventSink<Event> {
  publish(event: Event): void;
}

export interface ApplicationDependencies<Event = ApplicationEvent> {
  clock: Clock;
  events: EventSink<Event>;
  clientFactory: OpcUaClientFactory;
  savedConnections: SavedConnectionStore;
  timers?: TimerScheduler;
  logger?: Logger;
  config?: ApplicationConfig;
}

export type TransportValue = null | boolean | number | string | TransportValue[] | { [key: string]: TransportValue };

export type OpcUaDataType =
  | "Null"
  | "Boolean"
  | "SByte"
  | "Byte"
  | "Int16"
  | "UInt16"
  | "Int32"
  | "UInt32"
  | "Int64"
  | "UInt64"
  | "Float"
  | "Double"
  | "String"
  | "DateTime"
  | "Guid"
  | "ByteString"
  | "XmlElement"
  | "NodeId"
  | "ExpandedNodeId"
  | "StatusCode"
  | "QualifiedName"
  | "LocalizedText"
  | "ExtensionObject"
  | "DataValue"
  | "Variant"
  | "DiagnosticInfo";

export type OpcUaVariantArrayType = "Scalar" | "Array" | "Matrix";

export interface OpcUaVariant {
  dataType: OpcUaDataType;
  arrayType: OpcUaVariantArrayType;
  value: TransportValue;
  dimensions?: number[];
}

export interface OpcUaStatusCode {
  name: string;
  value: number;
  description?: string;
}

export interface OpcUaDataValue {
  status: OpcUaStatusCode;
  sourceTimestamp?: string;
  serverTimestamp?: string;
  sourcePicoseconds?: number;
  serverPicoseconds?: number;
  value?: OpcUaVariant;
}

export interface OpcUaLocalizedText {
  locale?: string;
  text?: string;
}

export interface OpcUaQualifiedName {
  namespaceIndex: number;
  name?: string;
}

export type OpcUaNodeClass =
  | "Object"
  | "Variable"
  | "Method"
  | "ObjectType"
  | "VariableType"
  | "ReferenceType"
  | "DataType"
  | "View"
  | "Unspecified";

export interface OpcUaReference {
  nodeId: string;
  browseName: OpcUaQualifiedName;
  displayName: OpcUaLocalizedText;
  nodeClass: OpcUaNodeClass;
  referenceTypeId?: string;
  typeDefinition?: string;
  isForward: boolean;
}

export interface OpcUaBrowseRequest {
  nodeId: string;
  direction?: "forward" | "inverse" | "both";
  referenceTypeId?: string;
  includeSubtypes?: boolean;
  nodeClassMask?: number;
  maxReferencesPerNode?: number;
  maxRequests?: number;
}

export interface OpcUaBrowseResult {
  nodeId: string;
  references: OpcUaReference[];
  status: OpcUaStatusCode;
  requests: number;
  truncated: boolean;
}

export interface OpcUaReadRequest {
  nodeId: string;
  attributeId?: number;
  indexRange?: string;
}

export interface OpcUaReadResult extends OpcUaReadRequest {
  attributeId: number;
  dataValue: OpcUaDataValue;
}

export interface OpcUaSubscribeRequest {
  nodeId: string;
  attributeId?: number;
  samplingInterval?: number;
  queueSize?: number;
  discardOldest?: boolean;
  publishingInterval?: number;
}

export interface OpcUaConnectionLoss {
  message: string;
  code: "connection_lost" | "session_closed";
}

export type OpcUaValueHandler = (value: OpcUaDataValue) => void;

export interface OpcUaSubscription {
  unsubscribe(): Promise<void>;
}

export interface OpcUaWriteRequest {
  nodeId: string;
  value: OpcUaVariant;
  attributeId?: number;
  beforeWrite?: () => boolean;
}

export type OpcUaMutationOutcome = "succeeded" | "rejected" | "unknown";

export interface OpcUaMutationResult {
  outcome: OpcUaMutationOutcome;
  status?: OpcUaStatusCode;
  error?: {
    code: "timeout" | "connection_lost" | "invalid_metadata" | "server_rejected";
    message: string;
  };
}

export interface OpcUaMethodArgument {
  name: string;
  dataType: string;
  valueRank: number;
  arrayDimensions?: number[];
  description: OpcUaLocalizedText;
}

export interface OpcUaMethodDefinition {
  inputArguments: OpcUaMethodArgument[];
  outputArguments: OpcUaMethodArgument[];
}

export interface OpcUaCallRequest {
  objectId: string;
  methodId: string;
  inputArguments: OpcUaVariant[];
  expectedDefinition?: OpcUaMethodDefinition;
}

export interface OpcUaCallResult extends OpcUaMutationResult {
  outputArguments?: OpcUaVariant[];
}

export interface OpcUaSession {
  browse(request: OpcUaBrowseRequest): Promise<OpcUaBrowseResult>;
  read(request: OpcUaReadRequest): Promise<OpcUaReadResult>;
  read(request: OpcUaReadRequest[]): Promise<OpcUaReadResult[]>;
  subscribe(request: OpcUaSubscribeRequest, handler: OpcUaValueHandler): Promise<OpcUaSubscription>;
  write(request: OpcUaWriteRequest): Promise<OpcUaMutationResult>;
  inspectMethod(methodId: string): Promise<OpcUaMethodDefinition>;
  call(request: OpcUaCallRequest): Promise<OpcUaCallResult>;
  close(): Promise<void>;
}

export interface OpcUaEndpoint {
  endpointUrl: string;
  securityMode: "None" | "Sign" | "SignAndEncrypt";
  securityPolicyUri: string;
  serverCertificateFingerprint?: string;
}

export interface OpcUaServerDescription {
  applicationUri: string;
  productUri: string;
  applicationName?: OpcUaLocalizedText;
  discoveryUrls: string[];
}

export interface OpcUaDiscoveryResult {
  servers: OpcUaServerDescription[];
  endpoints: OpcUaEndpoint[];
}

export interface OpcUaDiscoveryRequest {
  endpointUrl: string;
}

export interface OpcUaConnectRequest {
  endpointUrl: string;
  securityMode?: "None" | "Sign" | "SignAndEncrypt";
  securityPolicyUri?: string;
  serverCertificateFingerprint?: string;
  clientCertificateReference?: string;
  clientKeyReference?: string;
  userIdentity?: { type: "anonymous" } | { type: "username"; username: string; password: string };
}

export interface OpcUaClient {
  discover(request: OpcUaDiscoveryRequest): Promise<OpcUaDiscoveryResult>;
  connect(request: OpcUaConnectRequest): Promise<OpcUaSession>;
  onConnectionLost(listener: (event: OpcUaConnectionLoss) => void): () => void;
  disconnect(): Promise<void>;
}

export interface OpcUaClientOptions {
  applicationName: string;
  applicationUri: string;
  defaultTransactionTimeout?: number;
  discoveryTimeout?: number;
  connectTimeout?: number;
  browseTimeout?: number;
  readTimeout?: number;
  writeTimeout?: number;
  methodCallTimeout?: number;
  maxBrowseRequests?: number;
  maxReferencesPerNode?: number;
}

export type OpcUaClientFactory = (options: OpcUaClientOptions) => OpcUaClient;

export interface TimerScheduler {
  setTimeout(callback: () => void, milliseconds: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface Logger {
  info?(message: string, details?: Record<string, unknown>): void;
  warn?(message: string, details?: Record<string, unknown>): void;
  error?(message: string, details?: Record<string, unknown>): void;
}

export interface SavedConnection {
  id: string;
  name: string;
  endpoint: string;
  securityPolicy: string;
  securityMode: "None" | "Sign" | "SignAndEncrypt";
  username?: string;
  clientCertificateReference?: string;
  clientKeyReference?: string;
  serverCertificatePin?: string;
  certificateReviewRequired?: boolean;
}

export interface SavedConnectionStore {
  list(): Promise<SavedConnection[]>;
  save(connection: SavedConnection): Promise<void>;
  remove(id: string): Promise<void>;
}

export interface ApplicationConfig {
  deadlines?: Partial<
    Pick<
      OpcUaClientOptions,
      "discoveryTimeout" | "connectTimeout" | "browseTimeout" | "readTimeout" | "writeTimeout" | "methodCallTimeout"
    >
  >;
  maxSafeReadConcurrency?: number;
  shallowBrowseIntervalMilliseconds?: number;
  shallowBrowseRequestBudget?: number;
  watchlistLimit?: number;
  trendPointLimit?: number;
}

export interface ConnectionSnapshot {
  state: "disconnected" | "connecting" | "connected" | "connection-lost";
  endpointUrl?: string;
  securityPolicy?: string;
  securityMode?: "None" | "Sign" | "SignAndEncrypt";
  identityStatus?: "unverified" | "verified" | "notApplicable";
  connectionGeneration: number;
  error?: string;
}

export interface SafetySnapshot {
  readOnly: boolean;
  safetyGeneration: number;
  writeInspectionRequired?: { nodeId: string; canInspect: boolean };
}

export type ReadOnlyConfirmation = true | "DISABLE_READ_ONLY";

export interface DiagnosticRecord {
  code: "connection_failed" | "connection_lost";
  endpoint?: string;
  outcome: "unknown";
}

export interface VariableNodeMetadata {
  nodeId: string;
  browseName?: OpcUaQualifiedName;
  displayName?: OpcUaLocalizedText;
  dataType?: OpcUaDataType;
  valueRank?: number;
  arrayDimensions?: number[];
  engineeringUnit?: string;
  range?: { low?: number; high?: number };
}

export interface VariableNodeInspection {
  nodeId: string;
  metadata?: VariableNodeMetadata;
  value?: OpcUaDataValue;
  stale: boolean;
  outOfRange: boolean;
  updatedAt?: string;
  enumLabels?: Record<string, string>;
  enumMetadataIncomplete?: true;
}

export interface TrendPoint {
  timestamp: string;
  timestampSource: "source" | "server" | "receipt";
  value: TransportValue;
  enumLabel?: string;
  status: OpcUaStatusCode;
  chartEligible: boolean;
  chartValue?: number;
  gapBefore: boolean;
}

export interface SearchCandidate {
  nodeId: string;
  aliasNames?: string[];
  browseName?: string;
  displayName?: string;
  explicitBrowse?: boolean;
  distance?: number;
  nodeClass?: OpcUaNodeClass;
}

export interface SearchResult extends SearchCandidate {
  score: number;
  match: "alias-exact" | "browse-exact" | "display-exact" | "prefix" | "substring";
}

export interface SearchSnapshot {
  results: SearchResult[];
  coverage: "complete" | "incomplete";
  requests: number;
  budget: number;
}

export interface ApplicationSnapshot {
  connection: ConnectionSnapshot;
  safety: SafetySnapshot;
  watchlist: string[];
  inspections: Record<string, VariableNodeInspection>;
  trends: Record<string, TrendPoint[]>;
  search: SearchSnapshot;
  browsed?: OpcUaBrowseResult;
  diagnostics: DiagnosticRecord[];
}

type ApplicationEventType =
  | "connection-changed"
  | "safety-changed"
  | "inspection-changed"
  | "watchlist-changed"
  | "trend-changed"
  | "search-changed"
  | "diagnostic-changed";

export interface ApplicationEvent {
  type: ApplicationEventType;
  at: string;
  snapshot: ApplicationSnapshot;
}

export class ApplicationError extends Error {
  public constructor(
    public readonly code:
      | "confirmation_required"
      | "connection_required"
      | "mutation_not_allowed"
      | "safety_generation_mismatch"
      | "controller_generation_mismatch"
      | "challenge_expired"
      | "challenge_mismatch"
      | "write_metadata_mismatch"
      | "write_inspection_required"
      | "operation_id_limit_reached"
      | "operation_result_unavailable"
      | "watchlist_limit_reached"
      | "browse_budget_exhausted"
      | "invalid_request",
    message: string,
  ) {
    super(message);
    this.name = "ApplicationError";
  }
}

export interface WriteGenerations {
  connectionGeneration: number;
  safetyGeneration: number;
}

export interface WriteAuthority {
  authenticatedSession: object;
  controllerGeneration: number;
  isCurrent(): boolean;
}

export interface PrepareVariableWrite extends WriteGenerations {
  operationId: string;
  targetNodeId: string;
  dataType: string;
  value: unknown;
}

export interface VariableWriteChallenge extends WriteGenerations {
  operationId: string;
  challenge: string;
  targetNodeId: string;
  controllerGeneration: number;
  expiresAt: string;
}

export interface VariableWriteOutcome {
  operationId: string;
  correlationId: string;
  status: OpcUaMutationOutcome | "retained";
  retainedStatus?: OpcUaMutationOutcome;
  code?: "write_metadata_mismatch" | "write_rejected";
  completedAt: string;
}

type VariableWriteRecord = {
  prepared?: { challenge: VariableWriteChallenge; value: OpcUaVariant; expiresAt: number };
  confirmed?: { challenge: VariableWriteChallenge; outcome: VariableWriteOutcome };
};

const WRITE_CHALLENGE_MS = 30_000;
const WRITE_OPERATION_ID_LIMIT = 1_000;

export interface ApplicationFacade {
  snapshot(): ApplicationSnapshot;
  listSavedConnections(): Promise<SavedConnection[]>;
  saveSavedConnection(connection: SavedConnection): Promise<void>;
  removeSavedConnection(id: string): Promise<void>;
  discover(request: OpcUaDiscoveryRequest): Promise<OpcUaDiscoveryResult>;
  connect(request: OpcUaConnectRequest): Promise<void>;
  disconnect(): Promise<void>;
  setReadOnly(
    readOnly: boolean,
    confirmation?: ReadOnlyConfirmation,
    expected?: WriteGenerations,
    isCurrent?: () => boolean,
  ): Promise<void>;
  restoreReadOnly(): void;
  prepareVariableWrite(
    request: PrepareVariableWrite,
    authority: WriteAuthority,
    token: string,
  ): Promise<{ challenge: VariableWriteChallenge } | { outcome: VariableWriteOutcome }>;
  confirmVariableWrite(
    operationId: string,
    token: string,
    targetNodeId: string,
    authority: WriteAuthority,
    correlationId: string,
  ): Promise<VariableWriteOutcome>;
  inspectAfterUnknownWrite(nodeId: string, isCurrent: () => boolean): Promise<void>;
  browse(request: OpcUaBrowseRequest): Promise<OpcUaBrowseResult>;
  read(request: OpcUaReadRequest | OpcUaReadRequest[]): Promise<OpcUaReadResult | OpcUaReadResult[]>;
  search(query: string, candidates?: SearchCandidate[]): Promise<SearchSnapshot>;
  inspectVariable(nodeId: string, metadata?: VariableNodeMetadata): Promise<VariableNodeInspection>;
  addToWatchlist(nodeId: string): Promise<void>;
  removeFromWatchlist(nodeId: string): Promise<void>;
  subscribe(nodeId: string): Promise<void>;
  unsubscribe(nodeId: string): Promise<void>;
  getTrend(nodeId: string): TrendPoint[];
  inspectMethod(methodId: string): Promise<OpcUaMethodDefinition>;
  close(): Promise<void>;
}

const DEFAULT_CONFIG: Required<ApplicationConfig> = {
  deadlines: {
    discoveryTimeout: 15_000,
    connectTimeout: 15_000,
    browseTimeout: 15_000,
    readTimeout: 15_000,
    writeTimeout: 15_000,
    methodCallTimeout: 30_000,
  },
  maxSafeReadConcurrency: 4,
  shallowBrowseIntervalMilliseconds: 1_000,
  shallowBrowseRequestBudget: 250,
  watchlistLimit: 100,
  trendPointLimit: 500,
};

const standardDataTypes: Record<number, OpcUaDataType> = {
  1: "Boolean",
  2: "SByte",
  3: "Byte",
  4: "Int16",
  5: "UInt16",
  6: "Int32",
  7: "UInt32",
  8: "Int64",
  9: "UInt64",
  10: "Float",
  11: "Double",
  12: "String",
  13: "DateTime",
  14: "Guid",
  15: "ByteString",
  16: "XmlElement",
  17: "NodeId",
  18: "ExpandedNodeId",
  19: "StatusCode",
  20: "QualifiedName",
  21: "LocalizedText",
  22: "ExtensionObject",
  23: "DataValue",
  24: "Variant",
  25: "DiagnosticInfo",
};

function variableDataType(value: unknown): OpcUaDataType | undefined {
  const match = /^(?:ns=0;)?i=(\d+)$/.exec(String(value));
  return match ? standardDataTypes[Number(match[1])] : undefined;
}

function validDataTypeNodeId(value: string): boolean {
  if (value.length > 512) return false;
  const match =
    /^(?:ns=(\d+);)?(?:i=(\d+)|s=.+|g=[\da-fA-F]{8}(?:-[\da-fA-F]{4}){3}-[\da-fA-F]{12}|b=(?:[\da-zA-Z+/]{4})*(?:[\da-zA-Z+/]{2}==|[\da-zA-Z+/]{3}=)?)$/.exec(
      value,
    );
  return !!match && Number(match[1] ?? 0) <= 65535 && (match[2] === undefined || Number(match[2]) <= 4294967295);
}

const chartNumericTypes: OpcUaDataType[] = ["SByte", "Byte", "Int16", "UInt16", "Int32", "UInt32", "Float", "Double"];

const SNAPSHOT_INSPECTION_LIMIT = 100;
const SNAPSHOT_TREND_NODE_LIMIT = 100;

function freeze<T>(value: T): Readonly<T> {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value as Record<string, unknown>)) freeze(child);
  }
  return value as Readonly<T>;
}

function safeDiagnosticEndpoint(endpoint: string): string | undefined {
  try {
    const parsed = new URL(endpoint);
    parsed.username = "";
    parsed.password = "";
    return `${parsed.protocol}//${parsed.host}`.slice(0, 256);
  } catch {
    return undefined;
  }
}

function safeEndpoint(endpoint: string): string {
  try {
    const parsed = new URL(endpoint);
    parsed.username = "";
    parsed.password = "";
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    if (endpoint.includes("@"))
      throw new ApplicationError("invalid_request", "The endpoint URL must not contain userinfo.");
    return endpoint;
  }
}

function safeConnection(connection: SavedConnection, logger?: Logger): SavedConnection {
  const safeReference = (value: string | undefined, prefix: string): string | undefined => {
    if (value === undefined || new RegExp(`^${prefix}-[0-9a-f]{64}$`).test(value)) return value;
    logger?.warn?.("Rejected invalid mounted credential reference.", { code: "invalid_certificate_reference" });
    throw new ApplicationError("invalid_request", "A mounted credential reference is invalid.");
  };
  const certificateReference = safeReference(connection.clientCertificateReference, "cert");
  const keyReference = safeReference(connection.clientKeyReference, "key");
  return {
    id: connection.id,
    name: connection.name,
    endpoint: safeEndpoint(connection.endpoint),
    securityPolicy: connection.securityPolicy,
    securityMode: connection.securityMode,
    ...(connection.username === undefined ? {} : { username: connection.username }),
    ...(certificateReference === undefined ? {} : { clientCertificateReference: certificateReference }),
    ...(keyReference === undefined ? {} : { clientKeyReference: keyReference }),
    ...(connection.serverCertificatePin === undefined ? {} : { serverCertificatePin: connection.serverCertificatePin }),
    ...(connection.certificateReviewRequired === true ? { certificateReviewRequired: true } : {}),
  };
}

function normalizedText(value: string | undefined): string {
  return (value ?? "").trim().toLocaleLowerCase();
}

function candidateMatch(
  candidate: SearchCandidate,
  query: string,
): { match: SearchResult["match"]; rank: number } | undefined {
  const needle = normalizedText(query);
  if (!needle) return undefined;
  const aliases = (candidate.aliasNames ?? []).map(normalizedText);
  const browse = normalizedText(candidate.browseName);
  const display = normalizedText(candidate.displayName);
  if (aliases.includes(needle)) return { match: "alias-exact", rank: 0 };
  if (browse === needle) return { match: "browse-exact", rank: 1 };
  if (display === needle) return { match: "display-exact", rank: 2 };
  if (aliases.some((value) => value.startsWith(needle)) || browse.startsWith(needle) || display.startsWith(needle))
    return { match: "prefix", rank: 3 };
  if (aliases.some((value) => value.includes(needle)) || browse.includes(needle) || display.includes(needle))
    return { match: "substring", rank: 4 };
  return undefined;
}

function compareCodePoints(left: string, right: string): number {
  const leftPoints = Array.from(left, (value) => value.codePointAt(0) ?? 0);
  const rightPoints = Array.from(right, (value) => value.codePointAt(0) ?? 0);
  for (let index = 0; index < Math.min(leftPoints.length, rightPoints.length); index += 1) {
    const leftPoint = leftPoints[index] ?? 0;
    const rightPoint = rightPoints[index] ?? 0;
    if (leftPoint !== rightPoint) return leftPoint - rightPoint;
  }
  return leftPoints.length - rightPoints.length;
}

function indexSearchCandidate(index: Map<string, SearchCandidate>, candidate: SearchCandidate): void {
  const existing = index.get(candidate.nodeId);
  const distances = [existing?.distance, candidate.distance].filter(
    (distance): distance is number => distance !== undefined,
  );
  index.set(candidate.nodeId, {
    ...existing,
    ...candidate,
    ...((candidate.nodeClass ?? existing?.nodeClass) ? { nodeClass: candidate.nodeClass ?? existing?.nodeClass } : {}),
    ...(existing?.explicitBrowse === true || candidate.explicitBrowse === true ? { explicitBrowse: true } : {}),
    ...(distances.length > 0 ? { distance: Math.min(...distances) } : {}),
  });
}

function rankSearch(candidates: SearchCandidate[], query: string): SearchResult[] {
  return candidates
    .map((candidate) => {
      const matched = candidateMatch(candidate, query);
      if (!matched) return undefined;
      return { ...candidate, match: matched.match, score: matched.rank };
    })
    .filter((candidate): candidate is SearchResult => candidate !== undefined)
    .sort((left, right) => {
      const explicit = (left.explicitBrowse === true ? 0 : 1) - (right.explicitBrowse === true ? 0 : 1);
      const match = left.score - right.score;
      const distance = (left.distance ?? Number.MAX_SAFE_INTEGER) - (right.distance ?? Number.MAX_SAFE_INTEGER);
      return explicit || match || distance || compareCodePoints(left.nodeId, right.nodeId);
    });
}

function valueAsNumber(value: OpcUaVariant | undefined): number | undefined {
  if (!value || value.arrayType !== "Scalar" || typeof value.value !== "number" || !Number.isFinite(value.value))
    return undefined;
  return value.value;
}

function isOutOfRange(value: OpcUaVariant | undefined, range: VariableNodeMetadata["range"]): boolean {
  const numeric = valueAsNumber(value);
  return (
    numeric !== undefined &&
    ((range?.low !== undefined && numeric < range.low) || (range?.high !== undefined && numeric > range.high))
  );
}

export function createApplication(dependencies: ApplicationDependencies): ApplicationFacade {
  const config = {
    ...DEFAULT_CONFIG,
    ...dependencies.config,
    deadlines: { ...DEFAULT_CONFIG.deadlines, ...dependencies.config?.deadlines },
  };
  if (!Number.isInteger(config.maxSafeReadConcurrency) || config.maxSafeReadConcurrency < 1) {
    throw new ApplicationError("invalid_request", "Safe-read concurrency must be a positive integer.");
  }
  if (!Number.isInteger(config.shallowBrowseIntervalMilliseconds) || config.shallowBrowseIntervalMilliseconds < 1) {
    throw new ApplicationError("invalid_request", "The shallow browse interval must be a positive integer.");
  }
  if (
    !Number.isInteger(config.shallowBrowseRequestBudget) ||
    config.shallowBrowseRequestBudget < 1 ||
    config.shallowBrowseRequestBudget > 250
  ) {
    throw new ApplicationError("invalid_request", "The shallow browse request budget must be between 1 and 250.");
  }
  if (!Number.isInteger(config.watchlistLimit) || config.watchlistLimit < 1 || config.watchlistLimit > 100) {
    throw new ApplicationError("invalid_request", "The Watchlist limit must be between 1 and 100.");
  }
  if (!Number.isInteger(config.trendPointLimit) || config.trendPointLimit < 1 || config.trendPointLimit > 500) {
    throw new ApplicationError("invalid_request", "The Session Trend limit must be between 1 and 500.");
  }
  const timers = dependencies.timers ?? {
    setTimeout: (callback: () => void, milliseconds: number) => setTimeout(callback, milliseconds),
    clearTimeout: (handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  };
  const client = dependencies.clientFactory({
    applicationName: "OPC UA Studio",
    applicationUri: "urn:ostudio-web",
    ...config.deadlines,
  });
  let session: OpcUaSession | undefined;
  let serverIdentity: string | undefined;
  let writeInspection: { identity: string; nodeId: string } | undefined;
  let interruptWrite: (() => void) | undefined;
  const writeRecords = new WeakMap<object, Map<string, VariableWriteRecord>>();
  let unsubscribeConnectionLoss: (() => void) | undefined;
  let state: ApplicationSnapshot = freeze({
    connection: { state: "disconnected", connectionGeneration: 0 },
    safety: { readOnly: true, safetyGeneration: 1 },
    watchlist: [],
    inspections: {},
    trends: {},
    search: { results: [], coverage: "complete", requests: 0, budget: config.shallowBrowseRequestBudget },
    diagnostics: [],
  });
  let transition = Promise.resolve();
  const indexed = new Map<string, SearchCandidate>();
  const subscriptions = new Map<string, { subscription?: OpcUaSubscription }>();
  const trendPoints = new Map<string, TrendPoint[]>();
  let browseRequests = 0;
  const shallowBrowseQueue: string[] = [];
  const shallowBrowseDistances = new Map<string, number>();
  const queuedShallowBrowseNodes = new Set<string>();
  const visitedShallowBrowseNodes = new Set<string>();
  let shallowBrowseTimer: unknown;
  let shallowBrowseTimerResolve: (() => void) | undefined;
  let shallowBrowseTransition = Promise.resolve();
  let lastShallowBrowseAt: number | undefined;
  let activeSafeReads = 0;
  const waitingSafeReads: Array<() => void> = [];
  const isCurrentSession = (expected: OpcUaSession, generation: number): boolean =>
    session === expected && state.connection.connectionGeneration === generation;
  const releaseSafeReadWaiter = (): void => {
    waitingSafeReads.shift()?.();
  };
  const safeRead = async <T>(expected: OpcUaSession, generation: number, operation: () => Promise<T>): Promise<T> => {
    if (activeSafeReads >= config.maxSafeReadConcurrency)
      await new Promise<void>((resolve) => waitingSafeReads.push(resolve));
    if (!isCurrentSession(expected, generation)) {
      releaseSafeReadWaiter();
      throw new ApplicationError("connection_required", "An OPC UA connection is required.");
    }
    activeSafeReads += 1;
    try {
      return await operation();
    } finally {
      activeSafeReads -= 1;
      releaseSafeReadWaiter();
    }
  };

  const publish = (type: ApplicationEventType): void => {
    const snapshot = state;
    dependencies.events.publish({ type, at: dependencies.clock.now().toISOString(), snapshot } as ApplicationEvent);
  };
  const update = (change: (current: ApplicationSnapshot) => ApplicationSnapshot, type: ApplicationEventType): void => {
    state = freeze(change(state));
    publish(type);
  };
  const recordDiagnostic = (record: DiagnosticRecord): void => {
    const safeRecord = { ...record };
    update(
      (current) => ({ ...current, diagnostics: [...current.diagnostics, safeRecord].slice(-100) }),
      "diagnostic-changed",
    );
    dependencies.logger?.info?.("OPC UA diagnostic.", safeRecord);
  };
  const serialized = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = transition.then(operation, operation);
    transition = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const requireSession = (): OpcUaSession => {
    if (!session) throw new ApplicationError("connection_required", "An OPC UA connection is required.");
    return session;
  };
  const safetyState = (readOnly: boolean): SafetySnapshot => ({
    readOnly,
    safetyGeneration: state.safety.safetyGeneration + 1,
    ...(writeInspection && {
      writeInspectionRequired: {
        nodeId: writeInspection.nodeId,
        canInspect: !!session && serverIdentity === writeInspection.identity,
      },
    }),
  });
  const markSafety = (readOnly: boolean): void => {
    update((current) => ({ ...current, safety: safetyState(readOnly) }), "safety-changed");
  };
  const checkWriteGenerations = (expected: WriteGenerations): void => {
    if (
      expected.connectionGeneration !== state.connection.connectionGeneration ||
      expected.safetyGeneration !== state.safety.safetyGeneration
    )
      throw new ApplicationError(
        "safety_generation_mismatch",
        "The connection or Read-Only Mode changed. Start again from the current state.",
      );
  };
  const requireCurrentController = (isCurrent: () => boolean): void => {
    if (!isCurrent())
      throw new ApplicationError("controller_generation_mismatch", "The controller lease is no longer current.");
  };
  const requireWriteEnabled = (): void => {
    if (state.safety.readOnly) throw new ApplicationError("mutation_not_allowed", "Read-Only Mode is enabled.");
    requireSession();
  };
  const retained = (outcome: VariableWriteOutcome): VariableWriteOutcome => ({
    ...outcome,
    status: "retained",
    retainedStatus: outcome.status as OpcUaMutationOutcome,
  });
  const unsubscribeAll = async (): Promise<void> => {
    const activeSubscriptions = [...subscriptions.values()];
    subscriptions.clear();
    await Promise.all(activeSubscriptions.map((entry) => entry.subscription?.unsubscribe().catch(() => undefined)));
  };

  const resetSessionState = (seedBrowseQueue = false): void => {
    indexed.clear();
    subscriptions.clear();
    trendPoints.clear();
    shallowBrowseQueue.length = 0;
    queuedShallowBrowseNodes.clear();
    shallowBrowseDistances.clear();
    visitedShallowBrowseNodes.clear();
    if (seedBrowseQueue) {
      shallowBrowseQueue.push("i=85");
      shallowBrowseDistances.set("i=85", 0);
      queuedShallowBrowseNodes.add("i=85");
    }
    browseRequests = 0;
    lastShallowBrowseAt = undefined;
    if (shallowBrowseTimer !== undefined) timers.clearTimeout(shallowBrowseTimer);
    shallowBrowseTimer = undefined;
    shallowBrowseTimerResolve?.();
    shallowBrowseTimerResolve = undefined;
    update(
      (current) => ({
        ...current,
        watchlist: [],
        inspections: {},
        trends: {},
        search: { results: [], coverage: "complete", requests: 0, budget: config.shallowBrowseRequestBudget },
        browsed: undefined,
      }),
      "search-changed",
    );
  };

  const teardown = async (clearBrowseTimer = false): Promise<void> => {
    if (clearBrowseTimer) {
      if (shallowBrowseTimer !== undefined) timers.clearTimeout(shallowBrowseTimer);
      shallowBrowseTimer = undefined;
      shallowBrowseTimerResolve?.();
      shallowBrowseTimerResolve = undefined;
    }
    unsubscribeConnectionLoss?.();
    unsubscribeConnectionLoss = undefined;
    session = undefined;
    serverIdentity = undefined;
    try {
      await unsubscribeAll();
      await client.disconnect();
    } finally {
      resetSessionState();
      update(
        (current) => ({
          ...current,
          connection: { state: "disconnected", connectionGeneration: current.connection.connectionGeneration },
        }),
        "connection-changed",
      );
      markSafety(true);
    }
  };

  const connectionLost = (generation: number, lostSession: OpcUaSession): void => {
    if (state.connection.connectionGeneration !== generation || session !== lostSession) return;
    session = undefined;
    interruptWrite?.();
    unsubscribeConnectionLoss?.();
    unsubscribeConnectionLoss = undefined;
    update(
      (current) => ({
        ...current,
        connection: { ...current.connection, state: "connection-lost", error: "The OPC UA connection was lost." },
        safety: safetyState(true),
        inspections: Object.fromEntries(
          Object.entries(current.inspections).map(([nodeId, inspection]) => [nodeId, { ...inspection, stale: true }]),
        ),
      }),
      "connection-changed",
    );
    publish("safety-changed");
    recordDiagnostic({
      code: "connection_lost",
      endpoint: state.connection.endpointUrl && safeDiagnosticEndpoint(state.connection.endpointUrl),
      outcome: "unknown",
    });
    void serialized(() => unsubscribeAll());
  };

  const shallowBrowse = async (): Promise<void> => {
    if (!session || browseRequests >= config.shallowBrowseRequestBudget || shallowBrowseQueue.length === 0) {
      update((current) => ({ ...current, search: { ...current.search, coverage: "incomplete" } }), "search-changed");
      return;
    }
    const now = dependencies.clock.now().getTime();
    if (lastShallowBrowseAt !== undefined && now - lastShallowBrowseAt < config.shallowBrowseIntervalMilliseconds)
      return;
    const currentSession = session;
    const generation = state.connection.connectionGeneration;
    const nodeId = shallowBrowseQueue.shift()!;
    const distance = shallowBrowseDistances.get(nodeId) ?? 0;
    queuedShallowBrowseNodes.delete(nodeId);
    visitedShallowBrowseNodes.add(nodeId);
    browseRequests += 1;
    lastShallowBrowseAt = now;
    update(
      (current) => ({ ...current, search: { ...current.search, requests: browseRequests, coverage: "incomplete" } }),
      "search-changed",
    );
    const result = await currentSession.browse({ nodeId, maxRequests: 1 });
    if (session !== currentSession || state.connection.connectionGeneration !== generation) return;
    for (const reference of result.references) {
      indexSearchCandidate(indexed, {
        nodeId: reference.nodeId,
        nodeClass: reference.nodeClass,
        browseName: reference.browseName.name,
        displayName: reference.displayName.text,
        explicitBrowse: false,
        distance: distance + 1,
      });
      const browseable =
        reference.isForward && ["Object", "ObjectType", "VariableType", "View"].includes(reference.nodeClass);
      if (
        browseable &&
        !visitedShallowBrowseNodes.has(reference.nodeId) &&
        !queuedShallowBrowseNodes.has(reference.nodeId)
      ) {
        shallowBrowseQueue.push(reference.nodeId);
        shallowBrowseDistances.set(reference.nodeId, distance + 1);
        queuedShallowBrowseNodes.add(reference.nodeId);
      }
    }
    update(
      (current) => ({ ...current, search: { ...current.search, requests: browseRequests, coverage: "incomplete" } }),
      "search-changed",
    );
  };

  const serializedShallowBrowse = (): Promise<void> => {
    const result = shallowBrowseTransition.then(shallowBrowse, shallowBrowse);
    shallowBrowseTransition = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  const browse = (request: OpcUaBrowseRequest, showInExplorer: boolean): Promise<OpcUaBrowseResult> =>
    serialized(async () => {
      const currentSession = requireSession();
      const generation = state.connection.connectionGeneration;
      if (browseRequests >= config.shallowBrowseRequestBudget) {
        update((current) => ({ ...current, search: { ...current.search, coverage: "incomplete" } }), "search-changed");
        return state.browsed?.nodeId === request.nodeId
          ? { ...state.browsed, truncated: true }
          : {
              nodeId: request.nodeId,
              references: [],
              status: { name: "Good", value: 0 },
              requests: 0,
              truncated: true,
            };
      }
      const now = dependencies.clock.now().getTime();
      if (lastShallowBrowseAt !== undefined && now - lastShallowBrowseAt < config.shallowBrowseIntervalMilliseconds)
        throw new ApplicationError("browse_budget_exhausted", "Rate-Limited Browsing is available again shortly.");
      browseRequests += 1;
      lastShallowBrowseAt = now;
      const result = await currentSession.browse({ ...request, maxRequests: 1 });
      if (session !== currentSession || state.connection.connectionGeneration !== generation)
        throw new ApplicationError("connection_required", "The OPC UA connection changed during browsing.");
      update(
        (current) => ({
          ...current,
          search: { ...current.search, requests: browseRequests, coverage: "incomplete" },
        }),
        "search-changed",
      );
      const distance = (shallowBrowseDistances.get(request.nodeId) ?? indexed.get(request.nodeId)?.distance ?? 0) + 1;
      if (showInExplorer) update((current) => ({ ...current, browsed: result }), "search-changed");
      for (const reference of result.references) {
        indexSearchCandidate(indexed, {
          nodeId: reference.nodeId,
          nodeClass: reference.nodeClass,
          browseName: reference.browseName.name,
          displayName: reference.displayName.text,
          explicitBrowse: true,
          distance,
        });
      }
      return result;
    });

  const facade: ApplicationFacade = {
    snapshot: () => state,
    listSavedConnections: async () =>
      (await dependencies.savedConnections.list()).map((connection) => safeConnection(connection, dependencies.logger)),
    saveSavedConnection: async (connection) =>
      dependencies.savedConnections.save(safeConnection(connection, dependencies.logger)),
    removeSavedConnection: (id) => dependencies.savedConnections.remove(id),
    discover: (request) => client.discover(request),
    connect: (request) =>
      serialized(async () => {
        if (session) throw new ApplicationError("invalid_request", "An OPC UA session is already connected.");
        const safeEndpointUrl = safeEndpoint(request.endpointUrl);
        update(
          (current) => ({
            ...current,
            connection: {
              ...current.connection,
              state: "connecting",
              endpointUrl: safeEndpointUrl,
              securityPolicy: request.securityPolicyUri ?? "None",
              securityMode: request.securityMode ?? "None",
              identityStatus: (request.securityMode ?? "None") === "None" ? "unverified" : "verified",
            },
          }),
          "connection-changed",
        );
        const generation = state.connection.connectionGeneration + 1;
        let connectedSession: OpcUaSession | undefined;
        let lostBeforeReady = false;
        try {
          unsubscribeConnectionLoss?.();
          unsubscribeConnectionLoss = client.onConnectionLost(() => {
            if (connectedSession) connectionLost(generation, connectedSession);
            else lostBeforeReady = true;
          });
          connectedSession = await client.connect(request);
          if (lostBeforeReady) {
            await client.disconnect();
            throw new ApplicationError("connection_required", "The OPC UA connection was lost during connection.");
          }
          session = connectedSession;
          const securityMode = request.securityMode ?? "None";
          serverIdentity = JSON.stringify([
            safeEndpointUrl,
            securityMode,
            ...(securityMode === "None" ? [] : [request.securityPolicyUri, request.serverCertificateFingerprint]),
          ]);
          resetSessionState(true);
          update(
            (current) => ({
              ...current,
              connection: {
                state: "connected",
                endpointUrl: safeEndpointUrl,
                securityPolicy: request.securityPolicyUri ?? "None",
                securityMode: request.securityMode ?? "None",
                identityStatus: (request.securityMode ?? "None") === "None" ? "unverified" : "verified",
                connectionGeneration: generation,
              },
            }),
            "connection-changed",
          );
          markSafety(true);
        } catch (error) {
          unsubscribeConnectionLoss?.();
          unsubscribeConnectionLoss = undefined;
          dependencies.logger?.error?.("OPC UA connection failed.", { code: "connection_failed" });
          update(
            (current) => ({
              ...current,
              connection: { ...current.connection, state: "disconnected", error: "Connection failed." },
            }),
            "connection-changed",
          );
          recordDiagnostic({
            code: "connection_failed",
            endpoint: safeDiagnosticEndpoint(request.endpointUrl),
            outcome: "unknown",
          });
          throw error;
        }
      }),
    disconnect: () => serialized(() => teardown()),
    setReadOnly: (readOnly, confirmation, expected, isCurrent) =>
      serialized(async () => {
        if (isCurrent) requireCurrentController(isCurrent);
        if (expected) checkWriteGenerations(expected);
        if (!readOnly && confirmation !== true && confirmation !== "DISABLE_READ_ONLY")
          throw new ApplicationError("confirmation_required", "Disabling Read-Only Mode requires confirmation.");
        if (!readOnly && writeInspection)
          throw new ApplicationError(
            "write_inspection_required",
            "Inspect the Variable Node on the original OPC UA Server before disabling Read-Only Mode.",
          );
        if (!readOnly && !session)
          throw new ApplicationError("connection_required", "An OPC UA connection is required.");
        if (state.safety.readOnly !== readOnly) markSafety(readOnly);
      }),
    restoreReadOnly: () => {
      interruptWrite?.();
      markSafety(true);
    },
    prepareVariableWrite: (request, authority, token) =>
      serialized(async () => {
        requireCurrentController(authority.isCurrent);
        checkWriteGenerations(request);
        const operations = writeRecords.get(authority.authenticatedSession) ?? new Map<string, VariableWriteRecord>();
        const key = `${request.connectionGeneration}:${request.operationId}`;
        const prior = operations.get(key);
        if (prior?.confirmed) return { outcome: retained(prior.confirmed.outcome) };
        if (prior)
          throw new ApplicationError("operation_result_unavailable", "This operation ID cannot be prepared again.");
        if (operations.size >= WRITE_OPERATION_ID_LIMIT)
          throw new ApplicationError(
            "operation_id_limit_reached",
            "The Variable Node Write operation ID limit has been reached for this authentication session.",
          );
        requireWriteEnabled();
        const targetNodeId = normalizeWriteNodeId(request.targetNodeId);
        const value = normalizeScalarWrite(request.dataType, request.value);
        if (!targetNodeId || !value)
          throw new ApplicationError("invalid_request", "The Variable Node identifier or scalar value is invalid.");
        // NodeClass, DataType, ValueRank, ArrayDimensions, AccessLevel and UserAccessLevel are read from the server, not inspection state.
        const attrs = [2, 14, 15, 16, 17, 18];
        const expectedSession = requireSession();
        const attributes = await safeRead(expectedSession, request.connectionGeneration, () =>
          expectedSession.read(attrs.map((attributeId) => ({ nodeId: targetNodeId, attributeId }))),
        );
        requireCurrentController(authority.isCurrent);
        checkWriteGenerations(request);
        requireWriteEnabled();
        const attribute = (id: number) => {
          const result = attributes.find((item) => item.attributeId === id)?.dataValue;
          return result?.status.value === 0 ? result.value : undefined;
        };
        const scalar = (id: number, type: OpcUaDataType) => {
          const item = attribute(id);
          return item?.arrayType === "Scalar" && item.dataType === type ? item.value : undefined;
        };
        const writable = (id: number): boolean => {
          const level = scalar(id, "Byte");
          return (
            typeof level === "number" && Number.isInteger(level) && level >= 0 && level <= 255 && (level & 2) === 2
          );
        };
        const declaredType = scalar(14, "NodeId");
        const dimensions = attribute(16);
        const validScalarDimensions =
          (dimensions?.dataType === "Null" && dimensions.arrayType === "Scalar" && dimensions.value === null) ||
          (dimensions?.dataType === "UInt32" &&
            dimensions.arrayType === "Array" &&
            Array.isArray(dimensions.value) &&
            dimensions.value.length === 0);
        if (
          attributes.length !== attrs.length ||
          scalar(2, "Int32") !== 2 ||
          typeof declaredType !== "string" ||
          variableDataType(declaredType) !== value.dataType ||
          scalar(15, "Int32") !== -1 ||
          !validScalarDimensions ||
          !writable(17) ||
          !writable(18)
        )
          throw new ApplicationError(
            "write_metadata_mismatch",
            "Fresh metadata does not permit the requested scalar Variable Node Write.",
          );
        const now = dependencies.clock.now().getTime();
        for (const record of operations.values()) {
          if (record.prepared && record.prepared.expiresAt <= now) record.prepared = undefined;
        }
        const expiresAt = now + WRITE_CHALLENGE_MS;
        const challenge: VariableWriteChallenge = {
          operationId: request.operationId,
          challenge: token,
          targetNodeId,
          expiresAt: new Date(expiresAt).toISOString(),
          connectionGeneration: request.connectionGeneration,
          safetyGeneration: request.safetyGeneration,
          controllerGeneration: authority.controllerGeneration,
        };
        operations.set(key, { prepared: { challenge: Object.freeze(challenge), value, expiresAt } });
        writeRecords.set(authority.authenticatedSession, operations);
        return { challenge };
      }),
    confirmVariableWrite: (operationId, token, targetNodeId, authority, correlationId) =>
      serialized(async () => {
        requireCurrentController(authority.isCurrent);
        const record = writeRecords
          .get(authority.authenticatedSession)
          ?.get(`${state.connection.connectionGeneration}:${operationId}`);
        const matchesTarget = (challenge: VariableWriteChallenge) =>
          normalizeWriteNodeId(targetNodeId) === challenge.targetNodeId;
        if (record?.confirmed) {
          if (record.confirmed.challenge.challenge !== token || !matchesTarget(record.confirmed.challenge))
            throw new ApplicationError(
              "challenge_mismatch",
              "The confirmation does not match the retained Variable Node Write.",
            );
          return retained(record.confirmed.outcome);
        }
        const prepared = record?.prepared;
        if (!prepared)
          throw new ApplicationError(
            "challenge_expired",
            "The Variable Node Write challenge is unavailable or expired.",
          );
        if (prepared.challenge.challenge !== token)
          throw new ApplicationError("challenge_mismatch", "The Variable Node Write challenge does not match.");
        record.prepared = undefined;
        if (!matchesTarget(prepared.challenge))
          throw new ApplicationError(
            "challenge_mismatch",
            "The selected Variable Node does not match the prepared target.",
          );
        if (dependencies.clock.now().getTime() >= prepared.expiresAt)
          throw new ApplicationError("challenge_expired", "The Variable Node Write challenge has expired.");
        if (authority.controllerGeneration !== prepared.challenge.controllerGeneration)
          throw new ApplicationError(
            "controller_generation_mismatch",
            "The controller lease changed after preparation.",
          );
        checkWriteGenerations(prepared.challenge);
        requireWriteEnabled();
        const expectedSession = requireSession();
        const identity = serverIdentity!;
        let dispatched = false;
        let stopped = false;
        let deadline: unknown;
        const interrupted = new Promise<OpcUaMutationResult>((resolve) => {
          interruptWrite = () => {
            stopped = true;
            resolve({ outcome: dispatched ? "unknown" : "rejected" });
          };
          deadline = timers.setTimeout(interruptWrite, config.deadlines.writeTimeout!);
        });
        let result: OpcUaMutationResult;
        try {
          result = await Promise.race([
            interrupted,
            expectedSession.write({
              nodeId: prepared.challenge.targetNodeId,
              value: prepared.value,
              beforeWrite: () => {
                if (
                  stopped ||
                  dispatched ||
                  !authority.isCurrent() ||
                  session !== expectedSession ||
                  state.safety.safetyGeneration !== prepared.challenge.safetyGeneration ||
                  dependencies.clock.now().getTime() >= prepared.expiresAt
                )
                  return false;
                dispatched = true;
                return true;
              },
            }),
          ]);
        } catch {
          result = { outcome: dispatched ? "unknown" : "rejected" };
        } finally {
          stopped = true;
          timers.clearTimeout(deadline);
          interruptWrite = undefined;
        }
        const outcome: VariableWriteOutcome = {
          operationId,
          correlationId,
          status: result.outcome,
          ...(result.outcome === "rejected" && {
            code: result.error?.code === "invalid_metadata" ? "write_metadata_mismatch" : "write_rejected",
          }),
          completedAt: dependencies.clock.now().toISOString(),
        };
        record.confirmed = { challenge: prepared.challenge, outcome: Object.freeze(outcome) };
        if (outcome.status === "unknown") {
          writeInspection = { identity, nodeId: prepared.challenge.targetNodeId };
          markSafety(true);
        }
        dependencies.logger?.info?.("Variable Node Write outcome.", {
          actor: "admin",
          endpoint: state.connection.endpointUrl && safeDiagnosticEndpoint(state.connection.endpointUrl),
          nodeId: prepared.challenge.targetNodeId,
          controllerGeneration: authority.controllerGeneration,
          operationId,
          correlationId,
          outcome: outcome.status,
          code: outcome.code,
        });
        return outcome;
      }),
    inspectAfterUnknownWrite: async (nodeId, isCurrent) => {
      requireCurrentController(isCurrent);
      const normalized = normalizeWriteNodeId(nodeId);
      const requiredInspection = writeInspection;
      if (
        !normalized ||
        (requiredInspection &&
          (requiredInspection.identity !== serverIdentity || requiredInspection.nodeId !== normalized))
      )
        throw new ApplicationError(
          "write_inspection_required",
          "Inspect the affected Variable Node on the original OPC UA Server.",
        );
      if (!state.safety.readOnly)
        throw new ApplicationError(
          "write_inspection_required",
          "Enable Read-Only Mode before inspecting a Variable Node after an unknown write.",
        );
      const expected = {
        connectionGeneration: state.connection.connectionGeneration,
        safetyGeneration: state.safety.safetyGeneration,
      };
      const inspection = await facade.inspectVariable(normalized);
      await serialized(async () => {
        requireCurrentController(isCurrent);
        checkWriteGenerations(expected);
        if (
          !inspection.value?.value ||
          inspection.value.value.dataType === "Null" ||
          inspection.value.status.value !== 0 ||
          !session
        )
          throw new ApplicationError(
            "write_inspection_required",
            "A fresh Live Value is required to complete the inspection.",
          );
        if (requiredInspection) {
          writeInspection = undefined;
          markSafety(true);
        }
      });
    },
    browse: (request) => browse(request, true),
    read: async (request): Promise<OpcUaReadResult | OpcUaReadResult[]> => {
      const currentSession = requireSession();
      const generation = state.connection.connectionGeneration;
      return safeRead<OpcUaReadResult | OpcUaReadResult[]>(currentSession, generation, () =>
        Array.isArray(request) ? currentSession.read(request) : currentSession.read(request),
      );
    },
    search: async (query, candidates = []) => {
      for (const candidate of candidates)
        indexSearchCandidate(indexed, { ...candidate, explicitBrowse: candidate.explicitBrowse ?? true });
      const incompleteCoverage =
        state.search.coverage === "incomplete" ||
        [...indexed.values()].some((candidate) => candidate.explicitBrowse !== true);
      const searchSession = session;
      const searchGeneration = state.connection.connectionGeneration;
      const hasPendingBrowse =
        session !== undefined && browseRequests < config.shallowBrowseRequestBudget && shallowBrowseQueue.length > 0;
      if (hasPendingBrowse) {
        update((current) => ({ ...current, search: { ...current.search, coverage: "incomplete" } }), "search-changed");
        const elapsed =
          lastShallowBrowseAt === undefined
            ? config.shallowBrowseIntervalMilliseconds
            : dependencies.clock.now().getTime() - lastShallowBrowseAt;
        if (elapsed >= config.shallowBrowseIntervalMilliseconds) {
          await serializedShallowBrowse();
        } else if (shallowBrowseTimer === undefined) {
          await new Promise<void>((resolve) => {
            const scheduledSession = session;
            const scheduledGeneration = state.connection.connectionGeneration;
            shallowBrowseTimerResolve = resolve;
            shallowBrowseTimer = timers.setTimeout(
              () => {
                shallowBrowseTimer = undefined;
                shallowBrowseTimerResolve = undefined;
                if (session !== scheduledSession || state.connection.connectionGeneration !== scheduledGeneration) {
                  resolve();
                  return;
                }
                void serializedShallowBrowse().finally(resolve);
              },
              config.shallowBrowseIntervalMilliseconds - Math.max(0, elapsed),
            );
          });
        }
      }
      if (session !== searchSession || state.connection.connectionGeneration !== searchGeneration) return state.search;
      const matches = rankSearch([...indexed.values()], query);
      const search = {
        ...state.search,
        results: matches.slice(0, 10_000),
        coverage:
          matches.length > 10_000 ||
          incompleteCoverage ||
          state.search.coverage === "incomplete" ||
          (session !== undefined && shallowBrowseQueue.length > 0)
            ? ("incomplete" as const)
            : state.search.coverage,
        requests: browseRequests,
      };
      update((current) => ({ ...current, search }), "search-changed");
      return search;
    },
    inspectVariable: async (nodeId, metadata) => {
      const currentSession = requireSession();
      const generation = state.connection.connectionGeneration;
      let resolvedEnumLabels: Record<string, string> | undefined;
      let enumMetadataIncomplete: true | undefined;
      if (metadata === undefined) {
        const attributes = await facade.read([
          { nodeId, attributeId: 2 },
          { nodeId, attributeId: 14 },
          { nodeId, attributeId: 15 },
          { nodeId, attributeId: 16 },
        ]);
        if (!isCurrentSession(currentSession, generation))
          throw new ApplicationError("connection_required", "The OPC UA connection changed during inspection.");
        const readResults = Array.isArray(attributes) ? attributes : [attributes];
        const attributeValue = (attributeId: number): unknown => {
          const result = readResults.find((item) => item.attributeId === attributeId);
          return result?.dataValue.status.name === "Good" ? result.dataValue.value?.value : undefined;
        };
        if (attributeValue(2) !== 2) {
          throw new ApplicationError("invalid_request", "The selected node is not a readable Variable Node.");
        }
        const source = state;
        const reference = source.browsed?.references.find((candidate) => candidate.nodeId === nodeId);
        const names = source.search.results.find((candidate) => candidate.nodeId === nodeId) ?? indexed.get(nodeId);
        let browseResult;
        try {
          browseResult = await browse({ nodeId }, false);
        } catch (error) {
          if (!(error instanceof ApplicationError) || error.code !== "browse_budget_exhausted") throw error;
          await new Promise<void>((resolve) => timers.setTimeout(resolve, 1_000));
          if (!isCurrentSession(currentSession, generation))
            throw new ApplicationError("connection_required", "The OPC UA connection changed during inspection.");
          browseResult = await browse({ nodeId }, false);
        }
        if (!isCurrentSession(currentSession, generation))
          throw new ApplicationError("connection_required", "The OPC UA connection changed during inspection.");
        const isEnumProperty = (candidate: OpcUaReference): boolean =>
          candidate.isForward &&
          (candidate.referenceTypeId === "i=46" || candidate.referenceTypeId === "ns=0;i=46") &&
          candidate.nodeClass === "Variable" &&
          candidate.browseName.namespaceIndex === 0 &&
          ["EnumStrings", "EnumValues"].includes(candidate.browseName.name ?? "");
        const properties = browseResult.references.filter((candidate) =>
          ["EURange", "EngineeringUnits"].includes(candidate.browseName.name ?? ""),
        );
        const instanceEnumProperties =
          browseResult.status.value === 0 ? browseResult.references.filter(isEnumProperty) : [];
        const propertyValues = properties.length
          ? await facade.read(properties.map((property) => ({ nodeId: property.nodeId })))
          : [];
        const readValues = Array.isArray(propertyValues) ? propertyValues : [propertyValues];
        const instanceEnumValues = instanceEnumProperties.length
          ? await safeRead(currentSession, generation, () =>
              currentSession.read(instanceEnumProperties.map((property) => ({ nodeId: property.nodeId }))),
            ).catch(() => [])
          : [];
        if (!isCurrentSession(currentSession, generation))
          throw new ApplicationError("connection_required", "The OPC UA connection changed during inspection.");
        const propertyValue = (name: string): unknown => {
          const index = properties.findIndex((property) => property.browseName.name === name);
          return index >= 0 ? readValues[index]?.dataValue.value?.value : undefined;
        };
        const rangeValue = propertyValue("EURange");
        const rangeObject =
          typeof rangeValue === "object" && rangeValue !== null ? (rangeValue as Record<string, unknown>) : undefined;
        const low =
          typeof rangeObject?.low === "number" && Number.isFinite(rangeObject.low) ? rangeObject.low : undefined;
        const high =
          typeof rangeObject?.high === "number" && Number.isFinite(rangeObject.high) ? rangeObject.high : undefined;
        const unitsValue = propertyValue("EngineeringUnits");
        const unitsObject =
          typeof unitsValue === "object" && unitsValue !== null ? (unitsValue as Record<string, unknown>) : undefined;
        const unitsDisplay =
          typeof unitsObject?.displayName === "object" && unitsObject.displayName !== null
            ? (unitsObject.displayName as Record<string, unknown>)
            : undefined;
        const declaredValue = readResults.find((item) => item.attributeId === 14)?.dataValue;
        const declaredNodeId =
          declaredValue?.status.name === "Good" &&
          declaredValue.status.value === 0 &&
          declaredValue.value?.dataType === "NodeId" &&
          declaredValue.value.arrayType === "Scalar" &&
          typeof declaredValue.value.value === "string"
            ? declaredValue.value.value
            : undefined;
        let typeProperties: OpcUaReference[] = [];
        let typeValues: OpcUaReadResult[] = [];
        if (
          declaredNodeId &&
          validDataTypeNodeId(declaredNodeId) &&
          !variableDataType(declaredNodeId) &&
          browseRequests < config.shallowBrowseRequestBudget
        ) {
          const delay = Math.max(
            0,
            config.shallowBrowseIntervalMilliseconds -
              (dependencies.clock.now().getTime() - (lastShallowBrowseAt ?? 0)),
          );
          if (delay) await new Promise<void>((resolve) => timers.setTimeout(resolve, delay));
          if (!isCurrentSession(currentSession, generation))
            throw new ApplicationError("connection_required", "The OPC UA connection changed during inspection.");
          const typeBrowse = await serialized(async () => {
            if (
              !isCurrentSession(currentSession, generation) ||
              browseRequests >= config.shallowBrowseRequestBudget ||
              (lastShallowBrowseAt !== undefined &&
                dependencies.clock.now().getTime() - lastShallowBrowseAt < config.shallowBrowseIntervalMilliseconds)
            )
              return undefined;
            browseRequests += 1;
            lastShallowBrowseAt = dependencies.clock.now().getTime();
            update(
              (current) => ({
                ...current,
                search: { ...current.search, requests: browseRequests, coverage: "incomplete" },
              }),
              "search-changed",
            );
            return currentSession.browse({
              nodeId: declaredNodeId,
              direction: "forward",
              referenceTypeId: "i=46",
              includeSubtypes: false,
              maxRequests: 1,
            });
          }).catch(() => undefined);
          if (!isCurrentSession(currentSession, generation))
            throw new ApplicationError("connection_required", "The OPC UA connection changed during inspection.");
          if (typeBrowse?.status.value === 0) {
            typeProperties = typeBrowse.references.filter(isEnumProperty);
            if (typeProperties.length) {
              const values = await safeRead(currentSession, generation, () =>
                currentSession.read(typeProperties.map((property) => ({ nodeId: property.nodeId }))),
              ).catch(() => []);
              typeValues = values;
            }
          }
        }
        if (!isCurrentSession(currentSession, generation))
          throw new ApplicationError("connection_required", "The OPC UA connection changed during inspection.");
        const enumLabels: Record<string, string> = {};
        const enumProperties = [...typeProperties, ...instanceEnumProperties];
        const enumValues = [
          ...typeProperties.map((_property, index) => typeValues[index]),
          ...instanceEnumProperties.map((_property, index) => instanceEnumValues[index]),
        ];
        for (const [index, property] of enumProperties.entries()) {
          const dataValue = enumValues[index]?.dataValue;
          const variant = dataValue?.value;
          if (dataValue?.status.value !== 0 || variant?.arrayType !== "Array" || !Array.isArray(variant.value))
            continue;
          if (property.browseName.name === "EnumStrings" && variant.dataType === "LocalizedText") {
            variant.value.forEach((item, code) => {
              if (item && typeof item === "object" && !Array.isArray(item) && typeof item.text === "string")
                enumLabels[String(code)] = item.text;
            });
          }
          if (property.browseName.name === "EnumValues" && variant.dataType === "ExtensionObject") {
            variant.value.forEach((item) => {
              if (!item || typeof item !== "object" || Array.isArray(item)) return;
              const label = item.displayName;
              const code = item.value;
              if (
                ((typeof code === "string" && /^-?(0|[1-9]\d*)$/.test(code)) ||
                  (typeof code === "number" && Number.isSafeInteger(code))) &&
                label &&
                typeof label === "object" &&
                !Array.isArray(label) &&
                typeof label.text === "string"
              )
                enumLabels[String(code)] = label.text;
            });
          }
        }
        if (enumProperties.length) resolvedEnumLabels = enumLabels;
        else if (browseResult.truncated || browseResult.status.value >>> 30 !== 0) enumMetadataIncomplete = true;
        const valueRank = attributeValue(15);
        const arrayDimensions = attributeValue(16);
        const dataType = variableDataType(attributeValue(14));
        const resolvedMetadata: VariableNodeMetadata = {
          nodeId,
          ...(reference ? { browseName: reference.browseName, displayName: reference.displayName } : {}),
          ...(dataType ? { dataType } : {}),
          ...(typeof valueRank === "number" && Number.isInteger(valueRank) && valueRank >= -3 ? { valueRank } : {}),
          ...(Array.isArray(arrayDimensions) &&
          arrayDimensions.length > 0 &&
          arrayDimensions.length <= 16 &&
          arrayDimensions.every((dimension) => Number.isSafeInteger(dimension) && dimension >= 0)
            ? { arrayDimensions }
            : {}),
          ...(!reference && names?.browseName ? { browseName: { namespaceIndex: 0, name: names.browseName } } : {}),
          ...(!reference && names?.displayName ? { displayName: { text: names.displayName } } : {}),
          ...(low !== undefined || high !== undefined
            ? { range: { ...(low !== undefined ? { low } : {}), ...(high !== undefined ? { high } : {}) } }
            : {}),
          ...(typeof unitsDisplay?.text === "string" ? { engineeringUnit: unitsDisplay.text } : {}),
        };
        metadata = resolvedMetadata;
      }
      if (!isCurrentSession(currentSession, generation))
        throw new ApplicationError("connection_required", "The OPC UA connection changed during inspection.");
      const result = await safeRead(currentSession, generation, () => currentSession.read({ nodeId }));
      const value = result.dataValue;
      const resolvedMetadata: VariableNodeMetadata = {
        ...metadata,
        nodeId,
        ...(!metadata?.dataType && value.value?.dataType ? { dataType: value.value.dataType } : {}),
      };
      const inspection: VariableNodeInspection = {
        nodeId,
        metadata: resolvedMetadata,
        value,
        stale: false,
        outOfRange: isOutOfRange(value.value, resolvedMetadata.range),
        updatedAt: dependencies.clock.now().toISOString(),
        ...(resolvedEnumLabels ? { enumLabels: resolvedEnumLabels } : {}),
        ...(enumMetadataIncomplete ? { enumMetadataIncomplete } : {}),
      };
      if (session === currentSession && state.connection.connectionGeneration === generation) {
        update((current) => {
          const inspections = { ...current.inspections };
          delete inspections[nodeId];
          inspections[nodeId] = inspection;
          const inspectionLimit = Math.max(SNAPSHOT_INSPECTION_LIMIT, current.watchlist.length + 1);
          if (Object.keys(inspections).length > inspectionLimit) {
            const retainedNodeIds = [
              nodeId,
              ...current.watchlist
                .filter((watchedNodeId) => watchedNodeId !== nodeId && watchedNodeId in inspections)
                .reverse(),
              ...Object.keys(inspections)
                .reverse()
                .filter(
                  (inspectedNodeId) => inspectedNodeId !== nodeId && !current.watchlist.includes(inspectedNodeId),
                ),
            ].slice(0, inspectionLimit);
            return {
              ...current,
              inspections: Object.fromEntries(
                retainedNodeIds.map((retainedNodeId) => [retainedNodeId, inspections[retainedNodeId]!]),
              ),
            };
          }
          return { ...current, inspections };
        }, "inspection-changed");
      }
      return inspection;
    },
    addToWatchlist: async (nodeId) => {
      if (state.watchlist.includes(nodeId)) return;
      if (state.watchlist.length >= config.watchlistLimit)
        throw new ApplicationError("watchlist_limit_reached", "The Watchlist limit has been reached.");
      update((current) => ({ ...current, watchlist: [...current.watchlist, nodeId] }), "watchlist-changed");
    },
    removeFromWatchlist: async (nodeId) =>
      update(
        (current) => ({ ...current, watchlist: current.watchlist.filter((item) => item !== nodeId) }),
        "watchlist-changed",
      ),
    subscribe: async (nodeId) => {
      if (subscriptions.has(nodeId)) return;
      const currentSession = requireSession();
      const generation = state.connection.connectionGeneration;
      const entry: { subscription?: OpcUaSubscription } = {};
      subscriptions.set(nodeId, entry);
      try {
        const declared = await safeRead(currentSession, generation, () =>
          currentSession.read({ nodeId, attributeId: 14 }),
        ).catch(() => undefined);
        if (subscriptions.get(nodeId) !== entry || !isCurrentSession(currentSession, generation)) return;
        const declaredValue = declared?.dataValue.value;
        const declaredType =
          declared?.dataValue.status.value === 0 &&
          declaredValue?.dataType === "NodeId" &&
          declaredValue.arrayType === "Scalar"
            ? variableDataType(declaredValue.value)
            : undefined;
        let first = true;
        const subscription = await currentSession.subscribe({ nodeId }, (value) => {
          if (subscriptions.get(nodeId) !== entry || !isCurrentSession(currentSession, generation)) return;
          const timestampSource = value.sourceTimestamp ? "source" : value.serverTimestamp ? "server" : "receipt";
          const timestamp = value.sourceTimestamp || value.serverTimestamp || dependencies.clock.now().toISOString();
          const variant = value.value;
          const inspection = state.inspections[nodeId];
          const enumLabels = inspection?.enumLabels;
          const chartValue =
            !enumLabels &&
            declaredType &&
            (!inspection?.enumMetadataIncomplete || declaredType === "Float" || declaredType === "Double") &&
            chartNumericTypes.includes(declaredType) &&
            variant?.dataType === declaredType &&
            variant.arrayType === "Scalar" &&
            typeof variant.value === "number" &&
            Number.isFinite(variant.value) &&
            value.status.value >>> 30 === 0
              ? variant.value
              : null;
          const previousPoint = trendPoints.get(nodeId)?.at(-1);
          const enumLabel =
            typeof variant?.value === "number" && variant.arrayType === "Scalar"
              ? enumLabels?.[String(variant.value)]
              : undefined;
          const point: TrendPoint = {
            timestamp,
            timestampSource,
            value: variant?.value ?? null,
            ...(enumLabel === undefined ? {} : { enumLabel }),
            status: value.status,
            chartEligible: chartValue !== null,
            ...(chartValue === null ? {} : { chartValue }),
            gapBefore: first || previousPoint?.chartEligible !== true,
          };
          first = false;
          const points = [...(trendPoints.get(nodeId) ?? []), point].slice(-config.trendPointLimit);
          if (!trendPoints.has(nodeId) && trendPoints.size >= SNAPSHOT_TREND_NODE_LIMIT) {
            const oldestUnwatchedNode = [...trendPoints.keys()].find(
              (trendedNodeId) => !state.watchlist.includes(trendedNodeId),
            );
            trendPoints.delete(oldestUnwatchedNode ?? trendPoints.keys().next().value!);
          }
          trendPoints.set(nodeId, points);
          update((current) => {
            const previous = current.inspections[nodeId];
            const outOfRange = isOutOfRange(value.value, previous?.metadata?.range);
            return {
              ...current,
              inspections: previous
                ? {
                    ...current.inspections,
                    [nodeId]: { ...previous, value, stale: false, outOfRange, updatedAt: timestamp },
                  }
                : current.inspections,
              trends: Object.fromEntries(trendPoints),
            };
          }, "trend-changed");
        });
        if (subscriptions.get(nodeId) !== entry || !isCurrentSession(currentSession, generation)) {
          await subscription.unsubscribe().catch(() => undefined);
          return;
        }
        entry.subscription = subscription;
      } catch (error) {
        if (subscriptions.get(nodeId) === entry) subscriptions.delete(nodeId);
        throw error;
      }
    },
    unsubscribe: async (nodeId) => {
      const entry = subscriptions.get(nodeId);
      subscriptions.delete(nodeId);
      await entry?.subscription?.unsubscribe();
    },
    getTrend: (nodeId) => [...(trendPoints.get(nodeId) ?? [])],
    inspectMethod: (methodId) => requireSession().inspectMethod(methodId),
    close: () => {
      interruptWrite?.();
      return serialized(() => teardown(true));
    },
  };
  return facade;
}
