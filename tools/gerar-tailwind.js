const fs=require('fs'),path=require('path');
const TW=path.dirname(require.resolve('tailwindcss/package.json'));
const {compile}=require(TW+'/dist/lib.js');
const root=process.argv[2]||path.join(__dirname,'..');
const files=['index.html','admin.html','app.js'].map(f=>path.join(root,f)).filter(f=>fs.existsSync(f));
const cand=new Set();
for(const f of files){ for(const m of fs.readFileSync(f,'utf8').matchAll(/[^\s"'`<>=(){};,]+/g)) cand.add(m[0]); }
(async()=>{
  const src=`@layer theme, base, components, utilities;
@import "tailwindcss/theme.css" layer(theme);
@import "tailwindcss/preflight.css" layer(base);
@import "tailwindcss/utilities.css" layer(utilities);
@theme {
 --color-white:var(--paper);
 --color-slate-50:var(--bg);--color-slate-100:var(--soft);--color-slate-200:var(--line);--color-slate-300:var(--field);
 --color-slate-400:var(--muted);--color-slate-500:var(--muted);--color-slate-600:var(--muted);
 --color-slate-700:var(--text);--color-slate-800:var(--text);--color-slate-900:var(--text);
 --color-brand-50:var(--chip-bg);--color-brand-100:var(--chip-bg);--color-brand-500:var(--sec);--color-brand-600:var(--sec);--color-brand-700:var(--sec);--color-brand-900:var(--sec);
 --color-sky-500:var(--acc);--color-sky-600:var(--sec);--color-sky-700:var(--sec);
 --color-emerald-50:var(--ok-bg);--color-emerald-200:var(--ok-line);--color-emerald-600:var(--ok-fg);--color-emerald-700:var(--ok-fg);--color-emerald-800:var(--ok-fg);
 --color-red-50:var(--bad-bg);--color-red-200:var(--bad-line);--color-red-500:var(--bad-fg);--color-red-600:var(--bad-fg);--color-red-700:var(--bad-fg);--color-red-800:var(--bad-fg);
 --color-amber-50:var(--pend-bg);--color-amber-200:var(--pend-line);--color-amber-600:var(--pend-fg);--color-amber-700:var(--pend-fg);--color-amber-900:var(--pend-fg);
 --color-sobra:var(--ok-fg);--color-falta:var(--bad-fg);
 --font-sans:'DM Sans',system-ui,sans-serif; }`;
  const c=await compile(src,{base:TW,loadStylesheet:async(id,base)=>{
    let p=id.startsWith('tailwindcss/')?path.join(TW,id.replace('tailwindcss/','')):path.resolve(base,id);
    if(!fs.existsSync(p)&&fs.existsSync(p+'.css'))p+='.css';
    return {path:p,base:path.dirname(p),content:fs.readFileSync(p,'utf8')};}});
  const css=c.build([...cand]);
  const out=process.argv[3]||path.join(root,'tailwind.css');
  fs.writeFileSync(out,css.replace(/\/\*(?!!)[\s\S]*?\*\//g,'').replace(/\n\s*/g,'\n'));
  console.log('tailwind.css atualizado (' + Math.round(fs.statSync(out).size/1024) + ' KB)');
})().catch(e=>{console.error('ERRO',e.message);process.exit(1)});
