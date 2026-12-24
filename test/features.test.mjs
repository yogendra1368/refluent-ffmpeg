// What this library does beyond, or better than, fluent-ffmpeg. Uses real ffmpeg.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { after, before, describe, it } from 'node:test';
import util from 'node:util';
import ffmpeg from '../dist/index.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refluent-test-'));
const file = (name) => path.join(dir, name);
const temps = () => fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('refluent-ffmpeg-')).length;
const settled = (cmd) => new Promise((resolve, reject) => cmd.on('end', resolve).on('error', reject));
const seconds = async (source) => (await ffmpeg.ffprobeAsync(source)).format.duration;
const near = (actual, expected, by = 0.3) =>
  assert.ok(Math.abs(actual - expected) <= by, `${actual} is not near ${expected}`);
const collect = async (stream) => Buffer.concat(await stream.toArray());

before(() => {
  const make = (args, name) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', ...args, file(name)]);
  const av = ['-f', 'lavfi', '-i', 'testsrc=d=4:s=320x240:r=25', '-f', 'lavfi', '-i', 'sine=d=4',
    '-pix_fmt', 'yuv420p', '-shortest'];
  make(av, 'moov-last.mp4');
  make([...av, '-movflags', '+faststart'], 'moov-first.mp4');
  make([...av, '-movflags', 'frag_keyframe+empty_moov'], 'fragmented.mp4');
  make(av, 'plain.mkv');
});
after(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('stream output', () => {
  it('pipes mp4 without any extra options', async () => {
    const cmd = ffmpeg(file('moov-last.mp4')).format('mp4');
    const done = settled(cmd);
    fs.writeFileSync(file('piped.mp4'), await collect(cmd.pipe()));
    await done;
    near(await seconds(file('piped.mp4')), 4);
  });

  it('keeps the movflags that the user chose', () => {
    const args = ffmpeg('a').format('mp4').outputOptions('-movflags', 'x').output(new PassThrough())._getArguments();
    assert.equal(args.filter((a) => a === '-movflags').length, 1);
    assert.ok(!ffmpeg('a').format('mp4').output('b.mp4')._getArguments().includes('-movflags'));
  });

  it("emits 'end' only when the file is complete", async () => {
    const cmd = ffmpeg(file('moov-last.mp4')).format('mpegts');
    const out = fs.createWriteStream(file('out.ts'));
    const done = settled(cmd);
    cmd.pipe(out);
    await done;
    assert.ok(out.writableFinished);
    near(await seconds(file('out.ts')), 4);
  });

  it('serves over HTTP, and stops when the client leaves', async () => {
    const results = [];
    const server = http.createServer((req, res) => {
      const long = req.url === '/long';
      const cmd = long
        ? ffmpeg('testsrc=d=600').inputFormat('lavfi').native()
        : ffmpeg(file('moov-last.mp4'));
      results.push(settled(cmd).then(() => 'end', (err) => err.message));
      cmd.format('mp4').outputOptions('-g', 5).pipe(res);
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${server.address().port}`;
    const body = Buffer.from(await (await fetch(url)).arrayBuffer());
    assert.ok(body.length > 1000);
    assert.equal(await results[0], 'end');

    await new Promise((resolve) => {
      const req = http.get(url + '/long', (res) => res.once('data', () => { req.destroy(); resolve(); }));
      req.on('error', () => {});
    });
    assert.equal(await results[1], 'Output stream closed');
    server.close();
  });
});

describe('buffer and stream input', () => {
  for (const name of ['moov-last.mp4', 'moov-first.mp4', 'fragmented.mp4', 'plain.mkv']) {
    it(`reads ${name} from a stream and from a Buffer`, async () => {
      const data = fs.readFileSync(file(name));
      const sources = [data, fs.createReadStream(file(name)), Readable.from([data]),
        Readable.from(data.subarray(0, 40).toString('latin1') ? [...chunks(data, 777)] : [])];
      for (const [i, source] of sources.entries()) {
        const out = file(`in-${i}-${name}.wav`);
        await ffmpeg(source).noVideo().saveAsync(out);
        near(await seconds(out), 4);
      }
    });
  }

  it('only copies streams that need it', async () => {
    const lines = [];
    const run = (name) => ffmpeg(fs.createReadStream(file(name)))
      .on('start', (l) => lines.push(l)).saveAsync(file('x.wav'));
    await run('moov-first.mp4');
    await run('moov-last.mp4');
    assert.match(lines[0], /-i pipe:0/);
    assert.doesNotMatch(lines[1], /pipe:0/);
  });

  it('converts Buffer to Buffer', async () => {
    const cmd = ffmpeg(fs.readFileSync(file('moov-last.mp4'))).format('mp3').noVideo();
    const done = settled(cmd);
    const mp3 = await collect(cmd.pipe());
    await done;
    near(await seconds(mp3), 4);
  });

  it('takes screenshots at percentages from a stream', async () => {
    const cmd = ffmpeg(fs.createReadStream(file('moov-last.mp4')));
    const done = settled(cmd);
    cmd.screenshots({ count: 3, folder: file('shots/deep'), size: '160x?', filename: '%wx%h-%i.png' });
    await done;
    assert.deepEqual(fs.readdirSync(file('shots/deep')).sort(), [1, 2, 3].map((i) => `160x120-${i}.png`));
  });

  it('accepts several spooled streams', async () => {
    await ffmpeg().input(fs.createReadStream(file('moov-last.mp4'))).spoolInput()
      .input(fs.createReadStream(file('moov-first.mp4'))).spoolInput()
      .outputOptions('-map', '0:v', '-map', '1:a').saveAsync(file('two.mkv'));
    near(await seconds(file('two.mkv')), 4);
  });

  it('applies the timeout and kill() while still waiting for input', { timeout: 5000 }, async () => {
    const silent = () => new Readable({ read() {} });
    await assert.rejects(ffmpeg(silent(), { timeout: 0.2 }).saveAsync(file('n.wav')), /timeout/);
    const cmd = ffmpeg(silent());
    setTimeout(() => cmd.kill(), 300);
    await assert.rejects(cmd.saveAsync(file('n.wav')), /SIGKILL/);
  });

  it('finishes when an upload is aborted', { timeout: 8000 }, async () => {
    const data = fs.readFileSync(file('plain.mkv'));
    const upload = new Readable({ read() {} });
    upload.push(data.subarray(0, data.length / 2));
    setTimeout(() => upload.destroy(), 300);
    await ffmpeg(upload).saveAsync(file('half.wav')).catch(() => {});
  });

  it('can reuse a Buffer in clones', async () => {
    const cmd = ffmpeg(fs.readFileSync(file('moov-last.mp4'))).noVideo();
    await Promise.all([cmd.clone().saveAsync(file('c1.wav')), cmd.clone().saveAsync(file('c2.mp3'))]);
    near(await seconds(file('c2.mp3')), 4);
  });

  it('leaves no temporary files behind', async () => {
    await new Promise((r) => setTimeout(r, 300));
    assert.equal(temps(), 0);
  });
});

function* chunks(data, size) {
  for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size);
}

describe('complex filters', () => {
  it('chains the filters of an inner array', async () => {
    const cmd = ffmpeg(file('plain.mkv')).complexFilter([
      ['[0:v]scale=160:-2', { filter: 'fps', options: 5, outputs: 'a' }],
      { filter: 'hflip', inputs: 'a', outputs: 'b' }
    ], 'b');
    assert.ok(cmd._getArguments().includes('[0:v]scale=160:-2,fps=5[a];[a]hflip[b]'));
    await cmd.saveAsync(file('cf.mkv'));
    const { streams } = await ffmpeg.ffprobeAsync(file('cf.mkv'));
    assert.equal(streams[0].width, 160);
  });
});

describe('progress', () => {
  const percents = async (cmd, out) => {
    const seen = [];
    await cmd.on('progress', (p) => seen.push(p.percent)).saveAsync(file(out));
    return seen;
  };
  const cases = {
    'a file': () => ffmpeg(file('plain.mkv')),
    'a stream': () => ffmpeg(fs.createReadStream(file('moov-first.mp4'))),
    'a Buffer': () => ffmpeg(fs.readFileSync(file('moov-last.mp4'))),
    'audio only': () => ffmpeg(file('plain.mkv')).noVideo(),
    'an output duration': () => ffmpeg(file('plain.mkv')).duration(1),
    'an input seek': () => ffmpeg(file('plain.mkv')).seekInput(3),
    'an input duration': () => ffmpeg(file('plain.mkv')).inputOptions('-t 2'),
    'a frame limit': () => ffmpeg(file('plain.mkv')).frames(10),
    'a frame limit beyond the end': () => ffmpeg(file('plain.mkv')).outputOptions('-frames:v', 5000),
    'a quiet log level': () => ffmpeg(file('plain.mkv')).outputOptions('-loglevel', 'error')
  };
  for (const [name, make] of Object.entries(cases)) {
    it(`reports a percentage with ${name}`, async () => {
      const seen = await percents(make(), 'p.mkv');
      assert.ok(seen.length > 0);
      assert.ok(seen.every((p) => p === undefined || (p >= 0 && p <= 100)), String(seen));
      assert.ok(seen.at(-1) > 90, String(seen));
    });
  }
  for (const count of [1, 4]) {
    it(`ends at 100 after ${count} screenshot(s)`, async () => {
      const seen = [];
      const cmd = ffmpeg(file('plain.mkv')).on('progress', (p) => seen.push(p.percent));
      const done = settled(cmd);
      cmd.screenshots({ count, folder: file('progress' + count) });
      await done;
      assert.equal(seen.at(-1), 100);
      assert.ok(seen.slice(0, -1).every((p) => p === undefined || count === 1), String(seen));
    });
  }
  it('counts all inputs when concatenating', async () => {
    const seen = [];
    const cmd = ffmpeg(file('plain.mkv')).input(file('plain.mkv')).on('progress', (p) => seen.push(p));
    const done = settled(cmd);
    cmd.concat(file('joined.mkv'));
    await done;
    near(await seconds(file('joined.mkv')), 8);
    assert.ok(seen.at(-1).percent > 90);
  });
});

describe('current ffmpeg versions', () => {
  it('lists filters, and formats that are devices', async () => {
    const [filters, formats] = await Promise.all([ffmpeg.availableFilters(), ffmpeg.availableFormats()]);
    assert.ok(filters.scale.input === 'video' && filters.amix && filters.anullsrc);
    assert.ok(formats.lavfi.canDemux && formats.mp4.canMux);
  });
  it('accepts lavfi as an input format', async () => {
    await ffmpeg('testsrc=d=1').inputFormat('lavfi').saveAsync(file('lavfi.mp4'));
    near(await seconds(file('lavfi.mp4')), 1);
  });
});

describe('stopping', () => {
  // With Chocolatey's or Scoop's launcher on the PATH this also covers its child process
  const endless = () => ffmpeg('testsrc=d=600').inputFormat('lavfi').native();
  const isGone = (name) => fs.rmSync(file(name), { maxRetries: 10, retryDelay: 100 });

  it('kill() stops ffmpeg, not only its launcher', { timeout: 10000 }, async () => {
    const cmd = endless().on('start', () => setTimeout(() => cmd.kill(), 1000));
    await assert.rejects(cmd.saveAsync(file('killed.mkv')), /killed with signal SIGKILL/);
    isGone('killed.mkv');
  });
  it('a timeout stops ffmpeg too', { timeout: 10000 }, async () => {
    const cmd = endless();
    cmd.options.timeout = 1;
    const exited = new Promise((r) => cmd.on('start', () => cmd.ffmpegProc.on('exit', r)));
    await assert.rejects(cmd.saveAsync(file('late.mkv')), /timeout/);
    await exited;
    isGone('late.mkv');
  });
});

describe('API', () => {
  it('works without new, as a parent class, and with util.inherits', () => {
    class Mine extends ffmpeg {}
    function Old(input) { ffmpeg.call(this, input); }
    util.inherits(Old, ffmpeg);
    for (const cmd of [ffmpeg('a'), new ffmpeg('a'), new Mine('a'), new Old('a'), ffmpeg({ source: 'a' })]) {
      assert.ok(cmd instanceof ffmpeg);
      assert.deepEqual(cmd._getArguments(), ['-i', 'a']);
    }
    assert.ok(new Mine('a') instanceof Mine);
    assert.equal(ffmpeg.FfmpegCommand, ffmpeg);
  });

  it('rejects with ffmpeg’s message and output', async () => {
    await assert.rejects(ffmpeg(file('nope.mp4')).saveAsync(file('x.mp4')), (err) => {
      assert.match(err.message, /exited with code/);
      assert.match(err.stderr, /No such file/);
      return true;
    });
    assert.throws(() => ffmpeg('a').run(), /No output specified/);
  });

  it("overwrites 'file:' outputs instead of waiting for an answer", { timeout: 5000 }, async () => {
    const out = 'file:' + file('over.wav');
    await ffmpeg(file('plain.mkv')).saveAsync(out);
    await ffmpeg(file('plain.mkv')).saveAsync(out);
  });

  it('reports a missing ffmpeg binary as an error event', async () => {
    const script = `const f=require('./dist');f.setFfmpegPath('/nope/ffmpeg');
      f('a').on('error',e=>console.log('ERR',e.message)).save('b.mp4')`;
    const out = execFileSync(process.execPath, ['-e', script], { cwd: path.join(import.meta.dirname, '..') });
    assert.match(String(out), /ERR .*ENOENT/);
  });

  it('lets errors in event handlers surface as uncaught exceptions', () => {
    const script = `const f=require('./dist');process.on('uncaughtException',(e,o)=>console.log(o,e.message));
      f(${JSON.stringify(file('plain.mkv'))}).on('end',()=>{throw new Error('mine')}).save(${JSON.stringify(file('u.wav'))})`;
    const out = execFileSync(process.execPath, ['-e', script], { cwd: path.join(import.meta.dirname, '..') });
    assert.match(String(out), /^uncaughtException mine/);
  });
});
