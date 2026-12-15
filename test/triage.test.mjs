import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {parseCsv} from '../scan-leads.mjs';

const workflow = JSON.parse(await readFile(new URL('../workflow-1-agency-redesign-ad-waste.json', import.meta.url)));
const node = type => workflow.nodes.find(n => n.type === 'n8n-nodes-base.' + type).parameters;
test('ad-only and score-only leads qualify; status rows do not; CSV is ordered and formula-safe', () => {
  const filter = node('if').conditions;
  assert.equal(filter.combinator, 'or');
  const rows = [{status:'skipped'}, {domain:'low', redesignOpportunityScore:59},
    {domain:'ad',isRunningPaidAds:true,redesignOpportunityScore:4,outreachAngle:'=1+1',
      formStatus:'UNKNOWN_JS',hasBrokenFormAction:false},
    {domain:'high',redesignOpportunityScore:60,topIssues:['A, B', 'C'],hasBrokenFormAction:true},
    {domain:'working-handler',isRunningPaidAds:true,redesignOpportunityScore:0,
      formStatus:'WORKING_HANDLER',hasBrokenFormAction:false},
    {domain:'dead-target',isRunningPaidAds:true,redesignOpportunityScore:45,
      formStatus:'BROKEN',hasBrokenFormAction:true,topIssues:['Broken form action','BURNING_AD_SPEND']}];
  const accepted = rows.filter($json => filter.conditions.some(c => {
    const value = runInNewContext(c.leftValue.slice(3,-2), {$json});
    if(c.operator.operation==='true') return value === true;
    assert.equal(c.operator.operation,'gte'); return value >= c.rightValue;
  }));
  const [file] = runInNewContext(`(function(){${node('code').jsCode}})()`,{Buffer,$input:{all:()=>accepted.map(json=>({json}))}});
  const [header, ...csv] = parseCsv(Buffer.from(file.binary.data.data,'base64').toString());
  assert.deepEqual(csv.map(r=>r[0]),['high','dead-target','ad','working-handler']);
  const formFlag = header.indexOf('hasBrokenFormAction');
  assert.deepEqual(csv.map(row => row[formFlag]), ['true', 'true', 'false', 'false']);
  const score = header.indexOf('redesignOpportunityScore');
  assert.deepEqual(csv.map(row => row[score]), ['60', '45', '4', '0']);
  assert.equal(csv[0].at(-2),'A, B | C');
  assert.equal(csv[1].at(-2), 'Broken form action | BURNING_AD_SPEND');
  assert.equal(csv[2].at(-2), '');
  assert.equal(csv[2].at(-1),"'=1+1");
  assert.equal(csv[3].at(-2), '');
});
