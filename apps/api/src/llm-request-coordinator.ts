import {
  LLMProviderError,
  type LLMProvider,
  type LLMRequestPriority,
} from "./llm-provider.js";

const WINDOW_MS = 60_000;
const DEFAULT_CIRCUIT_MS = 60_000;
const priorityOrder: Record<LLMRequestPriority, number> = {
  moderation: 0,
  ask: 1,
  commentary: 2,
};

interface PendingCall {
  priority: LLMRequestPriority;
  sequence: number;
  signal: AbortSignal;
  run: () => Promise<string>;
  resolve: (value: string) => void;
  reject: (error: unknown) => void;
  onAbort: () => void;
}

interface CircuitState {
  openUntil: number;
}

export class LLMCircuitOpenError extends Error {
  constructor(readonly providerName: string) {
    super(`${providerName} circuit breaker is open`);
    this.name = "LLMCircuitOpenError";
  }
}

export const isLLMUnavailableError = (error: unknown): boolean =>
  error instanceof LLMCircuitOpenError ||
  (error instanceof LLMProviderError && error.status === 429);

export const readLLMMaxCallsPerMinute = (
  value = process.env.LLM_MAX_CALLS_PER_MINUTE,
): number => {
  const limit = value === undefined ? 10 : Number(value);
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new Error("LLM_MAX_CALLS_PER_MINUTE must be a positive integer");
  }
  return limit;
};

export class LLMRequestCoordinator implements LLMProvider {
  private readonly fallbackProvider?: LLMProvider;
  private readonly primaryName: string;
  private readonly fallbackName: string;
  private readonly maxCallsPerMinute: number;
  private readonly pending: PendingCall[] = [];
  private readonly callStarts: number[] = [];
  private readonly circuits = new Map<LLMProvider, CircuitState>();
  private nextSequence = 0;
  private active = false;
  private drainTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly primaryProvider: LLMProvider,
    options: {
      maxCallsPerMinute?: number;
      fallbackProvider?: LLMProvider;
      primaryName?: string;
      fallbackName?: string;
    } = {},
  ) {
    this.maxCallsPerMinute =
      options.maxCallsPerMinute ?? readLLMMaxCallsPerMinute();
    if (
      !Number.isSafeInteger(this.maxCallsPerMinute) ||
      this.maxCallsPerMinute < 1
    ) {
      throw new Error("LLM_MAX_CALLS_PER_MINUTE must be a positive integer");
    }
    this.fallbackProvider = options.fallbackProvider;
    this.primaryName = options.primaryName ?? "LLM";
    this.fallbackName = options.fallbackName ?? "fallback LLM";
  }

  classify(
    text: string,
    signal: AbortSignal,
    priority: LLMRequestPriority = "ask",
  ): Promise<string> {
    return this.request(priority, signal, (provider) =>
      provider.classify(text, signal, priority),
    );
  }

  generate(
    systemPrompt: string,
    input: string,
    signal: AbortSignal,
    outputFormat: "json" | "text" = "json",
    priority: LLMRequestPriority = "ask",
  ): Promise<string> {
    return this.request(priority, signal, (provider) =>
      provider.generate(systemPrompt, input, signal, outputFormat, priority),
    );
  }

  private async request(
    priority: LLMRequestPriority,
    signal: AbortSignal,
    invoke: (provider: LLMProvider) => Promise<string>,
  ): Promise<string> {
    if (this.isCircuitOpen(this.primaryProvider)) {
      if (priority === "commentary") {
        throw new LLMCircuitOpenError(this.primaryName);
      }
      return this.callFallback(priority, signal, invoke);
    }

    try {
      return await this.enqueue(priority, signal, () =>
        invoke(this.primaryProvider).catch((error: unknown) => {
          if (error instanceof LLMProviderError && error.status === 429) {
            this.openCircuit(this.primaryProvider, this.primaryName, error);
          }
          throw error;
        }),
      );
    } catch (error) {
      if (!(error instanceof LLMProviderError) || error.status !== 429) {
        throw error;
      }
      if (this.fallbackProvider) {
        return this.callFallback(priority, signal, invoke);
      }
      throw error;
    }
  }

  private async callFallback(
    priority: LLMRequestPriority,
    signal: AbortSignal,
    invoke: (provider: LLMProvider) => Promise<string>,
  ): Promise<string> {
    const fallback = this.fallbackProvider;
    if (!fallback) {
      throw new LLMCircuitOpenError(this.primaryName);
    }
    if (this.isCircuitOpen(fallback)) {
      throw new LLMCircuitOpenError(this.fallbackName);
    }

    return this.enqueue(priority, signal, () =>
      invoke(fallback).catch((error: unknown) => {
        if (error instanceof LLMProviderError && error.status === 429) {
          this.openCircuit(fallback, this.fallbackName, error);
        }
        throw error;
      }),
    );
  }

  private enqueue(
    priority: LLMRequestPriority,
    signal: AbortSignal,
    run: () => Promise<string>,
  ): Promise<string> {
    if (signal.aborted) {
      return Promise.reject(signal.reason ?? new Error("LLM request aborted"));
    }

    return new Promise<string>((resolve, reject) => {
      const onAbort = () => {
        const index = this.pending.findIndex(
          (candidate) => candidate.onAbort === onAbort,
        );
        if (index === -1) return;
        this.pending.splice(index, 1);
        reject(signal.reason ?? new Error("LLM request aborted"));
        this.drain();
      };
      const call: PendingCall = {
        priority,
        sequence: this.nextSequence++,
        signal,
        run,
        resolve,
        reject,
        onAbort,
      };
      signal.addEventListener("abort", onAbort, { once: true });
      this.pending.push(call);
      this.drain();
    });
  }

  private drain(): void {
    if (this.active || this.drainTimer) return;

    const now = Date.now();
    while (
      this.callStarts.length > 0 &&
      now - this.callStarts[0] >= WINDOW_MS
    ) {
      this.callStarts.shift();
    }
    if (this.pending.length === 0) return;

    if (this.callStarts.length >= this.maxCallsPerMinute) {
      const waitMs = Math.max(1, this.callStarts[0] + WINDOW_MS - now);
      this.drainTimer = setTimeout(() => {
        this.drainTimer = undefined;
        this.drain();
      }, waitMs);
      return;
    }

    this.pending.sort(
      (left, right) =>
        priorityOrder[left.priority] - priorityOrder[right.priority] ||
        left.sequence - right.sequence,
    );
    const call = this.pending.shift();
    if (!call) return;
    call.signal.removeEventListener("abort", call.onAbort);
    if (call.signal.aborted) {
      call.reject(call.signal.reason ?? new Error("LLM request aborted"));
      this.drain();
      return;
    }

    this.callStarts.push(now);
    this.active = true;
    void Promise.resolve()
      .then(call.run)
      .then(call.resolve, call.reject)
      .finally(() => {
        this.active = false;
        this.drain();
      });
  }

  private isCircuitOpen(provider: LLMProvider): boolean {
    const state = this.circuits.get(provider);
    if (!state) return false;
    if (state.openUntil > Date.now()) return true;
    this.circuits.delete(provider);
    return false;
  }

  private openCircuit(
    provider: LLMProvider,
    providerName: string,
    error: LLMProviderError,
  ): void {
    const now = Date.now();
    const existing = this.circuits.get(provider);
    const isNewOpening = !existing || existing.openUntil <= now;
    const durationMs =
      error.retryAfterMs !== undefined && error.retryAfterMs > 0
        ? error.retryAfterMs
        : DEFAULT_CIRCUIT_MS;
    const openUntil = Math.max(existing?.openUntil ?? 0, now + durationMs);
    this.circuits.set(provider, { openUntil });

    if (isNewOpening) {
      console.warn("LLM provider rate limited; circuit breaker opened", {
        provider: providerName,
        retryAfterMs: durationMs,
      });
    }
  }
}
