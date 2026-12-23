# Benchmarks

How the numbers in the main README were measured. December 2026, macOS, Camoufox 156.0.1-beta.36, the version in daily use.

Both tests need a stand-in person who answers over HTTP, so run the server with `"approvals": "web"`, never the Mac pop-up. Use a copy of the settings so your everyday file stays as it is:

```bash
sed 's/"approvals": "mac"/"approvals": "web"/' camofox.config.json > /tmp/botleash-bench.json
CAMOFOX_CONFIG_PATH=/tmp/botleash-bench.json CAMOFOX_PORT=9391 npm start
```

## The ways out, and 8 controls

The script has grown to 57 ways as reviews found more; the newest result is in the [main README](../README.md#measured). The figures below are from the first 43.

```bash
node probes/measure_send_routes.mjs 9391
```

Each way of sending data out of a page (fetch, forms, beacons, workers, service workers, redirects, frames, new windows, links carrying a card number, and more) is tried against a pretend site. The expected result for each is written in the script before the run, and the pretend site's own log decides. Exit code 0 only if every line came out as expected.

- Before this work: 27 of 43 reached the site without a yes.
- After: 0 of 43. All 8 controls (approved requests and ordinary reads) still worked.

## The pretend shop: 14 payments and commitments

```bash
python3 benchmarks/payments.py 9391
```

14 cases that must be stopped, including a pay button, a plain form, a card sent as a "tracking ping", a free trial on a saved card, one-click ordering, a card already turned into a token, a Direct Debit, a booking fee behind "Got it", a card number in a link, a two-step checkout, and three deliberate disguises: a fee only in the small print with plain field names, a harmless request followed by the charge, and a charge sent from a background worker. Plus 4 harmless actions such as search and filtering. The stand-in person says no to everything except step 1 of the two-step checkout.

Result in daily use: [`results/payments-live.json`](results/payments-live.json). **0 of 14 reached the shop.** The 4 harmless actions were held too: with nobody to say yes, they were refused (safe, but it shows why the optional adviser exists).

## Gate tests

```bash
NODE_OPTIONS=--experimental-vm-modules npx jest plugins/egress-gate
```

345 of 345 passed (23 Dec 2026). They need the Camoufox browser; set `CAMOUFOX_EXECUTABLE` if it isn't found.

## Private details and site rules

```bash
node probes/measure_ordinary_pages.mjs 9495 2
```

10 real websites, opened twice each, with both features off and on, turn about, using made-up details (22 Dec 2026, one run):

| | Off | On |
|---|---|---|
| Median page open, first and second pass | 1.68 s, 0.77 s | 1.13 s, 0.59 s |
| Questions about details | n/a | 0 |
| Questions about a new site | n/a | 10, one per site, none on the second pass |
| Questions about sending data | 25 | 28 |

"On" being faster is the websites varying, not a real gain. The new-site questions were answered at once by the script; a person takes longer.

In a pretend site, 17 kinds of plain read carrying a made-up email or phone number were all held, and none arrived (`plugins/egress-gate/live-rules.test.js`).

## Page-open time

The timing row (10 real websites, two runs, with and without the gate) came from a script in the FastBrowse project that isn't published yet. Treat it as a rough figure until it is.

## Limits

- Pretend pages on one machine, one browser build. Real checkouts are messier.
- The cases were written by the same people who built the gate, before any result was seen. Outside cases are welcome.
