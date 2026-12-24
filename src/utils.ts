import type { FilterSpecification } from './types';

const nlRegexp = /\r\n|\r|\n/g;
export const streamRegexp = /^\[?(.*?)\]?$/;
export const isWindows = process.platform === 'win32';

export type Arg = string | number;

/** A list of arguments: call it to append, or use its methods. */
export interface ArgList<T = any> {
  (items: ReadonlyArray<T>): void;
  (...items: T[]): void;
  clear(): void;
  get(): T[];
  /** Items that follow `arg`, or undefined when `arg` is absent. */
  find(arg: T, count?: number): T[] | undefined;
  remove(arg: T, count?: number): void;
  clone(): ArgList<T>;
}

export function args<T = any>(): ArgList<T> {
  let list: T[] = [];
  const fn = ((...items: any[]) => {
    list = list.concat(items.length === 1 && Array.isArray(items[0]) ? items[0] : items);
  }) as ArgList<T>;
  fn.clear = () => { list = []; };
  fn.get = () => list;
  fn.find = (arg, count = 0) => {
    const index = list.indexOf(arg);
    return index === -1 ? undefined : list.slice(index + 1, index + 1 + count);
  };
  fn.remove = (arg, count = 0) => {
    const index = list.indexOf(arg);
    if (index !== -1) list.splice(index, count + 1);
  };
  fn.clone = () => {
    const copy = args<T>();
    copy(list);
    return copy;
  };
  return fn;
}

export function bracket(streamSpec: string): string {
  return streamSpec.replace(streamRegexp, '[$1]');
}

function brackets(specs: string | string[] | undefined): string {
  if (Array.isArray(specs)) return specs.map(bracket).join('');
  return typeof specs === 'string' ? bracket(specs) : '';
}

/** Turn filter specifications into ffmpeg filter strings. */
export function makeFilterStrings(
  filters: ReadonlyArray<string | FilterSpecification>
): string[] {
  const quote = (v: unknown) => (typeof v === 'string' && v.includes(',') ? `'${v}'` : v);

  return filters.map((spec) => {
    if (typeof spec === 'string') return spec;

    const { options } = spec;
    let text = brackets(spec.inputs) + spec.filter;

    if (options) {
      if (typeof options === 'string' || typeof options === 'number') {
        text += '=' + options;
      } else if (Array.isArray(options)) {
        text += '=' + options.map(quote).join(':');
      } else if (Object.keys(options).length) {
        text += '=' + Object.keys(options).map((k) => `${k}=${quote(options[k])}`).join(':');
      }
    }

    return text + brackets(spec.outputs);
  });
}

/** Convert a [[hh:]mm:]ss[.xxx] timemark into seconds. */
export function timemarkToSeconds(timemark: string | number): number {
  if (typeof timemark === 'number') return timemark;
  const negative = timemark.startsWith('-');
  const seconds = (negative ? timemark.slice(1) : timemark)
    .split(':')
    .reduce((total, part) => total * 60 + Number(part), 0);
  return negative ? -seconds : seconds;
}

function parseProgressLine(line: string): Record<string, string> | null {
  const progress: Record<string, string> = {};
  for (const part of line.replace(/=\s+/g, '=').trim().split(' ')) {
    const [key, value] = part.split('=', 2);
    if (value === undefined) return null; // Not a progress line
    progress[key!] = value;
  }
  return progress;
}

/** The parts of a command that the stderr parsers use. */
interface Emitter {
  emit(event: any, ...args: any[]): unknown;
  _ffprobeData?: any;
  _expectedDuration?(): number | undefined;
  _frameLimits?(): number[] | undefined;
}

/** Emit 'progress' if `line` is one of ffmpeg's statistics lines. */
export function extractProgress(command: Emitter, line: string): void {
  const progress = parseProgressLine(line);
  if (!progress) return;

  const data: Record<string, any> = {
    frames: parseInt(progress.frame!, 10),
    currentFps: parseInt(progress.fps!, 10),
    currentKbps: progress.bitrate ? parseFloat(progress.bitrate.replace('kbits/s', '')) : 0,
    targetSize: parseInt((progress.size || progress.Lsize)!, 10),
    timemark: progress.time
  };

  const duration = command._expectedDuration
    ? command._expectedDuration()
    : Number(command._ffprobeData?.format?.duration);

  const byTime = duration && progress.time
    ? (timemarkToSeconds(progress.time) / duration) * 100
    : NaN;
  const limits = command._frameLimits?.();
  let percent = byTime;

  if (limits?.length === 1) {
    // Done at the frame limit, or at the end of the input if that comes first
    const byFrames = (data.frames / limits[0]!) * 100;
    percent = Number.isFinite(byTime) ? Math.max(byTime, byFrames) : byFrames;
  } else if (limits) {
    // Several limited outputs, such as screenshots: ffmpeg counts the frames of
    // the first one only, so nothing is known until its last report
    percent = 'Lq' in progress || 'Lsize' in progress ? 100 : NaN;
  }
  if (Number.isFinite(percent)) data.percent = Math.min(100, Math.max(0, percent));

  command.emit('progress', data);
}

/**
 * Feed ffmpeg's stderr one line at a time; emits 'codecData' and returns true
 * once every input has been described.
 */
export function extractCodecData(command: Emitter, line: string, state: any): boolean {
  if (!('inputStack' in state)) {
    state.inputStack = [];
    state.inputIndex = -1;
    state.inInput = false;
  }

  const input = state.inputStack[state.inputIndex];
  let match: RegExpMatchArray | null;

  if ((match = line.match(/Input #[0-9]+, ([^ ]+),/))) {
    state.inInput = true;
    state.inputIndex++;
    state.inputStack[state.inputIndex] = { format: match[1], audio: '', video: '', duration: '' };
  } else if (state.inInput && (match = line.match(/Duration: ([^,]+)/))) {
    input.duration = match[1];
  } else if (state.inInput && (match = line.match(/Audio: (.*)/))) {
    input.audio_details = match[1]!.split(', ');
    input.audio = input.audio_details[0];
  } else if (state.inInput && (match = line.match(/Video: (.*)/))) {
    input.video_details = match[1]!.split(', ');
    input.video = input.video_details[0];
  } else if (/Output #\d+/.test(line)) {
    state.inInput = false;
  } else if (/Stream mapping:|Press (\[q\]|ctrl-c) to stop/.test(line)) {
    command.emit('codecData', ...state.inputStack);
    return true;
  }

  return false;
}

/** The last stderr lines that do not start with a space or a square bracket. */
export function extractError(stderr: string): string {
  let messages: string[] = [];
  for (const line of stderr.split(nlRegexp)) {
    if (line.startsWith(' ') || line.startsWith('[')) messages = [];
    else messages.push(line);
  }
  return messages.join('\n');
}

export interface LinesRing {
  /** Calls `cb` for each line, including those already in the ring. */
  callback(cb: (line: string) => void): void;
  append(data: string | Buffer): void;
  get(): string;
  close(): void;
}

/** Keeps the last `maxLines` lines appended to it (0 or less for unlimited). */
export function linesRing(maxLines: number): LinesRing {
  const callbacks: Array<(line: string) => void> = [];
  const max = maxLines - 1;
  let lines: string[] = [];
  let current: string | null = null;
  let closed = false;

  const push = (line: string) => {
    for (const cb of callbacks) cb(line);
    lines.push(line);
  };
  const trim = () => {
    if (max > -1 && lines.length > max) lines = lines.slice(lines.length - max);
  };

  return {
    callback(cb) {
      lines.forEach((line) => cb(line));
      callbacks.push(cb);
    },
    append(data) {
      const text = String(data);
      if (closed || !text) return;
      const parts = ((current ?? '') + text).split(nlRegexp);
      current = parts.pop()!;
      if (parts.length) {
        parts.forEach(push);
        trim();
      }
    },
    get() {
      return (current === null ? lines : [...lines, current]).join('\n');
    },
    close() {
      if (closed) return;
      if (current !== null) {
        push(current);
        trim();
        current = null;
      }
      closed = true;
    }
  };
}
