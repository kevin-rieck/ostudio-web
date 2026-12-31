import type { IncomingMessage, ServerResponse } from "node:http";
import type { EventEnvelope } from "@ostudio/contracts";

const SSE_QUEUE_LIMIT = 100;
const SSE_HEARTBEAT_MS = 15_000;
type EventType = EventEnvelope["type"];

export interface IntervalScheduler {
  setInterval?(callback: () => void, milliseconds: number): unknown;
  clearInterval?(handle: unknown): void;
}

export function createEventStreams(
  buildVersion: string,
  timers: IntervalScheduler,
  sessionValid: (sessionId: string) => boolean,
) {
  type EventClient = {
    sessionId: string;
    response: ServerResponse;
    queue: EventEnvelope[];
    paused: boolean;
    closed: boolean;
    heartbeat: unknown;
  };
  const eventClients = new Set<EventClient>();
  const eventHistory: EventEnvelope[] = [];
  let sequence = 0;
  const eventData = (event: EventEnvelope): string => `data: ${JSON.stringify(event)}\n\n`;
  const closeEventClient = (client: EventClient): void => {
    if (client.closed) return;
    client.closed = true;
    eventClients.delete(client);
    if (timers.clearInterval) timers.clearInterval(client.heartbeat);
    else clearInterval(client.heartbeat as NodeJS.Timeout);
    client.response.end();
  };
  const expireEventClient = (client: EventClient): boolean => {
    if (sessionValid(client.sessionId)) return false;
    closeEventClient(client);
    return true;
  };
  const flushEventClient = (client: EventClient): void => {
    if (client.closed) return;
    if (expireEventClient(client)) return;
    client.paused = false;
    while (client.queue.length > 0 && !client.paused && !client.closed) {
      const event = client.queue.shift()!;
      try {
        client.paused = !client.response.write(eventData(event));
      } catch {
        closeEventClient(client);
      }
    }
  };
  const sendEvent = (client: EventClient, event: EventEnvelope): void => {
    if (client.closed) return;
    if (expireEventClient(client)) return;
    if (client.paused) {
      const nodeId = "nodeId" in event.payload ? event.payload.nodeId : undefined;
      const index = client.queue.findIndex((queued) => {
        if (event.type === "snapshot-required") return queued.type === event.type;
        return (
          event.type === "live-value-changed" &&
          queued.type === event.type &&
          "nodeId" in queued.payload &&
          queued.payload.nodeId === nodeId
        );
      });
      if (index >= 0) {
        client.queue.splice(index, 1);
        client.queue.push(event);
        return;
      }
      if (client.queue.length >= SSE_QUEUE_LIMIT) {
        closeEventClient(client);
        return;
      }
      client.queue.push(event);
      return;
    }
    try {
      client.paused = !client.response.write(eventData(event));
    } catch {
      closeEventClient(client);
    }
  };
  const publishEvent = (type: EventType, payload: EventEnvelope["payload"]): EventEnvelope => {
    const event = { sequence: ++sequence, buildVersion, type, payload } as EventEnvelope;
    eventHistory.push(event);
    if (eventHistory.length > SSE_QUEUE_LIMIT) eventHistory.shift();
    for (const client of eventClients) sendEvent(client, event);
    return event;
  };
  const eventSequence = (): number => sequence;

  function subscribe(request: IncomingMessage, response: ServerResponse, sessionId: string, after: number): void {
    const heartbeat = (): void => {
      if (client.closed) return;
      if (expireEventClient(client)) return;
      if (client.paused) return;
      try {
        client.paused = !client.response.write(": heartbeat\n\n");
      } catch {
        closeEventClient(client);
      }
    };
    const heartbeatHandle = timers.setInterval
      ? timers.setInterval(heartbeat, SSE_HEARTBEAT_MS)
      : setInterval(heartbeat, SSE_HEARTBEAT_MS);
    const client: EventClient = {
      sessionId,
      response,
      queue: [],
      paused: false,
      closed: false,
      heartbeat: heartbeatHandle,
    };
    if (typeof client.heartbeat === "object" && client.heartbeat !== null && "unref" in client.heartbeat)
      (client.heartbeat as NodeJS.Timeout).unref();
    eventClients.add(client);
    response.on("drain", () => flushEventClient(client));
    client.paused = !client.response.write(": connected\n\n");
    const oldest = eventHistory[0]?.sequence;
    if (after === 0) {
      publishEvent("snapshot-required", { reason: "initial" });
    } else if (after > sequence || (after < sequence && (oldest === undefined || after < oldest - 1))) {
      publishEvent("snapshot-required", { reason: "gap" });
    } else {
      const replay = eventHistory.filter((event) => event.sequence > after);
      const latestSnapshotRequired = replay.filter((event) => event.type === "snapshot-required").at(-1);
      for (const event of replay) {
        if (event.type !== "snapshot-required" || event === latestSnapshotRequired) sendEvent(client, event);
      }
    }
    const close = (): void => closeEventClient(client);
    request.on("close", close);
    response.on("close", close);
  }

  function closeSession(sessionId: string): void {
    for (const client of eventClients) if (client.sessionId === sessionId) closeEventClient(client);
  }

  function closeAll(): void {
    for (const client of eventClients) closeEventClient(client);
  }

  return { subscribe, publishEvent, eventSequence, closeSession, closeAll };
}
