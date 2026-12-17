import { Worker } from 'node:worker_threads';

// Keep only the selected storage reply in the parent thread. The real Office
// Worker continues to commit writes and answer reads while this reply is held.
const targetRequests = new WeakMap();
const postMessage = Worker.prototype.postMessage;
const emit = Worker.prototype.emit;
Worker.prototype.postMessage = function (message, ...args) {
  if (message?.method === 'transferEmployeePosition' && message.args[2]?.operationKey === 'move-without-memory') {
    targetRequests.set(this, message.id);
  }
  return postMessage.call(this, message, ...args);
};
Worker.prototype.emit = function (event, reply, ...args) {
  if (event === 'message' && targetRequests.has(this) && targetRequests.get(this) === reply?.id) {
    targetRequests.delete(this);
    process.send({ type: 'office-transfer-reply-held', committed: reply.ok });
    return true;
  }
  return emit.call(this, event, reply, ...args);
};

await import('../../src/daemon.mjs');
