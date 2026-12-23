/**
 * Client-side requests. A request that never reached the server (PrismGEO stopped, network gone)
 * throws OfflineError, so callers can say so and skip anything that needs the server, such as
 * router.refresh(): refreshing while the server is down ends on the browser's own error page.
 */
export function notRunning(): string {
  const host = typeof window === "undefined" ? "localhost" : window.location.hostname;
  // Behind a team login an expired sign-in fails the same way as a server that is down
  return /^(localhost|127\.0\.0\.1|\[::1\])$/.test(host) ? "PrismGEO did not answer. Is it running?" : "PrismGEO did not answer. Your sign-in may have expired: reload the page and try again.";
}

export class OfflineError extends Error {
  constructor(message = notRunning()) {
    super(message);
    this.name = "OfflineError";
  }
}

/** fetch() that turns a network failure into OfflineError; any HTTP answer is returned as is. */
export async function request(url: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch {
    throw new OfflineError();
  }
}

/** The server refused a change because someone else was first (409). */
export class ConflictError extends Error {}
