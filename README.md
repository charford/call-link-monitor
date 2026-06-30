# Call Link Monitor

Call Link Monitor is a static, browser-based network quality monitor for video calls.

It tracks browser-level request latency over time, highlights packet-loss-like failures, and gives a simple verdict for whether the current connection is likely to affect calls.

## Live Demo

[Open Call Link Monitor](https://charford.github.io/call-link-monitor/)

## Why Browser-Based?

Browsers cannot send ICMP ping packets. Instead, this app repeatedly measures the time it takes to complete a lightweight `fetch()` request to a configurable HTTPS endpoint.

That means it does not measure raw ICMP latency, but it does capture conditions that matter to browser-based calls:

- latency spikes
- request stalls
- failed requests
- timeout events
- jitter between successful probes

## Features

- live latency chart
- warning and poor latency thresholds
- packet-loss-style failure ticks
- off-scale spike markers
- sustained impact shading
- video-call-oriented verdicts
- configurable probe URL and thresholds
- CSV export
- localStorage settings persistence
- installable mobile web app metadata
- no backend required

## Verdict States

- `Idle`: no test has started
- `Starting`: waiting for the first probe result
- `Good`: recent samples look healthy
- `Watch`: one severe recent jitter event or elevated average latency
- `Unstable`: sustained jitter
- `Poor`: poor average latency or repeated severe jitter
- `Packet loss`: recent failed probe or timeout

## Default Logic

The default thresholds are tuned for video-call usability rather than raw network benchmarking:

- warning latency: `100 ms`
- poor latency: `200 ms`
- jitter warning: `50 ms`
- severe jitter: `100 ms`
- recent loss window: `15 s`
- status window: `60 s`
- chart display cap: `300 ms`

Large spikes still count in the stats, but the chart clips them visually and marks them as off-scale events so the normal latency range remains readable.

## Running Locally

Because this is a static app, any static file server will work:

```bash
python3 -m http.server 8765
```

Then open:

```text
http://127.0.0.1:8765/
```

## Files

```text
index.html
styles.css
app.js
manifest.webmanifest
icon.png
```

## Probe URL Notes

The default probe URL must support CORS, because browser `fetch()` requests are subject to cross-origin rules.

If you use a custom probe target, make sure it:

- supports HTTPS
- responds quickly
- allows browser requests from your app origin
- is lightweight enough to poll repeatedly

## Privacy

All samples are stored in memory in the browser. Settings are stored in `localStorage`. No data is sent anywhere except to the configured probe URL.

## Limitations

- This is not ICMP ping.
- Browser fetch timing includes browser/network stack behavior.
- CORS restrictions limit which probe URLs can be used.
- A failed fetch is treated as loss-equivalent, but it may represent DNS, TLS, CORS, routing, or server failure.

## License

MIT. See [LICENSE](LICENSE).
