import type { ClientMsg, ServerMsg } from '@mudrush/shared';

export class Net {
  private ws: WebSocket;
  onMessage: (m: ServerMsg) => void = () => {};
  onClose: () => void = () => {};
  rtt = 0;
  bytesIn = 0;

  private constructor(url: string) {
    this.ws = new WebSocket(url);
    this.ws.onmessage = (e) => {
      this.bytesIn += (e.data as string).length;
      let m: ServerMsg;
      try { m = JSON.parse(e.data as string); } catch { return; }
      if (m.t === 'pong') this.rtt = this.rtt ? this.rtt * 0.8 + (performance.now() - m.c) * 0.2 : performance.now() - m.c;
      this.onMessage(m);
    };
    this.ws.onclose = () => this.onClose();
  }

  static connect(url: string): Promise<Net> {
    return new Promise((resolve, reject) => {
      const n = new Net(url);
      n.ws.onopen = () => resolve(n);
      n.ws.onerror = () => reject(new Error('Could not reach the game server'));
    });
  }

  send(m: ClientMsg) {
    if (this.ws.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(m));
  }

  close() {
    this.onClose = () => {};
    this.ws.close();
  }

  ping() { this.send({ t: 'ping', c: performance.now() }); }
}

export function serverUrl(): string {
  const q = new URLSearchParams(location.search).get('server');
  if (q) return q;
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`;
}
