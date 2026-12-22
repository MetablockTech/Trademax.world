import { ENV } from '@/constants/env';
import { secureStorage } from '@/services/secureStorage';
import type {
  Channel,
  ClientMessage,
  ConnectionState,
  ServerMessage,
} from '@/types/ws';
import { isPrivateChannel } from '@/types/ws';
import { logger } from '@/utils/logger';
import { backoffDelay } from '@/utils/scheduling';

/**
 * The application's ONLY WebSocket connection (spec 13).
 *
 * Every screen that wants live data calls `subscribe()` on this singleton.
 * Opening a socket per screen would multiply the server's fan-out by the
 * number of mounted views, re-authenticate on every navigation, and make
 * "am I connected?" a question with several different answers at once.
 *
 * What this class guarantees:
 *   - one authenticated socket, shared by all subscribers
 *   - channel subscriptions are REFERENCE COUNTED, so the last screen to
 *     leave a symbol unsubscribes it and the first to arrive resubscribes
 *   - reconnection with exponential backoff + jitter, forever, until
 *     `disconnect()` is called explicitly
 *   - every live channel is re-subscribed after a reconnect, without the
 *     screens having to know a reconnect happened
 *   - silence detection: a socket that is OPEN but has gone quiet past the
 *     stale window is torn down and rebuilt, because a half-open TCP
 *     connection reports itself perfectly healthy
 *
 * What this class deliberately does NOT do: interpret payloads. It routes
 * raw events to handlers. Stores decide what an event means, which is why
 * a missing message can never be mistaken here for a zeroed position.
 */

type EventHandler = (data: unknown, channel: Channel) => void;
type StateListener = (state: ConnectionState) => void;

/** Raised when the socket reports the access token is no longer valid. */
type AuthFailureListener = (reason: 'expired' | 'invalid') => void;

/** Fired after a successful (re)connect so stores can reconcile (spec 12). */
type ReconnectListener = () => void;

interface ChannelEntry {
  handlers: Set<EventHandler>;
  /** True once the server has acknowledged the subscription. */
  confirmed: boolean;
}

const CLOSE_GOING_AWAY = 1000;

class WebSocketManager {
  private socket: WebSocket | null = null;
  private state: ConnectionState = 'idle';

  private readonly channels = new Map<string, ChannelEntry>();
  private readonly stateListeners = new Set<StateListener>();
  private readonly authListeners = new Set<AuthFailureListener>();
  private readonly reconnectListeners = new Set<ReconnectListener>();

  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  /** Epoch ms of the last frame of ANY kind received from the server. */
  private lastMessageAt = 0;
  /** Epoch ms of the last market data event, shown as "last updated". */
  private lastDataAt = 0;

  /** Set by `disconnect()` so a deliberate close does not reconnect. */
  private intentionalClose = false;
  private authenticated = false;

  // ── Public surface ───────────────────────────────────────────────

  getState(): ConnectionState {
    return this.state;
  }

  isAuthenticated(): boolean {
    return this.authenticated;
  }

  getLastDataAt(): number {
    return this.lastDataAt;
  }

  onStateChange(listener: StateListener): () => void {
    this.stateListeners.add(listener);
    listener(this.state);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  onAuthFailure(listener: AuthFailureListener): () => void {
    this.authListeners.add(listener);
    return () => {
      this.authListeners.delete(listener);
    };
  }

  /**
   * Called after every successful reconnect. This is the hook that drives
   * reconciliation: the app refetches authoritative state rather than
   * assuming the stream picked up where it left off.
   */
  onReconnect(listener: ReconnectListener): () => void {
    this.reconnectListeners.add(listener);
    return () => {
      this.reconnectListeners.delete(listener);
    };
  }

  /**
   * Subscribes to a channel and returns an unsubscribe function.
   *
   * Safe to call before the socket is open: the channel is recorded and
   * sent as soon as the connection is ready.
   */
  subscribe(channel: Channel, handler: EventHandler): () => void {
    let entry = this.channels.get(channel);
    if (!entry) {
      entry = { handlers: new Set(), confirmed: false };
      this.channels.set(channel, entry);
      this.sendSubscribe(channel);
    }
    entry.handlers.add(handler);

    return () => {
      const current = this.channels.get(channel);
      if (!current) return;
      current.handlers.delete(handler);
      // Only the LAST listener leaving tears the channel down — otherwise
      // closing one chart would blind every other view on that symbol.
      if (current.handlers.size === 0) {
        this.channels.delete(channel);
        this.sendUnsubscribe(channel);
      }
    };
  }

  async connect(): Promise<void> {
    if (this.socket && (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.intentionalClose = false;
    this.setState(this.reconnectAttempt > 0 ? 'reconnecting' : 'connecting');

    const token = await secureStorage.getAccessToken();
    // The token rides on the query string because React Native's WebSocket
    // has no way to set headers on the upgrade request.
    const url = token ? `${ENV.wsUrl}?token=${encodeURIComponent(token)}` : ENV.wsUrl;

    try {
      const socket = new WebSocket(url);
      this.socket = socket;

      socket.onopen = () => this.handleOpen();
      socket.onmessage = (event) => this.handleMessage(event);
      socket.onerror = (event) => {
        // RN surfaces connection refusals here with no useful detail; the
        // close handler that follows is what actually drives the retry.
        logger.debug('[ws] socket error', event);
      };
      socket.onclose = (event) => this.handleClose(event.code, event.reason);
    } catch (error) {
      logger.warn('[ws] failed to construct socket', error);
      this.scheduleReconnect();
    }
  }

  /** Explicit teardown — sign-out only. Suppresses reconnection. */
  disconnect(): void {
    this.intentionalClose = true;
    this.clearTimers();
    this.reconnectAttempt = 0;
    this.authenticated = false;
    if (this.socket) {
      try {
        this.socket.close(CLOSE_GOING_AWAY, 'client disconnect');
      } catch {
        // Already closing — nothing to do.
      }
    }
    this.socket = null;
    this.setState('idle');
  }

  /**
   * Drops and rebuilds the connection, keeping all channel subscriptions.
   * Used after a token refresh, since the token is baked into the URL.
   */
  reconnectWithFreshToken(): void {
    logger.info('[ws] reconnecting with refreshed token');
    this.clearTimers();
    if (this.socket) {
      try {
        this.socket.close(CLOSE_GOING_AWAY, 'token refresh');
      } catch {
        // ignore
      }
    }
    this.socket = null;
    this.reconnectAttempt = 0;
    void this.connect();
  }

  /**
   * Foreground resume. If the socket went stale while backgrounded, this
   * forces a fresh connection instead of waiting for the next heartbeat.
   */
  ensureConnected(): void {
    if (this.intentionalClose) return;
    const stale = Date.now() - this.lastMessageAt > ENV.wsStaleAfterMs;
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN || stale) {
      this.clearTimers();
      if (this.socket) {
        try {
          this.socket.close();
        } catch {
          // ignore
        }
        this.socket = null;
      }
      void this.connect();
    }
  }

  // ── Internals ────────────────────────────────────────────────────

  private handleOpen(): void {
    logger.info('[ws] connected');
    const wasReconnect = this.reconnectAttempt > 0;
    this.reconnectAttempt = 0;
    this.lastMessageAt = Date.now();
    this.setState('connected');
    this.startHeartbeat();

    // Replay every channel the app still cares about. Without this a
    // reconnect leaves the UI connected but permanently silent.
    for (const [channel, entry] of this.channels) {
      entry.confirmed = false;
      this.sendSubscribe(channel as Channel);
    }

    if (wasReconnect) {
      for (const listener of this.reconnectListeners) listener();
    }
  }

  private handleMessage(event: MessageEvent): void {
    this.lastMessageAt = Date.now();

    let message: ServerMessage;
    try {
      message = JSON.parse(String(event.data)) as ServerMessage;
    } catch {
      logger.warn('[ws] dropped unparseable frame');
      return;
    }

    switch (message.type) {
      case 'connected':
        this.authenticated = message.authenticated;
        logger.info(`[ws] handshake complete (authenticated=${message.authenticated})`);
        break;

      case 'auth_error':
        this.authenticated = false;
        logger.warn(`[ws] auth rejected: ${message.reason}`);
        for (const listener of this.authListeners) listener(message.reason);
        break;

      case 'subscribed': {
        const entry = this.channels.get(message.channel);
        if (entry) entry.confirmed = true;
        break;
      }

      case 'unsubscribed':
        break;

      case 'event': {
        this.lastDataAt = this.lastMessageAt;
        const entry = this.channels.get(message.channel);
        if (!entry) return;
        for (const handler of entry.handlers) {
          try {
            handler(message.data, message.channel);
          } catch (error) {
            // One badly-behaved subscriber must not stop the others from
            // receiving the tick.
            logger.error('[ws] handler threw', error);
          }
        }
        break;
      }

      case 'pong':
        break;

      case 'error':
        logger.warn(`[ws] server error: ${message.message}`);
        break;

      default:
        break;
    }
  }

  private handleClose(code: number, reason: string): void {
    logger.info(`[ws] closed (${code}) ${reason}`);
    this.clearTimers();
    this.socket = null;
    this.authenticated = false;

    for (const entry of this.channels.values()) entry.confirmed = false;

    if (this.intentionalClose) {
      this.setState('idle');
      return;
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer) return;
    this.reconnectAttempt += 1;
    const delay = backoffDelay(this.reconnectAttempt, ENV.wsBaseBackoffMs, ENV.wsMaxBackoffMs);

    // After a few failed attempts the honest label is "offline" rather
    // than "reconnecting", so the connection pill stops implying that
    // recovery is imminent.
    this.setState(this.reconnectAttempt > 3 ? 'offline' : 'reconnecting');
    logger.info(`[ws] reconnect #${this.reconnectAttempt} in ${delay}ms`);

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.connect();
    }, delay);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeatTimer = setInterval(() => {
      // A socket in state OPEN proves nothing — a dropped mobile link can
      // leave it open for minutes. Silence past the stale window is the
      // real liveness signal.
      if (Date.now() - this.lastMessageAt > ENV.wsStaleAfterMs) {
        logger.warn('[ws] link went silent — forcing reconnect');
        try {
          this.socket?.close();
        } catch {
          // ignore
        }
        return;
      }
      this.send({ action: 'ping', ts: Date.now() });
    }, ENV.wsHeartbeatMs);
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  private clearTimers(): void {
    this.stopHeartbeat();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private sendSubscribe(channel: Channel): void {
    // A private channel on an unauthenticated socket would be rejected;
    // it stays in the map and goes out after the next authenticated open.
    if (isPrivateChannel(channel) && !this.authenticated && this.state !== 'connected') return;
    this.send({ action: 'subscribe', channel });
  }

  private sendUnsubscribe(channel: Channel): void {
    this.send({ action: 'unsubscribe', channel });
  }

  private send(message: ClientMessage): void {
    if (!this.socket || this.socket.readyState !== WebSocket.OPEN) return;
    try {
      this.socket.send(JSON.stringify(message));
    } catch (error) {
      logger.warn('[ws] send failed', error);
    }
  }

  private setState(next: ConnectionState): void {
    if (this.state === next) return;
    this.state = next;
    for (const listener of this.stateListeners) listener(next);
  }
}

export const wsManager = new WebSocketManager();
