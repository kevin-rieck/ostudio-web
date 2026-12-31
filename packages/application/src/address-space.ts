import { ApplicationError } from "./errors.js";
import type {
  ApplicationSnapshot,
  Clock,
  OpcUaBrowseRequest,
  OpcUaBrowseResult,
  OpcUaSession,
  SearchCandidate,
  SearchResult,
  SearchSnapshot,
  TimerScheduler,
} from "./index.js";

/**
 * Live Troubleshooting Session context the Address Space operates on. The
 * application owns the session lifecycle; this module reads the current
 * session and generation at operation start and guards them across awaits,
 * discarding work that outlives its connection.
 */
export interface AddressSpaceOptions {
  clock: Clock;
  timers: TimerScheduler;
  intervalMilliseconds: number;
  requestBudget: number;
  currentSession(): OpcUaSession | undefined;
  currentGeneration(): number;
  currentSearch(): SearchSnapshot;
  currentBrowsed(): OpcUaBrowseResult | undefined;
  update(change: (current: ApplicationSnapshot) => ApplicationSnapshot): void;
}

export interface AddressSpace {
  reset(seedBrowseQueue: boolean): SearchSnapshot;
  stopPendingBrowse(): void;
  lookup(nodeId: string): SearchCandidate | undefined;
  browse(request: OpcUaBrowseRequest, showInExplorer: boolean): Promise<OpcUaBrowseResult>;
  browseForMetadata(request: OpcUaBrowseRequest): Promise<OpcUaBrowseResult | undefined>;
  search(query: string, candidates?: SearchCandidate[]): Promise<SearchSnapshot>;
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

export function createAddressSpace(options: AddressSpaceOptions): AddressSpace {
  const indexed = new Map<string, SearchCandidate>();
  let browseRequests = 0;
  const shallowBrowseQueue: string[] = [];
  const shallowBrowseDistances = new Map<string, number>();
  const queuedShallowBrowseNodes = new Set<string>();
  const visitedShallowBrowseNodes = new Set<string>();
  let shallowBrowseTimer: unknown;
  let shallowBrowseTimerResolve: (() => void) | undefined;
  let shallowBrowseTransition = Promise.resolve();
  let lastShallowBrowseAt: number | undefined;

  const updateSearch = (change: (current: SearchSnapshot) => SearchSnapshot): void =>
    options.update((current) => ({ ...current, search: change(current.search) }));
  const requireSession = (): OpcUaSession => {
    const currentSession = options.currentSession();
    if (!currentSession) throw new ApplicationError("connection_required", "An OPC UA connection is required.");
    return currentSession;
  };

  const shallowBrowse = async (): Promise<void> => {
    const currentSession = options.currentSession();
    if (!currentSession || browseRequests >= options.requestBudget || shallowBrowseQueue.length === 0) {
      updateSearch((current) => ({ ...current, coverage: "incomplete" }));
      return;
    }
    const now = options.clock.now().getTime();
    if (lastShallowBrowseAt !== undefined && now - lastShallowBrowseAt < options.intervalMilliseconds) return;
    const generation = options.currentGeneration();
    const nodeId = shallowBrowseQueue.shift()!;
    const distance = shallowBrowseDistances.get(nodeId) ?? 0;
    queuedShallowBrowseNodes.delete(nodeId);
    visitedShallowBrowseNodes.add(nodeId);
    browseRequests += 1;
    lastShallowBrowseAt = now;
    updateSearch((current) => ({ ...current, requests: browseRequests, coverage: "incomplete" }));
    const result = await currentSession.browse({ nodeId, maxRequests: 1 });
    if (options.currentSession() !== currentSession || options.currentGeneration() !== generation) return;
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
    updateSearch((current) => ({ ...current, requests: browseRequests, coverage: "incomplete" }));
  };

  const serializedShallowBrowse = (): Promise<void> => {
    const result = shallowBrowseTransition.then(shallowBrowse, shallowBrowse);
    shallowBrowseTransition = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };

  const browse = async (request: OpcUaBrowseRequest, showInExplorer: boolean): Promise<OpcUaBrowseResult> => {
    const currentSession = requireSession();
    const generation = options.currentGeneration();
    if (browseRequests >= options.requestBudget) {
      updateSearch((current) => ({ ...current, coverage: "incomplete" }));
      const browsed = options.currentBrowsed();
      return browsed?.nodeId === request.nodeId
        ? { ...browsed, truncated: true }
        : {
            nodeId: request.nodeId,
            references: [],
            status: { name: "Good", value: 0 },
            requests: 0,
            truncated: true,
          };
    }
    const now = options.clock.now().getTime();
    if (lastShallowBrowseAt !== undefined && now - lastShallowBrowseAt < options.intervalMilliseconds)
      throw new ApplicationError("browse_budget_exhausted", "Rate-Limited Browsing is available again shortly.");
    browseRequests += 1;
    lastShallowBrowseAt = now;
    const result = await currentSession.browse({ ...request, maxRequests: 1 });
    if (options.currentSession() !== currentSession || options.currentGeneration() !== generation)
      throw new ApplicationError("connection_required", "The OPC UA connection changed during browsing.");
    updateSearch((current) => ({ ...current, requests: browseRequests, coverage: "incomplete" }));
    const distance = (shallowBrowseDistances.get(request.nodeId) ?? indexed.get(request.nodeId)?.distance ?? 0) + 1;
    if (showInExplorer) options.update((current) => ({ ...current, browsed: result }));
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
  };

  /**
   * Rate-limited browse for inspection metadata (for example DataType enum
   * labels) that must not feed Address Space Search results.
   */
  const browseForMetadata = async (request: OpcUaBrowseRequest): Promise<OpcUaBrowseResult | undefined> => {
    if (browseRequests >= options.requestBudget) return undefined;
    const currentSession = options.currentSession();
    const generation = options.currentGeneration();
    if (!currentSession) return undefined;
    const delay =
      lastShallowBrowseAt === undefined
        ? 0
        : Math.max(0, options.intervalMilliseconds - (options.clock.now().getTime() - lastShallowBrowseAt));
    if (delay > 0) await new Promise<void>((resolve) => options.timers.setTimeout(resolve, delay));
    if (options.currentSession() !== currentSession || options.currentGeneration() !== generation) return undefined;
    if (
      browseRequests >= options.requestBudget ||
      (lastShallowBrowseAt !== undefined &&
        options.clock.now().getTime() - lastShallowBrowseAt < options.intervalMilliseconds)
    )
      return undefined;
    browseRequests += 1;
    lastShallowBrowseAt = options.clock.now().getTime();
    updateSearch((current) => ({ ...current, requests: browseRequests, coverage: "incomplete" }));
    return currentSession.browse({ ...request, maxRequests: 1 });
  };

  const search = async (query: string, candidates: SearchCandidate[] = []): Promise<SearchSnapshot> => {
    for (const candidate of candidates)
      indexSearchCandidate(indexed, { ...candidate, explicitBrowse: candidate.explicitBrowse ?? true });
    const currentSearch = options.currentSearch();
    const incompleteCoverage =
      currentSearch.coverage === "incomplete" ||
      [...indexed.values()].some((candidate) => candidate.explicitBrowse !== true);
    const searchSession = options.currentSession();
    const searchGeneration = options.currentGeneration();
    const hasPendingBrowse =
      searchSession !== undefined && browseRequests < options.requestBudget && shallowBrowseQueue.length > 0;
    if (hasPendingBrowse) {
      updateSearch((current) => ({ ...current, coverage: "incomplete" }));
      const elapsed =
        lastShallowBrowseAt === undefined
          ? options.intervalMilliseconds
          : options.clock.now().getTime() - lastShallowBrowseAt;
      if (elapsed >= options.intervalMilliseconds) {
        await serializedShallowBrowse();
      } else if (shallowBrowseTimer === undefined) {
        await new Promise<void>((resolve) => {
          const scheduledSession = options.currentSession();
          const scheduledGeneration = options.currentGeneration();
          shallowBrowseTimerResolve = resolve;
          shallowBrowseTimer = options.timers.setTimeout(
            () => {
              shallowBrowseTimer = undefined;
              shallowBrowseTimerResolve = undefined;
              if (
                options.currentSession() !== scheduledSession ||
                options.currentGeneration() !== scheduledGeneration
              ) {
                resolve();
                return;
              }
              void serializedShallowBrowse().finally(resolve);
            },
            options.intervalMilliseconds - Math.max(0, elapsed),
          );
        });
      }
    }
    if (options.currentSession() !== searchSession || options.currentGeneration() !== searchGeneration)
      return options.currentSearch();
    const matches = rankSearch([...indexed.values()], query);
    const latest = options.currentSearch();
    const result: SearchSnapshot = {
      ...latest,
      results: matches.slice(0, 10_000),
      coverage:
        matches.length > 10_000 ||
        incompleteCoverage ||
        latest.coverage === "incomplete" ||
        (options.currentSession() !== undefined && shallowBrowseQueue.length > 0)
          ? ("incomplete" as const)
          : latest.coverage,
      requests: browseRequests,
    };
    options.update((current) => ({ ...current, search: result }));
    return result;
  };

  const stopPendingBrowse = (): void => {
    if (shallowBrowseTimer !== undefined) options.timers.clearTimeout(shallowBrowseTimer);
    shallowBrowseTimer = undefined;
    shallowBrowseTimerResolve?.();
    shallowBrowseTimerResolve = undefined;
  };

  const reset = (seedBrowseQueue: boolean): SearchSnapshot => {
    indexed.clear();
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
    stopPendingBrowse();
    return { results: [], coverage: "complete", requests: 0, budget: options.requestBudget };
  };

  return { reset, stopPendingBrowse, lookup: (nodeId) => indexed.get(nodeId), browse, browseForMetadata, search };
}
