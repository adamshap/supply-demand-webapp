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
async function check(metadata) {
 const element={hidden:true,textContent:''};
 await vm.runInNewContext(`(async()=>{${match[0]};await updateDataStatus([{date:'2026-10-01T12:00:00Z'}]);})()`,{
  document:{getElementById:()=>element},fetch:async()=>({ok:true,json:async()=>metadata}),Date,console,dataFileUrl:name=>name
 });return element;
}
(async()=>{
 let e=await check({data_through:'2026-10',bea_release_date:'2026-11-25'});
 assert.equal(e.textContent,'Last updated November 25, 2026');assert.equal(e.dateTime,'2026-11-25');assert.equal(e.hidden,false);
 e=await check({data_through:'2026-11',bea_release_date:'2026-12-23'});assert.equal(e.hidden,true);
 console.log('Dashboard release date and CSV-version matching passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
