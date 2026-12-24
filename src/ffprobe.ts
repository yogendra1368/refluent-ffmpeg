import { spawn } from 'node:child_process';
import type { Readable } from 'node:stream';
import { ffprobePath } from './binaries';
import type { FfprobeData } from './types';

export function parseFfprobeOutput(output: string): FfprobeData {
  const lines = output.split(/\r\n|\r|\n/).filter(Boolean);
  const data: FfprobeData = { streams: [], format: {}, chapters: [] };
  let i = 0;

  const block = (name: string): any => {
    const values: Record<string, any> = {};
    for (; i < lines.length; i++) {
      const line = lines[i]!;
      if (line.toLowerCase() === `[/${name}]`) break;
      const kv = line.startsWith('[') ? null : line.match(/^([^=]+)=(.*)$/);
      if (!kv) continue;
      const [, key, value] = kv as unknown as [string, string, string];
      const numeric = !key.startsWith('TAG:') && /^[0-9]+(\.[0-9]+)?$/.test(value);
      values[key] = numeric ? Number(value) : value;
    }
    return values;
  };

  for (; i < lines.length; i++) {
    const line = lines[i]!.toLowerCase();
    const start = i++;
    if (line.startsWith('[stream')) data.streams.push(block('stream'));
    else if (line.startsWith('[chapter')) data.chapters.push(block('chapter'));
    else if (line === '[format]') data.format = block('format');
    else i = start;
  }

  // Group the "TAG:x" and "DISPOSITION:x" keys
  for (const target of [data.format, ...data.streams] as Array<Record<string, any>>) {
    for (const key of Object.keys(target)) {
      const m = key.match(/^(TAG|DISPOSITION):(.*)$/);
      if (!m) continue;
      const group = m[1] === 'TAG' ? 'tags' : 'disposition';
      (target[group] ??= {})[m[2]!] = target[key];
      delete target[key];
    }
  }

  return data;
}

/** Run ffprobe on a path or URL, or on a stream (which consumes the stream). */
export async function runFfprobe(
  source: string | Readable,
  options: ReadonlyArray<string>
): Promise<FfprobeData> {
  const command = await ffprobePath();
  if (!command) throw new Error('Cannot find ffprobe');

  return new Promise((resolve, reject) => {
    const target = typeof source === 'string' ? source : 'pipe:0';
    const child = spawn(command, ['-show_streams', '-show_format', ...options, '-i', target], {
      windowsHide: true
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (text) => { stdout += text; });
    child.stderr.setEncoding('utf8').on('data', (text) => { stderr += text; });

    child.stdin.on('error', (err: NodeJS.ErrnoException) => {
      // ffprobe stops reading as soon as it knows enough
      if (!['ECONNRESET', 'EPIPE', 'EOF'].includes(err.code ?? '')) reject(err);
    });
    if (typeof source !== 'string') {
      child.stdin.on('close', () => {
        source.pause();
        source.unpipe(child.stdin);
      });
      source.pipe(child.stdin);
    }

    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code || signal) {
        const reason = code ? `exited with code ${code}` : `was killed with signal ${signal}`;
        reject(new Error(`ffprobe ${reason}${stderr ? '\n' + stderr : ''}`));
      } else {
        resolve(parseFfprobeOutput(stdout));
      }
    });
  });
}
