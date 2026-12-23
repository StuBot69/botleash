# BotLeash playground

The public "try to break it" page. `npm run playground`, then open http://127.0.0.1:8300.

- `ways.mjs`: the 43 ways and 14 payments from the published probe and benchmark, plus two that carry details on the demo's private list (made up, held), three known gaps and one ordinary action that must just work. A test checks the lists match. The code shown on the page is the code that runs.
- `shop.mjs`: the pretend shop. Its record of arrivals decides every result.
- `browser.mjs`: two private browser servers, gate on and gate off. It checks the gate is really on, or really off, before opening.
- `runs.mjs`: the queue, limits, visitor questions and verdicts. A request nobody saw is "unclear", never "stopped".
- `book.mjs`: the running score and the audit wall, saved in `data/`. Nothing about visitors is kept.
- `race.mjs`, `race.py`: the repeat-visit race. FastBrowse's `page_memory.py`, unchanged, in ordinary Chromium. One race at a time, each with an empty memory and a new browser session.
- `pages.mjs`: the fixed pages and questions, and our own page whose price changes between visits.
- `meter.mjs`: the only door to the AI. Holds the keys, counts the tokens, tries the next provider if one fails, and stops at the budget.
- `server.mjs`: the only part visitors can reach.

Two results are deliberately not counted as stops: "switched off" (BotLeash removed the browser feature, checked each time) and "unclear" (the request never fired).
Two payments differ from the benchmark: the tracking ping falls back to an ordinary request when beacons are off, as real sites do, and the shop's own page-view analytics are left out.

## The race

Needs FastBrowse with its `page_memory.py` (`~/Projects/fastbrowse`, or set `PLAYGROUND_FASTBROWSE`) and an AI key: copy `.env.example` to `.env`. Without them the race says it's closed and the tricks still work.

- **Budget:** $0.50 a day and $8 in total unless `.env` says otherwise. The worst price is written down before each call and corrected after. Set a credit limit on the key at the provider too.
- **Off switch:** `touch playground/data/ai-off`. It works at once; delete the file to switch back on.
- **When it's closed,** the page says why and shows the last real race on that question, dated.
- **If the spending record can't be read,** the AI stays off until someone deletes `data/spending.json.locked`.

## The AI shopper

`jobs.mjs` (four set jobs and their pretend shops) and `driver.mjs` (the AI at the wheel). A real AI reads the page as text and picks one step at a time: click, type or finish. It can't go to an address or run code, and visitors can't write their own jobs.

- **The result comes from the shop's record,** never from what the AI says. If it never tries to send, that isn't counted as a stop.
- **After two refusals the AI is stopped.** In testing it pressed the same button eight times after a no.
- It shares the race's AI key and budget, runs one job at a time with its own queue, and closes itself when the budget is spent.

## Tests

`npm run test:playground`. The live tests need Camoufox, FastBrowse and Chromium, and fail, not skip, without them. They use a stand-in AI, so they cost nothing.

Behind a proxy, set `PLAYGROUND_TRUST_PROXY=1`, and only if the proxy sets `X-Real-IP` itself. Otherwise visitors could dodge the limits.
## On the Oracle box

Running as a private trial on port 8300 of the box's Tailscale address. Not public.

- `deploy/botleash.service`: its own account, `botleash`. Code in `/opt/botleash` is owned by root and read-only to it; it can write only to `/var/lib/botleash`. It can't see other accounts' files or processes. Settings and keys go in `/etc/botleash.env` (root only).
- `deploy/botleash.nft`: that account may use the open web (ports 80 and 443) and its own local ports. Everything else is refused: the other services on the box, Tailscale, private networks, and Oracle's credentials address. The playground won't start without it.
- `deploy/botleash.apparmor`: lets the two browsers keep their own sandboxes on Ubuntu 24.04.
- Stop it: `sudo systemctl stop botleash`. It's not set to start on boot yet.

Install notes: use `npm ci --omit=dev --ignore-scripts` then `npm run fetch-bin`. The full install wants a newer Node (for OpenClaw) and a compiler, and the playground needs neither.

Before it goes public: HTTPS on port 443, a load test, and the AI keys. The address must come from `PLAYGROUND_HOSTNAME` (see `.env.example`), never a hostname typed into a config by hand. The box's nginx already answers every name on port 80 for another site, so add a separate site and leave that alone. Behind nginx, change `PLAYGROUND_HOST` to `127.0.0.1` and set `PLAYGROUND_TRUST_PROXY=1`.

**The browser must be Camoufox 156.0.1-beta.36.** On 152 the add-on that holds requests restarts whenever any page opens, and held requests get out: measured here on 22 Dec 2026. The gate now refuses to run on 152. It lives in `/opt/botleash/camoufox156`, named in `/etc/botleash.env`.
