import { createWriteStream, rmSync } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ArgList } from './utils';
import type { InputSource } from './types';

export interface Input {
  source: InputSource;
  isFile: boolean;
  isStream: boolean;
  options: ArgList;
  /** Copy to a temporary file, so that ffmpeg can seek in it. */
  spool?: boolean;
  temp?: { file: Promise<string>; path?: string; users: number } | undefined;
}

/** What was read from a stream while deciding how to feed it to ffmpeg. */
export interface Peeked {
  head: Buffer[];
  ended: boolean;
  needsSeek: boolean;
  /** The stream failed before it could be piped. */
  error?: Error;
}

const PEEK_LIMIT = 1024 * 1024;
const tempDirs = new Set<string>();

function removeTempDirsOnExit(): void {
  for (const dir of tempDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Nothing more can be done while exiting
    }
  }
}

/**
 * MP4 and MOV files usually end with their index (the 'moov' box). ffmpeg then
 * has to seek, which it cannot do on a pipe. Returns undefined if more data is
 * needed to tell.
 */
export function mp4NeedsSeek(data: Buffer): boolean | undefined {
  const skippable = ['ftyp', 'free', 'skip', 'wide', 'uuid', 'pnot', 'styp', 'sidx'];
  let offset = 0;
  while (offset + 8 <= data.length) {
    const type = data.toString('latin1', offset + 4, offset + 8);
    if (type === 'mdat') return true;
    if (!skippable.includes(type)) return false; // 'moov', 'moof' or not an MP4 at all
    let size = data.readUInt32BE(offset);
    if (size === 1) {
      if (offset + 16 > data.length) return undefined;
      size = Number(data.readBigUInt64BE(offset + 8));
    }
    if (size < 8) return false;
    offset += size;
  }
  return undefined;
}

/** Read the start of a paused stream, leaving it paused again. */
export function peek(source: Readable, signal: AbortSignal): Promise<Peeked> {
  return new Promise((resolve, reject) => {
    const head: Buffer[] = [];
    let length = 0;

    const cleanup = () => {
      source.off('data', onData).off('end', onEnd).off('error', onError).off('close', onClose);
      signal.removeEventListener('abort', onAbort);
    };
    const finish = (ended: boolean, needsSeek: boolean) => {
      cleanup();
      if (!ended) source.pause();
      resolve({ head, ended, needsSeek });
    };
    const fail = (err: Error) => {
      cleanup();
      reject(err);
    };
    const onData = (chunk: Buffer | string) => {
      const data = typeof chunk === 'string'
        ? Buffer.from(chunk, source.readableEncoding ?? 'utf8')
        : chunk;
      head.push(data);
      length += data.length;
      const needsSeek = mp4NeedsSeek(Buffer.concat(head));
      if (needsSeek !== undefined || length > PEEK_LIMIT) finish(false, needsSeek ?? false);
    };
    const onEnd = () => finish(true, false);
    // Reported once ffmpeg has started, like errors that come later
    const onError = (error: Error) => {
      cleanup();
      resolve({ head, ended: true, needsSeek: false, error });
    };
    const onClose = () => onError(new Error('closed before it ended'));
    const onAbort = () => fail(signal.reason);

    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener('abort', onAbort);
    source.on('data', onData).on('end', onEnd).on('error', onError).on('close', onClose);
    source.resume();
  });
}

export function inputStreamError(err: Error): Error {
  return Object.assign(new Error('Input stream error: ' + err.message), { inputStreamError: err });
}

async function writeTemp(input: Input, peeked?: Peeked, signal?: AbortSignal): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), 'refluent-ffmpeg-'));
  if (!tempDirs.size) process.once('exit', removeTempDirsOnExit);
  tempDirs.add(dir);
  const file = path.join(dir, 'input');

  try {
    if (!input.isStream) {
      const handle = await open(file, 'wx', 0o600);
      try {
        await handle.writeFile(input.source as Uint8Array);
      } finally {
        await handle.close();
      }
    } else {
      const out = createWriteStream(file, { flags: 'wx', mode: 0o600 });
      for (const chunk of peeked?.head ?? []) out.write(chunk);
      if (peeked?.ended) {
        await new Promise<void>((resolve, reject) => {
          out.on('error', reject);
          out.end(resolve);
        });
      } else {
        await pipeline(input.source as Readable, out, signal ? { signal } : {});
      }
    }
  } catch (err) {
    await removeDir(dir);
    if (signal?.aborted) throw signal.reason;
    throw input.isStream ? inputStreamError(err as Error) : err;
  }
  return file;
}

async function removeDir(dir: string): Promise<void> {
  try {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    tempDirs.delete(dir);
    if (!tempDirs.size) process.off('exit', removeTempDirsOnExit);
  } catch {
    // Still in use: the exit handler tries again
  }
}

/** Get a path for a buffer or spooled stream. Pair every call with `releaseTemp`. */
export async function acquireTemp(
  input: Input,
  peeked?: Peeked,
  signal?: AbortSignal
): Promise<string> {
  const temp = (input.temp ??= { file: writeTemp(input, peeked, signal), users: 0 });
  temp.users++;
  try {
    return (temp.path = await temp.file);
  } catch (err) {
    if (input.temp === temp) input.temp = undefined;
    throw err;
  }
}

/**
 * Buffers can be written again, so their file goes with its last user. A
 * stream can be read only once: its file stays until a run has finished.
 */
export async function releaseTemp(input: Input, runFinished: boolean): Promise<void> {
  const { temp } = input;
  if (!temp) return;
  temp.users--;
  if (temp.users > 0 || (input.isStream && !runFinished)) return;
  input.temp = undefined;
  if (temp.path) await removeDir(path.dirname(temp.path));
}
