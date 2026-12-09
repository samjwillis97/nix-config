/** A delivery whose signature or shape is not acceptable. */
export class WebhookVerificationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebhookVerificationError";
  }
}

/** A delivery that cannot be answered now but should be sent again later. */
export class RetryLaterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RetryLaterError";
  }
}

/** Return an error's message, or the string form of a thrown non-error. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
