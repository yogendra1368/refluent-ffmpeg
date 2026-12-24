import { FfmpegCommand as Command, type FfmpegCommandConstructor } from './command';
import type * as T from './types';

interface FfmpegStatic extends FfmpegCommandConstructor {
  /** The command class itself. */
  FfmpegCommand: FfmpegCommandConstructor;

  setFfmpegPath(path: string): void;
  setFfprobePath(path: string): void;
  setFlvtoolPath(path: string): void;

  availableFilters(callback: T.FiltersCallback): void;
  availableFilters(): Promise<T.Filters>;
  getAvailableFilters(callback: T.FiltersCallback): void;
  availableCodecs(callback: T.CodecsCallback): void;
  availableCodecs(): Promise<T.Codecs>;
  getAvailableCodecs(callback: T.CodecsCallback): void;
  availableEncoders(callback: T.EncodersCallback): void;
  availableEncoders(): Promise<T.Encoders>;
  getAvailableEncoders(callback: T.EncodersCallback): void;
  availableFormats(callback: T.FormatsCallback): void;
  availableFormats(): Promise<T.Formats>;
  getAvailableFormats(callback: T.FormatsCallback): void;

  ffprobe(file: T.InputSource, callback: T.FfprobeCallback): void;
  ffprobe(file: T.InputSource, index: number, callback: T.FfprobeCallback): void;
  ffprobe(file: T.InputSource, options: string[], callback: T.FfprobeCallback): void;
  ffprobe(file: T.InputSource, index: number, options: string[], callback: T.FfprobeCallback): void;
  /** Promise version of `ffprobe()`. */
  ffprobeAsync(file: T.InputSource, options?: string[]): Promise<T.FfprobeData>;
}

const statics = {
  FfmpegCommand: Command,
  ffprobe: (file: T.InputSource, ...rest: [any]) => new Command(file).ffprobe(...rest),
  ffprobeAsync: (file: T.InputSource, options?: string[]) => new Command(file).ffprobeAsync(options)
} as Record<string, unknown>;

for (const name of ['setFfmpegPath', 'setFfprobePath', 'setFlvtoolPath'] as const) {
  statics[name] = (path: string) => { new Command()[name](path); };
}
for (const name of ['availableFilters', 'availableCodecs', 'availableEncoders', 'availableFormats'] as const) {
  const get = (callback?: any) => new Command()[name](callback);
  statics[name] = get;
  statics['getA' + name.slice(1)] = get;
}

const Ffmpeg = Object.assign(Command, statics) as unknown as FfmpegStatic;

// The types, reachable as `ffmpeg.FfprobeData` or through named type imports
declare namespace Ffmpeg {
  export type FfmpegCommand = Command;
  export type InputSource = T.InputSource;
  export type FfmpegCommandLogger = T.FfmpegCommandLogger;
  export type FfmpegCommandOptions = T.FfmpegCommandOptions;
  export type FilterSpecification = T.FilterSpecification;
  export type AudioVideoFilter = T.AudioVideoFilter;
  export type ComplexFilterItem = T.ComplexFilterItem;
  export type PresetFunction = T.PresetFunction;
  export type PipeOptions = T.PipeOptions;
  export type Filter = T.Filter;
  export type Filters = T.Filters;
  export type FiltersCallback = T.FiltersCallback;
  export type Codec = T.Codec;
  export type Codecs = T.Codecs;
  export type CodecsCallback = T.CodecsCallback;
  export type Encoder = T.Encoder;
  export type Encoders = T.Encoders;
  export type EncodersCallback = T.EncodersCallback;
  export type Format = T.Format;
  export type Formats = T.Formats;
  export type FormatsCallback = T.FormatsCallback;
  export type FfprobeData = T.FfprobeData;
  export type FfprobeStream = T.FfprobeStream;
  export type FfprobeStreamDisposition = T.FfprobeStreamDisposition;
  export type FfprobeFormat = T.FfprobeFormat;
  export type FfprobeCallback = T.FfprobeCallback;
  export type ScreenshotsConfig = T.ScreenshotsConfig;
  export type Progress = T.Progress;
  export type CodecData = T.CodecData;
  export type RunResult = T.RunResult;
}

export = Ffmpeg;
