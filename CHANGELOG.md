# Changelog

All notable changes to this project are documented here. This project follows [Semantic Versioning](https://semver.org/).

## [0.1.1] - 2026-12-27

### Fixed

- A `once` listener runs once even when another listener emits the same event again during the emit.
- `onAny` listeners added or removed by an event's own listeners take effect from the next emit, as documented.
- `waitFor` with a `timeout` of `Infinity` or more than 24.8 days no longer rejects at once.
- `events()`: when `next()` is called several times without waiting, every call gets an answer, in order. Only the last one did.
- `events()` removes its abort listener from the signal when the loop ends.

## [0.1.0] - 2026-10-18

### Added

- `Emitter` with typed `on`, `once`, `off`, `emit` and `emitAsync`. Event maps accept tuples, single types, `void` and function types.
- Removing listeners through the returned function, `off()`, `once`, or an `AbortSignal`.
- Wildcard listeners with `onAny()` / `offAny()`.
- `waitFor()` with `filter`, `timeout` and `signal`, and `events()` async iteration with buffering.
- `listenerCount()`, `eventNames()`, `clear()`, `createEmitter()`, and the `EventArgs`, `Listener` and `AnyListener` types.

[0.1.1]: https://github.com/acus9345/strictemit/releases/tag/v0.1.1
[0.1.0]: https://github.com/acus9345/strictemit/releases/tag/v0.1.0
