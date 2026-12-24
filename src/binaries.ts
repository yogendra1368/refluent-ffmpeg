import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import * as path from 'node:path';
import { isWindows } from './utils';
import type { Codec, Codecs, Encoders, Filters, Formats } from './types';

interface Capabilities {
  filters: Filters;
  codecs: Codecs;
  encoders: Encoders;
  formats: Formats;
}
type Tool = 'ffmpeg' | 'ffprobe' | 'flvtool';

const paths: Partial<Record<Tool, string>> = {};
let capabilities: { [K in keyof Capabilities]?: Promise<Capabilities[K]> } = {};

export function setPath(tool: Tool, file: string): void {
  paths[tool] = file;
  // Another build can have other codecs
  if (tool === 'ffmpeg') capabilities = {};
}

export function knownPath(tool: Tool): string | undefined {
  return paths[tool];
}

export function forgetPaths(): void {
  delete paths.ffmpeg;
  delete paths.ffprobe;
  delete paths.flvtool;
}

/**
 * Chocolatey and Scoop start the real ffmpeg from a small launcher. Killing
 * the launcher alone would leave ffmpeg running.
 */
export function isLauncher(file: string): boolean {
  return isWindows && /[\\/](chocolatey[\\/]bin|scoop[\\/]shims)[\\/]/i.test(file);
}

async function exists(file: string | undefined): Promise<string> {
  if (!file) return '';
  return access(file).then(() => file, () => '');
}

async function which(name: string): Promise<string> {
  const extensions = isWindows ? (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';') : [''];
  for (const entry of (process.env.PATH || '').split(path.delimiter)) {
    const dir = entry.replace(/^"(.*)"$/, '$1');
    if (!dir) continue;
    for (const ext of extensions) {
      const file = path.join(dir, name + ext.toLowerCase());
      try {
        if (!(await stat(file)).isFile()) continue;
        await access(file, constants.X_OK);
        return file;
      } catch {
        // Not here, keep looking
      }
    }
  }
  return '';
}

/** Path of the ffmpeg binary, or '' when it cannot be found. */
export async function ffmpegPath(): Promise<string> {
  return (paths.ffmpeg ??= (await exists(process.env.FFMPEG_PATH)) || (await which('ffmpeg')));
}

export async function ffprobePath(): Promise<string> {
  if (paths.ffprobe !== undefined) return paths.ffprobe;
  let found = (await exists(process.env.FFPROBE_PATH)) || (await which('ffprobe'));
  if (!found) {
    const ffmpeg = await ffmpegPath();
    if (ffmpeg) {
      found = await exists(path.join(path.dirname(ffmpeg), isWindows ? 'ffprobe.exe' : 'ffprobe'));
    }
  }
  return (paths.ffprobe = found);
}

export async function flvtoolPath(): Promise<string> {
  return (paths.flvtool ??=
    (await exists(process.env.FLVMETA_PATH)) ||
    (await exists(process.env.FLVTOOL2_PATH)) ||
    (await which('flvmeta')) ||
    (await which('flvtool2')));
}

async function query(flag: string): Promise<string[]> {
  const command = await ffmpegPath();
  if (!command) throw new Error('Cannot find ffmpeg');
  return new Promise((resolve, reject) => {
    execFile(
      command,
      ['-hide_banner', flag],
      { windowsHide: true, maxBuffer: 64 * 1024 * 1024 },
      (err, stdout) => (err ? reject(err) : resolve(stdout.split(/\r\n|\r|\n/)))
    );
  });
}

const mediaTypes: Record<string, string> = { V: 'video', A: 'audio', S: 'subtitle' };
const padTypes: Record<string, string> = { A: 'audio', V: 'video', N: 'dynamic', '|': 'none' };

export function parseFilters(lines: string[]): Filters {
  const data: Filters = {};
  for (const line of lines) {
    // FFmpeg up to 7 prints three flags (T, S, C), newer versions print two
    const m = line.match(/^ (?:[T.][S.][C.]? )?([^ ]+) +([AVN]+|\|)->([AVN]+|\|) +(.*)$/);
    if (!m) continue;
    const [, name, input, output, description] = m as unknown as string[];
    data[name!] = {
      description: description!,
      input: padTypes[input![0]!]!,
      multipleInputs: input!.length > 1 || input === 'N',
      output: padTypes[output![0]!]!,
      multipleOutputs: output!.length > 1 || output === 'N'
    };
  }
  return data;
}

export function parseCodecs(lines: string[]): Codecs {
  const data: Codecs = {};
  for (const line of lines) {
    // libav and very old ffmpeg layout
    let m = line.match(/^\s*([D ])([E ])([VAS])([S ])([D ])([T ]) ([^ ]+) +(.*)$/);
    if (m && m[7] !== '=') {
      data[m[7]!] = {
        type: mediaTypes[m[3]!]!,
        description: m[8]!,
        canDecode: m[1] === 'D',
        canEncode: m[2] === 'E',
        drawHorizBand: m[4] === 'S',
        directRendering: m[5] === 'D',
        weirdFrameTruncation: m[6] === 'T'
      };
    }

    m = line.match(/^\s*([D.])([E.])([VAS])([I.])([L.])([S.]) ([^ ]+) +(.*)$/);
    if (!m || m[7] === '=') continue;

    const codec: Codec = (data[m[7]!] = {
      type: mediaTypes[m[3]!]!,
      description: m[8]!,
      canDecode: m[1] === 'D',
      canEncode: m[2] === 'E',
      intraFrameOnly: m[4] === 'I',
      isLossy: m[5] === 'L',
      isLossless: m[6] === 'S'
    });

    // The named encoders and decoders of a codec count as codecs too
    const names = (kind: string) =>
      codec.description.match(new RegExp(`\\(${kind}:([^)]+)\\)`))?.[1]!.trim().split(' ') ?? [];
    const { canDecode: _d, canEncode: _e, ...shared } = codec;
    for (const name of names('encoders')) data[name] = { ...shared, canEncode: true } as Codec;
    for (const name of names('decoders')) {
      if (name in data) data[name]!.canDecode = true;
      else data[name] = { ...shared, canDecode: true } as Codec;
    }
  }
  return data;
}

export function parseEncoders(lines: string[]): Encoders {
  const data: Encoders = {};
  for (const line of lines) {
    const m = line.match(/^\s*([VAS.])([F.])([S.])([X.])([B.])([D.]) ([^ ]+) +(.*)$/);
    if (!m || m[7] === '=') continue;
    data[m[7]!] = {
      type: mediaTypes[m[1]!]!,
      description: m[8]!,
      frameMT: m[2] === 'F',
      sliceMT: m[3] === 'S',
      experimental: m[4] === 'X',
      drawHorizBand: m[5] === 'B',
      directRendering: m[6] === 'D'
    };
  }
  return data;
}

export function parseFormats(lines: string[]): Formats {
  const data: Formats = {};
  for (const line of lines) {
    // Newer versions add a third column, 'd' for devices such as lavfi
    const m = line.match(/^ ([D ])([E ])(?:[d ] *| +)([^ ]+)(?: +(.*))?$/);
    if (!m || (m[1] === ' ' && m[2] === ' ')) continue;
    for (const name of m[3]!.split(',')) {
      const format = (data[name] ??= { description: m[4] ?? '', canDemux: false, canMux: false });
      if (m[1] === 'D') format.canDemux = true;
      if (m[2] === 'E') format.canMux = true;
    }
  }
  return data;
}

const parsers: { [K in keyof Capabilities]: (lines: string[]) => Capabilities[K] } = {
  filters: parseFilters,
  codecs: parseCodecs,
  encoders: parseEncoders,
  formats: parseFormats
};

/** Ask ffmpeg what it supports; answers are cached, failures are not. */
export function available<K extends keyof Capabilities>(kind: K): Promise<Capabilities[K]> {
  const cached = capabilities[kind] as Promise<Capabilities[K]> | undefined;
  if (cached) return cached;
  const cache = capabilities;
  const result = query('-' + kind).then(parsers[kind]);
  (cache as any)[kind] = result;
  result.catch(() => { delete cache[kind]; });
  return result;
}
