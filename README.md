# refluent-ffmpeg

A drop-in replacement for [`fluent-ffmpeg`](https://github.com/fluent-ffmpeg/node-fluent-ffmpeg), which is
deprecated and archived. Same API, written in TypeScript, no dependencies, and it works with current FFmpeg.

You need Node.js 20 or later, and `ffmpeg` and `ffprobe` on your `PATH` (or call `setFfmpegPath()`).

## Switch without changing your code

```sh
npm install fluent-ffmpeg@npm:@yogendra66/refluent-ffmpeg
npm uninstall @types/fluent-ffmpeg
```

Your `require('fluent-ffmpeg')` and `import` lines keep working. To replace it inside other packages too,
add this to your `package.json`:

```json
{ "overrides": { "fluent-ffmpeg": "npm:@yogendra66/refluent-ffmpeg@^0.1.0" } }
```

Or install it under its own name with `npm install @yogendra66/refluent-ffmpeg`.

## Use

```ts
import ffmpeg from '@yogendra66/refluent-ffmpeg';

ffmpeg('input.avi')
  .videoCodec('libx264')
  .size('1280x?')
  .on('progress', (p) => console.log(p.percent))
  .on('error', (err) => console.error(err.message))
  .on('end', () => console.log('done'))
  .save('output.mp4');

// Or with promises
await ffmpeg('input.avi').size('1280x?').saveAsync('output.mp4');
const info = await ffmpeg.ffprobeAsync('output.mp4');
```

The [fluent-ffmpeg documentation](https://github.com/fluent-ffmpeg/node-fluent-ffmpeg#readme) applies as it is.
For the background, read [why this exists and how the MP4 fixes work](https://dev.to/yogendranath_babu/fluent-ffmpeg-is-deprecated-here-is-a-replacement-that-needs-no-code-changes-4chg).

## What is fixed

| In fluent-ffmpeg 2.1.3 | Here |
|---|---|
| Piping MP4 to a stream or HTTP response fails | Works: the output is fragmented automatically, unless you set `-movflags` |
| MP4 from a stream often fails, because its index is at the end | Detected, and copied to a temporary file only when needed |
| No Buffer input | `ffmpeg(buffer)` and `ffmpeg.ffprobe(buffer, cb)` |
| `percent` is missing from progress, or ignores `-t` and `-ss` | Reported for files, streams and buffers, for the part you convert. With several screenshots, only at the end |
| `complexFilter()` cannot chain filters | An inner array is one chain: `[['scale=640:-2', 'fps=30'], ...]` |
| Screenshots at percentages fail with a stream | Work |
| `availableFilters()` is empty, and `lavfi` is "not available", on recent FFmpeg | Fixed |
| `end` can come before the output file stream is fully written | Waits for file streams and HTTP responses |
| Cloning a command that has outputs throws | Works |
| On Windows, `kill()` and timeouts leave FFmpeg running if Chocolatey or Scoop installed it | The real FFmpeg is stopped |

## What is new

- `runAsync()`, `saveAsync(path)` and `ffprobeAsync()`. Errors carry `stdout` and `stderr`.
- `availableFormats()` and its siblings return a promise when called without a callback.
- `spoolInput()` copies the last stream input to a temporary file first. Use it for several input streams.

## What is different

- `percent` never goes above 100.
- With a stream as input, `start` fires once the first data has arrived.
- On Windows, `ffmpeg.exe` is no longer picked up from the current directory. Call `setFfmpegPath()` for that.
- Files inside the package, such as `fluent-ffmpeg/lib/utils`, cannot be imported.

## Safety

Arguments go to FFmpeg without a shell, but FFmpeg itself can open URLs and local files. Do not pass input
names, output names, options or filters from users without checking them.

## Licence

MIT. Derived from fluent-ffmpeg, © its contributors.
