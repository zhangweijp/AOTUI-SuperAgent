import Database from 'better-sqlite3';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {expect,it} from 'vitest';
import {OfficeDb} from '../dist/service/database.js';

function inspect(path: string) {
  const db=new Database(path,{readonly:true,fileMustExist:true});
  try {
    const has=(table:string,column:string)=>Boolean(db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get(table,column));
    return {
      version:db.pragma('user_version',{simple:true}),
      held:has('tasks','held'),position:has('employees','position_brief'),company:has('knowledge','company_version'),
      foreignKeys:db.pragma('foreign_key_check'),
    };
  } finally {db.close();}
}

it('acquires independent Office columns only inside commit and never erases an older enabled domain',async()=>{
  const root=await mkdtemp(join(tmpdir(),'aotui-office-capability-columns-'));
  const core=join(root,'core.sqlite'), knowledge=join(root,'knowledge.sqlite');
  const blank={held:false,position:false,company:false,foreignKeys:[]};
  let db:OfficeDb|undefined;
  function start(path:string,calendar=false,sops=false,channels=false) {
    db?.close();db=undefined;
    return db=new OfficeDb(path,Date.now,calendar,sops,channels);
  }
  try {
    let current=start(core);
    expect(inspect(core)).toEqual({...blank,version:5});
    expect(()=>current.ensureTaskHold()).toThrow();
    expect(()=>current.write(()=>{
      current.ensureTaskHold();
      throw new Error('synthetic abort');
    })).toThrow('synthetic abort');
    expect(inspect(core)).toEqual({...blank,version:5});
    current.write(()=>current.ensureTaskHold());
    expect(inspect(core)).toEqual({...blank,version:11,held:true});
    current=start(core);
    current.write(()=>current.seedPositionBrief('no data required','unbound','synthetic'));
    expect(inspect(core)).toEqual({...blank,version:11,held:true,position:true});
    expect(()=>current.write(()=>current.ensureCompanyKnowledge())).toThrow();
    expect(inspect(core)).toEqual({...blank,version:11,held:true,position:true});

    current=start(knowledge,false,true);
    expect(inspect(knowledge)).toEqual({...blank,version:8});
    expect(current.hasCompanyKnowledge()).toBe(false);
    expect(()=>current.write(()=>{
      current.ensureCompanyKnowledge();
      throw new Error('synthetic refused final receipt');
    })).toThrow('synthetic refused final receipt');
    expect(inspect(knowledge)).toEqual({...blank,version:8});
    current.write(()=>current.ensureCompanyKnowledge());
    expect(inspect(knowledge)).toEqual({...blank,version:12,company:true});
    expect(()=>start(knowledge)).toThrow(/unsupported|startup configuration/);
    current=start(knowledge,true,true,true);
    current.write(()=>current.ensureTaskHold());
    expect(inspect(knowledge)).toEqual({...blank,version:12,company:true,held:true});
    current=start(knowledge,true,true,true);
    expect(current.hasCompanyKnowledge()).toBe(true);
    expect(()=>start(knowledge,false,true,true)).toThrow(/startup configuration/);
  } finally {db?.close();await rm(root,{recursive:true,force:true});}
});
