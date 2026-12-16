const fs=require('fs'),vm=require('vm'),assert=require('assert');
const outer=fs.readFileSync('index.html','utf8'),s=JSON.parse(outer.match(/id="embeddedRoster">([\s\S]*?)<\/script>/)[1]);
const cells=[Array(14).fill(''),Array(14).fill('')];cells[0][3]='59';cells[0][4]='unavailable';cells[1][3]='58';
const state={cells,published:{cells:JSON.parse(JSON.stringify(cells))},requests:[{row:0,col:3,planned:'59',actual:'custom:17:00-21:30',status:'approved',kind:'overtime'},{row:0,col:3,planned:'59',actual:'custom:17:00-22:00',status:'pending',kind:'overtime'}],cleaning:{'2026-10-13':[0]}};
const elements=new Map();const $=id=>{if(!elements.has(id))elements.set(id,{value:'',textContent:'',hidden:false});return elements.get(id);};$('export-version').value='published';$('export-basis').value='scheduled';$('save-status').textContent='Connected to Supabase';
const ctx={$,SHIFTS:{'59':{label:'5-9',time:'17:00–21:00',hours:4},'58':{label:'5-8',time:'17:00–20:00',hours:3}},STAFF:['Alice & <Admin>','Former'],DAYS:['Mon','Tue','Wed','Thu','Fri','Sat','Sun'],activeStaff:r=>r===0,record:()=>state,clone:x=>JSON.parse(JSON.stringify(x)),cleanCells:x=>JSON.parse(JSON.stringify(x)),rosterLoading:false,lockBusy:false,isAdmin:true,week:new Date(2026,9,12,12),dateKey:d=>[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-'),addDays:(d,n)=>new Date(d.getFullYear(),d.getMonth(),d.getDate()+n,12),revisions:new Map([['2026-10-12',7]]),Blob,TextEncoder,Uint8Array,DataView,atob,URL,setTimeout};
vm.createContext(ctx);const shift=s.indexOf('function shiftInfo(');vm.runInContext(s.slice(shift,shift+s.slice(shift).indexOf('\nconst ')),ctx);vm.runInContext(s.slice(s.indexOf('function requestKind('),s.indexOf('function requestActual(')),ctx);vm.runInContext(s.slice(s.indexOf('function zipFiles('),s.indexOf('function cleanCells(')),ctx);
let snapshot=ctx.exportState();assert.equal(snapshot.cells[0][3],'59');assert.equal(snapshot.members.length,1);assert.equal(ctx.exportHours(snapshot.cells[0]),4);let html=ctx.exportHTML(snapshot);assert(html.includes('Alice &amp; &lt;Admin&gt;'));assert(!html.includes('Former'));assert(html.includes('Lunch'));assert(html.includes('4.00'));assert.equal(snapshot.revision,7);
$('export-basis').value='actual';snapshot=ctx.exportState();assert.equal(snapshot.cells[0][3],'custom:17:00-21:30');assert.equal(ctx.exportHours(snapshot.cells[0]),4.5);assert(ctx.exportHTML(snapshot).includes('4.50'));
ctx.isAdmin=false;$('export-version').value='draft';assert.throws(()=>ctx.exportState(),/administrator/);ctx.isAdmin=true;state.cells[0][3]='custom:17:00-20:00';const draft=ctx.exportState();assert.equal(draft.cells[0][3],'custom:17:00-20:00');assert(draft.draft);assert(ctx.exportHTML(draft).includes('Not published'));
ctx.rosterLoading=true;assert.throws(()=>ctx.exportState(),/loading/);ctx.rosterLoading=false;ctx.lockBusy=true;assert.throws(()=>ctx.exportState(),/loading/);ctx.lockBusy=false;
// Scheduled and approved hours both exclude closed slots. Draft and publication can differ.
state.closedDays={'1':true};
const closedDraft=ctx.exportState();assert.equal(ctx.exportHours(closedDraft.cells[0]),0);
assert.equal(closedDraft.cells[0][3],'');assert.equal(ctx.exportRows(closedDraft)[0][4],'—');
$('export-version').value='published';assert.equal(ctx.exportHours(ctx.exportState().cells[0]),4.5);
state.published.closedDays={'1':true};
const closed=ctx.exportState();assert.equal(ctx.exportHours(closed.actual[0]),0);
assert.equal(ctx.exportHours(closed.planned[0]),0);
assert.equal((ctx.exportHTML(closed).match(/>CLOSED</g)||[]).length,2);
assert.equal(state.published.cells[0][3],'59');
assert.equal(ctx.exportHours(snapshot.cells[0]),4.5);
ctx.excelRoster(closed).arrayBuffer().then(buffer=>{
 const book=Buffer.from(buffer).toString();
 assert.equal((book.match(/>CLOSED</g)||[]).length,6);
 assert(!book.includes('17:00–21:30'));
}).catch(error=>{console.error(error);process.exitCode=1;});
// Snapshot stays stable after the displayed week or directory changes.
ctx.week=new Date(2027,0,4);ctx.STAFF[0]='Renamed';assert.equal(snapshot.week,'2026-10-12');assert.equal(snapshot.members[0].name,'Alice & <Admin>');
if(process.env.EXPORT_FIXTURES){(async()=>{const canvasModule=require(process.env.CANVAS_RUNTIME);ctx.document={createElement:()=>canvasModule.createCanvas(1,1)};fs.mkdirSync(process.env.EXPORT_FIXTURES,{recursive:true});const out=process.env.EXPORT_FIXTURES;fs.writeFileSync(out+'/actual.xlsx',Buffer.from(await ctx.excelRoster(snapshot).arrayBuffer()));fs.writeFileSync(out+'/actual.html',ctx.exportHTML(snapshot));let canvas=ctx.exportCanvas(snapshot);fs.writeFileSync(out+'/actual.png',canvas.toBuffer('image/png'));const many={...snapshot,members:Array.from({length:30},(_,i)=>({name:'Employee '+i,slot:0}))};const pages=Array.from({length:3},(_,i)=>ctx.exportCanvas(many,i*14,14,i+1,3));fs.writeFileSync(out+'/multipage.pdf',Buffer.from(await ctx.pdfFromCanvases(pages).arrayBuffer()));console.log('Export fixtures generated.');})().catch(e=>{console.error(e);process.exitCode=1;});}
console.log('Export passed: original/approved times, pending excluded, hours, membership, escaping, draft permissions, loading guards and stable snapshots.');
