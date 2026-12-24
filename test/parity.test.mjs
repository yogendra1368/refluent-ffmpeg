// The same calls must give the same ffmpeg arguments as fluent-ffmpeg 2.1.3.
import assert from 'node:assert/strict';
import { it } from 'node:test';
import original from 'fluent-ffmpeg';
import ours from '../dist/index.js';
import { aliases } from '../dist/aliases.js';

const chains = {
  presets: (f) => ['divx', 'podcast', 'flashvideo'].map((p) => f('a.avi').preset(p).output('b')),
  sizes: (f) => ['640x480', '641x481', '640x?', '?x333', '33%'].flatMap((s) => [
    f('a').size(s), f('a').size(s).autopad(), f('a').size(s).aspect('4:3').autopad('red'),
    f('a').aspect(1.77).size(s), f('a').autopad(false).size(s), f('a').size(s).keepDAR(),
    f('a').autopad(true, '#fff').aspect('16:9').size(s).size('50%')
  ]).map((c) => c.output('b')),
  audio: (f) => [f('a').audioCodec('aac').audioBitrate('128k').audioBitrate(96).audioChannels(2)
    .audioFrequency(44100).audioQuality(3).audioFilters('volume=0.5', 'x').audioFilters([{ filter: 'pan', options: ['a,b', 1] }])
    .output('b'), f('a').audioCodec('aac').noAudio().noVideo().output('b')],
  video: (f) => [f('a').videoCodec('libx264').videoBitrate(1000, true).videoBitrate('5k').fps(29.97).frames(3)
    .videoFilters({ filter: 'drawtext', options: { text: 'a,b', x: 1 } }).videoFilters('x', 'y').output('b')],
  inputs: (f) => [f('a').inputFormat('avi').inputFps(24).native().seekInput('1:30').loop(5).input('http://x/y')
    .inputOptions('-a b').inputOptions('-a', 'b c').inputOptions(['-c d', '-e', 'f g h']).output('rtmp://x/y')],
  outputs: (f) => [f('a').duration('1:00').seek(5).format('mp4').map('[0:v]').map('x').output('b')
    .output('c').videoCodec('png').outputOptions('-x y').outputOptions('-x y', '-z').outputOptions(['-p q', '-r'])
    .output('udp://x')],
  complex: (f) => [
    f('a').complexFilter('split[a][b]').output('b'),
    f('a').complexFilter(['x', { filter: 'y', inputs: ['0:v', '[1]'], outputs: 'z', options: 'p=1' }], ['z', '[q]']).output('b'),
    f('a').complexFilter({ filter: 'y', options: {} }, 'z').complexFilter('w').output('b')],
  clones: (f) => [f('a').size('50%').videoCodec('png').audioFilters('x').clone().aspect(2).output('b')]
};

for (const [name, build] of Object.entries(chains)) {
  it(`gives the same arguments: ${name}`, () => {
    const args = (f) => build(f).map((c) => c._getArguments());
    assert.deepEqual(args(ours), args(original));
  });
}

it('has every method and alias of the original', () => {
  const missing = Object.keys(original.prototype).filter((k) => !(k in ours.prototype) && !k.startsWith('_'));
  assert.deepEqual(missing, []);
  assert.deepEqual(Object.keys(original).filter((k) => !(k in ours)), []);
  for (const [name, others] of Object.entries(aliases)) {
    for (const alias of others) {
      assert.equal(ours.prototype[alias], ours.prototype[name]);
      assert.equal(original.prototype[alias], original.prototype[name], alias);
    }
  }
});

it('throws the same errors', () => {
  const calls = [(f) => f('a').size('x'), (f) => f('a').aspect('x'), (f) => f().inputFps(1), (f) => f('a').output(),
    (f) => f('a').input({}), (f) => f('a').preset('nope'), (f) => f('a').run(), (f) => f('a').screenshots({}),
    (f) => f('a').screenshots({ count: 1, size: 'x' })];
  for (const call of calls) {
    const message = (f) => { try { call(f); } catch (e) { return e.message.replace(/preset .*nope could[^]*/, 'preset'); } };
    assert.ok(message(original));
    assert.equal(message(ours), message(original));
  }
});

it('can clone a command that has outputs, where the original throws', () => {
  const build = (f) => f('a').size('50%').output('b').clone().output('c')._getArguments();
  assert.throws(() => build(original), /Invalid output/);
  assert.deepEqual(build(ours), ['-i', 'a', '-y', 'c']);
});
