export class DeadlineExceeded extends Error {}

export class NodeOpcuaAdapterError extends Error {
  constructor(
    readonly code:
      | "invalid_request"
      | "not_connected"
      | "discovery_failed"
      | "connection_failed"
      | "server_certificate_required"
      | "endpoint_not_found"
      | "operation_failed",
    message: string,
  ) {
    super(message);
    this.name = "NodeOpcuaAdapterError";
  }
}

export function withDeadline<T>(operation: Promise<T>, milliseconds: number): Promise<T> {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) {
    return Promise.reject(new NodeOpcuaAdapterError("invalid_request", "The operation deadline is invalid."));
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeadlineExceeded()), milliseconds);
  });
  return Promise.race([operation, deadline]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export function operationDeadline(milliseconds: number): number {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) {
    throw new NodeOpcuaAdapterError("invalid_request", "The operation deadline is invalid.");
  }
  return Date.now() + milliseconds;
}

export function withDeadlineAt<T>(operation: Promise<T>, deadline: number): Promise<T> {
  const remaining = deadline - Date.now();
  return remaining > 0 ? withDeadline(operation, remaining) : Promise.reject(new DeadlineExceeded());
}

export function boundedLimit(value: number | undefined, fallback: number, maximum: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < 0 || value > maximum) {
    throw new NodeOpcuaAdapterError("invalid_request", "The requested operation bound is invalid.");
  }
  return value;
}

export function positiveBoundedLimit(value: number | undefined, fallback: number, maximum: number): number {
  const limit = boundedLimit(value, fallback, maximum);
  if (limit < 1) throw new NodeOpcuaAdapterError("invalid_request", "The requested operation bound is invalid.");
  return limit;
}
