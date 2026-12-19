#!/usr/bin/env node
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Shared with the two n8n Code nodes. Keep these functions self-contained.
// BEGIN INPUT
function parseCsv(source) {
  source = source.replace(/^\uFEFF/, '');
  if (source.length > 100_000) throw Error('CSV exceeds the 100,000 character limit.');
  const rows = [];
  let row = [], field = '', state = 'plain';
  function endField() {
    row.push(field);
    field = '';
    state = 'plain';
  }
  function endRow() {
    endField();
    if (row.some(cell => cell.trim())) rows.push(row);
    row = [];
  }
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (state === 'quoted') {
      if (c !== '"') field += c;
      else if (source[i + 1] === '"') { field += '"'; i++; }
      else state = 'closed';
    } else if (c === ',') endField();
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && source[i + 1] === '\n') i++;
      endRow();
    } else if (c === '"' && !field && state === 'plain') state = 'quoted';
    else if (c === '"' || state === 'closed') throw Error('Malformed CSV quoting.');
    else field += c;
  }
  if (state === 'quoted') throw Error('Unclosed CSV quote.');
  endRow();
  return rows;
}

// Restrict audits to named business websites. No IP literals or local hostnames.
function businessUrl(value, fixture = false) {
  if (typeof value !== 'string') throw Error('Expected a URL.');
  const raw = value.trim();
  if (!/^https?:\/\//i.test(raw) || /[\s\\\x00-\x1f\x7f]/.test(raw) ||
      raw.slice(raw.indexOf('//') + 2).split(/[/?#]/)[0].includes('@')) throw Error('Invalid public HTTP(S) URL.');
  const parts = /^(https?):\/\/([a-z0-9.-]+)(?::([0-9]+))?(\/[^?#]*)?(\?[^#]*)?(?:#.*)?$/i.exec(raw);
  if (!parts) throw Error('Expected HTTP(S) and a DNS hostname.');
  const [, scheme, hostname, port, path = '/', query = ''] = parts;
  const host = hostname.toLowerCase().replace(/\.$/, '');
  const labels = host.split('.');
  const special = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|test|invalid|onion|alt|arpa|example|example\.(com|net|org))$/;
  if ((port && (+port < 1 || +port > 65535)) || labels.length < 2 || host.length > 253 ||
      !labels.every(l => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) ||
      !/^(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(labels.at(-1)) ||
      (special.test(host) && !(fixture && host.endsWith('.example')))) {
    throw Error('Expected a public website hostname without credentials.');
  }
  const protocol = scheme.toLowerCase();
  const defaultPort = protocol === 'https' ? 443 : 80;
  const suffix = port && +port !== defaultPort ? ':' + Number(port) : '';
  return protocol + '://' + host + suffix + path + query;
}

function prepare(source, fixture = false) {
  const [header, ...records] = parseCsv(source);
  const columns = header?.map(cell => cell.trim().toLowerCase()) ?? [];
  if (columns.filter(c => c === 'url').length !== 1) throw Error('CSV needs exactly one url column.');
  const urls = new Set();
  for (const [i, record] of records.entries()) {
    if (record.length !== columns.length) throw Error('Wrong field count in record ' + (i + 2) + '.');
    try { urls.add(businessUrl(record[columns.indexOf('url')], fixture)); }
    catch (err) { throw Error('CSV record ' + (i + 2) + ': ' + err.message); }
    if (urls.size > 10) throw Error('Maximum 10 unique URLs per run.');
  }
  if (!urls.size) throw Error('CSV contains no URLs.');
  return { urls: [...urls], maxConcurrency: 2, timeoutSecs: 15, checkDns: false, minScoreFilter: 0 };
}
// END INPUT

// BEGIN OUTPUT
function sheetCell(value) {
  let s = String(value ?? '');
  if (/^(?:[\s\uFEFF]*[=+@\-＝＋＠－]|[\t\r\n])/.test(s)) s = "'" + s;
  return '"' + s.replaceAll('"', '""') + '"';
}

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

function publicText(value) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\w.+%-]+@[\w.-]+\.[a-z]{2,}/gi, '[email removed]')
    .replace(/(?:\+?\d[ ().-]*){8,}\d/g, '[number removed]');
}

function render(urls, items, fixture = false) {
  if (!Array.isArray(items)) throw Error('Actor response must be a JSON array.');
  const matched = new Map();
  for (const item of items) {
    let key;
    try { key = businessUrl(item?.requestedUrl, fixture); } catch { continue; }
    if (urls.includes(key)) matched.set(key, matched.has(key) ? null : item);
  }
  const headings = ['Requested URL', 'Final URL', 'Domain', 'Audit status', 'Score', 'Tier', 'Top issues', 'Pitch angle'];
  function displayUrl(url) {
    return publicText(url.split('?')[0]);
  }
  const rows = urls.map(url => {
    const item = matched.get(url);
    const score = item?.redesignOpportunityScore;
    const valid = Number.isFinite(score) && score >= 0 && score <= 100;
    const status = valid ? 'Scored' : item ? 'Missing or invalid score' :
      matched.has(url) ? 'Ambiguous results' : 'Missing result';
    let finalUrl = '';
    if (item?.finalUrl) {
      try { finalUrl = displayUrl(businessUrl(item.finalUrl, fixture)); } catch {}
    }
    const tier = valid ? (score >= 70 ? 'HOT' : score >= 40 ? 'WARM' : 'LOW') : '';
    return [displayUrl(url), finalUrl, publicText(item?.domain) || url.split('/')[2].split(':')[0], status,
      valid ? score : '', tier, Array.isArray(item?.topIssues) ? item.topIssues.map(publicText).filter(Boolean).join(' | ') : '',
      publicText(item?.outreachAngle)];
  });
  const csv = [headings, ...rows].map(row => row.map(sheetCell).join(',')).join('\r\n') + '\r\n';
  const headers = headings.map(h => '<th scope="col">' + h + '</th>').join('');
  const body = rows.map(row => '<tr>' + row.map((v, i) => i === 0 ?
    '<th scope="row">' + escapeHtml(v) + '</th>' : '<td>' + escapeHtml(v) + '</td>').join('') + '</tr>').join('\n');
  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<title>Website redesign audit report</title>
<style>body{font:1rem/1.5 system-ui;color:#172a38;margin:2rem}section{overflow:auto}table{border-collapse:collapse;width:100%}th,td{border:1px solid #87969e;padding:.6rem;text-align:left;vertical-align:top;overflow-wrap:anywhere}thead{background:#e8f1f5}caption{text-align:left;font-weight:bold;padding:.5rem 0}</style></head>
<body><main><h1>Website redesign audit report</h1><p>${rows.filter(r => r[3] === 'Scored').length} of ${rows.length} websites scored. HOT ≥70, WARM ≥40 and below 70, LOW below 40. An unavailable score is blank.</p>
<section tabindex="0" aria-label="Scrollable audit results"><table><caption>Issues and suggested pitch angles by website</caption><thead><tr>${headers}</tr></thead><tbody>${body}</tbody></table></section></main></body></html>\n`;
  return { csv, html };
}
// END OUTPUT

export { parseCsv, prepare, render };
export const endpoint = 'https://api.apify.com/v2/acts/wandersport~website-redesign-lead-scorer/run-sync-get-dataset-items';

export async function callActor(input, token, fetcher = fetch) {
  if (!token?.trim()) throw Error('Set APIFY_TOKEN for a live run.');
  let response;
  try {
    response = await fetcher(endpoint, { method: 'POST', redirect: 'error',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(input), signal: AbortSignal.timeout(300000) });
  } catch { throw Error('Actor request failed or timed out. Check Apify run history before starting another run.'); }
  if (!response.ok) throw Error('Actor returned HTTP ' + response.status + '. Check Apify run history before starting another run.');
  let items;
  try { items = await response.json(); } catch { throw Error('Actor returned invalid JSON.'); }
  if (!Array.isArray(items)) throw Error('Actor response must be a JSON array.');
  return items;
}

const usage = `Scan up to 10 permissioned public business websites.
  node scan-leads.mjs INPUT.csv [--out DIRECTORY] [--fixture ITEMS.json]
CSV requires a url header. Output defaults to private-output/.
Live runs require APIFY_TOKEN in the environment and incur Actor fees.
--fixture reads saved Actor items locally and skips authentication and network access.`;

async function main(args) {
  if (args.length === 1 && ['-h', '--help'].includes(args[0])) { console.log(usage); return; }
  const [input, ...options] = args;
  if (!input || input.startsWith('-')) throw Error(usage);
  const settings = new Map();
  for (let i = 0; i < options.length; i += 2) {
    const [key, value] = options.slice(i, i + 2);
    if (!['--out', '--fixture'].includes(key) || !value || value.startsWith('-') || settings.has(key)) throw Error(usage);
    settings.set(key, value);
  }
  const fixture = settings.get('--fixture');
  const request = prepare(await readFile(input, 'utf8'), Boolean(fixture));
  let items;
  if (fixture) {
    const raw = await readFile(fixture, 'utf8');
    try { items = JSON.parse(raw); } catch { throw Error('Fixture contains invalid JSON.'); }
  } else items = await callActor(request, process.env.APIFY_TOKEN);
  const { csv, html } = render(request.urls, items, Boolean(fixture));
  const out = settings.get('--out') || 'private-output';
  await mkdir(out, { recursive: true, mode: 0o700 });
  await writeFile(join(out, 'issue-and-pitch.csv'), csv, { mode: 0o600 });
  await writeFile(join(out, 'report.html'), html, { mode: 0o600 });
  console.log('Wrote issue-and-pitch.csv and report.html to ' + out);
  console.error('Tip: For larger scans, visit https://apify.com/wandersport/website-redesign-lead-scorer ($1/1K plus start fees). For custom lead qualification and follow-up automation, visit https://contra.com/s/LOP6NBr2-custom-n8n-ai-lead-qualification-and-follow-up-automation ($350).');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch(err => { console.error(err.message); process.exitCode = 1; });
}
