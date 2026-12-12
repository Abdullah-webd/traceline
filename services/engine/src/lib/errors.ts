/** An error whose message is written for the person using Traceline. */
export class UserError extends Error {
  readonly status: 400 | 403 | 404 | 409 | 429;
  constructor(message: string, status: 400 | 403 | 404 | 409 | 429 = 400) {
    super(message);
    this.status = status;
  }
}
export const isAbort = (error: unknown) =>
  error instanceof Error &&
  (error.name === "AbortError" || error.name === "APIUserAbortError" || error.message === "Request was aborted.");
