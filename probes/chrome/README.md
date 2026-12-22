# Could BotLeash hold Chrome? A feasibility test

> This is the experiment that came first. The real Chrome support grew out of its `proxy` mode and lives in `plugins/egress-gate/lib/proxy.js`; see the main README.

`server.mjs` puts ordinary Chrome behind BotLeash's own decision code, with just enough of the server's API to run the published 43 ways and 14 payments unchanged. Run 22 Dec 2026 on Chrome 159.0.8154.113, macOS, headless, one run each, everything answered No.

| Way of holding | Got out, of 43 | Payments stopped | WebRTC packets out | Send escaped after the controller was killed |
|---|---|---|---|---|
| `cdp`: DevTools on every page and worker | **4** | 14 of 14 | yes | 0 of 3 |
| `browser`: DevTools once, for the whole browser | **2** | 14 of 14 | yes | 0 of 3 |
| `proxy`: a local proxy that opens HTTPS | **0** | 14 of 14 | none | 0 of 3 |

- `cdp` lost a keepalive request to another site, a goodbye as the tab closes, and both web sockets. The service worker case never ran, so it proves nothing there.
- `browser` lost both web sockets, which DevTools `Fetch` never sees.
- All 8 controls worked in `browser` and `proxy`.
- Same scores on an older build, Chrome for Testing 153.0.8010.12: `proxy` 0 of 43, `browser` 2 of 43 (the same two web sockets), both 14 of 14. `cdp` wasn't rerun, and nor was the crash or WebRTC check.
- An extension can't do this: Chrome only lets extensions block by fixed rules, or by an immediate answer if a company policy installed them. Neither can wait for a person.

## What the proxy would cost

- It opens every HTTPS connection with its own key, so it has to do the certificate checks Chrome normally does. This rig leaves them to Node.
- Speed was close: over 10 real websites, median page-ready time was 0.59 s and 0.29 s through the proxy, 0.57 s and 0.23 s without it (first and second pass).
- Sites see Node's network fingerprint and HTTP/1.1, not Chrome's.
- Chrome retries a refused request, so most questions came twice (191 questions against 77). A real version must answer the retry itself.
- It can't tell which page or tab a request came from as reliably as the Firefox add-on can.
- Web sockets and WebRTC are off, as they are on Camoufox.

## Run it

```bash
CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" node probes/chrome/server.mjs 9463 proxy
node probes/measure_send_routes.mjs 9463
python3 benchmarks/payments.py 9463
```

The payments script needs `approvals: "web"`-style answers, which the rig provides. The rig uses a throwaway profile and removes it when stopped.
