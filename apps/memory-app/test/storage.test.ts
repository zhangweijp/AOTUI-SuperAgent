import {spawnSync} from 'node:child_process';
import {copyFileSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import { afterEach,beforeEach,describe,expect,it } from 'vitest';
import Database from 'better-sqlite3';
import { fixture } from './fixture.js';
import { inputMemory,inputPatch,searchOptions } from '../src/model.js';
import { indexProfile } from '../src/storage/search.js';
import { MemoryRepository } from '../src/storage/repository.js';
import { residentStatic } from '../src/ui/presentation.js';
let f:ReturnType<typeof fixture>;
beforeEach(()=>{f=fixture();});
afterEach(()=>f.cleanup());
const add=(content='用户偏好 PostgreSQL',keywords=['PostgreSQL','用户偏好'])=>f.insert({reason:'Check SQLite persistence.',content,keywords});
const find=(query:string)=>f.repo.searchCandidates(searchOptions({query})).ids;

const legacyId='10000000-0000-0000-0000-000000000001', otherId='10000000-0000-0000-0000-000000000002';
function legacyStore(path:string){
  const db=new Database(path);
  db.exec(`CREATE TABLE memory_meta(singleton INTEGER PRIMARY KEY CHECK(singleton=1),space_id TEXT NOT NULL,index_profile TEXT NOT NULL);
CREATE TABLE memories(
 rowid INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, content TEXT NOT NULL CHECK(length(content)>0),
 keywords_json TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL CHECK(updated_at>=created_at),
 occurred_at INTEGER, sources_json TEXT, revision INTEGER NOT NULL DEFAULT 1 CHECK(revision>=1)
);
CREATE INDEX memory_created ON memories(created_at,id);
CREATE INDEX memory_updated ON memories(updated_at,id);
CREATE INDEX memory_occurred ON memories(occurred_at,id);
CREATE TABLE resident_memories(memory_rowid INTEGER PRIMARY KEY REFERENCES memories(rowid) ON DELETE CASCADE,position INTEGER NOT NULL UNIQUE CHECK(position>=1));
CREATE TABLE memory_keywords(keyword TEXT NOT NULL,memory_rowid INTEGER NOT NULL REFERENCES memories(rowid) ON DELETE CASCADE,PRIMARY KEY(keyword,memory_rowid));
CREATE INDEX memory_keywords_by_row ON memory_keywords(memory_rowid);
CREATE VIRTUAL TABLE memory_fts USING fts5(content,keywords,tokenize='unicode61');`);
  db.prepare('INSERT INTO memory_meta VALUES(1,?,?)').run('test',indexProfile);
  const insert=db.prepare('INSERT INTO memories VALUES(?,?,?,?,?,?,?,?,?)');
  insert.run(1,legacyId,'original journal','["legacy"]',100,120,110,'["original source"]',4);
  insert.run(2,otherId,'other material','["second"]',105,105,null,null,1);
  db.exec("INSERT INTO resident_memories VALUES(2,1),(1,2); INSERT INTO memory_keywords VALUES('legacy',1),('second',2);"+
    " INSERT INTO memory_fts(rowid,content,keywords) VALUES(1,'original journal','legacy'),(2,'other material','second');");
  db.pragma('user_version = 1');
  return db;
}

describe('SQLite persistence',()=>{
  it('S01 initializes metadata and rejects mismatched space',()=>{
    f.closeRepo();
    const db=new Database(f.config.dbPath);
    expect(db.pragma('user_version',{simple:true})).toBe(3);
    expect(db.prepare('SELECT space_id,index_profile FROM memory_meta').get()).toEqual({space_id:'test',index_profile:indexProfile});
    db.close();
    expect(()=>new (f.repo.constructor as typeof import('../src/storage/repository.js').MemoryRepository)({...f.config,spaceId:'other'})).toThrow(/space does not match/);
    f.reopen();
  });

  it('opens a real v1 store without inventing reasons or changing existing indexes',()=>{
    const dbPath=join(f.folder,'legacy.sqlite'), backup=join(f.folder,'v1-backup.sqlite');
    legacyStore(dbPath).close();
    copyFileSync(dbPath,backup);
    const original=readFileSync(backup), config={spaceId:'test',dbPath};
    expect(()=>new MemoryRepository({...config,spaceId:'wrong'})).toThrow(/space does not match/);
    expect(readFileSync(dbPath)).toEqual(original);
    const originalRecord={
      id:legacyId,content:'original journal',keywords:['legacy'],createdAt:100,updatedAt:120,occurredAt:110,sources:['original source'],revision:4,
    };
    const repo=new MemoryRepository(config,()=>300);
    try {
      expect(repo.get(legacyId)).toEqual(originalRecord);
      expect(repo.get(otherId)).not.toHaveProperty('reason');
      expect(repo.listResidentIds()).toEqual([otherId,legacyId]);
      expect(repo.residentRevision()).toBe(1);
      expect(repo.searchCandidates(searchOptions({query:'journal'})).ids).toEqual([legacyId]);
      expect(repo.searchCandidates(searchOptions({query:'legacy'})).ids).toEqual([legacyId]);
      const upgraded=repo.transaction(()=>repo.update(legacyId,4,{reason:'retention rationale'}));
      expect(upgraded).toEqual({...originalRecord,reason:'retention rationale',updatedAt:300,revision:5});
      expect(repo.transaction(()=>repo.update(legacyId,5,{reason:upgraded.reason!}))).toEqual(upgraded);
      expect(repo.searchCandidates(searchOptions({query:'retention'})).ids).toEqual([]);
      expect(repo.searchCandidates(searchOptions({query:'journal'})).ids).toEqual([legacyId]);
    } finally {repo.close();}
    const upgraded=new Database(dbPath,{readonly:true,fileMustExist:true});
    try {
      expect(upgraded.pragma('user_version',{simple:true})).toBe(3);
      expect(upgraded.prepare('SELECT index_profile FROM memory_meta').get()).toEqual({index_profile:indexProfile});
      expect(upgraded.pragma('foreign_key_check')).toEqual([]);
    } finally {upgraded.close();}
    const reopened=new MemoryRepository(config);
    try {expect(reopened.get(legacyId)?.reason).toBe('retention rationale');} finally {reopened.close();}
    // Exercise restoration from the inactive, untouched synthetic v1 backup.
    const restoredPath=join(f.folder,'restored.sqlite');
    copyFileSync(backup,restoredPath);
    expect(readFileSync(restoredPath)).toEqual(original);
    const restored=new MemoryRepository({...config,dbPath:restoredPath});
    try {
      expect(restored.get(legacyId)).toEqual(originalRecord);
      expect(restored.listResidentIds()).toEqual([otherId,legacyId]);
    } finally {restored.close();}
  });
  it.each([false,true])('preflights independent v2 Resident content before v3 migration (oversized=%s)',tooLarge=>{
    const dbPath=join(f.folder,'v2.sqlite'), config={spaceId:'test',dbPath};
    const db=legacyStore(dbPath);
    db.exec("ALTER TABLE memories ADD COLUMN reason TEXT CHECK(reason IS NULL OR (typeof(reason)='text' AND length(reason) BETWEEN 1 AND 512));");
    db.pragma('user_version = 2');
    db.prepare('UPDATE memories SET reason=? WHERE id=?').run('existing explanation',legacyId);
    if(tooLarge)db.prepare('UPDATE memories SET content=? WHERE id=?').run('x'.repeat(35000),legacyId);
    db.close();
    const before=readFileSync(dbPath);
    if(tooLarge){
      expect(()=>new MemoryRepository(config)).toThrow(/previous compatible build to unpin/);
      expect(readFileSync(dbPath)).toEqual(before);
      const retained=new Database(dbPath,{readonly:true,fileMustExist:true});
      try {
        expect(retained.pragma('user_version',{simple:true})).toBe(2);
        expect(retained.prepare('SELECT content,reason FROM memories WHERE id=?').get(legacyId))
          .toEqual({content:'x'.repeat(35000),reason:'existing explanation'});
      } finally {retained.close();}
      return;
    }
    const repo=new MemoryRepository(config);
    try {
      const snapshot=residentStatic(repo.residentRevision(),repo.residentFacts());
      expect(snapshot).toMatchObject({snapshotRevision:1,entries:[{key:'resident',version:1}]});
      expect(snapshot.entries[0]?.content).toContain('other material');
      expect(snapshot.entries[0]?.content).toContain('original journal');
      expect(snapshot.entries[0]?.content.indexOf('other material')).toBeLessThan(snapshot.entries[0]?.content.indexOf('original journal')!);
      expect(snapshot.entries[0]?.content).not.toContain('existing explanation');
      expect(repo.get(legacyId)?.reason).toBe('existing explanation');
      expect(repo.listResidentIds()).toEqual([otherId,legacyId]);
    } finally {repo.close();}
  });
  it('rolls back both ALTER and version if initialization fails, and refuses unknown versions',()=>{
    const dbPath=join(f.folder,'failed.sqlite'), config={spaceId:'test',dbPath};
    const db=legacyStore(dbPath);
    db.exec("UPDATE memory_meta SET index_profile='stale'; "+
      "CREATE TRIGGER injected BEFORE DELETE ON memory_keywords BEGIN SELECT RAISE(ABORT,'fixture failure'); END;");
    db.close();
    expect(()=>new MemoryRepository(config)).toThrow(/initialize memory storage/);
    const intact=new Database(dbPath,{fileMustExist:true});
    try {
      expect(intact.pragma('user_version',{simple:true})).toBe(1);
      expect((intact.pragma('table_info(memories)') as {name:string}[]).map(row=>row.name)).not.toContain('reason');
      expect(intact.prepare('SELECT revision FROM memories WHERE id=?').get(legacyId)).toEqual({revision:4});
      intact.pragma('user_version = 99');
    } finally {intact.close();}
    const before=readFileSync(dbPath);
    expect(()=>new MemoryRepository(config)).toThrow(/Unsupported memory schema/);
    expect(readFileSync(dbPath)).toEqual(before);
  });
  it('S02 retains exact content, source, stable ID, timestamps and batch order across reopen',()=>{
    const a=f.insert({reason:'Check SQLite persistence.',content:' 原文 \n😀',keywords:['A'],sources:['source'],occurredAt:-1});
    const b=add();
    f.reopen();
    expect(f.repo.get(a.id)).toEqual(a);
    expect(f.repo.getMany([b.id,a.id]).map(m=>m.id)).toEqual([b.id,a.id]);
    expect(f.repo.get('missing')).toBeUndefined();
  });
  it('S03 updates only supplied fields, clears optional fields and rejects stale revisions',()=>{
    const m=f.insert({reason:'Check SQLite persistence.',content:'旧内容',keywords:['oldcueunique'],occurredAt:10,sources:['s']});
    const n=f.repo.transaction(()=>f.repo.update(m.id,m.revision,{keywords:['newcueunique']}));
    expect(n.content).toBe(m.content);expect(n.sources).toEqual(['s']);
    expect(n.createdAt).toBe(m.createdAt);expect(n.revision).toBe(2);
    expect(find('newcueunique')).toContain(m.id);expect(find('oldcueunique')).not.toContain(m.id);
    expect(()=>f.repo.transaction(()=>f.repo.update(m.id,1,{content:'bad'}))).toThrow(/current memory/);
    expect(f.repo.transaction(()=>f.repo.update(m.id,2,{keywords:['newcueunique']}))).toEqual(n);
    const next=f.repo.transaction(()=>f.repo.update(m.id,2,{occurredAt:null,sources:null}));
    expect(next.occurredAt).toBeUndefined();expect(next.sources).toBeUndefined();
  });
  it('S04 deletes original, all indexes and resident relation; no resurrection after reopen',()=>{
    const a=add(),b=add('unrelated',['other']);
    f.repo.transaction(()=>{f.repo.addResident([a.id]);f.repo.delete(a.id,a.revision);});
    expect(find('PostgreSQL')).toEqual([]);
    f.closeRepo();const db=new Database(f.config.dbPath);
    for(const table of ['memories','memory_keywords','memory_fts'])expect((db.prepare('SELECT count(*) AS n FROM '+table).get() as {n:number}).n).toBe(1);
    expect(db.prepare('SELECT * FROM resident_memories').all()).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);db.close();
    f.reopen();expect(f.repo.get(a.id)).toBeUndefined();expect(f.repo.get(b.id)).toEqual(b);
  });
  it('S05 preserves resident ordering, deduplication and memory versions',()=>{
    const a=add(),b=add();f.repo.transaction(()=>f.repo.addResident([b.id,a.id,b.id]));
    expect(f.repo.listResidentIds()).toEqual([b.id,a.id]);
    f.repo.transaction(()=>f.repo.removeResident([b.id]));f.reopen();
    expect(f.repo.listResidentIds()).toEqual([a.id]);expect(f.repo.get(a.id)).toEqual(a);expect(f.repo.get(b.id)).toEqual(b);
  });
  it.each(['insert','update','delete','pin','unpin'] as const)('S06 rollback after %s',action=>{
    const a=add();if(action==='unpin')f.repo.transaction(()=>f.repo.addResident([a.id]));
    const before=f.repo.listResidentIds();
    expect(()=>f.repo.transaction(()=>{
      if(action==='insert')f.repo.insert({reason:'Check SQLite persistence.',content:'new',keywords:['rollback-token']});
      if(action==='update')f.repo.update(a.id,a.revision,{keywords:['rollback-token']});
      if(action==='delete')f.repo.delete(a.id,a.revision);
      if(action==='pin')f.repo.addResident([a.id]);
      if(action==='unpin')f.repo.removeResident([a.id]);
      throw new Error('injected');
    })).toThrow('injected');
    expect(f.repo.get(a.id)).toEqual(a);expect(find('PostgreSQL')).toEqual([a.id]);expect(find('rollback-token')).toEqual([]);expect(f.repo.listResidentIds()).toEqual(before);
  });
  it('S07 rebuilds derived indexes after profile change',()=>{
    const a=add(),b=add('第二条',['second']);
    f.repo.transaction(()=>f.repo.addResident([b.id,a.id]));f.closeRepo();
    const db=new Database(f.config.dbPath);
    db.exec("UPDATE memory_meta SET index_profile='old'; DELETE FROM memory_keywords; DELETE FROM memory_fts;");db.close();
    f.reopen();
    expect(find('PostgreSQL')).toEqual([a.id]);expect(find('second')).toEqual([b.id]);expect(f.repo.get(a.id)).toEqual(a);expect(f.repo.listResidentIds()).toEqual([b.id,a.id]);
  });
  it('S08 rejects invalid input and normalizes duplicate cues without changing raw content',()=>{
    expect(()=>inputMemory({content:'  ',reason:'Check invalid content.',keywords:['x']})).toThrow();
    expect(()=>inputMemory({content:'\ud800',reason:'Check invalid Unicode.',keywords:['x']})).toThrow();
    expect(()=>inputMemory({content:'x'.repeat(2001),reason:'Check content length.',keywords:['x']})).toThrow();
    expect(()=>inputPatch({createdAt:10})).toThrow();
    expect(()=>inputPatch({})).toThrow();
    expect(inputMemory({content:' raw ',reason:' reason ',keywords:['ＰＧ','pg','Pg']})).toEqual({content:' raw ',reason:' reason ',keywords:['ＰＧ']});
  });
  it('E04 rejects another live connection and releases lock on close',()=>{
    expect(()=>new (f.repo.constructor as typeof import('../src/storage/repository.js').MemoryRepository)(f.config)).toThrow(/live owner/);
    f.reopen();expect(f.repo.listResidentIds()).toEqual([]);
  },5000);

  it('E04b excludes a different OS process and releases ownership on process exit',()=>{
    const a=add();
    const moduleUrl=new URL('../dist/storage/repository.js',import.meta.url).href;
    const child=`import {MemoryRepository} from ${JSON.stringify(moduleUrl)};
      try {const r=new MemoryRepository(JSON.parse(process.argv[1]));
        console.log(r.get(process.argv[2])?.content ?? 'missing');
        process.exit(0);
      }catch(e){console.log(e.code);process.exit(3);}`;
    const run=()=>spawnSync(process.execPath,['--input-type=module','-e',child,JSON.stringify(f.config),a.id],{encoding:'utf8',timeout:10000});
    const busy=run();expect(busy.status).toBe(3);expect(busy.stdout.trim()).toBe('MEMORY_SPACE_BUSY');
    f.closeRepo();const free=run();expect(free.status).toBe(0);expect(free.stdout.trim()).toBe(a.content);
    f.reopen();expect(f.repo.get(a.id)).toEqual(a);
  },15000);
});
