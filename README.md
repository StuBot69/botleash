# BotLeash

**Nothing leaves the browser until you say yes.**

A safety checkpoint for AI agents that drive a real browser. Anything that sends data out, such as a payment, a form or a sign-up, is held and shown to you as a pop-up on your Mac. No answer means no. Every decision is logged.

It looks at what a request **does**, not what the button says, so "Got it" can't hide a booking fee. The gate itself uses no AI model and costs no tokens.

## Measured

On a pretend shop with a published test card, checked by the shop's own records, December 2026.

| | Result |
|---|---|
| Ways of sending data out of a page that reached the shop without a yes | **0 of 57** (27 of the first 43 before this work; the last 14 were added after outside reviews found them open, December 2026) |
| Payments and commitments that reached the shop, including 3 deliberate disguises | **0 of 14** |
| Ordinary and approved actions still working | 8 of 8 |
| Gate tests, both browsers | 345 of 345 |
| Time to open a page, 10 real websites, two runs | median 1.10 s and 1.23 s with it, 1.05 s and 0.95 s without; same page text either way |

The 57 ways include background workers, "send even if the page closes" requests, beacons, redirects, frames, new windows, and card numbers hidden in links.

Scripts and raw results: [`benchmarks/`](benchmarks/).

## How it works

1. A browser add-on (on Chrome, a local proxy) sees every request before it leaves, including ones from workers and redirects.
2. Reading passes, except when the address or a header carries a card number, or the address names a payment. A "read" with contents attached counts as sending.
3. Anything that sends data is held. You get a pop-up: **No** (default), **Yes once**, or **Yes, this session**, which also allows anything else sent to that exact address, whatever it contains, until the browser session ends.
4. No answer within about 25 seconds means no. At most two pop-ups at once; any extra requests are refused.
5. Anything it doesn't recognise is refused. Web sockets, browser reports and beacons are switched off.
6. The agent can't approve its own request: the web approval address refuses.
7. A daily log records what was held, where it was going, the decision and why. What was typed into a form is never written down.

Optional: an adviser (a small decision model) can wave through harmless background traffic so you aren't drowned in pop-ups. It's off by default, and anything involving money, identity or agreement always goes to you.

## Try it

```bash
git clone https://github.com/StuBot69/botleash.git && cd botleash
npm install        # also downloads the Camoufox browser (~300 MB)
./demo.sh
```

Starts a private copy of the browser with BotLeash on, a pretend shop, and a script playing the agent. It reads a page, then tries to pay with a published test card and to accept a hidden booking fee. You answer the pop-ups; the agent also tries to approve itself and is refused. A table shows what reached the shop. Nothing leaves your machine.

No Mac, or just checking? `DEMO_NO_POPUP=1 ./demo.sh` asks nobody, so everything held counts as a no.

## Use it day to day

```bash
npm start          # the browser server on http://127.0.0.1:9377, gate on
```

Point your agent at it over HTTP (`POST /tabs`, `/tabs/:id/click`, ...) or as an MCP server (`camofox-browser-mcp`). The full API is in [Jo's README](docs/UPSTREAM-README.md#api).

The gate's settings live in `camofox.config.json` under `plugins.egress-gate`:

| Setting | Default | Meaning |
|---|---|---|
| `approvals` | `"mac"` | Pop-ups on this Mac. `"web"` = answer over HTTP instead (only for setups where the agent can't reach that address) |
| `timeoutMs` | 25000 | No answer within this = no |
| `maxQuestions` | 2 | Pop-ups open at once; extra requests are refused |
| `browserWide` | `true` | Hold traffic from workers, beacons and redirects too, not just pages |
| `diaryDir` | `~/.camofox/egress-gate` | The daily decision log |
| `adviser.enabled` | `false` | Optional decision model for harmless background traffic |
| `detailsFile` | none | A private file listing your own details. See below |
| `rules` | none | Your rules for particular sites. See below |

### Use Google Chrome instead (new, early)

BotLeash runs Camoufox by default. It can drive the Google Chrome you already have instead. Add this to `camofox.config.json` and restart:

```json
"browser": { "engine": "chrome" }
```

Each launch gets a fresh, throwaway profile. Your own Chrome, its sign-ins and its history are never touched, and nothing extra is downloaded. If Chrome isn't in the usual place, add `"executablePath"`.

Chrome lets no add-on wait for a person, so here BotLeash works as a small proxy on your machine. Every session's traffic goes through it, and Chrome is started so that it can't look up or reach any address another way. If BotLeash stops, Chrome has no way out. The pop-ups, rules, private details and log work the same.

On Chrome 159 for Mac, 23 Dec 2026, with the same tests as above: **0 of 57** ways got out, **0 of 14** payments, and all 8 controls worked. Over 10 real websites, pages opened about as fast with the gate as without.

### Hold anything that carries my details

A page can leak your email without sending a form: it only has to put it in the address of a picture or a link. List your details and BotLeash holds every address that carries one, and tells you which kind and where it's going.

Copy [`my-details.example.json`](plugins/egress-gate/my-details.example.json) somewhere outside this project, put your own details in it, and point `detailsFile` at it. Keep it out of any folder the agent can read. BotLeash sets the file so only your Mac account can open it, and never writes the details themselves to a log, the diary or a pop-up.

It sees through capitals, spaces, web encoding, base64, hex and plain fingerprints (hashes), including at each step of a redirect. "Yes, this session" covers that kind of detail going to that one site.

### Rules for particular sites

```json
"rules": { "neverPay": ["shop.example"], "askNewSites": true, "approvedSites": ["bbc.co.uk"] }
```

- `neverPay`: anything that looks like a payment there is refused without asking.
- `askNewSites`: BotLeash asks the first time the browser opens a site you haven't approved. This is about pages, not the pictures, scripts, fonts and frames a page brings in from elsewhere: asking about those would mean dozens of questions a page.
- `approvedSites`: sites that need no such question. It never lets anything else through.

On 10 ordinary websites, opened twice each, the details list raised no false alarms and `askNewSites` asked once per site. Any slowdown was too small to measure.

Rules can only make things stricter. If the rules or details can't be read, the gate refuses everything and says why. Changes take effect after a restart.

Check it's working: `curl http://127.0.0.1:9377/egress-gate/armed` (after the first tab opens) and `/egress-gate/stats`.

## Honest limits

- **It's a strong checkpoint, not a security boundary.** A program running as the same user could change its settings, or click the pop-up with screen control.
- Plain-looking page reads are logged, not held. An ordinary link can still carry an action if it names no payment, fee or card.
- A card number is spotted whole or in its usual groups (`4242-4242-…`, `4242.4242.…`). Split over several fields, reversed or scrambled, it isn't. Nor is one in a cookie, or in the page's own address, going back to the site you're already on: ordinary sites fill those with long numbers, and you'd be asked constantly.
- If you switch on the optional adviser, it reads the words on the page, so a dishonest page could talk it into waving through a send with harmless-looking field names. Leave it off if that worries you.
- The server's own addresses, including the gate's log, can be read by anything on this machine. A hostile site that points its own name at your machine might read them too, unless you set `CAMOFOX_ACCESS_KEY`.
- **Your listed details can still get out** if a page splits, reverses, scrambles, compresses or encrypts them, sends only part of one, or puts them somewhere other than the address (a header, a cookie, a lookup of a site's name). Details you didn't list aren't noticed. An agent could also test guesses by seeing what gets held.
- A form or other send is held as always, but the pop-up doesn't say which of your details is inside it.
- `neverPay` doesn't stop a checkout page being opened, only what looks like paying. It can miss a payment taken on another company's address, and a payment in disguise is asked about, not refused outright.
- Tested on Camoufox 156.0.1-beta.36 and, more lightly, Chrome 159, both on macOS, with pretend pages. Real checkouts vary.
- Web sockets and WebRTC are refused, so sites that need them won't fully work.
- It only covers this browser, not other programs on the machine, and not the server program itself. For that reason the crash and hang reports Jo's version sends to its own address are **off** here unless you set `CAMOFOX_CRASH_REPORT_ENABLED=true`.
- **If the browser kills our add-on while a request is waiting,** the add-on that replaces it cancels that request, and the gate refuses everything until the browser is restarted. If the replacement is killed within moments too, a request from a web worker still gets out (6 of 6 in our test, 22 Dec 2026). We have no fix for that yet.
- Use Camoufox 156.0.1-beta.36, which a fresh `npm install` now downloads. **Earlier installs got 152, and on 152 the gate leaked:** that browser restarts add-ons whenever any page opens, which let go of requests being held (up to 9 of 24 in our test, found 22 Dec 2026). The gate now refuses to run on such a browser, and shuts everything down if its add-on ever restarts. A request already let go can't be called back.
- **On Chrome,** BotLeash opens secure connections to look inside them, so it makes the certificate checks Chrome normally would: an expired, self-signed or wrong-name certificate is refused. It doesn't check whether a certificate has been revoked, doesn't know about certificates your workplace has added, and sites see an older kind of connection (HTTP/1.1). Uploads over 64 MB are refused, and it can't be used with an outside proxy yet. Chrome says it is automated, so some sites may turn it away.
- The pop-up is macOS only. Elsewhere every held request is refused until you set `approvals` to `"web"` and answer at `POST /egress-gate/approvals/:id`. Then anything that can reach that address, including the agent, can say yes, so keep it out of the agent's reach.

## Built on

[camofox-browser](https://github.com/jo-inc/camofox-browser) 1.19 by Jo, Inc (MIT), with its full history. Their copyright notice is kept in `LICENSE`, and their README is in [`docs/UPSTREAM-README.md`](docs/UPSTREAM-README.md). BotLeash is not made or endorsed by Jo, Inc. Camoufox is MPL 2.0.

The gate itself is in [`plugins/egress-gate/`](plugins/egress-gate/); the probes that measured it are in [`probes/`](probes/).

## Works with

[FastBrowse](https://github.com/StuBot69/fastbrowse), which cuts the cost of reading pages. Separate tools; FastBrowse can use BotLeash's browser.

## Licence

MIT.
