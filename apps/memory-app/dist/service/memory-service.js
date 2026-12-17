import { randomUUID } from 'node:crypto';
import { MemoryError, fail, invalid, limits, object, inputMemory, inputPatch, searchOptions, disclosure, memoryId, memoryIds } from '../model.js';
import { residentStatic } from '../ui/presentation.js';
const durable = new Set(['write', 'update', 'forget', 'pin', 'unpin']);
const bytes = (x) => Buffer.byteLength(JSON.stringify(x));
export class MemoryService {
    repo;
    measure;
    state = { search: null, recalled: [], resident: [], nextMembership: 1 };
    constructor(repo, measure = (s) => bytes(s)) {
        this.repo = repo;
        this.measure = measure;
        for (const id of repo.listResidentIds())
            this.state.resident.push(this.item(this.state, id, 'content'));
        this.checkBudget(this.snapshot());
    }
    item(s, id, detail) {
        if (!Number.isSafeInteger(s.nextMembership + 1))
            fail('MEMORY_CAPACITY', 'Session membership limit reached.');
        return { id, detail, membership: s.nextMembership++ };
    }
    get(id) {
        const row = this.repo.get(id);
        if (!row)
            fail('MEMORY_UNAVAILABLE', 'Memory is unavailable.');
        return row;
    }
    nextAvailable(search) {
        return search.candidates.slice(search.cursor).some(id => this.repo.matches(id, search.options));
    }
    append(search) {
        let count = 0;
        while (search.cursor < search.candidates.length && count < search.options.limit) {
            const id = search.candidates[search.cursor++];
            if (!search.loadedIds.includes(id) && this.repo.matches(id, search.options)) {
                search.loadedIds.push(id);
                count++;
            }
        }
        return count;
    }
    collection(s, area) {
        const active = area === 'resident' ? s.resident : s.recalled;
        const entries = [], items = [];
        for (const item of active) {
            const m = this.get(item.id);
            entries.push({ id: m.id, content: m.content, ...(m.occurredAt === undefined ? {} : { occurredAt: m.occurredAt }), ...(area === 'resident' && item.detail !== 'full' ? { summaryKeywords: m.keywords.slice(0, 3) } : {}), ...(item.detail === 'full' ? { metadata: { keywords: m.keywords, createdAt: m.createdAt, updatedAt: m.updatedAt, ...(m.sources === undefined ? {} : { sources: m.sources }), ...(m.reason === undefined ? {} : { reason: m.reason }) } } : {}) });
            items.push({ id: m.id, membership: item.membership, revision: m.revision, detail: item.detail });
        }
        return { entries, evidence: { area, items } };
    }
    snapshot(s = this.state) {
        const resident = this.collection(s, 'resident'), recall = this.collection(s, 'recall');
        const vstatic = residentStatic(this.repo.residentRevision(), this.repo.residentFacts());
        if (!s.search)
            return { resident, recall, vstatic, search: null };
        const q = s.search, entries = [];
        for (const id of q.loadedIds) {
            const m = this.get(id), chars = Array.from(m.content), field = q.options.time?.field ?? (q.options.sort !== 'relevance' ? 'createdAt' : undefined);
            entries.push({ id, preview: chars.slice(0, limits.preview).join(''), clipped: chars.length > limits.preview, matchedKeywords: this.repo.matchedKeywords(m, q.options), ...(field === undefined ? {} : { relevantTime: { field, ...(m[field] === undefined ? {} : { value: m[field] }) } }), resident: s.resident.some(x => x.id === id), recalled: s.recalled.some(x => x.id === id), noLongerMatches: !this.repo.matches(id, q.options) });
        }
        const hasMore = this.nextAvailable(q);
        return { resident, recall, vstatic, search: { entries, options: q.options, hasMore, truncated: q.truncated, evidence: { generation: q.generation, pageVersion: q.pageVersion, hasMore, loadedCount: q.loadedIds.length } } };
    }
    checkBudget(s) {
        const resident = s.resident.entries.map(({ summaryKeywords, ...m }) => m);
        if (bytes(resident) > limits.residentFullBytes)
            fail('MEMORY_CAPACITY', 'Resident capacity exceeded; unpin or reduce disclosure first.');
        if (s.recall.entries.length > limits.recall || bytes(s.recall.entries) > limits.recallBytes)
            fail('MEMORY_CAPACITY', 'Recall capacity exceeded; close RecalledMemories or reduce disclosure first.');
        if (this.measure(s) > limits.frameBytes)
            fail('MEMORY_CAPACITY', 'Memory projection capacity exceeded; clear results or release memories first.');
    }
    searchEvidence(s, evidence) {
        if (!s.search || !evidence || !('generation' in evidence) || evidence.generation !== s.search.generation || evidence.pageVersion !== s.search.pageVersion)
            fail('MEMORY_SEARCH_STALE', 'Observe the current search before proceeding.');
        return s.search;
    }
    target(s, evidence, id, area, version = true, allowAbsent = false) {
        if (!evidence || !('area' in evidence) || (area !== undefined && area !== evidence.area))
            fail('MEMORY_TARGET_STALE', 'Use the currently adopted memory view.');
        const original = evidence.items.find(x => x.id === id);
        if (!original)
            fail('MEMORY_UNAVAILABLE', 'Memory is unavailable in this observation.');
        const own = evidence.area === 'resident' ? s.resident : s.recalled, other = evidence.area === 'resident' ? s.recalled : s.resident;
        const item = own.find(x => x.id === id);
        if (!item) {
            if (allowAbsent && !other.some(x => x.id === id))
                return undefined;
            fail('MEMORY_TARGET_STALE', 'Memory membership changed; observe the current view.');
        }
        if (item.membership !== original.membership || (version && this.get(id).revision !== original.revision))
            fail('MEMORY_TARGET_STALE', 'Memory changed; observe the current view.');
        return item;
    }
    changedSearch(s, id, deleted = false) {
        if (s.search?.candidates.includes(id)) {
            s.search.pageVersion++;
            if (deleted)
                s.search.loadedIds = s.search.loadedIds.filter(x => x !== id);
        }
    }
    apply(s, cmd, input, evidence) {
        switch (cmd) {
            case 'search': {
                const options = searchOptions(input), c = this.repo.searchCandidates(options);
                s.search = { generation: randomUUID(), pageVersion: 1, options: c.options, candidates: c.ids, cursor: 0, loadedIds: [], truncated: c.truncated };
                this.append(s.search);
                return { loadedCount: s.search.loadedIds.length, hasMore: this.nextAvailable(s.search), truncated: c.truncated };
            }
            case 'load_more': {
                object(input, []);
                const q = this.searchEvidence(s, evidence);
                if (!this.nextAvailable(q))
                    fail('MEMORY_NO_MORE', 'No more candidates in this search; narrow the query if results were capped.');
                const count = this.append(q);
                q.pageVersion++;
                return { addedCount: count, loadedCount: q.loadedIds.length, hasMore: this.nextAvailable(q), truncated: q.truncated };
            }
            case 'clear': {
                object(input, []);
                this.searchEvidence(s, evidence);
                s.search = null;
                return { cleared: true };
            }
            case 'read': {
                const o = object(input, ['ids', 'detail']), ids = memoryIds(o.ids), depth = disclosure(o.detail);
                if (!evidence)
                    fail('MEMORY_TARGET_STALE', 'Select memories from the current view.');
                if ('generation' in evidence) {
                    const search = this.searchEvidence(s, evidence);
                    if (ids.some(id => !search.loadedIds.includes(id)))
                        fail('MEMORY_UNAVAILABLE', 'Select loaded candidates from the current search.');
                    ids.forEach(id => this.get(id));
                }
                else {
                    ids.forEach(id => this.target(s, evidence, id, evidence.area));
                }
                const addedIds = [], changedIds = [], unchangedIds = [];
                for (const id of ids) {
                    const active = s.resident.find(x => x.id === id) ?? s.recalled.find(x => x.id === id);
                    if (active) {
                        if (depth !== undefined && active.detail !== depth) {
                            active.detail = depth;
                            changedIds.push(id);
                        }
                        else
                            unchangedIds.push(id);
                    }
                    else {
                        s.recalled.push(this.item(s, id, depth ?? 'content'));
                        addedIds.push(id);
                    }
                }
                return { addedIds, changedIds, unchangedIds };
            }
            case 'write': {
                const m = this.repo.insert(inputMemory(input));
                return { id: m.id, created: true };
            }
            case 'update': {
                const o = object(input, ['id', 'patch']), id = memoryId(o.id), patch = inputPatch(o.patch);
                this.target(s, evidence, id, undefined);
                const old = this.get(id), next = this.repo.update(id, old.revision, patch);
                if (old.revision !== next.revision)
                    this.changedSearch(s, id);
                return { id, changed: old.revision !== next.revision };
            }
            case 'close_recall': {
                object(input, []);
                if (!evidence || !('area' in evidence) || evidence.area !== 'recall')
                    fail('MEMORY_TARGET_STALE', 'Use the currently adopted memory view.');
                const observed = new Map(evidence.items.map(item => [item.id, item.membership]));
                if (s.recalled.some(item => observed.get(item.id) !== item.membership))
                    fail('MEMORY_TARGET_STALE', 'Recalled memories changed; observe the current view before closing.');
                const releasedIds = s.recalled.map(x => x.id);
                s.recalled = [];
                return { releasedIds, storageChanged: false };
            }
            case 'forget': {
                const id = memoryId(object(input, ['id']).id);
                this.target(s, evidence, id, undefined);
                this.repo.delete(id, this.get(id).revision);
                s.recalled = s.recalled.filter(x => x.id !== id);
                s.resident = s.resident.filter(x => x.id !== id);
                this.changedSearch(s, id, true);
                return { id, deleted: true };
            }
            case 'pin': {
                const ids = memoryIds(object(input, ['ids']).ids);
                const items = ids.map(id => this.target(s, evidence, id, 'recall'));
                this.repo.addResident(ids);
                s.recalled = s.recalled.filter(x => !ids.includes(x.id));
                for (const item of items)
                    s.resident.push(this.item(s, item.id, item.detail));
                return { pinnedIds: ids };
            }
            case 'unpin': {
                const o = object(input, ['ids', 'keepRecalled']), ids = memoryIds(o.ids);
                if (o.keepRecalled !== undefined && typeof o.keepRecalled !== 'boolean')
                    invalid('keepRecalled must be boolean.');
                const keep = o.keepRecalled !== false, items = ids.map(id => this.target(s, evidence, id, 'resident'));
                this.repo.removeResident(ids);
                s.resident = s.resident.filter(x => !ids.includes(x.id));
                if (keep)
                    for (const item of items)
                        s.recalled.push(this.item(s, item.id, item.detail));
                return { unpinnedIds: ids, keptRecalled: keep };
            }
        }
    }
    safePublish(publish, snapshot) {
        try {
            return publish(snapshot);
        }
        catch {
            return { ok: false, issue: 'PUBLICATION_THROWN' };
        }
    }
    prepare(cmd, input, evidence) {
        const next = structuredClone(this.state);
        const before = durable.has(cmd) && cmd !== 'write' ? JSON.stringify(this.repo.residentFacts()) : undefined;
        const receipt = this.apply(next, cmd, input, evidence);
        if (before !== undefined && before !== JSON.stringify(this.repo.residentFacts()))
            this.repo.advanceResidentRevision();
        const ids = this.repo.listResidentIds();
        if (ids.length !== next.resident.length || ids.some((id, i) => next.resident[i]?.id !== id))
            throw new Error('Resident membership mismatch.');
        const snapshot = this.snapshot(next);
        this.checkBudget(snapshot);
        return { next, receipt, snapshot };
    }
    execute(cmd, input, evidence, publish) {
        const isDurable = durable.has(cmd);
        let prepared;
        try {
            prepared = isDurable ? this.repo.transaction(() => this.prepare(cmd, input, evidence)) : this.prepare(cmd, input, evidence);
        }
        catch (e) {
            if (e instanceof MemoryError)
                return { success: false, error: { code: e.code, message: e.message } };
            // Unexpected SQLite/transport failures can be uncertain. Let Runtime classify
            // the thrown operation as unknown rather than reporting a false rollback.
            throw new Error('Memory operation could not be confirmed.');
        }
        if (isDurable)
            this.state = prepared.next;
        const result = this.safePublish(publish, prepared.snapshot);
        if (result.ok) {
            if (!isDurable)
                this.state = prepared.next;
            return { success: true, data: prepared.receipt };
        }
        let recovered;
        try {
            recovered = this.safePublish(publish, this.snapshot());
        }
        catch {
            recovered = { ok: false, issue: 'RECOVERY_SNAPSHOT_FAILED' };
        }
        const data = { projection: recovered.ok ? 'recovered' : 'failed', issue: result.issue };
        if (isDurable)
            return { success: true, data: { ...prepared.receipt, ...data } };
        return { success: false, error: { code: 'MEMORY_PROJECTION_FAILED', message: 'The requested disclosure was not installed. Observe the current state.' }, data };
    }
}
