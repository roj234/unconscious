import {createDOMParser} from '../index.js'

const $ = id => document.getElementById(id)
const tex = String.raw
const examples = {
  '求根公式':tex`x_{1,2}=\frac{-b\pm\sqrt{b^2-4ac}}{2a}`,
  '高斯积分':tex`\int_{-\infty}^{+\infty} e^{-x^2}\,dx=\sqrt{\pi}`,
  '泰勒展开':tex`e^x=\sum_{n=0}^{\infty}\frac{x^n}{n!}=1+x+\frac{x^2}{2!}+\cdots`,
  '旋转矩阵':tex`R(\theta)=\begin{pmatrix}\cos\theta & -\sin\theta \\ \sin\theta & \cos\theta\end{pmatrix}`,
  '分段函数':tex`|x|=\begin{cases}x & x\ge 0 \\ -x & x<0\end{cases}`,
  '极限':tex`\lim_{n\to\infty}\left(1+\frac{1}{n}\right)^n=e`,
  '标注箭头':tex`A\xrightarrow[g]{f}B\xrightarrow{h}\boxed{C}`
}
// Parametric family of waves, drawn once without animation.
for(let j=0;j<32;j++){
  const t=j/31, points=[]
  for(let x=0;x<=480;x+=2){
    const u=x/480
    points.push(`${x},${(82+Math.sin(12*u-3*t)*Math.sin(Math.PI*u)*61+18*(t-.5)).toFixed(2)}`)
  }
  const line=document.createElementNS('http://www.w3.org/2000/svg','polyline')
  line.setAttribute('points',points.join(' '));line.setAttribute('opacity',.3+.65*t);$('wave').append(line)
}
const src=$('src'), play=$('play'), seek=$('seek'), formula=$('formula'), xml=$('xml')
let chars=[], pos=0, parser, timer, playing=false, showXML=false
function render(){
  if(showXML) xml.textContent=parser.root.outerHTML.replaceAll('><','>\n<')
  seek.value=pos
  $('progress').textContent=`${pos} / ${chars.length} 字符`
  const state=playing?'解析中':!chars.length?'等待输入':pos===chars.length?'已完成':pos?'已暂停':'准备播放'
  if($('status').textContent!==state) $('status').textContent=state
  $('status').classList.toggle('live',playing)
  const label=playing?'暂停播放':pos && pos<chars.length?'继续播放':'流式播放'
  if(play.textContent!==label){
    play.innerHTML=`<svg viewBox="0 0 24 24"><path d="${playing?'M6 5h4v14H6zM14 5h4v14h-4z':'M6 4v16l13-8Z'}"/></svg>${label}`
  }
  play.disabled=seek.disabled=!chars.length
}
function stop(){ clearTimeout(timer);playing=false }
function advance(target){
  if(!parser || target<pos){
    parser=createDOMParser(null,{display:true});formula.replaceChildren(parser.root);pos=0
  }
  while(pos<target) parser.write(chars[pos++])
  if(pos===chars.length && playing){parser.end();stop()}
  render()
}
function jump(target){
  stop()
  if(target===chars.length){
    parser=createDOMParser(null,{display:true});formula.replaceChildren(parser.end(src.value));pos=target;render()
  }else advance(target)
}
function tick(){advance(pos+1);if(playing)timer=setTimeout(tick,105/Number($('speed').value))}
play.onclick=()=>{
  if(playing){stop();render();return}
  if(pos===chars.length)jump(0)
  playing=true;tick()
}
seek.oninput=()=>jump(+seek.value)
$('reset').onclick=()=>jump(0)
function load(){
  chars=Array.from(src.value);seek.max=chars.length
  for(const b of $('samples').querySelectorAll('button')) b.setAttribute('aria-pressed',examples[b.textContent]===src.value)
  jump(chars.length)
}
for(const [name,value] of Object.entries(examples)){
  const b=document.createElement('button');b.textContent=name;b.onclick=()=>{src.value=value;load()};$('samples').append(b)
}
src.oninput=load
function view(markup){
  showXML=markup;formula.hidden=markup;xml.hidden=!markup
  $('preview').setAttribute('aria-pressed',!markup);$('markup').setAttribute('aria-pressed',markup);render()
}
$('preview').onclick=()=>view(false);$('markup').onclick=()=>view(true)
$('help').onclick=()=>$('guide').showModal();$('closeHelp').onclick=()=>$('guide').close()
document.addEventListener('keydown',e=>{if((e.ctrlKey||e.metaKey)&&e.key==='Enter'&&!$('guide').open){e.preventDefault();play.click()}})
$('copy').onclick=async()=>{
  let ok=false
  try{await navigator.clipboard.writeText(src.value);ok=true}catch{src.select();try{ok=document.execCommand('copy')}catch{}}
  const label=$('copy').querySelector('span');label.textContent=ok?'已复制':'请手动复制';setTimeout(()=>label.textContent='复制源码',1500)
}
src.value=Object.values(examples)[0];load()
