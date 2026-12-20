# Website redesign lead scoring for agencies · Node.js and n8n

Turn a small CSV of permissioned business websites into a downloadable **website redesign issue and pitch sheet** and a standalone **HTML audit report**. The Node.js 20+ CLI and manual n8n workflow send one batch of up to 10 unique URLs to the Apify Website Redesign Lead Scorer. A suggested pitch is text for internal review. Neither tool discovers prospects, collects contact lists, or sends messages.

The toolkit is free under the MIT license. Try the offline sample without an account, or use the [Website Redesign Lead Scorer on Apify Store](https://apify.com/wandersport/website-redesign-lead-scorer) for current data. The 30-day launch rate is $1 / 1,000 successful audits ($0.001 each) plus Actor Start ($0.00005 per unit). Leave room for startup in your cap.

For a shorter route, import [the native n8n ad-tag triage workflow](workflow-1-agency-redesign-ad-waste.json). Replace the placeholder in HTTP Request with your Header Auth credential. Use `Authorization` and `Bearer YOUR_APIFY_TOKEN` in the credential editor, never in the export. Replace the example URLs and run manually. Download the CSV from the agency pitches node. An ad tag or a score of at least 60 qualifies. The other branch reports empty or excluded results without producing a file. Verify findings before pitching.

The $0.25 cap is per run, not a flat fee. Automatic retries are disabled. After a timeout, check Apify for an existing run before starting another.

## Reading v1.2 signals

The Actor classifies forms from static page evidence. Read `formStatus` on the Actor row.

| `formStatus` | What the Actor found | Form penalty |
| --- | --- | --- |
| `WORKING_HANDLER` | Static evidence of a submission handler. Actual delivery remains unverified. | None |
| `BROKEN` | An explicit dead form target in the markup. | Applied |
| `UNKNOWN_JS` | Inconclusive evidence, such as a JavaScript-managed form with an empty action or a page with no form. | None. Keep this status neutral in reports and pitches. |

`hasBrokenFormAction` remains a boolean for backward compatibility. In v1.2 it is `true` for `BROKEN` and `false` for the other two statuses. Older Actor rows can omit `formStatus`.

The CLI and n8n reports show `BURNING_AD_SPEND` when the Actor ranks it in the top three issues. The Actor adds 15 points once (100 maximum) for a Google Ads, Meta, LinkedIn or TikTok tag alongside signals such as HTTP, a missing mobile viewport, a visible error, placeholder copy or an explicit dead form target. `UNKNOWN_JS` is neutral even when an ad tag is present. Verify the landing page and test the form with permission before making claims about submissions or ad spend.

For the full evidence inspect `adPlatforms`, `urgencyFlags`, `hasBrokenMailto`, `hasBrokenFormAction`, `formStatus`, `redirectCount` and `slowTtfb` on the Actor row. The speed flag uses total response time over 2.5 seconds. The CLI and workflows use the Actor's score and top issues directly. The ad-tag triage CSV also includes the legacy `hasBrokenFormAction` flag.

## Try the offline sample

From the repository root, run these commands with Node.js 20 or later. No package installation, token, or network access is needed.

```sh
node scan-leads.mjs samples/businesses.csv --fixture samples/actor-items.json --out private-output
node --test test/*.mjs
```

Open `private-output/report.html` in a browser or import `private-output/issue-and-pitch.csv` into a spreadsheet. Each run replaces those two filenames in its selected output directory.

| Fictitious website | Score | Tier | Audit status |
| --- | ---: | --- | --- |
| juniper-ceramics.example | 70 | HOT | Scored |
| fable-bindery.example | 40 | WARM | Scored |
| north-loom.example | 0 | LOW | Scored |
| morrow-frames.example | | | Missing result |

Inspect the [sample CSV input](samples/businesses.csv), [saved Actor items](samples/actor-items.json), [issue and pitch sheet](samples/issue-and-pitch.csv), and [standalone report](samples/report.html). All sample domains are reserved for examples. The live validators reject them.

## Prepare a permissioned CSV

Use a UTF-8 CSV with a single column named `url`, or include that column alongside other fields. Header matching ignores case and surrounding spaces. Only the URL column enters the Actor request. Example input for **fixture mode**:

```csv
name,url
"Juniper, Ceramics",https://juniper-ceramics.example/
Fable Bindery,https://fable-bindery.example/
```

Use only named public HTTP(S) business sites you have permission to audit. Paste clean public URLs without personal data, secret query parameters, or private paths. URL credentials, IP literals, single-label hosts, and common private or reserved suffixes are rejected. Use ASCII or Punycode hostnames. The checks are syntactic. Verify that submitted hostnames and redirect destinations resolve to public sites you control or have permission to scan. The Actor receives `checkDns: false`.

Blank lines are skipped. The tools normalize hostname and scheme case, remove fragments and default ports, and deduplicate in first-seen order. More than 10 unique URLs or malformed input stops the run before the API request. Each input CSV is limited to 100,000 characters.

## Run the Node.js CLI with Apify

Make `APIFY_TOKEN` available through your environment. The CLI reads the token only in live mode. Keep private inputs and generated reports outside `samples/`.

```sh
node scan-leads.mjs private-input.csv --out private-output
node scan-leads.mjs --help
```

A live run submits a Bearer-authenticated JSON POST to the Actor's synchronous dataset-items endpoint with `urls`, `maxConcurrency: 2`, `timeoutSecs: 15`, `checkDns: false`, and `minScoreFilter: 0`. There is one attempt and a five-minute client timeout. An HTTP or JSON error stops report generation. Check Apify run history after an error or timeout before deciding to start another paid run.

## Import the manual n8n workflow

1. In a modern stock n8n editor, use **Import from File** and select [n8n-workflow.json](n8n-workflow.json).
2. In **Paste permissioned CSV** (Edit Fields), replace the `csv` string with your header and rows, including actual line breaks.
3. In **Run website audit** (HTTP Request), select or create a **Header Auth** credential. Set its **Name** to `Authorization` and its **Value** to `Bearer YOUR_APIFY_TOKEN`, substituting your token in the credential editor. The workflow export contains no credential value.
4. Choose **Execute Workflow** once. In **Download sheet and report**, open the **Binary** output tab. Download `sheet` as `issue-and-pitch.csv` and `report` as `report.html`.

The workflow uses built-in Manual Trigger, Edit Fields, Code, and HTTP Request nodes. The HTTP node retains the full response so a successful empty JSON array reaches the report node. Empty results still produce both downloadable files. Executing the HTTP node again can incur another charge.

## Read and handle the audit results

Rows follow input order and match Actor items by `requestedUrl`. The two exports show the requested and final URLs, domain, audit status, score, tier, top issues, and suggested outreach angle. Tiers use the numeric `redesignOpportunityScore` on a 0–100 scale. HOT begins at 70 and WARM at 40. The exports calculate these thresholds consistently even if the Actor's `priorityTier` label differs.

A missing item, multiple items matching one input, or an invalid score gets an explicit status and blank score and tier. A genuine zero earns LOW. Unrequested items are ignored. Review issues and angles before using them in agency planning.

The sheet quotes CSV fields and neutralizes spreadsheet formula prefixes. The HTML escapes data, includes labeled table headers, and loads no external resources. Reports omit URL query strings and fragments, exclude extra Actor fields, and mask common email and phone patterns in free text. Inspect generated content before sharing it.

Apify receives the submitted URLs during live runs. In n8n, pasted CSV is part of the workflow configuration, so clear the field before sharing an export. Limit access to workflow data, credentials, Actor datasets, and downloaded files. The repository ignore list admits the named source, test, and sample files only.

## Need a custom integration or web app?
Explore [n8n lead automation ($350)](https://contra.com/s/LOP6NBr2-custom-n8n-ai-lead-qualification-and-follow-up-automation) or a [custom web app ($490)](https://contra.com/s/667AEWs6-replace-fragile-spreadsheets-and-manual-ops-with-one-coded-web-app).
