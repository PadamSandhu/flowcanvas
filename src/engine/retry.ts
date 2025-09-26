import { RetryPolicy } from '../shared/types';

export class RetryableStepError extends Error {
  readonly statusCode?: number;
  readonly nonRetryable: boolean;

  constructor(message: string, opts?: { statusCode?: number; nonRetryable?: boolean }) {
    super(message);
    this.name = 'RetryableStepError';
    this.statusCode = opts?.statusCode;
    this.nonRetryable = Boolean(opts?.nonRetryable);
  }
}

export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxAttempts: 1,
  initialDelayMs: 50,
  backoffFactor: 2,
  maxDelayMs: 2000,
  retryableStatuses: [408, 429, 500, 502, 503, 504]
};

export function computeBackoffDelayMs(policy: RetryPolicy, attempt: number): number {
  const exponent = Math.max(0, attempt - 1);
  const raw = policy.initialDelayMs * Math.pow(policy.backoffFactor, exponent);
  const cap = policy.maxDelayMs ?? 10000;
  return Math.min(Math.round(raw), cap);
}

export function isRetryableError(err: unknown, policy: RetryPolicy): boolean {
  if (err instanceof RetryableStepError) {
    if (err.nonRetryable) return false;
    if (typeof err.statusCode === 'number' && policy.retryableStatuses) {
      return policy.retryableStatuses.includes(err.statusCode);
    }
    return true;
  }
  return true;
}

export type SleepFn = (ms: number) => Promise<void>;

const defaultSleep: SleepFn = (ms) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

export interface RetryResult<T> {
  value: T;
  attempts: number;
}

export async function executeWithRetry<T>(
  policyInput: RetryPolicy | undefined,
  fn: (attempt: number) => Promise<T>,
  sleepFn: SleepFn = defaultSleep
): Promise<RetryResult<T>> {
  const policy: RetryPolicy = {
    ...DEFAULT_RETRY_POLICY,
    ...policyInput
  };
  const maxAttempts = Math.max(1, policy.maxAttempts);

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      const value = await fn(attempt);
      return { value, attempts: attempt };
    } catch (err) {
      lastError = err;
      const canRetry = attempt < maxAttempts && isRetryableError(err, policy);
      if (!canRetry) {
        throw Object.assign(
          err instanceof Error ? err : new Error(String(err)),
          { attempts: attempt }
        );
      }
      const delay = computeBackoffDelayMs(policy, attempt);
      if (delay > 0) {
        await sleepFn(delay);
      }
    }
  }

  throw lastError;
}
