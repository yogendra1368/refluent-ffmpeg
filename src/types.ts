import type { Readable } from 'node:stream';
import type { FfmpegCommand } from './command';

/** A file path or URL, a readable stream, or the media bytes themselves. */
export type InputSource = string | Readable | Uint8Array;

export interface FfmpegCommandLogger {
  error(...data: any[]): void;
  warn(...data: any[]): void;
  info(...data: any[]): void;
  debug(...data: any[]): void;
}

export interface FfmpegCommandOptions {
  logger?: FfmpegCommandLogger | undefined;
  /** Process niceness, ignored on Windows. */
  niceness?: number | undefined;
  /** Alias for `niceness`. */
  priority?: number | undefined;
  /** Directory to load named presets from. */
  presets?: string | undefined;
  /** Alias for `presets`. */
  preset?: string | undefined;
  /** Maximum lines of ffmpeg output kept in memory, 0 for unlimited. Default 100. */
  stdoutLines?: number | undefined;
  /** Processing timeout in seconds. */
  timeout?: number | undefined;
  source?: InputSource | undefined;
  cwd?: string | undefined;
}

export interface FilterSpecification {
  filter: string;
  inputs?: string | string[] | undefined;
  outputs?: string | string[] | undefined;
  options?: any;
}

/** For `audioFilters()` and `videoFilters()`. */
export interface AudioVideoFilter {
  filter: string;
  options?: any;
}

/** One filter, or an array of filters that are chained together with commas. */
export type ComplexFilterItem =
  | string
  | FilterSpecification
  | ReadonlyArray<string | FilterSpecification>;

export type PresetFunction = (command: FfmpegCommand) => void;

export interface PipeOptions {
  end?: boolean | undefined;
}

export interface Filter {
  description: string;
  input: string;
  multipleInputs: boolean;
  output: string;
  multipleOutputs: boolean;
}
export type Filters = Record<string, Filter>;

export interface Codec {
  type: string;
  description: string;
  canDecode: boolean;
  canEncode: boolean;
  drawHorizBand?: boolean | undefined;
  directRendering?: boolean | undefined;
  weirdFrameTruncation?: boolean | undefined;
  intraFrameOnly?: boolean | undefined;
  isLossy?: boolean | undefined;
  isLossless?: boolean | undefined;
}
export type Codecs = Record<string, Codec>;

export interface Encoder {
  type: string;
  description: string;
  frameMT: boolean;
  sliceMT: boolean;
  experimental: boolean;
  drawHorizBand: boolean;
  directRendering: boolean;
}
export type Encoders = Record<string, Encoder>;

export interface Format {
  description: string;
  canDemux: boolean;
  canMux: boolean;
}
export type Formats = Record<string, Format>;

export type Callback<T> = (err: any, data: T) => void;
export type FiltersCallback = Callback<Filters>;
export type CodecsCallback = Callback<Codecs>;
export type EncodersCallback = Callback<Encoders>;
export type FormatsCallback = Callback<Formats>;
export type FfprobeCallback = Callback<FfprobeData>;

export interface FfprobeStreamDisposition {
  [key: string]: any;
  default?: number | undefined;
  forced?: number | undefined;
  attached_pic?: number | undefined;
}

export interface FfprobeStream {
  [key: string]: any;
  index: number;
  codec_name?: string | undefined;
  codec_long_name?: string | undefined;
  codec_type?: string | undefined;
  codec_tag_string?: string | undefined;
  width?: number | undefined;
  height?: number | undefined;
  sample_aspect_ratio?: string | undefined;
  display_aspect_ratio?: string | undefined;
  pix_fmt?: string | undefined;
  r_frame_rate?: string | undefined;
  avg_frame_rate?: string | undefined;
  time_base?: string | undefined;
  sample_fmt?: string | undefined;
  sample_rate?: number | undefined;
  channels?: number | undefined;
  channel_layout?: string | undefined;
  tags?: Record<string, string | number> | undefined;
  disposition?: FfprobeStreamDisposition | undefined;
}

export interface FfprobeFormat {
  [key: string]: any;
  filename?: string | undefined;
  nb_streams?: number | undefined;
  nb_programs?: number | undefined;
  format_name?: string | undefined;
  format_long_name?: string | undefined;
  start_time?: number | undefined;
  duration?: number | undefined;
  size?: number | undefined;
  bit_rate?: number | undefined;
  probe_score?: number | undefined;
  tags?: Record<string, string | number> | undefined;
}

export interface FfprobeData {
  streams: FfprobeStream[];
  format: FfprobeFormat;
  chapters: any[];
}

export interface ScreenshotsConfig {
  count?: number | undefined;
  folder?: string | undefined;
  filename?: string | undefined;
  timemarks?: ReadonlyArray<number | string> | undefined;
  /** Alias for `timemarks`. */
  timestamps?: ReadonlyArray<number | string> | undefined;
  /** Accepted for compatibility; has no effect, as in fluent-ffmpeg. */
  fastSeek?: boolean | undefined;
  size?: string | undefined;
}

export interface Progress {
  frames: number;
  currentFps: number;
  currentKbps: number;
  targetSize: number;
  timemark: string;
  /**
   * 0-100. Missing when the input has no known duration, and while several
   * screenshots are being taken (the last report then says 100).
   */
  percent?: number | undefined;
}

export interface CodecData {
  format: string;
  audio: string;
  audio_details?: string[];
  video: string;
  video_details?: string[];
  duration: string;
}

export interface RunResult {
  stdout: string;
  stderr: string;
}

export interface CommandEvents {
  start: [commandLine: string];
  progress: [progress: Progress];
  stderr: [line: string];
  codecData: [data: CodecData, ...others: CodecData[]];
  error: [error: Error, stdout: string | null, stderr: string | null];
  filenames: [filenames: string[]];
  end: [stdout: string | null, stderr: string | null];
}
