import { randomUUID } from 'node:crypto';

export const resources = Object.freeze(['overview', 'chief_messages', 'conversations', 'tasks', 'organization', 'governance_host', 'governance_watchdog']);

export class TenantEvents {
  #streams = new Map();
  #epoch = randomUUID();
  #get(tenantId) {
    if (!this.#streams.has(tenantId)) this.#streams.set(tenantId, { seq: 0, recent: [], clients: new Set() });
    return this.#streams.get(tenantId);
  }
  #encode(tenantId, seq, dirty) {
    const payload = { tenantId, streamEpoch: this.#epoch, seq, asOf: new Date().toISOString(), resources: dirty };
    return `id: ${this.#epoch}:${seq}\nevent: invalidation\ndata: ${JSON.stringify(payload)}\n\n`;
  }
  invalidate(tenantId, dirty = resources) {
    const stream = this.#get(tenantId);
    if (!dirty.length || dirty.some(item => !resources.includes(item))) throw new TypeError('Invalid tenant invalidation resources.');
    const frame = this.#encode(tenantId, ++stream.seq, [...new Set(dirty)]);
    stream.recent.push({ seq: stream.seq, frame });
    if (stream.recent.length > 128) stream.recent.shift();
    for (const response of stream.clients) if (!response.write(frame)) response.end();
  }
  subscribe(tenantId, lastId, response) {
    const stream = this.#get(tenantId);
    response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    const [epoch, value] = String(lastId ?? '').split(':');
    const seq = /^\d+$/.test(value ?? '') ? Number(value) : -1;
    const earliest = stream.recent[0]?.seq ?? stream.seq + 1;
    if (epoch === this.#epoch && seq >= earliest - 1 && seq <= stream.seq) {
      for (const item of stream.recent) if (item.seq > seq) response.write(item.frame);
    }
    response.write(this.#encode(tenantId, stream.seq, resources));
    stream.clients.add(response);
    const heartbeat = setInterval(() => { if (!response.write(': heartbeat\n\n')) response.end(); }, 20_000);
    heartbeat.unref();
    response.once('close', () => { clearInterval(heartbeat); stream.clients.delete(response); });
  }
  close() { for (const stream of this.#streams.values()) for (const client of stream.clients) client.end(); this.#streams.clear(); }
}
