import { RunEventRecord, SseEventType } from '../shared/types';

export type RunEventListener = (event: RunEventRecord) => void;

export class SseEventHub {
  private readonly listeners = new Map<string, Set<RunEventListener>>();

  subscribe(runId: string, listener: RunEventListener): () => void {
    let set = this.listeners.get(runId);
    if (!set) {
      set = new Set();
      this.listeners.set(runId, set);
    }
    set.add(listener);

    return () => {
      const current = this.listeners.get(runId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) {
        this.listeners.delete(runId);
      }
    };
  }

  publish(event: RunEventRecord): void {
    const set = this.listeners.get(event.runId);
    if (!set) return;
    for (const listener of set) {
      listener(event);
    }
  }

  listenerCount(runId: string): number {
    return this.listeners.get(runId)?.size ?? 0;
  }
}

export function formatSseFrame(event: RunEventRecord): string {
  const payload = JSON.stringify({
    id: event.id,
    runId: event.runId,
    type: event.type,
    stepId: event.stepId,
    timestamp: event.timestamp,
    payload: event.payload
  });
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${payload}\n\n`;
}

export function isTerminalSseEvent(type: SseEventType): boolean {
  return type === 'run_completed' || type === 'run_failed';
}
