/**
 * A counting semaphore with two levels: at most `global` tasks run at once,
 * and at most `perKey` of them share a key.
 *
 * Waiting tasks of one key start in the order they were queued. Across keys,
 * the keys take turns, in the order they began waiting: a key that has just
 * started a task goes to the back of the line, so one key with many tasks
 * cannot hold up the others.
 */
export class Limiter {
  private running = 0;
  private readonly runningByKey = new Map<string, number>();
  private readonly waitingByKey = new Map<string, (() => void)[]>();
  /** Keys with waiting tasks, in the order they get their next turn. */
  private readonly turns: string[] = [];

  constructor(
    private readonly global: number,
    private readonly perKey: number,
  ) {}

  /** Runs `task` once both limits allow it, and frees its place after. */
  async run<T>(key: string, task: () => Promise<T>): Promise<T> {
    await this.acquire(key);
    try {
      return await task();
    } finally {
      this.release(key);
    }
  }

  private acquire(key: string): Promise<void> {
    // Every waiting task is blocked (see dispatch), so a new one may start
    // at once only if its key has nobody waiting ahead of it.
    if (!this.waitingByKey.has(key) && this.hasRoom(key)) {
      this.start(key);
      return Promise.resolve();
    }
    return new Promise((resolve) => {
      const queue = this.waitingByKey.get(key);
      if (queue) {
        queue.push(resolve);
      } else {
        this.waitingByKey.set(key, [resolve]);
        this.turns.push(key);
      }
    });
  }

  private release(key: string): void {
    this.running--;
    const left = (this.runningByKey.get(key) ?? 1) - 1;
    if (left > 0) this.runningByKey.set(key, left);
    else this.runningByKey.delete(key);
    this.dispatch();
  }

  /** Starts waiting tasks, key by key in turn, while the limits allow. */
  private dispatch(): void {
    while (this.running < this.global) {
      const index = this.turns.findIndex((key) => this.hasRoom(key));
      if (index === -1) return;
      const key = this.turns.splice(index, 1)[0]!;
      const queue = this.waitingByKey.get(key)!;
      const next = queue.shift()!;
      if (queue.length) this.turns.push(key);
      else this.waitingByKey.delete(key);
      this.start(key);
      next();
    }
  }

  private hasRoom(key: string): boolean {
    return (
      this.running < this.global &&
      (this.runningByKey.get(key) ?? 0) < this.perKey
    );
  }

  private start(key: string): void {
    this.running++;
    this.runningByKey.set(key, (this.runningByKey.get(key) ?? 0) + 1);
  }
}
