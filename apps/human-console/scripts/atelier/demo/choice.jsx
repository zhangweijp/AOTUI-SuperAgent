import React, {useState,useRef,useEffect,useLayoutEffect} from 'react'
import {createRoot} from 'react-dom/client'
import {Settings, Plus, ArrowRight, ChevronLeft, ChevronRight, Shirt, Dices, Sun, Moon, Check, X, Maximize2, Minimize2, Cat, ArrowLeft} from 'lucide-react'
import {AtelierWebGL2Renderer,EYE_PRESETS} from '../../../src/renderer/components/wardrobe/compositor/compositor.js'
import {CAT_BREEDS as breeds, CAT_EYES as eyes, CAT_BADGE_BGS as bgs,getBreedById,getBadgeBgById,getEyeById} from '../../../src/renderer/components/pixel-cat/catalog'
import {rerollCat,chooseCatSex,defaultCatRecipeForAgent} from '../../../src/renderer/components/pixel-cat/deterministic'
import {selectedGarment,wardrobe} from '../../../src/renderer/contracts/wardrobe'
import './choice.css'
const thumbs=import.meta.glob('../../../src/renderer/assets/wardrobe/*/{portrait,look}.png',{eager:true,import:'default',query:'?inline'})
const pic=(id,name)=>thumbs['../../../src/renderer/assets/wardrobe/'+id+'/'+name+'.png']
const cache=new Map(),waiting=new Map()
window.placeCat=(id,url)=>waiting.get(id)?.(url)
function picture(id,head){
  const key=id+head
  if(!cache.has(key))cache.set(key,new Promise((res,rej)=>{
    function decode(url){
      const img=new Image()
      img.onload=()=>res(img)
      img.onerror=rej
      img.src=url
    }
    if(head)return decode(pic(id,'portrait'))
    waiting.set(id,decode)
    const tag=document.createElement('script')
    tag.src='./plates/'+id+'.js'
    tag.onerror=rej
    document.head.appendChild(tag)
  }))
  return cache.get(key)
}
const renderers={}
function draw(dest,source,breedId,eyeId,head){
  const size=head?320:1080
  if(!renderers[size]){
    const c=document.createElement('canvas')
    c.width=c.height=size
    renderers[size]=new AtelierWebGL2Renderer(c)
  }
  const gl=renderers[size]
  const {left,right}=EYE_PRESETS.find(e=>e.id===eyeId)
  gl.renderFrame({video:source,breedId,eyeLeft:left,eyeRight:right})
  const ctx=dest.getContext('2d')
  ctx.clearRect(0,0,dest.width,dest.height)
  ctx.imageSmoothingQuality='high'
  ctx.drawImage(gl.canvas,0,0,dest.width,dest.height)
}
function Actor({r,head=false,px=0}){
 const node=useRef(),id=selectedGarment(r).id,size=px?px*2:head?320:1080
 const [bad,setBad]=useState(false)
 useLayoutEffect(()=>{
   let active=true
   const target=node.current
   delete target.dataset.done
   picture(id,head).then(img=>{
     if(!active)return
     draw(target,img,r.breedId,r.eyeId,head)
     target.dataset.done=id
   }).catch(()=>{if(active)setBad(true)})
   return ()=>{active=false}
 },[id,r.breedId,r.eyeId,head,size])
 return <span className={head?'face':'actor'} style={head?{background:getBadgeBgById(r.badgeBg).hex,...px?{width:px,height:px}:{}}:{}}>
   <canvas ref={node} width={size} height={size} aria-label={getBreedById(r.breedId).name+' '+selectedGarment(r).name}/>
   {bad&&<small role="alert">图像未载入，请使用支持 WebGL2 的浏览器</small>}
 </span>
}
function sample(name,body,breedId,wardrobeId,eyeId,badgeBg){
 return {...chooseCatSex(defaultCatRecipeForAgent(name),body),name,breedId,wardrobeId,eyeId,badgeBg,bodyTypeLocked:undefined}
}
const initial=[
 sample('云墨','male','calico_lucky','tang','odd_blue_gold','warm_cream'),
 sample('青黛','female','ragdoll_blue','in-nivi','sapphire','sky_mist'),
 sample('琥珀','male','ginger_tabby','ming','emerald','mint_dew'),
 sample('茉莉','female','white_odd_eye','it-florence','odd_blue_gold','blush_petal'),
 sample('阿栗','male','dragon_li','sc-highland','amber','butter_sun'),
]
const choices=['A  名册','B  同台','C  特写']
function Landscape(){
 return <svg className="hills" viewBox="0 0 1200 560" preserveAspectRatio="none" aria-hidden="true">
 <path fill="currentColor" opacity=".23" d="M0 208Q80 242 124 297T300 341Q414 348 469 393Q631 426 863 342Q908 340 979 288Q1055 212 1104 243Q1154 258 1200 226V447H0Z"/>
 <path fill="currentColor" opacity=".38" d="M0 280Q37 272 113 310T210 329Q305 310 363 355Q451 401 602 398T832 375Q929 350 1031 314T1200 290V441H0Z"/>
 <path fill="currentColor" opacity=".43" d="M0 317Q84 368 143 366T302 380Q507 415 709 407Q984 386 1075 344T1200 326V447H0Z"/>
 <path fill="var(--paper)" d="M0 409Q272 434 542 422T1200 414V560H0Z"/>
 <g stroke="var(--muted)" opacity=".43" fill="none" strokeWidth="1.5" strokeLinecap="round">
 <path d="M193 149q8 -2 15 4q3 -7 12 -10 M227 128q6 -1 10 4q3 -5 9 -6 M915 181q5 -4 12 1q4 -6 12 -5"/>
 </g></svg>
}
function Studio({r,setR}){
 const [tab,setTab]=useState(0)
 const update=props=>setR({...r,...props})
 return <div className="studio">
   <div className="seg">{['品种','套装','颜色'].map((t,i)=><button key={t} aria-pressed={tab===i} onClick={()=>setTab(i)}>{t}</button>)}</div>
   <div className="scroll" key={tab}>
   {tab===0&&<>
     <h4>性别</h4>
     <div className="sex"><div className="seg">
     {[[null,'不限'],['male','♂ 公猫'],['female','♀ 母猫']].map(([id,t])=><button key={t} aria-pressed={(r.bodyTypeLocked?r.bodyType:null)===id} onClick={()=>setR(chooseCatSex(r,id))}>{t}</button>)}
     </div><small>{r.bodyTypeLocked?'随机时保留性别':r.bodyType==='male'?'当前为公猫':'当前为母猫'}</small></div>
     <h4>品种</h4>
     <div className="grid breeds">{breeds.map(({id,name})=><button key={id} aria-pressed={r.breedId===id} onClick={()=>update({breedId:id})}><Actor r={{...r,breedId:id}} head px={40}/>{name}</button>)}</div>
   </>}
   {tab===1&&<><h4>可选套装</h4><div className="grid attire">{wardrobe[r.bodyType].map(o=><button key={o.id} title={o.style} aria-pressed={selectedGarment(r).id===o.id} onClick={()=>update({wardrobeId:o.id})}><img src={pic(o.id,'look')} alt=""/>{o.name}</button>)}</div></>}
   {tab===2&&<>
     <div className="eye-preview"><Actor head r={r} px={108}/><div><b>{getEyeById(r.eyeId).name}</b><small>头像底色 · {getBadgeBgById(r.badgeBg).name}</small></div></div>
     <h4>眼睛颜色</h4>
     <div className="grid eyes">{eyes.map(o=><button key={o.id} aria-pressed={r.eyeId===o.id} onClick={()=>update({eyeId:o.id})}><i style={{background:'linear-gradient(90deg,'+o.swatchLeft+' 50%,'+o.swatchRight+' 50%)'}}/>{o.name}</button>)}</div>
     <h4>头像底色</h4>
     <div className="swatches">{bgs.map(o=><button key={o.id} title={o.name} aria-label={o.name} style={{background:o.hex}} aria-pressed={r.badgeBg===o.id} onClick={()=>update({badgeBg:o.id})}/>)}</div>
   </>}
   </div>
 </div>
}
function App(){
 const [layout,L]=useState(Math.max(0,['a','b','c'].indexOf(location.hash.slice(1,2)||document.body.dataset.scheme)))
 const [people,P]=useState(initial),[index,I]=useState(0),[draft,D]=useState(null)
 const [dark,T]=useState(false),[focus,F]=useState(false),[dialog,S]=useState(''),[fresh,N]=useState(false)
 const r=draft||people[index],count=people.length,step=delta=>I((index+delta+count)%count)
 const edit=!!draft, row=layout===1&&!edit,detail=layout===2
 const full=()=>F(!focus)
 function start(add){
   N(add)
   D(add?sample('','female','white_odd_eye','uz-bukhara','odd_blue_gold','lavender_haze'):r)
 }
 function finish(){
   const next={...draft,name:draft.name.trim()}
   if(fresh){P([...people,next]);I(count)}else P(people.map((p,i)=>index===i?next:p))
   D(null)
 }
 useEffect(()=>{
   const key=e=>{
     if(e.key==='Escape'){
       if(dialog)S('')
       else if(focus)F(false)
       else if(edit)D(null)
     }
     if(edit||dialog||focus||e.target.tagName==='INPUT')return
     if(e.key==='ArrowRight')step(1)
     if(e.key==='ArrowLeft')step(-1)
   }
   window.addEventListener('keydown',key)
   return ()=>window.removeEventListener('keydown',key)
 })
 const mark=<div className="brand"><Cat size={24} strokeWidth={1.8}/>SuperAgent</div>
 const settings=<button className="plain" onClick={()=>S('设置')}><Settings/>设置</button>
 const create=<button className="plain create" aria-label="创建 SuperAgent" onClick={()=>start(true)}><Plus/>创建 SuperAgent</button>
 const list=vertical=><div className={vertical?'roster':'strip'}>{people.map((p,i)=>
   <button key={i} onClick={()=>I(i)} title={p.name} aria-label={p.name} aria-pressed={index===i}>
    <Actor head r={p} px={vertical?46:44}/>
    {vertical&&<><span><b>{p.name}</b><small>{getBreedById(p.breedId).name}</small></span>{index===i&&<Check/>}</>}
   </button>)}</div>
 const actions=<div className="actions"><button className="plain" onClick={()=>start(false)}><Shirt/>换装</button><button className="primary" onClick={()=>S('进入工作台')}>进入工作台<ArrowRight/></button></div>
 const title=<div className="name"><h1>{r.name||'新伙伴'}</h1><small>{getBreedById(r.breedId).name}　·　{selectedGarment(r).name}</small></div>
 const arrows=<><button className="prev" aria-label="上一位" onClick={()=>step(-1)}><ChevronLeft/></button><button className="next" aria-label="下一位" onClick={()=>step(1)}><ChevronRight/></button></>
 const figure=<button className="figure" onClick={full} aria-label="放大形象"><Actor key={selectedGarment(r).id} r={r}/></button>
 const editor=edit&&<aside className="editor">
   <div className="edit-title"><button className="plain" onClick={()=>D(null)}><ArrowLeft/>返回</button><h2>{fresh?'创建 SuperAgent':'编辑形象'}</h2></div>
   <label className="field">名字<input value={r.name} maxLength={18} onChange={e=>D({...r,name:e.target.value})} placeholder="给你的 SuperAgent 起个名字"/></label>
   <Studio r={draft} setR={D}/>
   <footer><button className="plain" onClick={()=>D({...rerollCat(r),name:r.name})}><Dices/>随机摇猫</button><button disabled={!r.name.trim()} className="primary" onClick={finish}><Check/>{fresh?'加入名册':'保存形象'}</button></footer>
 </aside>
 return <div data-dark={dark} data-layout={layout} className={'shell '+(edit?'editing ':'')+(focus?'focused':'')}>
  <div className="top">{mark}<div className="seg schemes">{choices.map((label,i)=><button key={i} aria-pressed={layout===i} onClick={()=>{L(i);history.replaceState(null,'','#'+'abc'[i])}}>{label}</button>)}</div>
    <div className="tools">{!edit&&layout!==0&&create}{settings}<button className="mode" aria-label="切换明暗" onClick={()=>T(!dark)}>{dark?<Sun/>:<Moon/>}</button></div>
  </div>
  <main>
    {layout===0&&!edit&&<aside className="glass"><h2>选择你的 SuperAgent</h2>{list(true)}{create}</aside>}
    {layout===0&&editor}
    <section className="stage">
      <div className="stage-title">{edit?<><h2>{r.name||'新伙伴'}</h2><small>{getBreedById(r.breedId).name} · {selectedGarment(r).name}</small></>:layout!==0?<h2>选择你的 SuperAgent</h2>:title}</div>
      <button className="expand" aria-label="全屏查看" onClick={full}><Maximize2/></button>
      {layout===0&&<Landscape/>}
      {row?<div className="ensemble">
        {[-1,0,1].map(k=>{
          const i=(index+k+count)%count,p=people[i]
          return <button key={i} className={k===0?'center':'side'} onClick={()=>k===0?full():I(i)} aria-label={p.name}><Actor r={p}/><b>{p.name}</b></button>
        })}{arrows}
      </div>:<div className="solo">
       {detail&&<div className="detail"><Actor head r={r}/>{edit?<small>{getEyeById(r.eyeId).name} · {getBadgeBgById(r.badgeBg).name}</small>:title}{!edit&&list(false)}{!edit&&actions}</div>}
       {figure}
       {!edit&&!detail&&arrows}
      </div>}
      {!edit&&!detail&&<footer>{row&&list(false)}{actions}</footer>}
      {edit&&!detail&&<div className="caption"><Actor head r={r} px={36}/>{getEyeById(r.eyeId).name} · {getBadgeBgById(r.badgeBg).name}</div>}
    </section>
    {layout!==0&&editor}
  </main>
  {focus&&<div className="zoom" onClick={()=>F(false)}><button onClick={full} aria-label="缩小"><Minimize2/></button><Actor r={r}/></div>}
  {dialog&&<div className="veil" onClick={()=>S('')}><section role="dialog" onClick={e=>e.stopPropagation()}>
    <button className="close" onClick={()=>S('')} aria-label="关闭"><X/></button>
    <h2>{dialog}</h2>
    {dialog==='设置'?<><h4>外观</h4><div className="seg"><button aria-pressed={!dark} onClick={()=>T(false)}>浅色</button><button aria-pressed={dark} onClick={()=>T(true)}>深色</button></div><p>本页仅预览外观。模型与密钥请在 SuperAgent 中配置。</p></>:<><p>{r.name} 的工作台入口已选中。此演示仅供选择和试穿，不连接工作区。</p><button className="primary" onClick={()=>S('')}>返回</button></>}
  </section></div>}
 </div>
}
createRoot(document.getElementById('root')).render(<App/>)
