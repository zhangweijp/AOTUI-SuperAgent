import { Worker } from 'node:worker_threads';

const flag = process.argv.indexOf('--staffing-fixture');
const [, mode] = process.argv.splice(flag, 2);
const awaited = new WeakMap();
const staffingWrites = new WeakMap();
const held = [];
const post = Worker.prototype.postMessage;
const emit = Worker.prototype.emit;
Worker.prototype.postMessage = function (request, ...args) {
  if (request?.args?.[1]?.operationKey?.startsWith('autonomous-staffing:')) {
    const registering = request.method === 'addEmployeeToPosition';
    const publishing = request.method === 'publishStaffingRegistration';
    if ((registering && mode === 'before-write') || (publishing && mode === 'before-publish')) {
      process.send({ type: 'office-staffing-write-held' });
      return;
    }
    if (registering && mode === 'legacy-after-write') {
      // Reproduce the old Office transaction shape before it recorded an availability hold.
      delete request.args[1].deferAvailability;
    }
    if ((registering && ['after-write', 'legacy-after-write'].includes(mode)) || (publishing && mode === 'after-publish')) {
      staffingWrites.set(this, request.id);
    }
  }
  if ((mode === 'authority' || mode === 'last-quota') && request?.method === 'readStaffingAuthority') {
    if (!awaited.has(this)) awaited.set(this, new Set());
    awaited.get(this).add(request.id);
  }
  return post.call(this, request, ...args);
};
Worker.prototype.emit = function (event, reply, ...args) {
  if (event === 'message' && reply?.ok && staffingWrites.get(this) === reply.id) {
    staffingWrites.delete(this);
    process.send({ type: 'office-staffing-write-held' });
    return true;
  }
  if (event === 'message' && awaited.get(this)?.delete(reply?.id)) {
    held.push(() => emit.call(this, event, reply, ...args));
    if (mode === 'authority' || held.length === 2) {
      process.send({ type: 'office-staffing-authority-held', approved: reply.ok, count: held.length });
    }
    return true;
  }
  return emit.call(this, event, reply, ...args);
};
process.on('message', message => {
  if (message?.type !== 'release-staffing-authority') return;
  for (const release of held.splice(0)) release();
});

await import('../../src/daemon.mjs');
