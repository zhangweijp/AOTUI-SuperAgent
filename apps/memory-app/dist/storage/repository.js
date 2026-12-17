import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { MemoryError, fail, normalize, limits } from '../model.js';
import { ddl, reasonColumn, residentRevisionColumn } from './schema.js';
import { residentStatic } from '../ui/presentation.js';
import { fuse, indexProfile, indexText, matchedKeywords, queryPlan, searchFilter, timeOrder } from './search.js';
const record = (r) => ({ id: r.id, content: r.content, keywords: JSON.parse(r.keywords_json), createdAt: r.created_at, updatedAt: r.updated_at, revision: r.revision, ...(r.reason === null ? {} : { reason: r.reason }), ...(r.occurred_at === null ? {} : { occurredAt: r.occurred_at }), ...(r.sources_json === null ? {} : { sources: JSON.parse(r.sources_json) }) });
export class MemoryRepository {
    clock;
    db;
    constructor(config, clock = Date.now) {
        this.clock = clock;
        if (!isAbsolute(config.dbPath))
            fail('MEMORY_INVALID_INPUT', 'Memory database path must be absolute.');
        mkdirSync(dirname(config.dbPath), { recursive: true, mode: 0o700 });
        const existed = existsSync(config.dbPath);
        this.db = new Database(config.dbPath, { timeout: 1000 });
        try {
            if (!existed)
                chmodSync(config.dbPath, 0o600);
            this.db.pragma('foreign_keys = ON');
            this.db.pragma('locking_mode = EXCLUSIVE');
            this.db.exec('BEGIN EXCLUSIVE; COMMIT;');
            if (this.db.pragma('journal_mode', { simple: true }) !== 'delete')
                fail('MEMORY_STORAGE_ERROR', 'Unsupported journal mode; migrate offline.');
            this.db.pragma('synchronous = FULL');
            this.transaction(() => {
                const version = this.db.pragma('user_version', { simple: true });
                if (version === 0) {
                    const tables = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'").all();
                    if (tables.length)
                        fail('MEMORY_STORAGE_ERROR', 'Unrecognized memory database.');
                    this.db.exec(ddl);
                    this.db.prepare('INSERT INTO memory_meta(singleton,space_id,index_profile) VALUES(1,?,?)').run(config.spaceId, indexProfile);
                    this.db.pragma('user_version = 3');
                }
                else if (version !== 1 && version !== 2 && version !== 3)
                    fail('MEMORY_STORAGE_ERROR', 'Unsupported memory schema.');
                const meta = this.db.prepare('SELECT space_id,index_profile FROM memory_meta WHERE singleton=1').get();
                if (!meta || meta.space_id !== config.spaceId)
                    fail('MEMORY_UNAVAILABLE', 'Memory space does not match trusted configuration.');
                if (version === 1) {
                    const columns = this.db.pragma('table_info(memories)').map(({ name }) => name).join(',');
                    if (columns !== 'rowid,id,content,keywords_json,created_at,updated_at,occurred_at,sources_json,revision')
                        fail('MEMORY_STORAGE_ERROR', 'Unrecognized version 1 memory layout.');
                    this.db.exec('ALTER TABLE memories ADD COLUMN ' + reasonColumn);
                    this.db.pragma('user_version = 2');
                }
                if (version === 1 || version === 2) {
                    this.db.prepare('SELECT reason FROM memories LIMIT 0');
                    try {
                        residentStatic(1, this.residentFacts());
                    }
                    catch (e) {
                        if (e instanceof MemoryError && e.code === 'MEMORY_CAPACITY')
                            fail('MEMORY_CAPACITY', 'The prior Resident collection exceeds capacity. Use the previous compatible build to unpin memories before upgrading.');
                        throw e;
                    }
                    this.db.exec('ALTER TABLE memory_meta ADD COLUMN ' + residentRevisionColumn);
                    this.db.pragma('user_version = 3');
                }
                this.residentRevision();
                if (meta.index_profile !== indexProfile) {
                    this.db.exec('DELETE FROM memory_keywords; DELETE FROM memory_fts');
                    const batch = this.db.prepare('SELECT * FROM memories WHERE rowid>? ORDER BY rowid LIMIT 100');
                    let last = 0;
                    while (true) {
                        const rows = batch.all(last);
                        if (!rows.length)
                            break;
                        for (const row of rows)
                            this.index(row.rowid, record(row));
                        last = rows[rows.length - 1].rowid;
                    }
                    this.db.prepare('UPDATE memory_meta SET index_profile=? WHERE singleton=1').run(indexProfile);
                }
            });
        }
        catch (e) {
            this.db.close();
            if (e instanceof MemoryError)
                throw e;
            const code = e.code;
            if (code === 'SQLITE_BUSY' || code === 'SQLITE_LOCKED')
                fail('MEMORY_SPACE_BUSY', 'Memory space already has a live owner.');
            fail('MEMORY_STORAGE_ERROR', 'Unable to initialize memory storage.');
        }
    }
    transaction(fn) { return this.db.transaction(fn)(); }
    requireTransaction() { if (!this.db.inTransaction)
        throw new Error('Memory mutation requires a transaction.'); }
    row(id) { return this.db.prepare('SELECT * FROM memories WHERE id=?').get(id); }
    get(id) { const r = this.row(id); return r ? record(r) : undefined; }
    getMany(ids) { return ids.flatMap(id => { const r = this.get(id); return r ? [r] : []; }); }
    index(rowid, m) {
        const insert = this.db.prepare('INSERT INTO memory_keywords(keyword,memory_rowid) VALUES(?,?)');
        for (const k of new Set(m.keywords.map(normalize)))
            insert.run(k, rowid);
        this.db.prepare('INSERT INTO memory_fts(rowid,content,keywords) VALUES(?,?,?)').run(rowid, indexText(m.content), m.keywords.map(indexText).join(' '));
    }
    unindex(rowid) {
        this.db.prepare('DELETE FROM memory_keywords WHERE memory_rowid=?').run(rowid);
        this.db.prepare('DELETE FROM memory_fts WHERE rowid=?').run(rowid);
    }
    insert(input) {
        this.requireTransaction();
        const id = randomUUID(), time = this.clock();
        const result = this.db.prepare('INSERT INTO memories(id,content,keywords_json,created_at,updated_at,occurred_at,sources_json,reason) VALUES(?,?,?,?,?,?,?,?)').run(id, input.content, JSON.stringify(input.keywords), time, time, input.occurredAt ?? null, input.sources === undefined ? null : JSON.stringify(input.sources), input.reason);
        this.index(Number(result.lastInsertRowid), input);
        return this.get(id);
    }
    checkedRow(id, expectedRevision) {
        const r = this.row(id);
        if (!r)
            fail('MEMORY_UNAVAILABLE', 'Memory is unavailable.');
        if (r.revision !== expectedRevision)
            fail('MEMORY_TARGET_STALE', 'Read the current memory before changing it.');
        return r;
    }
    update(id, expectedRevision, patch) {
        this.requireTransaction();
        const r = this.checkedRow(id, expectedRevision);
        const c = patch.content ?? r.content, k = patch.keywords === undefined ? r.keywords_json : JSON.stringify(patch.keywords);
        const o = patch.occurredAt === undefined ? r.occurred_at : patch.occurredAt;
        const s = patch.sources === undefined ? r.sources_json : patch.sources === null ? null : JSON.stringify(patch.sources);
        const why = patch.reason ?? r.reason;
        if (c === r.content && k === r.keywords_json && o === r.occurred_at && s === r.sources_json && why === r.reason)
            return record(r);
        const result = this.db.prepare('UPDATE memories SET content=?,keywords_json=?,occurred_at=?,sources_json=?,reason=?,updated_at=?,revision=revision+1 WHERE id=? AND revision=?').run(c, k, o, s, why, Math.max(this.clock(), r.updated_at), id, expectedRevision);
        if (result.changes !== 1)
            fail('MEMORY_TARGET_STALE', 'Memory changed.');
        const next = this.get(id);
        if (c !== r.content || k !== r.keywords_json) {
            this.unindex(r.rowid);
            this.index(r.rowid, next);
        }
        return next;
    }
    delete(id, expectedRevision) {
        this.requireTransaction();
        const r = this.checkedRow(id, expectedRevision);
        this.unindex(r.rowid);
        const result = this.db.prepare('DELETE FROM memories WHERE id=? AND revision=?').run(id, expectedRevision);
        if (result.changes !== 1)
            fail('MEMORY_TARGET_STALE', 'Memory changed.');
    }
    residentFacts() {
        const rows = this.db.prepare('SELECT m.id,m.content,m.occurred_at FROM resident_memories r JOIN memories m ON m.rowid=r.memory_rowid ORDER BY r.position LIMIT ?')
            .all(limits.resident + 1);
        return rows.map(m => ({ id: m.id, content: m.content, ...(m.occurred_at === null ? {} : { occurredAt: m.occurred_at }) }));
    }
    residentRevision() {
        const revision = this.db.prepare('SELECT resident_revision FROM memory_meta WHERE singleton=1').pluck().get();
        if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 1)
            fail('MEMORY_STORAGE_ERROR', 'Invalid Resident revision.');
        return revision;
    }
    advanceResidentRevision() {
        this.requireTransaction();
        const current = this.residentRevision();
        if (current === Number.MAX_SAFE_INTEGER)
            fail('MEMORY_CAPACITY', 'Resident revision is exhausted.');
        this.db.prepare('UPDATE memory_meta SET resident_revision=? WHERE singleton=1').run(current + 1);
    }
    listResidentIds() { return this.db.prepare('SELECT m.id FROM resident_memories r JOIN memories m ON m.rowid=r.memory_rowid ORDER BY r.position').all().map(r => r.id); }
    addResident(ids) {
        this.requireTransaction();
        let pos = this.db.prepare('SELECT COALESCE(MAX(position),0) AS n FROM resident_memories').get().n;
        const stmt = this.db.prepare('INSERT INTO resident_memories(memory_rowid,position) VALUES(?,?) ON CONFLICT(memory_rowid) DO NOTHING');
        for (const id of ids) {
            const r = this.row(id);
            if (!r)
                fail('MEMORY_UNAVAILABLE', 'Memory is unavailable.');
            if (!Number.isSafeInteger(pos + 1))
                fail('MEMORY_CAPACITY', 'Resident ordering exhausted.');
            if (stmt.run(r.rowid, pos + 1).changes)
                pos++;
        }
    }
    removeResident(ids) { this.requireTransaction(); const stmt = this.db.prepare('DELETE FROM resident_memories WHERE memory_rowid=(SELECT rowid FROM memories WHERE id=?)'); for (const id of ids)
        stmt.run(id); }
    matchedKeywords(m, options) { return matchedKeywords(m.keywords, options.query); }
    where(options, id) {
        const time = searchFilter(options), p = queryPlan(options.query);
        const conditions = [], params = [];
        if (options.query) {
            if (p.cues.length) {
                conditions.push('EXISTS (SELECT 1 FROM memory_keywords k WHERE k.memory_rowid=m.rowid AND k.keyword IN (' + p.cues.map(() => '?').join(',') + '))');
                params.push(...p.cues);
            }
            if (p.match) {
                conditions.push('m.rowid IN (SELECT rowid FROM memory_fts WHERE memory_fts MATCH ?)');
                params.push(p.match);
            }
        }
        let sql = options.query ? ' WHERE (' + (conditions.join(' OR ') || '0') + ')' : ' WHERE 1';
        sql += time.sql;
        params.push(...time.params);
        if (id !== undefined) {
            sql += ' AND m.id=?';
            params.push(id);
        }
        return { sql, params };
    }
    matches(id, options) {
        const w = this.where(options, id);
        return !!this.db.prepare('SELECT 1 FROM memories m' + w.sql + ' LIMIT 1').get(...w.params);
    }
    searchCandidates(options) {
        const cap = limits.candidates, n = cap + 1, p = queryPlan(options.query), t = searchFilter(options);
        let ids, truncated;
        if (options.sort !== 'relevance') {
            const w = this.where(options);
            ids = this.db.prepare('SELECT m.id FROM memories m' + w.sql + ' ORDER BY ' + timeOrder(options) + ' LIMIT ?').all(...w.params, n).map(r => r.id);
            truncated = ids.length > cap;
        }
        else {
            const exact = p.cues.length ? this.db.prepare('SELECT m.id, MAX(CASE WHEN k.keyword=? THEN 1 ELSE 0 END) full_hit, COUNT(DISTINCT k.keyword) cue_count FROM memory_keywords k JOIN memories m ON m.rowid=k.memory_rowid WHERE k.keyword IN (' + p.cues.map(() => '?').join(',') + ')' + t.sql + ' GROUP BY m.id ORDER BY full_hit DESC,cue_count DESC,m.id ASC LIMIT ?').all(p.full, ...p.cues, ...t.params, n).map(r => r.id) : [];
            const fts = p.match ? this.db.prepare('SELECT m.id,bm25(memory_fts,1.0,3.0) score FROM memory_fts JOIN memories m ON m.rowid=memory_fts.rowid WHERE memory_fts MATCH ?' + t.sql + ' ORDER BY score ASC,m.id ASC LIMIT ?').all(p.match, ...t.params, n).map(r => r.id) : [];
            ids = fuse(exact, fts);
            truncated = exact.length > cap || fts.length > cap || ids.length > cap;
        }
        return { ids: ids.slice(0, cap), truncated, options };
    }
    close() { this.db.close(); }
}
