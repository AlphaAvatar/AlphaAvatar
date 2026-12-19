# AlphaAvatar Core

`avatar-core` provides transport-independent media, event and lifecycle contracts.
It does not depend on Agents, concrete plugins, model SDKs or LiveKit.

## 📦 Package structure

```text
alphaavatar/core/
├── cleanup.py          # Cancellation-safe waiting for owned cleanup.
├── lifecycle.py        # Components, phases and ordered lifecycle groups.
├── time.py             # RuntimeClock and runtime time ranges.
├── ipc.py              # Private local socket paths.
├── log/                # Diagnostic records, producers and error formatting.
├── env/                # Input observations, annotations and output envelopes.
├── media/              # AlphaAvatar-owned audio, image, video and text payloads.
├── session/            # Participants, accepted identity bindings and session events.
├── perception/         # Source lineage, event streams, windows and timelines.
├── turn/               # Committed input snapshots and independent consumers.
└── output/             # Delivery, canonical records, control and playback facts.
    ├── enums/
    ├── schemas/
    ├── runtime.py
    ├── stream.py
    ├── journal.py
    └── timeline.py
```

## Runtime contracts

| Runtime | Responsibility |
| --- | --- |
| `SessionRuntime` | Participants, accepted identity bindings and session events. |
| `PerceptionRuntime` | Normalized input evidence, source generations, annotations and time-aligned snapshots. |
| `TurnRuntime` | Committed input snapshots captured against a perception cutoff, with independent consumer cursors. |
| `OutputRuntime` | Validated output admission, exact interruption, completion and independent record/execution streams. |

Adapters normalize external data into `EnvObservation`. Producers submit `EnvOutput` to
OutputRuntime; the resulting `OutputEvent` adds runtime publication identity and timing.
Inputs and outputs are distinct contracts. Text output preserves whitespace; media reuses
validated frames rather than encoding them again for each consumer.

Identity belongs to typed scope/source fields. Context, Turn, Run, output and chunk IDs
are not interchangeable. Metadata is a bounded immutable extension, not a place for SDK
clients, tensors, media bytes or conflicting identity fields.

## Delivery and completion

Realtime `stream` subscriptions carry media and presentation. `records` admits canonical
batches for independent consumers such as Memory. `execution` carries bounded execution
observations for Status and diagnostics. Record admission is not database persistence,
client delivery or proof that a tool succeeded.

`TEXT_COMPLETE` seals source text; `AUDIO_COMPLETE` seals synthesis and alignment;
`COMPLETE` ends source production; `PLAYBACK` reports the transport's measured progress.
Interrupts resolve exact output identities when admitted and bypass ordinary queue
backpressure. Late callbacks cannot reinterpret an interrupt against a newer Run.

`IMMEDIATE` text does not require audio. `AUDIO_SYNCED` text is synthesized by Router and
released as captions according to playback progress. `MIRROR` is observational, not a
second user-visible response. Estimated timing is distinguished from measured duration;
finalization does not retract an already emitted caption prefix or change audio speed.

## Transcripts in speech order

The text stream gives every transcript as it is published, in the order STT requests end.
`PerceptionRuntime.transcript_reader()` gives one consumer the finals of each source
generation in the order their segments were spoken, from the stream's end when made:

- Each closed speech segment of a current generation awaits its transcript until a final or a
  `TRANSCRIPT_UNAVAILABLE` (whatever its `affects_input`) is published for it, its generation
  is retired by a newer one, or its generation is cancelled. A segment whose transcription
  already ended is not awaited again by a close that comes after (a first frame refused, an
  early error). Speech activity is not this state: it ends when the segment closes.
- A final whose generation still awaits an earlier segment is held; the reader keeps reading
  meanwhile, and gives it once that segment ends, with any finals ready after it. Nothing is
  sent for a segment that ended without words.
- Each held final keeps its own deadline, `hold_sec` from when it was held on the runtime's
  clock; finals released before it do not extend it. Past it, or past `max_held`, the reader
  moves past the awaited segments and says why (`hold_expired`, `capacity`); a final that comes for one after that is `late` and never
  follows a later final. A gap in the stream is `stream_gap`. Each is in the read's `skipped`
  and the input trace (`perception.transcript_skipped`, `perception.transcript_unawaited`).
- Source generations never wait for one another; awaited and ended segments are bounded. A
  reader serves one read at a time; closing it ends that read (it raises) and releases its own
  waits and reading of the text stream alone. Its results are `perception.schemas`'
  `OrderedTranscripts` and `TranscriptSkip`.

`PerceptionRuntime.started_at` is the session's media origin: `RuntimeTimeRange.offsets_ms()`
gives a range as whole milliseconds from it on the monotonic clock, one base for every source
and generation, whose wall clock is the origin's.

## Lifecycle and diagnostics

`LifecycleComponent` defines asynchronous `on_start()` / `on_stop()`. `LifecycleGroup`
starts phases in order and stops them in reverse; components within a phase run concurrently.
Cleanup owns partial initialization too. Cancellation does not silently abandon already
admitted work, and failed cleanup remains visible.

Core logging installs no handlers at import time. Modules use standard `logging`; Host
owns collection, formatting and file rotation. Optional Core event diagnostics are sampled,
may be dropped, and do not replace canonical records or execution outcomes. See
[Host settings](../avatar-host/README.md) and the user-facing
[workspace guide](../docs/layouts/avatar-workspace.md) for saved logs and backups.
