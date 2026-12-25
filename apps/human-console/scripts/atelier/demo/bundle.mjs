import { build } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';
import { writeFile } from 'node:fs/promises';
const here=import.meta.dirname;
const dest=resolve(here,'../../../../../design/cat-atelier/next-superagent');
await build({configFile:false,define:{'process.env.NODE_ENV':'"production"'},plugins:[react()],build:{
  outDir:dest, emptyOutDir:false,copyPublicDir:false,
  lib:{entry:resolve(here,'choice.jsx'),formats:['iife'],name:'Choice',fileName:()=> 'choice.js',cssFileName:'choice'},
}});
for (const scheme of ['index','a','b','c']) await writeFile(resolve(dest,scheme+'.html'),`<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SuperAgent · 选择与创建</title>
<link rel="stylesheet" href="choice.css"></head><body data-scheme="${scheme}"><div id="root"></div><script src="choice.js"></script></body></html>`)
