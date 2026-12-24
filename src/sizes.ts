import type { FilterSpecification } from './types';

export interface SizeData {
  size?: string;
  aspect?: number;
  pad?: string | false;
}

const even = (value: number) => Math.round(value / 2) * 2;
const scale = (w: number | string, h: number | string): FilterSpecification => ({
  filter: 'scale',
  options: { w, h }
});

/** Scale to fit inside width x height, then pad to exactly that size. */
function scaleAndPad(width: number, height: number, aspect: number, color: string) {
  return [
    scale(
      `if(gt(a,${aspect}),${width},trunc(${height}*a/2)*2)`,
      `if(lt(a,${aspect}),${height},trunc(${width}/a/2)*2)`
    ),
    {
      filter: 'pad',
      options: {
        w: width,
        h: height,
        x: `if(gt(a,${aspect}),0,(${width}-iw)/2)`,
        y: `if(lt(a,${aspect}),0,(${height}-ih)/2)`,
        color
      }
    }
  ];
}

export function sizeFilters({ size, aspect, pad }: SizeData): FilterSpecification[] {
  if (size === undefined) return []; // Keep the original size

  const fixed = size.match(/([0-9]+)x([0-9]+)/);
  const fixedWidth = size.match(/([0-9]+)x\?/);
  const fixedHeight = size.match(/\?x([0-9]+)/);
  const percent = size.match(/\b([0-9]{1,3})%/);

  if (percent) {
    const ratio = Number(percent[1]) / 100;
    return [scale(`trunc(iw*${ratio}/2)*2`, `trunc(ih*${ratio}/2)*2`)];
  }

  let width: number;
  let height: number;
  if (fixed) {
    width = even(Number(fixed[1]));
    height = even(Number(fixed[2]));
    aspect = width / height;
  } else if (!fixedWidth && !fixedHeight) {
    throw new Error('Invalid size specified: ' + size);
  } else if (aspect === undefined) {
    // Keep the input aspect ratio
    return [fixedWidth
      ? scale(even(Number(fixedWidth[1])), 'trunc(ow/a/2)*2')
      : scale('trunc(oh*a/2)*2', even(Number(fixedHeight![1])))];
  } else {
    width = even(fixedWidth ? Number(fixedWidth[1]) : Math.round(Number(fixedHeight![1]) * aspect));
    height = even(fixedHeight ? Number(fixedHeight[1]) : Math.round(Number(fixedWidth![1]) / aspect));
  }

  return pad ? scaleAndPad(width, height, aspect, pad) : [scale(width, height)];
}
