import type { FfmpegCommand } from './command';

/** Every alternative method name that fluent-ffmpeg accepts. */
export const aliases = {
  input: ['mergeAdd', 'addInput'],
  inputFormat: ['withInputFormat', 'fromFormat'],
  inputFps: ['withInputFps', 'withInputFPS', 'withFpsInput', 'withFPSInput', 'inputFPS', 'fpsInput', 'FPSInput'],
  native: ['nativeFramerate', 'withNativeFramerate'],
  seekInput: ['setStartTime'],
  noAudio: ['withNoAudio'],
  audioCodec: ['withAudioCodec'],
  audioBitrate: ['withAudioBitrate'],
  audioChannels: ['withAudioChannels'],
  audioFrequency: ['withAudioFrequency'],
  audioQuality: ['withAudioQuality'],
  audioFilters: ['withAudioFilter', 'withAudioFilters', 'audioFilter'],
  noVideo: ['withNoVideo'],
  videoCodec: ['withVideoCodec'],
  videoBitrate: ['withVideoBitrate'],
  videoFilters: ['withVideoFilter', 'withVideoFilters', 'videoFilter'],
  fps: ['withOutputFps', 'withOutputFPS', 'withFpsOutput', 'withFPSOutput', 'withFps', 'withFPS', 'outputFPS', 'outputFps', 'fpsOutput', 'FPSOutput', 'FPS'],
  frames: ['takeFrames', 'withFrames'],
  keepDAR: ['keepPixelAspect', 'keepDisplayAspect', 'keepDisplayAspectRatio'],
  size: ['withSize', 'setSize'],
  aspect: ['withAspect', 'withAspectRatio', 'setAspect', 'setAspectRatio', 'aspectRatio'],
  autopad: ['applyAutopadding', 'applyAutoPadding', 'applyAutopad', 'applyAutoPad', 'withAutopadding', 'withAutoPadding', 'withAutopad', 'withAutoPad', 'autoPad'],
  output: ['addOutput'],
  seek: ['seekOutput'],
  duration: ['withDuration', 'setDuration'],
  format: ['toFormat', 'withOutputFormat', 'outputFormat'],
  flvmeta: ['updateFlvMetadata'],
  inputOptions: ['addInputOption', 'addInputOptions', 'withInputOption', 'withInputOptions', 'inputOption'],
  outputOptions: ['addOutputOption', 'addOutputOptions', 'addOption', 'addOptions', 'withOutputOption', 'withOutputOptions', 'withOption', 'withOptions', 'outputOption'],
  complexFilter: ['filterGraph'],
  preset: ['usingPreset'],
  run: ['exec', 'execute'],
  save: ['saveToFile'],
  pipe: ['writeToStream', 'stream'],
  screenshots: ['takeScreenshots', 'thumbnail', 'thumbnails', 'screenshot'],
  concat: ['mergeToFile', 'concatenate'],
  availableFilters: ['getAvailableFilters'],
  availableCodecs: ['getAvailableCodecs'],
  availableEncoders: ['getAvailableEncoders'],
  availableFormats: ['getAvailableFormats']
} as const;

type C = FfmpegCommand;

export interface Aliases {
  mergeAdd: C['input'];
  addInput: C['input'];
  withInputFormat: C['inputFormat'];
  fromFormat: C['inputFormat'];
  withInputFps: C['inputFps'];
  withInputFPS: C['inputFps'];
  withFpsInput: C['inputFps'];
  withFPSInput: C['inputFps'];
  inputFPS: C['inputFps'];
  fpsInput: C['inputFps'];
  FPSInput: C['inputFps'];
  nativeFramerate: C['native'];
  withNativeFramerate: C['native'];
  setStartTime: C['seekInput'];
  withNoAudio: C['noAudio'];
  withAudioCodec: C['audioCodec'];
  withAudioBitrate: C['audioBitrate'];
  withAudioChannels: C['audioChannels'];
  withAudioFrequency: C['audioFrequency'];
  withAudioQuality: C['audioQuality'];
  withAudioFilter: C['audioFilters'];
  withAudioFilters: C['audioFilters'];
  audioFilter: C['audioFilters'];
  withNoVideo: C['noVideo'];
  withVideoCodec: C['videoCodec'];
  withVideoBitrate: C['videoBitrate'];
  withVideoFilter: C['videoFilters'];
  withVideoFilters: C['videoFilters'];
  videoFilter: C['videoFilters'];
  withOutputFps: C['fps'];
  withOutputFPS: C['fps'];
  withFpsOutput: C['fps'];
  withFPSOutput: C['fps'];
  withFps: C['fps'];
  withFPS: C['fps'];
  outputFPS: C['fps'];
  outputFps: C['fps'];
  fpsOutput: C['fps'];
  FPSOutput: C['fps'];
  FPS: C['fps'];
  takeFrames: C['frames'];
  withFrames: C['frames'];
  keepPixelAspect: C['keepDAR'];
  keepDisplayAspect: C['keepDAR'];
  keepDisplayAspectRatio: C['keepDAR'];
  withSize: C['size'];
  setSize: C['size'];
  withAspect: C['aspect'];
  withAspectRatio: C['aspect'];
  setAspect: C['aspect'];
  setAspectRatio: C['aspect'];
  aspectRatio: C['aspect'];
  applyAutopadding: C['autopad'];
  applyAutoPadding: C['autopad'];
  applyAutopad: C['autopad'];
  applyAutoPad: C['autopad'];
  withAutopadding: C['autopad'];
  withAutoPadding: C['autopad'];
  withAutopad: C['autopad'];
  withAutoPad: C['autopad'];
  autoPad: C['autopad'];
  addOutput: C['output'];
  seekOutput: C['seek'];
  withDuration: C['duration'];
  setDuration: C['duration'];
  toFormat: C['format'];
  withOutputFormat: C['format'];
  outputFormat: C['format'];
  updateFlvMetadata: C['flvmeta'];
  addInputOption: C['inputOptions'];
  addInputOptions: C['inputOptions'];
  withInputOption: C['inputOptions'];
  withInputOptions: C['inputOptions'];
  inputOption: C['inputOptions'];
  addOutputOption: C['outputOptions'];
  addOutputOptions: C['outputOptions'];
  addOption: C['outputOptions'];
  addOptions: C['outputOptions'];
  withOutputOption: C['outputOptions'];
  withOutputOptions: C['outputOptions'];
  withOption: C['outputOptions'];
  withOptions: C['outputOptions'];
  outputOption: C['outputOptions'];
  filterGraph: C['complexFilter'];
  usingPreset: C['preset'];
  exec: C['run'];
  execute: C['run'];
  saveToFile: C['save'];
  writeToStream: C['pipe'];
  stream: C['pipe'];
  takeScreenshots: C['screenshots'];
  thumbnail: C['screenshots'];
  thumbnails: C['screenshots'];
  screenshot: C['screenshots'];
  mergeToFile: C['concat'];
  concatenate: C['concat'];
  getAvailableFilters: C['availableFilters'];
  getAvailableCodecs: C['availableCodecs'];
  getAvailableEncoders: C['availableEncoders'];
  getAvailableFormats: C['availableFormats'];
}
