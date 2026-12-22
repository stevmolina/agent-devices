// A change feed per person. An event says what changed, never the data.
export type Change = {
  type: "session" | "devices" | "policy";
  task?: string;
  lease?: string;
};
export type Event = { seq: number } & (Change | { type: "reset" });
type Feed = {
  seq: number;
  ring: Event[];
  listeners: Set<(event: Event) => void>;
  pending: Map<string, Change>;
  timer?: NodeJS.Timeout;
};

export class Events {
  // Time based, so a cursor from before a restart is older than this and is
  // answered with a reset. Stays a safe integer.
  private start = Date.now() * 1000;
  private feeds = new Map<string, Feed>();
  constructor(
    private coalesceMs = 50,
    private size = 500,
    private streams = 8,
  ) {}
  private feed(subject: string) {
    let feed = this.feeds.get(subject);
    if (!feed)
      this.feeds.set(
        subject,
        (feed = {
          seq: this.start,
          ring: [],
          listeners: new Set(),
          pending: new Map(),
        }),
      );
    return feed;
  }
  publish(subject: string, change: Change) {
    const feed = this.feed(subject);
    feed.pending.set(
      [change.type, change.task, change.lease].join(" "),
      change,
    );
    feed.timer ??= setTimeout(() => this.flush(feed), this.coalesceMs).unref();
  }
  private flush(feed: Feed) {
    clearTimeout(feed.timer);
    delete feed.timer;
    for (const change of feed.pending.values()) {
      const event = { seq: ++feed.seq, ...change };
      feed.ring.push(event);
      if (feed.ring.length > this.size) feed.ring.shift();
      for (const listener of feed.listeners) listener(event);
    }
    feed.pending.clear();
  }
  full(subject: string) {
    return this.feed(subject).listeners.size >= this.streams;
  }
  // Sends what was missed after `since`, then every later change. Without
  // `since` it starts now. Returns the current cursor and how to leave.
  subscribe(
    subject: string,
    since: number | undefined,
    listener: (event: Event) => void,
  ) {
    const feed = this.feed(subject);
    this.flush(feed);
    if (since !== undefined) {
      const oldest = feed.ring[0] ? feed.ring[0].seq - 1 : feed.seq;
      if (since < oldest || since > feed.seq)
        listener({ seq: feed.seq, type: "reset" });
      else for (const e of feed.ring) if (e.seq > since) listener(e);
    }
    feed.listeners.add(listener);
    return { seq: feed.seq, close: () => void feed.listeners.delete(listener) };
  }
}
