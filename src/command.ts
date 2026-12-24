import { type ChildProcess, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdir } from 'node:fs/promises';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import { PassThrough, type Readable, type Writable } from 'node:stream';
import { type Aliases, aliases } from './aliases';
import * as binaries from './binaries';
import { runFfprobe } from './ffprobe';
import { acquireTemp, type Input, inputStreamError, type Peeked, peek, releaseTemp } from './inputs';
import { builtinPresets } from './presets';
import { type SizeData, sizeFilters } from './sizes';
import type * as T from './types';
import * as utils from './utils';

const OUTPUT_LISTS = ['audio', 'audioFilters', 'video', 'videoFilters', 'sizeFilters', 'options'] as const;

/** Formats that ffmpeg cannot write to a pipe unless the file is fragmented. */
const FRAGMENTABLE = ['mp4', 'mov', 'ipod', 'm4v', 'm4a', '3gp', '3g2', 'psp', 'f4v'];

type OptionValue = string | number;

interface Output extends Record<(typeof OUTPUT_LISTS)[number], utils.ArgList> {
  target?: string | Writable;
  isFile: boolean;
  flags: { flvmeta?: boolean };
  pipeopts: T.PipeOptions;
  sizeData?: SizeData;
}

export interface FfmpegCommandConstructor {
  new (options?: T.FfmpegCommandOptions): FfmpegCommand;
  new (input?: T.InputSource, options?: T.FfmpegCommandOptions): FfmpegCommand;
  (options?: T.FfmpegCommandOptions): FfmpegCommand;
  (input?: T.InputSource, options?: T.FfmpegCommandOptions): FfmpegCommand;
  readonly prototype: FfmpegCommand;
}

function isFilePath(target: string): boolean {
  const protocol = target.match(/^([a-z]{2,}):/i);
  return !protocol || protocol[1]!.toLowerCase() === 'file';
}

/** Split 'name value' strings, unless options were passed as separate arguments. */
function optionList(options: any[]): any[] {
  if (options.length > 1) return options;
  return options.flat(1).flatMap((option) => {
    const split = String(option).split(' ');
    return split.length === 2 ? split : [option];
  });
}

function filterList(filters: any[]): string[] {
  return utils.makeFilterStrings(filters.length > 1 ? filters : filters.flat(1));
}

function largestVideoStream(meta: T.FfprobeData, message: string) {
  let largest = { width: 0, height: 0 } as T.FfprobeStream;
  for (const stream of meta.streams) {
    if (
      stream.codec_type === 'video' &&
      stream.width! * stream.height! > largest.width! * largest.height!
    ) {
      largest = stream;
    }
  }
  if (!largest.width) throw new Error('No video stream in input, ' + message);
  return largest;
}

/**
 * Hand a promise's outcome to a callback, outside of the promise chain: errors
 * thrown by user code are then ordinary uncaught exceptions.
 */
function toCallback<V>(promise: Promise<V>, callback: (err: any, value?: any) => void): void {
  promise.then(
    (value) => process.nextTick(callback, null, value),
    (err) => process.nextTick(callback, err)
  );
}

class Command extends EventEmitter<T.CommandEvents> {
  declare options: T.FfmpegCommandOptions & { stdoutLines: number; niceness: number };
  declare logger: T.FfmpegCommandLogger;
  /** The running ffmpeg process, from 'start' until it has finished. */
  declare ffmpegProc?: ChildProcess | undefined;

  /** @internal */ declare _inputs: Input[];
  /** @internal */ declare _currentInput?: Input;
  /** @internal */ declare _outputs: Output[];
  /** @internal */ declare _currentOutput: Output;
  /** @internal */ declare _global: utils.ArgList;
  /** @internal */ declare _complexFilters: utils.ArgList;
  /** @internal */ declare _ffprobeData?: T.FfprobeData | undefined;
  /** @internal */ declare _inputDurations: Array<number | undefined>;
  /** @internal */ declare _concatenates: boolean;
  /** @internal */ declare _preparing?: AbortController | undefined;
  /** @internal */ declare _launcher?: boolean;
  /** @internal */ declare _killedWith?: NodeJS.Signals | undefined;

  constructor(input?: T.InputSource | T.FfmpegCommandOptions, options?: T.FfmpegCommandOptions) {
    super();
    initialize(this as unknown as FfmpegCommand, input, options);
  }

  /** Copy this command. Outputs are not copied, but options set before any output are. */
  clone(): FfmpegCommand {
    const clone = new FfmpegCommand();
    clone.options = { ...this.options };
    clone.logger = this.logger;
    clone._concatenates = this._concatenates;
    clone._inputs = this._inputs.map((input) => ({
      ...input,
      options: input.options.clone(),
      temp: undefined
    }));
    clone._currentInput = clone._inputs[this._inputs.indexOf(this._currentInput!)]!;

    if (!('target' in this._outputs[0]!)) {
      const from = this._currentOutput;
      const to = clone._currentOutput;
      for (const key of OUTPUT_LISTS) to[key] = from[key].clone();
      if (from.sizeData) to.sizeData = { ...from.sizeData };
      to.flags = { ...from.flags };
    }

    clone._global = this._global.clone();
    clone._complexFilters = this._complexFilters.clone();
    return clone;
  }

  // ---- Inputs ----

  /** Add an input: a path or URL, a readable stream, or a Buffer. */
  input(source: T.InputSource): this {
    let isStream = false;
    if (typeof source !== 'string' && !(source instanceof Uint8Array)) {
      if (!source || !('readable' in source) || !source.readable) throw new Error('Invalid input');
      if (this._inputs.some((input) => input.isStream && !input.spool)) {
        throw new Error('Only one input stream is supported');
      }
      isStream = true;
      source.pause();
    }
    this._inputs.push((this._currentInput = {
      source,
      isFile: typeof source === 'string' && isFilePath(source),
      isStream,
      options: utils.args()
    }));
    return this;
  }

  /**
   * Copy the last added stream input to a temporary file before processing, so
   * that ffmpeg can seek in it. Allows several input streams, and screenshots
   * at percentages. MP4 streams that need this are detected automatically.
   */
  spoolInput(): this {
    this._requireInput().spool = true;
    return this;
  }

  inputFormat(format: string): this {
    this._requireInput().options('-f', format);
    return this;
  }

  inputFps(fps: OptionValue): this {
    this._requireInput().options('-r', fps);
    return this;
  }

  /** Read the input at its native frame rate. */
  native(): this {
    this._requireInput().options('-re');
    return this;
  }

  seekInput(seek: OptionValue): this {
    this._requireInput().options('-ss', seek);
    return this;
  }

  loop(duration?: OptionValue): this {
    this._requireInput().options('-loop', '1');
    if (duration !== undefined) this.duration(duration);
    return this;
  }

  /** @internal */
  _requireInput(): Input {
    if (!this._currentInput) throw new Error('No input specified');
    return this._currentInput;
  }

  // ---- Audio ----

  noAudio(): this {
    this._currentOutput.audio.clear();
    this._currentOutput.audioFilters.clear();
    this._currentOutput.audio('-an');
    return this;
  }

  audioCodec(codec: string): this {
    this._currentOutput.audio('-acodec', codec);
    return this;
  }

  /** Bitrate in kbps, with or without the 'k' suffix. */
  audioBitrate(bitrate: OptionValue): this {
    this._currentOutput.audio('-b:a', String(bitrate).replace(/k?$/, 'k'));
    return this;
  }

  audioChannels(channels: OptionValue): this {
    this._currentOutput.audio('-ac', channels);
    return this;
  }

  /** Sample rate in Hz. */
  audioFrequency(freq: OptionValue): this {
    this._currentOutput.audio('-ar', freq);
    return this;
  }

  audioQuality(quality: OptionValue): this {
    this._currentOutput.audio('-aq', quality);
    return this;
  }

  audioFilters(filters: string | T.AudioVideoFilter | ReadonlyArray<string | T.AudioVideoFilter>): this;
  audioFilters(...filters: Array<string | T.AudioVideoFilter>): this;
  audioFilters(...filters: any[]): this {
    this._currentOutput.audioFilters(filterList(filters));
    return this;
  }

  // ---- Video ----

  noVideo(): this {
    this._currentOutput.video.clear();
    this._currentOutput.videoFilters.clear();
    this._currentOutput.video('-vn');
    return this;
  }

  videoCodec(codec: string): this {
    this._currentOutput.video('-vcodec', codec);
    return this;
  }

  /** Bitrate in kbps, with or without the 'k' suffix. */
  videoBitrate(bitrate: OptionValue, constant?: boolean): this {
    const rate = String(bitrate).replace(/k?$/, 'k');
    this._currentOutput.video('-b:v', rate);
    if (constant) {
      this._currentOutput.video('-maxrate', rate, '-minrate', rate, '-bufsize', '3M');
    }
    return this;
  }

  videoFilters(filters: string | T.AudioVideoFilter | ReadonlyArray<string | T.AudioVideoFilter>): this;
  videoFilters(...filters: Array<string | T.AudioVideoFilter>): this;
  videoFilters(...filters: any[]): this {
    this._currentOutput.videoFilters(filterList(filters));
    return this;
  }

  fps(fps: OptionValue): this {
    this._currentOutput.video('-r', fps);
    return this;
  }

  frames(frames: OptionValue): this {
    this._currentOutput.video('-vframes', frames);
    return this;
  }

  // ---- Size ----

  /** Keep the display aspect ratio when the input has non-square pixels. */
  keepDAR(): this {
    return this.videoFilters([
      {
        filter: 'scale',
        options: { w: 'if(gt(sar,1),iw*sar,iw)', h: 'if(lt(sar,1),ih/sar,ih)' }
      },
      { filter: 'setsar', options: '1' }
    ]);
  }

  /** '640x480', '640x?', '?x480' or '50%'. */
  size(size: string): this {
    return this._resize({ size });
  }

  /** A number or 'X:Y'; used when the size has a '?'. */
  aspect(aspect: OptionValue): this {
    let ratio = Number(aspect);
    if (isNaN(ratio)) {
      const match = String(aspect).match(/^(\d+):(\d+)$/);
      if (!match) throw new Error('Invalid aspect ratio: ' + aspect);
      ratio = Number(match[1]) / Number(match[2]);
    }
    return this._resize({ aspect: ratio });
  }

  autopad(color: string): this;
  autopad(pad?: boolean, color?: string): this;
  autopad(pad: boolean | string = true, color?: string): this {
    if (typeof pad === 'string') {
      color = pad;
      pad = true;
    }
    return this._resize({ pad: pad ? color || 'black' : false });
  }

  /** @internal */
  _resize(change: SizeData): this {
    const output = this._currentOutput;
    const data = (output.sizeData = { ...output.sizeData, ...change });
    output.sizeFilters.clear();
    output.sizeFilters(sizeFilters(data));
    return this;
  }

  // ---- Outputs ----

  /** Add an output: a path or URL, or a writable stream. */
  output(target: string | Writable, pipeopts?: T.PipeOptions): this {
    const isString = typeof target === 'string';
    if (!target || (!isString && !(('writable' in target) && target.writable))) {
      throw new Error('Invalid output');
    }
    if (!isString && this._outputs.some((o) => o.target && typeof o.target !== 'string')) {
      throw new Error('Only one output stream is supported');
    }

    // Options set before the first output belong to it
    if ('target' in this._currentOutput) this._newOutput();
    this._currentOutput.target = target;
    this._currentOutput.isFile = isString && isFilePath(target);
    this._currentOutput.pipeopts = pipeopts || {};
    return this;
  }

  /** @internal */
  _newOutput(): void {
    const output = { isFile: false, flags: {}, pipeopts: {} } as Output;
    for (const key of OUTPUT_LISTS) output[key] = utils.args();
    this._outputs.push((this._currentOutput = output));
  }

  seek(seek: OptionValue): this {
    this._currentOutput.options('-ss', seek);
    return this;
  }

  duration(duration: OptionValue): this {
    this._currentOutput.options('-t', duration);
    return this;
  }

  format(format: string): this {
    this._currentOutput.options('-f', format);
    return this;
  }

  map(spec: string): this {
    this._currentOutput.options('-map', utils.bracket(spec));
    return this;
  }

  /** Run flvmeta or flvtool2 on the output file. */
  flvmeta(): this {
    this._currentOutput.flags.flvmeta = true;
    return this;
  }

  // ---- Custom options ----

  inputOptions(options: OptionValue | ReadonlyArray<OptionValue>): this;
  inputOptions(...options: OptionValue[]): this;
  inputOptions(...options: any[]): this {
    this._requireInput().options(optionList(options));
    return this;
  }

  outputOptions(options: OptionValue | ReadonlyArray<OptionValue>): this;
  outputOptions(...options: OptionValue[]): this;
  outputOptions(...options: any[]): this {
    this._currentOutput.options(optionList(options));
    return this;
  }

  /**
   * Set the complex filtergraph, replacing any previous one. Items are separate
   * chains; wrap filters in an inner array to put them in the same chain.
   */
  complexFilter(
    spec: string | T.FilterSpecification | ReadonlyArray<T.ComplexFilterItem>,
    map?: string | ReadonlyArray<string>
  ): this {
    const items = (Array.isArray(spec) ? spec : [spec]) as T.ComplexFilterItem[];
    const chains = items.map((item) =>
      utils.makeFilterStrings(Array.isArray(item) ? item : [item as string]).join(',')
    );
    this._complexFilters.clear();
    this._complexFilters('-filter_complex', chains.join(';'));
    for (const streamSpec of typeof map === 'string' ? [map] : map ?? []) {
      this._complexFilters('-map', utils.bracket(streamSpec));
    }
    return this;
  }

  /** Apply a preset function, or a preset by name. */
  preset(preset: string | T.PresetFunction): this {
    const self = this as unknown as FfmpegCommand;
    if (typeof preset === 'function') {
      preset(self);
      return this;
    }

    const file = this.options.presets ? path.join(this.options.presets, preset) : preset;
    try {
      const loaded = this.options.presets
        ? createRequire(path.resolve('index.js'))(path.resolve(file))
        : builtinPresets[preset];
      if (!loaded) throw new Error('no such preset');
      if (typeof loaded.load !== 'function') {
        throw new Error('preset ' + file + ' has no load() function');
      }
      loaded.load(self);
    } catch (err) {
      throw new Error(`preset ${file} could not be loaded: ${(err as Error).message}`);
    }
    return this;
  }

  // ---- Binaries and capabilities ----

  setFfmpegPath(file: string): this {
    binaries.setPath('ffmpeg', file);
    return this;
  }

  setFfprobePath(file: string): this {
    binaries.setPath('ffprobe', file);
    return this;
  }

  setFlvtoolPath(file: string): this {
    binaries.setPath('flvtool', file);
    return this;
  }

  /** @internal */ _forgetPaths(): void { binaries.forgetPaths(); }
  /** @internal */ _getFfmpegPath(cb: T.Callback<string>): void { this._path('ffmpeg', cb); }
  /** @internal */ _getFfprobePath(cb: T.Callback<string>): void { this._path('ffprobe', cb); }
  /** @internal */ _getFlvtoolPath(cb: T.Callback<string>): void { this._path('flvtool', cb); }

  /** @internal */
  _path(tool: 'ffmpeg' | 'ffprobe' | 'flvtool', callback: T.Callback<string>): void {
    const known = binaries.knownPath(tool);
    if (known !== undefined) callback(null, known);
    else toCallback(binaries[`${tool}Path`](), callback);
  }

  availableFilters(callback: T.FiltersCallback): void;
  availableFilters(): Promise<T.Filters>;
  availableFilters(callback?: T.FiltersCallback): Promise<T.Filters> | void {
    return this._available('filters', callback);
  }

  availableCodecs(callback: T.CodecsCallback): void;
  availableCodecs(): Promise<T.Codecs>;
  availableCodecs(callback?: T.CodecsCallback): Promise<T.Codecs> | void {
    return this._available('codecs', callback);
  }

  availableEncoders(callback: T.EncodersCallback): void;
  availableEncoders(): Promise<T.Encoders>;
  availableEncoders(callback?: T.EncodersCallback): Promise<T.Encoders> | void {
    return this._available('encoders', callback);
  }

  availableFormats(callback: T.FormatsCallback): void;
  availableFormats(): Promise<T.Formats>;
  availableFormats(callback?: T.FormatsCallback): Promise<T.Formats> | void {
    return this._available('formats', callback);
  }

  /** @internal */
  _available(kind: Parameters<typeof binaries.available>[0], callback?: T.Callback<any>): any {
    const result = binaries.available(kind);
    return callback ? toCallback(result, callback) : result;
  }

  /** @internal */
  _checkCapabilities(callback: (err?: Error | null) => void): void {
    toCallback(this._assertCapabilities(), (err) => (err ? callback(err) : callback()));
  }

  /** @internal */
  async _assertCapabilities(): Promise<T.Encoders> {
    const [formats, encoders] = await Promise.all([
      binaries.available('formats'),
      binaries.available('encoders')
    ]);

    const check = (
      what: string,
      lists: utils.ArgList[],
      option: string,
      supported: (name: string) => boolean | undefined
    ) => {
      const missing = lists
        .map((list) => list.find(option, 1)?.[0])
        .filter((name) => name !== undefined && !supported(name));
      if (missing.length) {
        const [s, are] = missing.length > 1 ? ['s', 'are'] : ['', 'is'];
        throw new Error(`${what}${s} ${missing.join(', ')} ${are} not available`);
      }
    };
    const encodes = (type: string) => (name: string) =>
      name === 'copy' || encoders[name]?.type === type;

    check('Output format', this._outputs.map((o) => o.options), '-f', (f) => formats[f]?.canMux);
    check('Input format', this._inputs.map((i) => i.options), '-f', (f) => formats[f]?.canDemux);
    check('Audio codec', this._outputs.map((o) => o.audio), '-acodec', encodes('audio'));
    check('Video codec', this._outputs.map((o) => o.video), '-vcodec', encodes('video'));
    return encoders;
  }

  // ---- ffprobe ----

  /** Probe the last input, or the one at `index`. */
  ffprobe(callback: T.FfprobeCallback): void;
  ffprobe(index: number, callback: T.FfprobeCallback): void;
  ffprobe(options: string[], callback: T.FfprobeCallback): void;
  ffprobe(index: number, options: string[], callback: T.FfprobeCallback): void;
  ffprobe(...params: any[]): void {
    const callback = params.pop();
    const index = params.find((p) => typeof p === 'number');
    const options = params.find((p) => Array.isArray(p)) ?? [];
    const input = index === undefined ? this._currentInput : this._inputs[index];
    if (!input) {
      callback(new Error(index === undefined ? 'No input specified' : 'Invalid input index'));
      return;
    }
    toCallback(this._probe(input, options), callback);
  }

  /** Promise version of `ffprobe()`. */
  ffprobeAsync(options: string[] = [], index?: number): Promise<T.FfprobeData> {
    return new Promise((resolve, reject) => {
      const done: T.FfprobeCallback = (err, data) => (err ? reject(err) : resolve(data));
      if (index === undefined) this.ffprobe(options, done);
      else this.ffprobe(index, options, done);
    });
  }

  /** @internal */
  async _probe(input: Input, options: string[] = []): Promise<T.FfprobeData> {
    if (typeof input.source === 'string') return runFfprobe(input.source, options);
    if (input.isStream && !input.spool && !input.temp) {
      return runFfprobe(input.source as Readable, options);
    }
    try {
      return await runFfprobe(await acquireTemp(input), options);
    } finally {
      await releaseTemp(input, false);
    }
  }

  // ---- Processing ----

  /** The arguments that ffmpeg would get, for inspection and tests. */
  _getArguments(): any[] {
    const args: any[] = [];

    for (const input of this._inputs) {
      const { source, temp } = input;
      const from = typeof source === 'string' ? source : temp?.path ?? 'pipe:0';
      args.push(...input.options.get(), '-i', from);
    }

    args.push(...this._global.get());
    if (this._outputs.some((output) => output.isFile)) args.push('-y');
    args.push(...this._complexFilters.get());

    for (const output of this._outputs) {
      const { target } = output;
      const audioFilters = output.audioFilters.get();
      const videoFilters = output.videoFilters
        .get()
        .concat(utils.makeFilterStrings(output.sizeFilters.get()));

      args.push(...output.audio.get());
      if (audioFilters.length) args.push('-filter:a', audioFilters.join(','));
      args.push(...output.video.get());
      if (videoFilters.length) args.push('-filter:v', videoFilters.join(','));
      args.push(...output.options.get());

      if (typeof target === 'string') {
        args.push(target);
      } else if (target) {
        const format = output.options.find('-f', 1)?.[0];
        if (FRAGMENTABLE.includes(format) && !output.options.get().includes('-movflags')) {
          args.push('-movflags', 'frag_keyframe+empty_moov+default_base_moof');
        }
        args.push('pipe:1');
      }
    }

    return args;
  }

  /**
   * How long the output is expected to last, as far as inputs and options tell.
   * @internal
   */
  _expectedDuration(): number | undefined {
    const seconds = (list: utils.ArgList, option: string) => {
      const value = list.find(option, 1)?.[0];
      const number = value === undefined ? NaN : utils.timemarkToSeconds(value);
      return Number.isFinite(number) ? number : undefined;
    };
    const trim = (length: number | undefined, list: utils.ArgList) => {
      const from = seconds(list, '-ss') ?? 0;
      const to = seconds(list, '-to');
      const limits = [
        length === undefined ? undefined : length - Math.max(0, from),
        seconds(list, '-t') ?? (to === undefined ? undefined : to - from)
      ].filter((limit) => limit !== undefined);
      return limits.length ? Math.min(...limits) : undefined;
    };

    const probed = Number(this._ffprobeData?.format?.duration) || undefined;
    const inputs = this._inputs.map((input, i) =>
      trim(this._inputDurations[i] ?? (i === 0 ? probed : undefined), input.options)
    );
    const known = inputs.filter((length) => length !== undefined);
    const input = this._concatenates
      ? known.length ? known.reduce((sum, length) => sum + length, 0) : undefined
      : inputs[0] ?? known[0];
    return trim(input, this._outputs[0]!.options);
  }

  /**
   * The frame limit of each output, if they all have one.
   * @internal
   */
  _frameLimits(): number[] | undefined {
    const limits = this._outputs.map(({ video, options }) => Number(
      ['-vframes', '-frames:v', '-frames']
        .flatMap((name) => [video.find(name, 1)?.[0], options.find(name, 1)?.[0]])
        .find((value) => value !== undefined)
    ));
    return limits.every((limit) => limit > 0) ? limits : undefined;
  }

  /** Start processing. Listen for 'end' and 'error', or use `runAsync()`. */
  run(): this {
    if (!this._outputs.some((output) => 'target' in output)) {
      throw new Error('No output specified');
    }
    this._ffprobeData = undefined;
    this._inputDurations = [];

    const cleanup = () =>
      Promise.all(this._inputs.map((input) => releaseTemp(input, true)));

    toCallback(this._prepare(), (err, prepared) => {
      if (err) {
        void cleanup();
        this.emit('error', err, null, null);
        return;
      }
      this._launch(prepared.command, prepared.args, prepared.peeked, cleanup);
    });
    return this;
  }

  /** @internal */
  async _prepare(): Promise<{ command: string; args: string[]; peeked?: Peeked | undefined }> {
    const command = await binaries.ffmpegPath();
    if (!command) throw new Error('Cannot find ffmpeg');
    const encoders = await this._assertCapabilities();

    for (const output of this._outputs) {
      if (output.flags.flvmeta && !output.isFile) {
        this.logger.warn('Updating flv metadata is only supported for files');
        output.flags.flvmeta = false;
      }
    }

    const peeked = await this._prepareInputs();

    const args = this._getArguments().map(String);
    for (let i = 0; i < args.length; i++) {
      if ((args[i] === '-acodec' || args[i] === '-vcodec') && encoders[args[i + 1]!]?.experimental) {
        args.splice(i + 2, 0, '-strict', 'experimental');
        i += 3;
      }
    }
    return { command, args, peeked };
  }

  /**
   * Write buffers and streams that need seeking to temporary files. Returns
   * what was already read from the stream that will be piped, if there is one.
   * @internal
   */
  async _prepareInputs(): Promise<Peeked | undefined> {
    const pending = this._inputs.filter((input) => typeof input.source !== 'string');
    if (!pending.length) return undefined;

    // Reading the input can take long, so timeouts and kill() apply here too
    const { timeout } = this.options;
    const controller = (this._preparing = new AbortController());
    const timer = timeout
      ? setTimeout(() => controller.abort(timeoutError(timeout)), timeout * 1000)
      : undefined;

    let piped: Peeked | undefined;
    try {
      for (const input of pending) {
        if (!input.isStream || input.spool || input.temp) {
          await acquireTemp(input, undefined, controller.signal);
          continue;
        }
        const peeked = await peek(input.source as Readable, controller.signal);
        if (peeked.needsSeek) {
          this.logger.debug('Input stream needs seeking, copying it to a temporary file');
          await acquireTemp(input, peeked, controller.signal);
        } else {
          piped = peeked;
        }
      }
      return piped;
    } finally {
      clearTimeout(timer);
      this._preparing = undefined;
    }
  }

  /** @internal */
  _launch(
    command: string,
    args: string[],
    peeked: Peeked | undefined,
    cleanup: () => Promise<unknown>
  ): void {
    const { niceness, timeout, stdoutLines, cwd } = this.options;
    const inputStream = this._inputs.find((input) => input.isStream && !input.temp);
    const output = this._outputs.find((o) => o.target && typeof o.target !== 'string');
    const target = output?.target as Writable | undefined;
    const stdout = utils.linesRing(stdoutLines);
    const stderr = utils.linesRing(stdoutLines);

    // A quiet log level also hides the statistics that progress is read from
    const quiet = args.some((arg) => arg === '-loglevel' || arg === '-v');
    if (quiet && this.listenerCount('progress')) {
      if (!args.includes('-stats') && !args.includes('-nostats')) args.unshift('-stats');
      if (typeof this._inputs[0]?.source === 'string') {
        this._probe(this._inputs[0]).then((data) => { this._ffprobeData = data; }, () => {});
      }
    }

    const nice = niceness && !utils.isWindows;
    const proc = spawn(
      nice ? 'nice' : command,
      nice ? ['-n', String(niceness), command, ...args] : args,
      { windowsHide: true, ...(cwd ? { cwd } : {}) }
    );
    this.ffmpegProc = proc;
    this._launcher = !nice && binaries.isLauncher(command);
    this._killedWith = undefined;

    let timer: NodeJS.Timeout | undefined;
    let settled = false;
    const settle = (err?: Error | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) this.emit('error', err, stdout.get(), stderr.get());
      else this.emit('end', stdout.get(), stderr.get());
    };

    // ---- End of the process: wait for its captured output too
    let exit: { code: number | null; signal: string | null } | undefined;
    let stderrClosed = false;
    let stdoutClosed = !!target;
    let finished = false;
    const finish = (spawnError?: Error) => {
      if (finished || (!spawnError && !(exit && stderrClosed && stdoutClosed))) return;
      finished = true;
      clearTimeout(timer);
      this.ffmpegProc = undefined;
      void cleanup();

      if (spawnError) return settle(spawnError);
      const signal = exit!.signal ?? (exit!.code ? this._killedWith : undefined);
      if (signal) return settle(new Error('ffmpeg was killed with signal ' + signal));
      if (exit!.code) {
        const reason = utils.extractError(stderr.get());
        return settle(new Error(`ffmpeg exited with code ${exit!.code}: ${reason}`));
      }
      whenWritten(target, output?.pipeopts, () => {
        if (settled || !this._outputs.some((o) => o.flags.flvmeta)) return settle();
        toCallback(this._updateFlvMetadata(), settle);
      });
    };

    proc.on('error', (err) => { if (proc.pid === undefined) finish(err); });
    proc.on('exit', (code, signal) => {
      exit = { code, signal };
      finish();
    });

    // ---- ffmpeg's log
    const codecs = {};
    let codecsKnown = false;
    let durationPending = false;
    stderr.callback((line) => {
      if (/^Input #\d+/.test(line)) {
        this._inputDurations.push(undefined);
        durationPending = true;
      }
      const duration = durationPending && line.match(/^\s*Duration: ([\d:.]+)/);
      if (duration) {
        this._inputDurations[this._inputDurations.length - 1] = utils.timemarkToSeconds(duration[1]!);
        durationPending = false;
      }
      this.emit('stderr', line);
      if (!codecsKnown) codecsKnown = utils.extractCodecData(this, line, codecs);
      utils.extractProgress(this, line);
    });
    proc.stderr.setEncoding('utf8').on('data', (text) => stderr.append(text));
    proc.stderr.on('close', () => {
      stderr.close();
      stderrClosed = true;
      finish();
    });

    // Writing to a process that stopped reading is not an error by itself
    proc.stdin.on('error', () => {});

    if (proc.pid === undefined) return; // The 'error' event follows

    this.emit('start', 'ffmpeg ' + args.join(' '));

    if (inputStream) {
      feed(inputStream.source as Readable, peeked, proc.stdin, (err) => {
        settle(inputStreamError(err));
        this._terminate(proc);
      });
    }

    if (timeout) {
      timer = setTimeout(() => {
        settle(timeoutError(timeout));
        this._terminate(proc);
      }, timeout * 1000);
    }

    if (target) {
      let written = false;
      proc.stdout.on('end', () => { written = true; });
      proc.stdout.pipe(target, output!.pipeopts);
      target.on('close', () => {
        if (written || finished) return; // ffmpeg is done, only its exit is missing
        this.logger.debug('Output stream closed, scheduling kill for ffmpeg process');
        setTimeout(() => {
          if (written || finished) return;
          settle(new Error('Output stream closed'));
          this._terminate(proc);
        }, 20);
      });
      target.on('error', (err) => {
        this.logger.debug('Output stream error, killing ffmpeg process');
        settle(Object.assign(new Error('Output stream error: ' + err.message), {
          outputStreamError: err
        }));
        this._terminate(proc, 'SIGKILL');
      });
    } else {
      proc.stdout.setEncoding('utf8').on('data', (text) => stdout.append(text));
      proc.stdout.on('close', () => {
        stdout.close();
        stdoutClosed = true;
        finish();
      });
    }
  }

  /** @internal */
  async _updateFlvMetadata(): Promise<void> {
    const tool = await binaries.flvtoolPath();
    if (!tool) throw new Error('Cannot find flvmeta or flvtool2');
    await Promise.all(this._outputs.filter((o) => o.flags.flvmeta).map((output) =>
      new Promise<void>((resolve, reject) => {
        const file = output.target as string;
        spawn(tool, ['-U', file], { windowsHide: true, stdio: 'ignore' })
          .on('error', (err) => reject(new Error(`Error running ${tool} on ${file}: ${err.message}`)))
          .on('exit', (code, signal) => {
            if (!code && !signal) return resolve();
            const reason = signal ? 'received signal ' + signal : 'exited with code ' + code;
            reject(new Error(`${tool} ${reason} when running on ${file}`));
          });
      })
    ));
  }

  /** Run, and resolve when ffmpeg has finished. */
  runAsync(): Promise<T.RunResult> {
    return this._settled(() => this.run());
  }

  /** Save to a file, and resolve when ffmpeg has finished. */
  saveAsync(target: string): Promise<T.RunResult> {
    return this._settled(() => this.save(target));
  }

  /** @internal */
  _settled(start: () => void): Promise<T.RunResult> {
    return new Promise((resolve, reject) => {
      const done = () => { this.off('end', onEnd).off('error', onError); };
      const onEnd = (stdout: string | null, stderr: string | null) => {
        done();
        resolve({ stdout: stdout ?? '', stderr: stderr ?? '' });
      };
      const onError = (err: Error, stdout: string | null, stderr: string | null) => {
        done();
        reject(Object.assign(err, { stdout: stdout ?? '', stderr: stderr ?? '' }));
      };
      this.on('end', onEnd).on('error', onError);
      try {
        start();
      } catch (err) {
        done();
        reject(err);
      }
    });
  }

  /** Change the process priority, from -20 to 20. Ignored on Windows. */
  renice(niceness = 0): this {
    if (utils.isWindows) return this;
    if (niceness < -20 || niceness > 20) {
      this.logger.warn(`Invalid niceness value: ${niceness}, must be between -20 and 20`);
    }
    niceness = Math.min(20, Math.max(-20, niceness));
    this.options.niceness = niceness;

    const pid = this.ffmpegProc?.pid;
    if (pid) {
      const failed = (why: string) => this.logger.warn(`could not renice process ${pid}: ${why}`);
      spawn('renice', [String(niceness), '-p', String(pid)])
        .on('error', (err) => failed(err.message))
        .on('exit', (code, signal) => {
          if (signal) failed('renice was killed by signal ' + signal);
          else if (code) failed('renice exited with ' + code);
          else this.logger.info(`successfully reniced process ${pid} to ${niceness} niceness`);
        });
    }
    return this;
  }

  /** Send a signal to ffmpeg, SIGKILL by default. */
  kill(signal: NodeJS.Signals | (string & {}) = 'SIGKILL'): this {
    if (this.ffmpegProc) {
      this._terminate(this.ffmpegProc, signal as NodeJS.Signals);
    } else if (this._preparing) {
      this._preparing.abort(new Error('ffmpeg was killed with signal ' + signal));
    } else {
      this.logger.warn('No running ffmpeg process, cannot send signal');
    }
    return this;
  }

  /** @internal */
  _terminate(proc: ChildProcess, signal: NodeJS.Signals = 'SIGTERM'): void {
    const ends = ['SIGKILL', 'SIGTERM', 'SIGINT', 'SIGQUIT'].includes(signal);
    if (!this._launcher || !ends || proc.exitCode !== null) {
      proc.kill(signal);
      return;
    }
    // Signals always end a process on Windows, so ending the whole tree is the same
    this._killedWith = signal;
    spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
      detached: true, // Also finishes when this process is about to exit
      windowsHide: true,
      stdio: 'ignore'
    })
      .on('error', () => proc.kill(signal))
      .on('exit', (code) => { if (code) proc.kill(signal); })
      .unref();
  }

  // ---- Recipes ----

  /** Add an output file and run. */
  save(target: string): this {
    return this.output(target).run();
  }

  /** Add an output stream and run. Without a stream, returns a new PassThrough. */
  pipe(options?: T.PipeOptions): PassThrough;
  pipe<S extends Writable>(stream: S, options?: T.PipeOptions): S;
  pipe(stream?: Writable | T.PipeOptions, options?: T.PipeOptions): Writable {
    if (stream && !('writable' in stream)) {
      options = stream as T.PipeOptions;
      stream = undefined;
    }
    const target = (stream as Writable | undefined) ?? new PassThrough();
    this.output(target, options).run();
    return target;
  }

  /** Take screenshots at the given timemarks, or `count` evenly spaced ones. */
  screenshots(config: number | T.ScreenshotsConfig = 1, folder?: string): this {
    const settings: T.ScreenshotsConfig = typeof config === 'number' ? { count: config } : { ...config };
    const input = this._requireInput();
    const { count, size } = settings;
    let marks = settings.timestamps ?? settings.timemarks;

    if (!marks) {
      if (!count) {
        throw new Error('Cannot take screenshots: neither a count nor a timemark list are specified');
      }
      marks = Array.from({ length: count }, (_, i) => (100 / (1 + count)) * (i + 1) + '%');
    }
    if (size !== undefined && !/^(\d+x\d+|\d+x\?|\?x\d+|\d+%)$/.test(size)) {
      throw new Error('Invalid size parameter: ' + size);
    }

    toCallback(
      this._planScreenshots(input, marks, settings, settings.folder ?? folder ?? '.'),
      (err, plan: { times: number[]; files: string[]; names: string[] }) => {
        if (err) {
          this.emit('error', err, null, null);
          return;
        }
        this.emit('filenames', plan.names);

        // Scale once, then split into one stream per screenshot
        const streams = plan.times.map((_, i) => 'screen' + i);
        const split: T.FilterSpecification = {
          filter: 'split',
          options: plan.times.length,
          outputs: streams
        };
        const scaling: T.FilterSpecification[] = [];
        if (size !== undefined) {
          this.size(size);
          this._currentOutput.sizeFilters.get().forEach((filter, i) => scaling.push({
            ...filter,
            ...(i > 0 ? { inputs: 'size' + (i - 1) } : {}),
            outputs: 'size' + i
          }));
          this._currentOutput.sizeFilters.clear();
          split.inputs = 'size' + (scaling.length - 1);
        }

        const first = plan.times[0]!;
        this.seekInput(first);
        plan.files.forEach((file, i) => {
          this.output(file).frames(1).map(streams[i]!);
          if (i > 0) this.seek(plan.times[i]! - first);
        });
        this.complexFilter([...scaling, split]).run();
      }
    );
    return this;
  }

  /** @internal */
  async _planScreenshots(
    input: Input,
    marks: ReadonlyArray<number | string>,
    { filename = 'tn.png', size }: T.ScreenshotsConfig,
    folder: string
  ) {
    const isPercent = (mark: number | string) => /^[\d.]+%$/.test(String(mark));
    let pattern = filename;
    if (!pattern.includes('.')) pattern += '.png';
    if (marks.length > 1 && !/%(s|0*i)/.test(pattern)) {
      const { dir, name, ext } = path.parse(pattern);
      pattern = path.join(dir, name + '_%i' + ext);
    }

    const needsMeta = marks.some(isPercent) || (/%[whr]/.test(pattern) && !/^\d+x\d+$/.test(size ?? ''));
    // Probing would use up a stream, so keep a copy of it
    if (needsMeta && input.isStream) input.spool = true;
    const meta = needsMeta ? await this._probe(input) : undefined;

    let times: number[];
    if (marks.some(isPercent)) {
      const video = largestVideoStream(meta!, 'cannot take screenshots');
      let duration = Number(video.duration);
      if (isNaN(duration)) duration = Number(meta!.format.duration);
      if (isNaN(duration)) {
        throw new Error('Could not get input duration, please specify fixed timemarks');
      }
      times = marks.map((mark) =>
        isPercent(mark) ? (duration * parseFloat(String(mark))) / 100 : utils.timemarkToSeconds(mark)
      );
    } else {
      times = marks.map(utils.timemarkToSeconds);
    }
    times.sort((a, b) => a - b);

    if (/%[bf]/.test(pattern)) {
      if (typeof input.source !== 'string') {
        throw new Error('Cannot replace %f or %b when using an input stream');
      }
      const { base, name } = path.parse(input.source);
      pattern = pattern.replace(/%f/g, () => base).replace(/%b/g, () => name);
    }

    if (/%[whr]/.test(pattern)) {
      let width: number;
      let height: number;
      const fixed = size?.match(/^(\d+)x(\d+)$/);
      if (fixed) {
        [width, height] = [Number(fixed[1]), Number(fixed[2])];
      } else {
        const video = largestVideoStream(meta!, 'cannot replace %w, %h or %r');
        [width, height] = [video.width!, video.height!];
        const number = Number(size?.match(/\d+/)?.[0]);
        let ratio = 1;
        if (size?.endsWith('%')) ratio = number / 100;
        else if (size?.startsWith('?')) ratio = number / height;
        else if (size) ratio = number / width;
        [width, height] = [width * ratio, height * ratio].map((v) => Math.round(v / 2) * 2) as [number, number];
      }
      pattern = pattern
        .replace(/%r/g, '%wx%h')
        .replace(/%w/g, String(width))
        .replace(/%h/g, String(height));
    }

    const names = times.map((time, i) => pattern
      .replace(/%s/g, String(time))
      .replace(/%(0*)i/g, (_, zeros: string) => String(i + 1).padStart(zeros.length + 1, '0')));

    await mkdir(folder, { recursive: true });
    return { times, names, files: names.map((name) => path.join(folder, name)) };
  }

  /** Concatenate all inputs into one output. They must have the same kinds of streams. */
  concat(target: string | Writable, options?: T.PipeOptions | string): this {
    const index = this._inputs.findIndex((input) => !input.isStream);
    this.ffprobe(index, (err, data) => {
      if (err) {
        this.emit('error', err, null, null);
        return;
      }
      const has = (type: string) =>
        data.streams.some((stream) => stream.codec_type === type) ? 1 : 0;
      this._concatenates = true;
      this.output(target, options as T.PipeOptions)
        .complexFilter({
          filter: 'concat',
          options: { n: this._inputs.length, v: has('video'), a: has('audio') }
        })
        .run();
    });
    return this;
  }
}

function timeoutError(seconds: number): Error {
  return new Error(`process ran into a timeout (${seconds}s)`);
}

/** Send what was already read, then the rest of the stream, to ffmpeg. */
function feed(
  source: Readable,
  peeked: Peeked | undefined,
  stdin: Writable,
  onError: (err: Error) => void
): void {
  if (peeked?.error) {
    onError(peeked.error);
    return;
  }
  for (const chunk of peeked?.head ?? []) stdin.write(chunk);
  if (peeked?.ended) {
    stdin.end();
    return;
  }
  let ended = false;
  source.on('end', () => { ended = true; });
  source.on('error', onError);
  // An aborted upload closes without ending: let ffmpeg finish what it has
  source.on('close', () => { if (!ended) stdin.end(); });
  source.pipe(stdin);
}

/**
 * Wait until a file or HTTP response has received everything. Duplex streams
 * are not waited for: nobody may be reading from them yet.
 */
function whenWritten(
  target: Writable | undefined,
  options: T.PipeOptions | undefined,
  callback: () => void
): void {
  if (
    !target || 'readable' in target || options?.end === false ||
    target.writableFinished || target.destroyed || target.writableFinished === undefined
  ) {
    callback();
    return;
  }
  const done = () => {
    target.off('finish', done).off('close', done);
    callback();
  };
  target.on('finish', done).on('close', done);
}

function initialize(
  command: FfmpegCommand,
  input?: T.InputSource | T.FfmpegCommandOptions,
  options?: T.FfmpegCommandOptions
): void {
  const isOptions =
    input && typeof input === 'object' && !('readable' in input) && !(input instanceof Uint8Array);
  const given = isOptions
    ? (input as T.FfmpegCommandOptions)
    : { ...options, source: input as T.InputSource | undefined };

  command.options = {
    ...given,
    stdoutLines: given.stdoutLines ?? 100,
    presets: given.presets || given.preset,
    niceness: given.niceness || given.priority || 0
  };
  const ignore = () => {};
  command.logger = given.logger || { debug: ignore, info: ignore, warn: ignore, error: ignore };

  command._inputs = [];
  command._outputs = [];
  command._inputDurations = [];
  command._concatenates = false;
  command._global = utils.args();
  command._complexFilters = utils.args();
  if (given.source) command.input(given.source);
  command._newOutput();
}

for (const [name, others] of Object.entries(aliases)) {
  for (const alias of others) {
    Object.defineProperty(Command.prototype, alias, {
      value: (Command.prototype as any)[name],
      writable: true,
      configurable: true
    });
  }
}

export interface FfmpegCommand extends Command, Aliases {}

/** Works with and without `new`, as a parent class, and with `util.inherits`. */
export const FfmpegCommand = function FfmpegCommand(this: unknown, input?: any, options?: any) {
  if (new.target) return Reflect.construct(Command, [input, options], new.target);
  if (this instanceof Command) {
    EventEmitter.call(this as any);
    initialize(this as unknown as FfmpegCommand, input, options);
    return undefined;
  }
  return Reflect.construct(Command, [input, options], FfmpegCommand);
} as unknown as FfmpegCommandConstructor;

Object.defineProperty(FfmpegCommand, 'prototype', { value: Command.prototype, writable: false });
Command.prototype.constructor = FfmpegCommand as any;
