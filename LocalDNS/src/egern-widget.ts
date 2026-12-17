/**
 * src/egern-widget.ts
 *
 * Egern Widget DSL（widget/stack/text/image/spacer/date）校验与规范化。
 * 供 LocalDNS 渲染沙箱返回值校验，以及 widget.tsx 渲染层使用。
 */

export interface NormalizedWidgetNode {
  type: 'widget' | 'stack' | 'text' | 'image' | 'spacer' | 'date';
  children?: NormalizedWidgetNode[];
  text?: string;
  src?: string;
  url?: string;
  opacity?: number;
  width?: number;
  height?: number;
  flex?: number;
  padding?: number | number[];
  gap?: number;
  backgroundColor?: any;
  backgroundGradient?: any;
  backgroundImage?: string;
  borderRadius?: number | 'auto';
  borderWidth?: number;
  borderColor?: any;
  shadowColor?: any;
  shadowRadius?: number;
  shadowOffset?: { x?: number; y?: number };
  direction?: 'row' | 'column';
  alignItems?: string;
  font?: { size?: string | number; weight?: string; family?: string };
  textColor?: any;
  textAlign?: string;
  maxLines?: number;
  minScale?: number;
  color?: any;
  resizeMode?: string;
  resizable?: boolean;
  spacerLength?: number;
  date?: string;
  format?: string;
  refreshAfter?: string;
}

export interface NormalizedWidgetDsl {
  root: NormalizedWidgetNode;
  family: string;
  refreshAfter?: string;
  nodeCount: number;
}

function num(v: any): number | undefined {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  return undefined;
}

function normColor(v: any): any {
  if (typeof v === 'string' && v.trim()) return v.trim();
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const light = typeof v.light === 'string' ? v.light.trim() : '';
    const dark = typeof v.dark === 'string' ? v.dark.trim() : '';
    if (light || dark) return { light: light || undefined, dark: dark || undefined };
  }
  return undefined;
}

function normPadding(v: any): number | number[] | undefined {
  const n = num(v);
  if (n !== undefined) return n;
  if (Array.isArray(v)) {
    const arr = v.map((x) => num(x)).filter((x): x is number => x !== undefined);
    if (arr.length === 2 || arr.length === 4) return arr;
  }
  return undefined;
}

function normFont(v: any): NormalizedWidgetNode['font'] | undefined {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  const out: { size?: string | number; weight?: string; family?: string } = {};
  if (typeof v.size === 'string' && v.size.trim()) out.size = v.size.trim();
  else if (num(v.size) !== undefined) out.size = num(v.size);
  if (typeof v.weight === 'string' && v.weight.trim()) out.weight = v.weight.trim();
  if (typeof v.family === 'string' && v.family.trim()) out.family = v.family.trim();
  return Object.keys(out).length ? out : undefined;
}

function normGradient(v: any): any {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined;
  if (!Array.isArray(v.colors) || v.colors.length === 0) return undefined;
  const colors = v.colors.map((c: any) => normColor(c)).filter((c: any) => c !== undefined);
  if (!colors.length) return undefined;
  const out: any = { type: typeof v.type === 'string' ? v.type : 'linear', colors };
  if (Array.isArray(v.stops) && v.stops.length === colors.length) {
    const stops = v.stops.map((x: any) => num(x));
    if (stops.every((x: any) => x !== undefined)) out.stops = stops;
  }
  for (const k of ['startPoint', 'endPoint', 'centerPoint']) {
    if (v[k] && typeof v[k] === 'object') {
      const x = num(v[k].x);
      const y = num(v[k].y);
      if (x !== undefined || y !== undefined) out[k] = { x, y };
    }
  }
  for (const k of ['startRadius', 'endRadius', 'startAngle', 'endAngle']) {
    if (num(v[k]) !== undefined) out[k] = num(v[k]);
  }
  return out;
}

function normalizeNode(raw: any, depth: number, state: { count: number }, isRoot = false): NormalizedWidgetNode | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  if (depth > 30 || state.count > 400) return null;
  const type = String(raw.type || '').trim();
  if (!['widget', 'stack', 'text', 'image', 'spacer', 'date'].includes(type)) return null;
  if (isRoot && type !== 'widget') return null;
  state.count++;
  const out: NormalizedWidgetNode = { type: type as NormalizedWidgetNode['type'] };

  const str = (v: any) => (typeof v === 'string' && v.length > 0 ? v : undefined);
  const url = str(raw.url);
  if (url) out.url = url;
  if (num(raw.opacity) !== undefined) out.opacity = Math.max(0, Math.min(1, num(raw.opacity)!));
  if (num(raw.width) !== undefined) out.width = num(raw.width);
  if (num(raw.height) !== undefined) out.height = num(raw.height);
  if (num(raw.flex) !== undefined) out.flex = num(raw.flex);
  const padding = normPadding(raw.padding);
  if (padding !== undefined) out.padding = padding;
  if (num(raw.gap) !== undefined) out.gap = num(raw.gap);
  const bg = normColor(raw.backgroundColor);
  if (bg !== undefined) out.backgroundColor = bg;
  const grad = normGradient(raw.backgroundGradient);
  if (grad) out.backgroundGradient = grad;
  const bgImage = str(raw.backgroundImage);
  if (bgImage) out.backgroundImage = bgImage;
  if (raw.borderRadius === 'auto') out.borderRadius = 'auto';
  else if (num(raw.borderRadius) !== undefined) out.borderRadius = num(raw.borderRadius);
  if (num(raw.borderWidth) !== undefined) out.borderWidth = num(raw.borderWidth);
  const bc = normColor(raw.borderColor);
  if (bc !== undefined) out.borderColor = bc;
  const sc = normColor(raw.shadowColor);
  if (sc !== undefined) out.shadowColor = sc;
  if (num(raw.shadowRadius) !== undefined) out.shadowRadius = num(raw.shadowRadius);
  if (raw.shadowOffset && typeof raw.shadowOffset === 'object') {
    out.shadowOffset = { x: num(raw.shadowOffset.x), y: num(raw.shadowOffset.y) };
  }

  if (type === 'widget' || type === 'stack') {
    if (type === 'stack' && (raw.direction === 'row' || raw.direction === 'column')) {
      out.direction = raw.direction;
    }
    if (typeof raw.alignItems === 'string' && ['start', 'end', 'center'].includes(raw.alignItems)) {
      out.alignItems = raw.alignItems;
    }
    if (Array.isArray(raw.children)) {
      const children: NormalizedWidgetNode[] = [];
      for (const ch of raw.children) {
        const n = normalizeNode(ch, depth + 1, state);
        if (n) children.push(n);
      }
      out.children = children;
    } else {
      out.children = [];
    }
  } else if (type === 'text') {
    out.text = raw.text === undefined || raw.text === null ? '' : String(raw.text);
    const font = normFont(raw.font);
    if (font) out.font = font;
    const tc = normColor(raw.textColor);
    if (tc !== undefined) out.textColor = tc;
    if (typeof raw.textAlign === 'string' && ['left', 'center', 'right'].includes(raw.textAlign)) {
      out.textAlign = raw.textAlign;
    }
    if (num(raw.maxLines) !== undefined) out.maxLines = num(raw.maxLines);
    if (num(raw.minScale) !== undefined) out.minScale = num(raw.minScale);
  } else if (type === 'image') {
    const src = str(raw.src);
    if (src) out.src = src;
    const color = normColor(raw.color);
    if (color !== undefined) out.color = color;
    if (raw.resizeMode === 'contain' || raw.resizeMode === 'cover') out.resizeMode = raw.resizeMode;
    if (typeof raw.resizable === 'boolean') out.resizable = raw.resizable;
  } else if (type === 'spacer') {
    if (num(raw.length) !== undefined) out.spacerLength = num(raw.length);
  } else if (type === 'date') {
    if (str(raw.date)) out.date = str(raw.date);
    if (str(raw.format)) out.format = str(raw.format);
    const font = normFont(raw.font);
    if (font) out.font = font;
    const tc = normColor(raw.textColor);
    if (tc !== undefined) out.textColor = tc;
    if (typeof raw.textAlign === 'string' && ['left', 'center', 'right'].includes(raw.textAlign)) {
      out.textAlign = raw.textAlign;
    }
    if (num(raw.maxLines) !== undefined) out.maxLines = num(raw.maxLines);
    if (num(raw.minScale) !== undefined) out.minScale = num(raw.minScale);
  }
  return out;
}

export function normalizeEgernWidgetDsl(dsl: any, family = 'systemSmall'): NormalizedWidgetDsl | null {
  if (!dsl || typeof dsl !== 'object' || Array.isArray(dsl)) return null;
  const state = { count: 0 };
  const root = normalizeNode(dsl, 0, state, true);
  if (!root) return null;
  const fam = String(family || 'systemSmall').trim() || 'systemSmall';
  const refreshAfter = typeof dsl.refreshAfter === 'string' && dsl.refreshAfter.trim() ? dsl.refreshAfter.trim() : undefined;
  if (refreshAfter) root.refreshAfter = refreshAfter;
  return { root, family: fam, refreshAfter, nodeCount: state.count };
}
