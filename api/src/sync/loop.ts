/* A loop that goes round only while it has work. Railway puts a service with Serverless on to sleep after ten minutes
   in which it sends nothing out, so a loop that asked the database every few seconds for ever would keep it awake for
   good. This one is woken when work comes (and once at start-up), goes round every `everyMs` while its step says
   there is more, and then rests until the next wake. */
export class Loop {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  /** woken since the round going now began: what that round read may already be old */
  private woken = false;
  private stopped = false;

  /** step: one round, true while there is more to do (something unsent, a retry still to come) */
  constructor(private readonly step: () => Promise<boolean>, private readonly everyMs: number, private readonly onError: (e: unknown) => void) {}

  /** a round in everyMs, unless one is waiting already, or going (then another follows it) */
  wake(): void {
    if (this.stopped) return;
    this.woken = true;
    if (!this.timer && !this.busy) this.timer = setTimeout(() => void this.round(), this.everyMs);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async round(): Promise<void> {
    this.timer = null;
    this.busy = true;
    this.woken = false;
    let more = true; // a round that failed is tried again
    try { more = await this.step(); } catch (e) { this.onError(e); } finally { this.busy = false; }
    if (more || this.woken) this.wake();
  }
}
