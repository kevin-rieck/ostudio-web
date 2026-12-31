export class ApplicationError extends Error {
  public constructor(
    public readonly code:
      | "confirmation_required"
      | "connection_required"
      | "mutation_not_allowed"
      | "watchlist_limit_reached"
      | "browse_budget_exhausted"
      | "invalid_request",
    message: string,
  ) {
    super(message);
    this.name = "ApplicationError";
  }
}
