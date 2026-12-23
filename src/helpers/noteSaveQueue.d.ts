export interface NoteSaveQueue<F extends object = Record<string, unknown>> {
  schedule(noteId: number, fields: F): void;
  flush(): Promise<void>;
  cancel(noteId: number): void;
  hasPending(noteId: number): boolean;
}
export function createNoteSaveQueue<F extends object = Record<string, unknown>>(options: {
  write: (noteId: number, fields: F) => any;
  delayMs: number;
  timers?: {
    setTimeout: (fn: () => void, ms: number) => any;
    clearTimeout: (id: any) => void;
  };
  onError?: (err: Error) => void;
}): NoteSaveQueue<F>;
