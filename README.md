# BotLeash

**Nothing leaves the browser until you say yes.**

A safety checkpoint for AI agents that drive a real browser. Anything that sends data out, such as a payment, a form or a sign-up, is held and shown to you as a pop-up on your Mac. No answer means no. Every decision is logged.

It looks at what a request **does**, not what the button says, so "Got it" can't hide a booking fee. The gate itself uses no AI model and costs no tokens.

## Measured

On a pretend shop with a published test card, checked by the shop's own records, December 2026, against the version running in daily use.

| | Result |
|---|---|
| Ways of sending data out of a page that reached the shop without a yes | **0 of 43** (27 of 43 before this work) |
| Payments and commitments that reached the shop, including 3 deliberate disguises | **0 of 14** |
| Ordinary and approved actions still working | 8 of 8 |
| Gate tests | 209 of 209 |
| Time to open a page, 10 real websites, two runs | median 1.10 s and 1.23 s with it, 1.05 s and 0.95 s without; same page text either way |

The 43 ways include background workers, "send even if the page closes" requests, beacons, redirects, frames, new windows, and card numbers hidden in links.

Scripts and raw results: [`benchmarks/`](benchmarks/).

## How it works

1. A browser add-on sees every request before it leaves, including ones from workers and redirects.
2. Reading passes, except for addresses that carry a card number or name a payment.
3. Anything that sends data is held. You get a pop-up: **No** (default), **Yes once**, or **Yes, this session**.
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

Check it's working: `curl http://127.0.0.1:9377/egress-gate/armed` (after the first tab opens) and `/egress-gate/stats`.

## Honest limits

- **It's a strong checkpoint, not a security boundary.** A program running as the same user could change its settings, or click the pop-up with screen control.
- Plain-looking page reads are logged, not held. An ordinary link can still carry an action if it names no payment, fee or card.
- Tested on one browser build (Camoufox 156.0.1-beta.36 on macOS), with pretend pages. Real checkouts vary.
- Web sockets and WebRTC are refused, so sites that need them won't fully work.
- It only covers this browser, not other programs on the machine, and not the server program itself. For that reason the crash and hang reports Jo's version sends to its own address are **off** here unless you set `CAMOFOX_CRASH_REPORT_ENABLED=true`.
- **If the browser kills our add-on while a request is waiting,** the add-on that replaces it cancels that request, and the gate refuses everything until the browser is restarted. If the replacement is killed within moments too, a request from a web worker still gets out (6 of 6 in our test, 22 Dec 2026). We have no fix for that yet.
- Use Camoufox 156.0.1-beta.36, which a fresh `npm install` now downloads. **Earlier installs got 152, and on 152 the gate leaked:** that browser restarts add-ons whenever any page opens, which let go of requests being held (up to 9 of 24 in our test, found 22 Dec 2026). The gate now refuses to run on such a browser, and shuts everything down if its add-on ever restarts. A request already let go can't be called back.
- The pop-up is macOS only. Elsewhere every held request is refused until you set `approvals` to `"web"` and answer at `POST /egress-gate/approvals/:id`. Then anything that can reach that address, including the agent, can say yes, so keep it out of the agent's reach.

## Built on

[camofox-browser](https://github.com/jo-inc/camofox-browser) 1.19 by Jo, Inc (MIT), with its full history. Their copyright notice is kept in `LICENSE`, and their README is in [`docs/UPSTREAM-README.md`](docs/UPSTREAM-README.md). BotLeash is not made or endorsed by Jo, Inc. Camoufox is MPL 2.0.

The gate itself is in [`plugins/egress-gate/`](plugins/egress-gate/); the probes that measured it are in [`probes/`](probes/).

## Works with

[FastBrowse](https://github.com/StuBot69/fastbrowse), which cuts the cost of reading pages. Separate tools; FastBrowse can use BotLeash's browser.

## Licence

MIT.
