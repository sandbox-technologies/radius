# Radius and Electron performance

[Radius #721](https://github.com/sandbox-technologies/radius/pull/721) · [Electron #346](https://github.com/sandbox-technologies/electron/pull/346)

The original stress run finished **338 of 421** interactions before streaming ended.
The optimized preview finished **all 421**, and every conversation matched the generated output.

## What changed

- Moved chat processing into radiusd so agents can keep working without repainting hidden conversations.
- Batched background updates and reduced repeat SQLite reads, decoding and transfers.
- Kept visible chats responsive with incremental updates, virtualized history and scroll anchoring.
- Protected active tabs and cold Space restores. Closed chats now leave the quick Undo cache after a short delay.
- Kept draft text, selections, attachments and scroll position independent for each view of a conversation.

## What we measured

The packaged macOS arm64 preview paired Radius `223e3c5b` with Electron `f2dfb0e30d`.
The VM had 2 CPUs and 4 GiB RAM. It ran 70 tabs in seven Spaces, 5,000 historical turns
and eight simultaneous 60 Hz streams for 15 minutes.

| Measure | Previous passing preview | Optimized preview |
| --- | ---: | ---: |
| Typing p95 | 120 ms | 90 ms |
| Tab switch p95 | 779 ms | 618 ms |
| Summed app footprint including radiusd at cycle 416 | 5,489 MiB | 5,304 MiB |
| Guest swap at cycle 416 | 1,088 MiB | 812 MiB |

These are single matched runs. Timings include automation overhead, not calibrated display latency.

- All 438,784 persisted events matched in sequence and by conversation digest. Verification took 29.21 seconds, inside the 120-second test limit but above the 10-second target.
- All 857 navigation steps, eight drafts, seven documents and the download passed. The three cold Spaces returned in 2.46, 1.01 and 1.53 seconds.
- All three close cycles had zero retained chat pages at 60 seconds. Undo during streaming and after completion showed no measured scroll drift.
- PDF split reloads, unsplitting and closing during reload passed. The historical disposed-frame crash was not reproduced.
- Moved tabs retained their icons without loading the lazy tab. Its source placeholder still appeared gray.

## What remains

One immediate switch showed a stale frame. A repeat was clean, but the capture clock did not qualify.
Synthetic media stayed connected; real microphone continuity and authenticated retry still need manual checks.
Full TypeScript checks were not clean. Electron `45.7.0-sandbox.2.0.66` was published from
`976375e9` and is now pinned in Radius. The measurements above are from the preview.
Radius has not been released.
