/** Requests to the federal service: few at a time, patient, and never more often than it asks for. */

export class RequestError extends Error {
  override name = "RequestError";
  /** Trying again later can help. */
  readonly transient: boolean;
  constructor(message: string, transient: boolean) {
    super(message);
    this.transient = transient;
  }
}

export type Net = {
  readonly fetch: (url: string, init: RequestInit) => Promise<Response>;
  readonly wait: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  readonly random: () => number;
  readonly now: () => number;
  /** The service asked for silence until then. That holds for every file, not only for one. */
  readonly pause: { until: number };
};

const ATTEMPTS = 3;
const FIRST_WAIT_MS = 600;
/** Whoever asks for more patience than this is not asked again on his own. */
const LONGEST_WAIT_MS = 20_000;
const TIMEOUT_MS = 30_000;

const TRANSIENT = new Set([408, 425, 429, 500, 502, 503, 504]);

/** Loads a file. Transient failures are tried again, each time after a longer and random wait. */
export async function request(net: Net, url: string, signal: AbortSignal): Promise<ArrayBuffer> {
  for (let attempt = 1; ; attempt++) {
    const silence = net.pause.until - net.now();
    if (silence > LONGEST_WAIT_MS) throw new RequestError("the service asked for a pause", true);
    if (silence > 0) await net.wait(silence, signal);
    let failure: RequestError;
    let wait = FIRST_WAIT_MS * 2 ** (attempt - 1) * (0.5 + net.random());
    try {
      const response = await net.fetch(url, {
        signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
        credentials: "omit",
        referrerPolicy: "strict-origin-when-cross-origin",
      });
      if (response.ok) return await response.arrayBuffer();
      // Nobody reads the body, so the connection is free again.
      void response.body?.cancel();
      failure = new RequestError(`HTTP ${response.status}`, TRANSIENT.has(response.status));
      wait = Math.max(wait, retryAfter(response.headers.get("Retry-After"), net.now()));
      if (response.status === 429 || response.headers.has("Retry-After")) {
        net.pause.until = Math.max(net.pause.until, net.now() + wait);
      }
    } catch (error) {
      signal.throwIfAborted();
      failure = new RequestError(error instanceof Error ? error.message : String(error), true);
    }
    if (!failure.transient || attempt === ATTEMPTS || wait > LONGEST_WAIT_MS) throw failure;
    await net.wait(wait, signal);
  }
}

/** Seconds or a date, in milliseconds from now. */
function retryAfter(value: string | null, now: number): number {
  if (value === null) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return seconds * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? 0 : date - now;
}

export const browserNet: Net = {
  fetch: (url, init) => fetch(url, init),
  wait: (milliseconds, signal) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        signal.removeEventListener("abort", stop);
        resolve();
      }, milliseconds);
      const stop = () => {
        clearTimeout(timer);
        reject(signal.reason as Error);
      };
      signal.addEventListener("abort", stop, { once: true });
    }),
  random: Math.random,
  now: Date.now,
  pause: { until: 0 },
};
