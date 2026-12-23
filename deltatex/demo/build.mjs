// Run with node demo/build.mjs from the package root (requires esbuild).
import {build} from 'esbuild'
import {readFileSync as read, writeFileSync} from 'node:fs'

const {outputFiles} = await build({entryPoints:['demo/app.js'],define:{'import.meta.env':'undefined'},bundle:true,write:false,minify:true,target:'es2022'})
const css = read('styles.css','utf8').replace('./math.woff2','data:font/woff2;base64,'+read('math.woff2','base64'))
const licenses = ['LICENSE','KATEX-LICENSE','OFL.txt'].map(file=>read(file,'utf8')).join('\n')
writeFileSync('demo.html',read('demo/page.html','utf8').replace('/* FONT */',()=>css).replace('/* APP */',()=>outputFiles[0].text.replaceAll('</script','<\\/script'))+'\n<!--\n'+licenses+'\n-->')
