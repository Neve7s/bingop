/*
 * PeerJS networking.
 *
 * The room host is authoritative: it owns the ball pool, the cards and the
 * clock, and broadcasts the full room state after every change. Guests connect
 * to the host's fixed peer id (derived from the room code) and mirror that
 * state. This keeps the whole app static: no server of our own is needed.
 */

const ID_PREFIX = "bingofriends";

export function hostPeerId(code) {
  return `${ID_PREFIX}${String(code).toUpperCase()}`;
}

function getPeerCtor() {
  const Peer = globalThis.Peer;
  if (!Peer) throw new Error("PeerJS no está disponible.");
  return Peer;
}

const RETRYABLE = new Set(["peer-unavailable", "network", "server-error", "socket-error", "socket-closed"]);

export class RoomHost {
  constructor({ code, onMessage, onLeave, onStatus }) {
    this.code = code;
    this.onMessage = onMessage;
    this.onLeave = onLeave;
    this.onStatus = onStatus;
    this.conns = new Map();
    this.peer = null;
    this.destroyed = false;
  }

  start() {
    this.onStatus?.("connecting");
    let peer;
    try {
      peer = new (getPeerCtor())(hostPeerId(this.code));
    } catch (err) {
      this.onStatus?.("error", err);
      return;
    }
    this.peer = peer;

    peer.on("open", () => {
      if (!this.destroyed) this.onStatus?.("online");
    });

    peer.on("connection", (conn) => this.accept(conn));

    peer.on("disconnected", () => {
      if (this.destroyed) return;
      try {
        peer.reconnect();
      } catch {
        /* ignore */
      }
    });

    peer.on("error", (err) => {
      if (this.destroyed) return;
      const type = err?.type;
      if (type === "unavailable-id") this.onStatus?.("id-taken", err);
      else if (RETRYABLE.has(type)) this.onStatus?.("offline", err);
      else this.onStatus?.("error", err);
    });
  }

  accept(conn) {
    this.conns.set(conn.peer, conn);
    conn.on("data", (data) => {
      if (!this.destroyed) this.onMessage?.(conn, data);
    });
    const drop = () => {
      if (this.conns.get(conn.peer) === conn) this.conns.delete(conn.peer);
      if (!this.destroyed) this.onLeave?.(conn);
    };
    conn.on("close", drop);
    conn.on("error", drop);
  }

  broadcast(message) {
    for (const conn of this.conns.values()) {
      if (!conn.open) continue;
      try {
        conn.send(message);
      } catch {
        /* a broken conn is cleaned up by its close/error handler */
      }
    }
  }

  stop() {
    this.destroyed = true;
    this.conns.clear();
    try {
      this.peer?.destroy();
    } catch {
      /* ignore */
    }
    this.peer = null;
  }
}

export class RoomGuest {
  constructor({ code, joinPayload, onState, onMessage, onStatus, onClosed }) {
    this.code = code;
    this.joinPayload = joinPayload;
    this.onState = onState;
    this.onMessage = onMessage;
    this.onStatus = onStatus;
    this.onClosed = onClosed;
    this.peer = null;
    this.conn = null;
    this.gen = 0;
    this.attempts = 0;
    this.retryTimer = null;
    this.stopped = false;
  }

  start() {
    let peer;
    try {
      peer = new (getPeerCtor())();
    } catch (err) {
      this.onStatus?.("error", err);
      return;
    }
    this.peer = peer;

    peer.on("open", () => this.connectToHost());

    peer.on("disconnected", () => {
      if (this.stopped) return;
      try {
        peer.reconnect();
      } catch {
        /* ignore */
      }
    });

    peer.on("error", (err) => {
      if (this.stopped) return;
      if (RETRYABLE.has(err?.type)) this.scheduleRetry();
      else this.onStatus?.("error", err);
    });
  }

  connectToHost() {
    if (this.stopped) return;
    const gen = (this.gen += 1);
    const previous = this.conn;
    this.conn = null;
    try {
      previous?.close();
    } catch {
      /* ignore */
    }
    if (!this.peer || this.peer.destroyed) return;

    this.onStatus?.(this.attempts ? "reconnecting" : "connecting");

    let conn;
    try {
      conn = this.peer.connect(hostPeerId(this.code), { reliable: true });
    } catch {
      this.scheduleRetry();
      return;
    }
    this.conn = conn;

    conn.on("open", () => {
      if (gen !== this.gen) return;
      this.attempts = 0;
      this.onStatus?.("connected");
      try {
        conn.send(this.joinPayload);
      } catch {
        /* ignore */
      }
    });

    conn.on("data", (data) => {
      if (gen !== this.gen) return;
      if (data?.t === "state") this.onState?.(data.state);
      else if (data?.t === "closed") {
        this.stopped = true;
        this.onClosed?.();
      } else this.onMessage?.(data);
    });

    conn.on("close", () => {
      if (gen === this.gen) this.scheduleRetry();
    });

    conn.on("error", () => {
      if (gen === this.gen) this.scheduleRetry();
    });
  }

  scheduleRetry() {
    if (this.stopped || this.retryTimer) return;
    this.attempts += 1;
    if (this.attempts > 12) {
      this.onStatus?.("lost");
      return;
    }
    this.onStatus?.("reconnecting");
    const delay = Math.min(5000, 700 * this.attempts);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.connectToHost();
    }, delay);
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    try {
      this.conn?.close();
    } catch {
      /* ignore */
    }
    try {
      this.peer?.destroy();
    } catch {
      /* ignore */
    }
    this.peer = null;
    this.conn = null;
  }
}
