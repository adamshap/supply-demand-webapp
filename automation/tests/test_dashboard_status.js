const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),path=require('node:path');
const html=fs.readFileSync(path.join(__dirname,'../../supply_demand_webapp.html'),'utf8');
const match=html.match(/async function updateDataStatus\(baseline\) \{[\s\S]*?(?=\n        \/\/ Fetch fresh data)/);
assert.ok(match);
const footer=vm.runInNewContext(html.slice(html.indexOf('function sumContributions('),
 html.indexOf('function getChartConfigWithData('))+'\ncontributionFooter');
function total(numbers,hidden=-1) {
 const datasets=numbers.map(y=>({data:[{y}]}));
 return footer([{chart:{data:{datasets},isDatasetVisible:i=>i!==hidden},dataIndex:0}]);
}
assert.equal(total([1.43,1.2,1.13]), 'Total contribution: 3.76 pp');
assert.equal(total([.004,.004,0]), 'Total contribution: 0.01 pp');
assert.equal(total([-.123,null,.33]), '');
assert.equal(total([0,-.002]), 'Total contribution: 0.00 pp');
assert.equal(total([1,.7,-.2],1), 'Visible subtotal: 0.80 pp');
// After a phone rotation, the old Q4 tap can fall on Q2 in landscape.
{
 const plugin=vm.runInNewContext(html.slice(html.indexOf('const touchHover ='),html.indexOf('function createChart('))+'touchHover');
 const chart={};
 const tap=()=>plugin.beforeEvent(chart,{event:{native:{type:'touchstart',touches:[{clientX:249,clientY:287}]}}});
 const move=clientX=>plugin.beforeEvent(chart,{event:{native:{type:'mousemove',clientX,clientY:287}}});
 tap();
 assert.notEqual(move(249),false);
 plugin.resize(chart);
 assert.equal(move(249),false);
 assert.notEqual(move(248),false);
 tap();
 plugin.resize(chart);
 tap();
 assert.notEqual(move(249),false);
}
async function checkFrequencyChanges() {
 const months=Array.from({length:95},(_,i)=>({date:new Date(Date.UTC(2019,i,1)).toISOString()}));
 const quarters=months.filter((_,i)=>i%3===0);
 const inputs={};
 const element=id=>inputs[id]??={addEventListener(type,fn){this[type]=fn;}};
 let frequency,plotted,pending;
 const context=vm.createContext({
  document:{getElementById:element,querySelector:s=>({value:s.includes('frequency')?frequency:'core'}),querySelectorAll:()=>[]},
  getSheetData:f=>f==='quarterly'?quarters:months,
  getChartConfigWithData:(_s,_f,_b,_a,rows)=>{plotted=rows;return {datasets:[{label:'Demand'},{label:'Supply'}]};},
  mainChart:{data:{datasets:[]},isDatasetVisible(i){return !this.data.datasets[i].hidden;},update(){}},applyDatasetStyling(){},
  clearTimeout(id){if(id===pending) pending=null;},setTimeout(fn){return pending=fn;}
 });
 const section=(from,to)=>html.slice(html.indexOf(from),html.indexOf(to,html.indexOf(from)));
 vm.runInContext(section('const dateSelection =','function setDateRange(')+
  section('let sliderDebounceTimer','// Precision filter listeners')+
  section('function indexToMonthStr','function sumContributions'),context);
 function view(f) {
  frequency=f;
  context.updateCharts();
  return [inputs.startDateInput.value,inputs.endDateInput.value,plotted.length];
 }
 function edit(field,value) {
  const input=inputs[field+'DateInput'];
  input.value=value;
  input.change();
 }
 const latest=['2019-01','2026-11',95];
 assert.deepEqual(view('monthly'),latest);
 assert.deepEqual(view('quarterly'),['2019-01','2026-10',32]);
 assert.deepEqual(view('monthly'),latest);
 edit('start','2025-03');
 edit('end','2026-10');
 view('quarterly');
 assert.deepEqual(view('yearly'),['2025-03','2026-10',20],'October was explicitly selected');
 edit('end','2026-09');
 assert.deepEqual(view('quarterly'),['2025-01','2026-07',7]);
 assert.deepEqual(view('monthly'),['2025-03','2026-09',19]);
 view('quarterly');
 inputs.endDateSlider.value=inputs.endDateSlider.max;
 inputs.endDateSlider.input();
 assert.deepEqual(view('monthly'),['2025-03','2026-11',21],'Only the end moved to latest');
 assert.equal(pending,null,'A frequency change consumes the pending slider update');
 months.push({date:'2026-12-01'});
 assert.deepEqual(view('yearly'),['2025-03','2026-12',22]);
 edit('end','2026-08');
 view('quarterly');
 inputs.startDateSlider.value=28;
 inputs.startDateSlider.input();
 assert.deepEqual(view('monthly'),['2026-01','2026-08',8],'Moving the start preserves the exact end');
 edit('start','2026-08');
 view('quarterly');
 assert.deepEqual(view('yearly'),['2026-08','2026-08',1]);
 context.mainChart.data.datasets[0].hidden=true;
 inputs.endDateSlider.value=inputs.endDateSlider.max;
 inputs.endDateSlider.input();
 context.flushPendingRange();
 assert.equal(context.mainChart.isDatasetVisible(0),false,'A slider flush must not reintroduce hidden data in exports');
 assert.equal(context.mainChart.isDatasetVisible(1),true);
 context.mainChart.data.datasets[0].label='Different measure';
 view('monthly');
 assert.equal(context.mainChart.isDatasetVisible(0),true,'New data must not inherit visibility by position');

 // Exercise the real precision datasets and CSV with a range change across the breakpoint.
 let csv;
 Object.assign(context,{colors:{},Blob,modelPrefix:()=>'',window:{innerWidth:1100,
  URL:{createObjectURL:b=>{csv=b;return 'blob:test';},revokeObjectURL(){}}}});
 context.document.createElement=()=>({click(){}});
 context.document.querySelector=s=>({value:s.includes('frequency')?'monthly':s.includes('mainPrecisionFilter')?'all':'core'});
 inputs.breakdown.value='precision';
 vm.runInContext(section('function setDateRange(','// Mobile controls toggle')+
  section('function sumContributions','function getSheetData')+
  section('function periodKey','function periodLabel')+
  html.match(/function downloadViewCSV\(\) \{[\s\S]*?\n        \}/)[0],context);
 context.setDateRange(1);
 const chart=context.mainChart;
 assert.equal(chart.data.datasets[0].label,'Demand (low precision)');
 chart.data.datasets[0].hidden=true;
 context.downloadViewCSV();
 const header=(await csv.text()).split('\n')[0];
 assert.equal(header.split(',').length,7);
 for(const [width,years] of [[600,2],[1100,1]]) {
  context.window.innerWidth=width;
  context.setDateRange(years);
  assert.equal(chart.isDatasetVisible(0),false,'Hidden demand returned at '+width+'px');
  context.downloadViewCSV();
  const rows=(await csv.text()).trim().split('\n');
  assert.equal(rows.length,1+12*years);
  assert.equal(rows[0],header);
 }
 context.window.innerWidth=600;
 edit('start','2025-01');
 assert.equal(chart.isDatasetVisible(0),false,'Manual range changes must preserve hidden demand');
 context.window.innerWidth=1100;
 inputs.startDateSlider.value=months.length-6;
 inputs.startDateSlider.input();
 context.downloadViewCSV();
 const rows=(await csv.text()).trim().split('\n');
 assert.equal(rows.length,7,'Immediate export must use the latest six months');
 assert.equal(rows[0],header,'Immediate export must preserve the six visible series');
}
async function checkChartExports() {
 const controls={series:'core',frequency:'quarterly',breakdown:'baseline',mainPrecisionFilter:'all'};
 const series=(label,values)=>({label,data:values.map((y,i)=>({x:['2026-07','2026-10'][i]+'-01T12:00:00Z',y}))});
 const datasets=[series('Demand-driven',[1,2]),series('Supply-driven',[0,.49])];
 const mainChart={data:{datasets},isDatasetVisible:()=>true};
 let blob,link;
 const context=vm.createContext({mainChart,Blob,modelPrefix:()=>'',document:{
  querySelector:s=>({value:controls[s.match(/name="(\w+)"/)[1]]}),
  getElementById:id=>({value:controls[id]}),createElement:()=>link={click(){}}
 },window:{URL:{createObjectURL:b=>{blob=b;return 'blob:test';},revokeObjectURL(){}}}});
 const helpers=html.slice(html.indexOf('const MONTH_NAMES'),html.indexOf('function applyDatasetStyling'));
 const download=html.match(/function downloadViewCSV\(\) \{[\s\S]*?\n        \}/)[0];
 const slider=html.slice(html.indexOf('let sliderDebounceTimer'),html.indexOf('const startSliderEl'));
 vm.runInContext(helpers+slider+download,context);
 context.downloadViewCSV();
 assert.equal(await blob.text(),'date,Demand-driven,Supply-driven\n2026q3,1,0\n2026q4,2,0.49\n');
 assert.match(link.download,/2026q3_to_2026q4\.csv$/);
 assert.equal(context.periodLabel(Date.parse(datasets[0].data[1].x)),'Q4 2026');
 assert.match(context.exportCoverage('2026q4','2026-11'),/Q4 2026.*Data through November 2026/);
 assert.match(context.exportCoverage('2026q3','2026-11'),/Q3 2026.*Data through September 2026/);
 controls.frequency='yearly';
 datasets.splice(1,1,series('Ambiguous',[null,1.36]),series('Supply-driven',[0,.94]));
 mainChart.isDatasetVisible=i=>i!==0;
 context.downloadViewCSV();
 assert.equal(await blob.text(),'date,Ambiguous,Supply-driven\n2026-07,,0\n2026-10,1.36,0.94\n');
 assert.equal(context.periodLabel(Date.parse(datasets[0].data[1].x)),'Oct 2026');
 assert.equal(context.exportCoverage('2026-10','2026-11'),'Data through 2026-10');

 // Export in the same turn as a slider change, before the delayed redraw.
 context.document.querySelectorAll=()=>[];
 context.clearTimeout=()=>{};
 context.setTimeout=()=>1;
 context.updateCharts=mode=>{
  assert.equal(mode,'none');
  datasets.forEach(ds=>ds.data.shift());
 };
 context.debouncedUpdateCharts();
 context.downloadViewCSV();
 assert.equal(await blob.text(),'date,Ambiguous,Supply-driven\n2026-10,1.36,0.94\n');
 assert.match(link.download,/2026-10_to_2026-10\.csv$/);
}
async function check(metadata) {
 const element={hidden:true,textContent:''};
 await vm.runInNewContext(`(async()=>{${match[0]};await updateDataStatus([{date:'2026-10-01T12:00:00Z'}]);})()`,{
  document:{getElementById:()=>element},fetch:async()=>({ok:true,json:async()=>metadata}),Date,console,dataFileUrl:name=>name
 });return element;
}
(async()=>{
 await checkFrequencyChanges();
 await checkChartExports();
 let e=await check({data_through:'2026-10',bea_release_date:'2026-11-25'});
 assert.equal(e.textContent,'Last updated November 25, 2026');assert.equal(e.dateTime,'2026-11-25');assert.equal(e.hidden,false);
 e=await check({data_through:'2026-11',bea_release_date:'2026-12-23'});assert.equal(e.hidden,true);
 console.log('Dashboard release date and CSV-version matching passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
