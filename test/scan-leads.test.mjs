import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { parseCsv, prepare, render, callActor, endpoint } from '../scan-leads.mjs';

const read = path => readFile(new URL('../' + path, import.meta.url), 'utf8');
const workflow = JSON.parse(await read('n8n-workflow.json'));
const [trigger, edit, validate, http, download] = workflow.nodes;
const url = 'https://business.com/';
const request = prepare('url\n' + url);
const item = { requestedUrl: url, finalUrl: url, domain: 'business.com', priorityTier: 'LOW' };
function execute(node, json, previous = {}) {
  const values = runInNewContext('(function(){' + node.parameters.jsCode + '})()', {
    $input: { first: () => ({ json }) },
    $: name => { assert.equal(name, validate.name); return { first: () => ({ json: previous }) }; },
    Buffer
  });
  return JSON.parse(JSON.stringify(values));
}

test('CSV supports BOM, CRLF, escaped quotes, quoted newlines and blank records', () => {
  const csv = '\uFEFFName, URL\r\n"Studio, ""A""\nB",HTTPS://Business.com:443/#home\r\n\r\nOther,https://business.com';
  assert.equal(parseCsv(csv)[1][0], 'Studio, "A"\nB');
  assert.deepEqual(prepare(csv), request);
  for (const bad of ['url,url\nx,y', 'name\nx', 'url\n', 'url\nx,y', 'url\n"a', 'url\n"a"x', 'url\na"b']) {
    assert.throws(() => prepare(bad));
  }
});

test('both validators reject unsafe inputs before the paid node', () => {
  for (const value of ['file:///x', 'ftp://business.com', 'https://user:pass@business.com',
    'https://@business.com', 'https://127.1', 'https://[::1]', 'https://2130706433', 'http://router',
    'http://app.local.', 'http://foo.internal', 'http://a.example', 'https://example.com',
    'https://business.com\\@elsewhere.com', 'https://business.com:99999', 'https://business.com/a b']) {
    const csv = 'url\n' + value;
    assert.throws(() => prepare(csv), undefined, value);
    assert.throws(() => execute(validate, { csv }), undefined, value);
  }
  const ten = Array.from({ length: 10 }, (_, i) => 'https://s' + i + '.com');
  const csv = ['url', ...ten, ten[0]].join('\n');
  assert.equal(prepare(csv).urls.length, 10);
  assert.deepEqual(execute(validate, { csv })[0].json, prepare(csv));
  assert.throws(() => prepare(csv + '\nhttps://excess.com'), /10 unique/);
  assert.throws(() => execute(validate, { csv: csv + '\nhttps://excess.com' }), /10 unique/);
});

test('Actor endpoint, bearer, payload, and single attempt on every error', async () => {
  assert.equal(endpoint, 'https://api.apify.com/v2/acts/wandersport~website-redesign-lead-scorer/run-sync-get-dataset-items');
  assert.deepEqual(request, { urls: [url], maxConcurrency: 2, timeoutSecs: 15, checkDns: false, minScoreFilter: 0 });
  assert.deepEqual(await callActor(request, 'mock', async (target, options) => {
    assert.equal(target, endpoint);
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(options.headers, { Authorization: 'Bearer mock', 'Content-Type': 'application/json' });
    assert.deepEqual(JSON.parse(options.body), request);
    return new Response('[]');
  }), []);
  for (const [result, message] of [[new Response('private response', { status: 429 }), /HTTP 429/],
    [new Response('broken'), /invalid JSON/], [new Response('{}'), /JSON array/], [null, /request failed/]]) {
    let calls = 0;
    await assert.rejects(callActor(request, 'mock', async () => {
      calls++;
      if (!result) throw Error();
      return result;
    }), message);
    assert.equal(calls, 1);
  }
  await assert.rejects(callActor(request, '', () => assert.fail()), /APIFY_TOKEN/);
});

test('matching uses requested URL, preserves order, and distinguishes missing from zero', () => {
  const scores = [0, 39, 40, 69, 70, 100, null, '42', 101];
  const urls = scores.map((_, i) => url + i);
  const items = scores.map((score, i) => ({ ...item, requestedUrl: urls[i], redesignOpportunityScore: score })).reverse();
  const result = parseCsv(render([...urls, url], items).csv).slice(1);
  assert.deepEqual(result.map(r => r[5]), ['LOW','LOW','WARM','WARM','HOT','HOT','','','','']);
  assert.equal(result[0][4], '0');
  assert.equal(result[6][3], 'Missing or invalid score');
  assert.equal(result.at(-1)[3], 'Missing result');
  assert.equal(result.at(-1)[4], '');
  assert.equal(parseCsv(render([url], [item, item]).csv)[1][3], 'Ambiguous results');
});

test('CSV injection, HTML escaping, private fields and query suppression', () => {
  const unsafe = { ...item, requestedUrl: url + '?tracking=private', finalUrl: 'javascript:alert(1)',
    domain: '  =cmd()', topIssues: ['<img src=x onerror="x">', 'hello@studio.com'],
    outreachAngle: '\t+HYPERLINK("x,y")', emails: ['hidden@studio.com'] };
  const { csv, html } = render([unsafe.requestedUrl], [unsafe]);
  const [row] = parseCsv(csv).slice(1);
  assert.equal(row[1], '');
  assert.equal(row[2], "'  =cmd()");
  assert.equal(row[7], "'\t+HYPERLINK(\"x,y\")");
  assert.match(html, /&lt;img src=x onerror=&quot;x&quot;&gt;/);
  for (const output of [csv, html]) assert.doesNotMatch(output, /tracking=|@studio\.com|javascript:/);
  assert.doesNotMatch(html, /<img/);
});

test('stock n8n wiring, credential selection and full HTTP response envelope', () => {
  assert.deepEqual(workflow.nodes.map(n => n.type), ['manualTrigger', 'set', 'code', 'httpRequest', 'code'].map(n => 'n8n-nodes-base.' + n));
  assert.equal(workflow.active, false);
  assert.equal(edit.parameters.assignments.assignments[0].name, 'csv');
  for (const [a,b] of [[trigger,edit],[edit,validate],[validate,http],[http,download]]) {
    assert.deepEqual(workflow.connections[a.name].main, [[{ node: b.name, type: 'main', index: 0 }]]);
  }
  const p = http.parameters;
  assert.equal(p.url, endpoint);
  assert.equal(p.method, 'POST');
  assert.equal(p.authentication, 'genericCredentialType');
  assert.equal(p.genericAuthType, 'httpHeaderAuth');
  assert.equal(http.credentials, undefined);
  assert.equal(http.retryOnFail, false);
  assert.equal(p.sendBody, true);
  assert.equal(p.jsonBody, '={{ $json }}');
  assert.equal(p.options.redirect.redirect.followRedirects, false);
  assert.deepEqual(p.options.response.response, { fullResponse: true, responseFormat: 'json' });
});

test('n8n binaries match CLI byte for byte for full, empty and partial Actor responses', () => {
  const csv = 'url\n' + url + '\nhttps://studio.com/';
  const prepared = execute(validate, { csv })[0].json;
  assert.deepEqual(prepared, prepare(csv));
  const first = { ...item, topIssues: ['=bad', '<script>'], outreachAngle: '@formula', redesignOpportunityScore: 70 };
  for (const body of [[], [first], [{ ...item, requestedUrl: prepared.urls[1], redesignOpportunityScore: 0 }, first]]) {
    const result = execute(download, { statusCode: 200, body }, prepared);
    assert.equal(result.length, 1);
    const expected = render(prepared.urls, body);
    for (const [key, name, mime, content] of [['sheet', 'issue-and-pitch.csv', 'text/csv', expected.csv],
      ['report', 'report.html', 'text/html', expected.html]]) {
      const file = result[0].binary[key];
      assert.equal(file.fileName, name);
      assert.equal(file.mimeType, mime);
      assert.equal(Buffer.from(file.data, 'base64').toString('utf8'), content);
    }
  }
  assert.throws(() => execute(download, { body: {} }, prepared), /JSON array/);
});

test('CLI and n8n reports use v1.2 form findings and scores as supplied by the Actor', () => {
  const body = [
    { formStatus: 'WORKING_HANDLER', hasBrokenFormAction: false, redesignOpportunityScore: 0 },
    { formStatus: 'UNKNOWN_JS', hasBrokenFormAction: false, redesignOpportunityScore: 0 },
    { formStatus: 'UNKNOWN_JS', hasBrokenFormAction: false, redesignOpportunityScore: 0 },
    {
      formStatus: 'BROKEN', hasBrokenFormAction: true, redesignOpportunityScore: 45,
      topIssues: ['Broken form action', 'BURNING_AD_SPEND'],
      outreachAngle: 'Review the explicitly dead form target.'
    },
    { hasBrokenFormAction: false, redesignOpportunityScore: 0 }
  ].map((evidence, index) => {
    const path = ['static-handler', 'js-form', 'no-form', 'dead-target', 'legacy'][index];
    const requestedUrl = url + path;
    return {
      ...item, requestedUrl, finalUrl: requestedUrl, isRunningPaidAds: true,
      topIssues: [], outreachAngle: '', ...evidence
    };
  });
  const urls = body.map(row => row.requestedUrl);
  const result = execute(download, { body }, { urls })[0].binary;
  const cli = render(urls, body);
  const n8n = {
    csv: Buffer.from(result.sheet.data, 'base64').toString('utf8'),
    html: Buffer.from(result.report.data, 'base64').toString('utf8')
  };
  for (const { csv, html } of [cli, n8n]) {
    assert.deepEqual(parseCsv(csv).slice(1).map(row => row.slice(4)), [
      ['0', 'LOW', '', ''],
      ['0', 'LOW', '', ''],
      ['0', 'LOW', '', ''],
      ['45', 'WARM', 'Broken form action | BURNING_AD_SPEND', 'Review the explicitly dead form target.'],
      ['0', 'LOW', '', '']
    ]);
    assert.equal([...html.matchAll(/Broken form action/g)].length, 1);
    assert.equal([...html.matchAll(/BURNING_AD_SPEND/g)].length, 1);
    assert.doesNotMatch(html, /WORKING_HANDLER|UNKNOWN_JS|hasBrokenFormAction/);
  }
});

test('shipped samples reproduce exactly without credentials or network', async () => {
  const input = prepare(await read('samples/businesses.csv'), true);
  const items = JSON.parse(await read('samples/actor-items.json'));
  const { csv, html } = render(input.urls, items, true);
  assert.equal(csv, await read('samples/issue-and-pitch.csv'));
  assert.equal(html, await read('samples/report.html'));
});
