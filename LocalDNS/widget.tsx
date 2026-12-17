import { Widget, VStack, HStack, Text, Image, Spacer, Script } from 'scripting';
import type { NormalizedWidgetNode, NormalizedWidgetDsl } from './src/egern-widget';

const LOCALDNS_BASE = 'http://127.0.0.1:9099';

async function loadDsl(family: string): Promise<NormalizedWidgetDsl | null> {
  let param = '';
  try {
    param = String((Widget as any).parameter || '');
  } catch {}
  let url = `${LOCALDNS_BASE}/api/v1/egern/widget/render?family=${encodeURIComponent(family)}`;
  const m = param.match(/^([^:]+)::(.+)$/);
  if (m) {
    url += `&moduleId=${encodeURIComponent(m[1])}&name=${encodeURIComponent(m[2])}`;
  }
  try {
    const res = await fetch(url);
    const data: any = await res.json();
    if (data && data.success && data.dsl) return data.dsl as NormalizedWidgetDsl;
  } catch {}
  try {
    const dir = (Script as any)?.directory;
    if (dir) {
      const p = `${dir}/web/data/egern_widget_snapshot.json`;
      if (FileManager.existsSync(p)) {
        const raw = await FileManager.readAsString(p);
        const snap = JSON.parse(raw);
        if (snap && snap.dsl) return snap.dsl as NormalizedWidgetDsl;
      }
    }
  } catch {}
  return null;
}

function colorOf(v: any): any {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string') return v;
  if (typeof v === 'object') {
    if (v.light || v.dark) return { light: v.light || v.dark, dark: v.dark || v.light };
  }
  return undefined;
}

function paddingOf(v: any): any {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'number') return v;
  if (Array.isArray(v)) {
    if (v.length === 2) return { vertical: v[0], horizontal: v[1] };
    if (v.length === 4) return { top: v[0], trailing: v[1], bottom: v[2], leading: v[3] };
  }
  return undefined;
}

function commonProps(n: NormalizedWidgetNode): any {
  const p: any = {};
  if (n.padding !== undefined) {
    const pad = paddingOf(n.padding);
    if (pad !== undefined) p.padding = pad;
  }
  if (n.width !== undefined || n.height !== undefined) {
    const frame: any = {};
    if (n.width !== undefined) frame.width = n.width;
    if (n.height !== undefined) frame.height = n.height;
    p.frame = frame;
  }
  if (n.opacity !== undefined) p.opacity = n.opacity;
  if (n.backgroundColor !== undefined) {
    const bg = colorOf(n.backgroundColor);
    if (bg !== undefined) p.background = bg;
  } else if (n.backgroundGradient && Array.isArray(n.backgroundGradient.colors)) {
    const colors = n.backgroundGradient.colors.map(colorOf).filter((c: any) => c !== undefined);
    if (colors.length) p.background = { gradient: true, colors };
  }
  if (typeof n.borderRadius === 'number') {
    p.clipShape = { type: 'rect', cornerRadius: n.borderRadius };
  }
  if (n.borderWidth !== undefined) {
    p.border = { style: colorOf(n.borderColor) || 'separator', width: n.borderWidth };
  }
  if (n.shadowRadius !== undefined) {
    p.shadow = {
      color: colorOf(n.shadowColor) || 'black',
      radius: n.shadowRadius,
      x: n.shadowOffset?.x || 0,
      y: n.shadowOffset?.y || 0,
    };
  }
  if (n.flex !== undefined) p.layoutPriority = n.flex;
  return p;
}

function alignV(v: string | undefined, isRoot: boolean): any {
  if (v === 'center') return 'center';
  if (v === 'end') return 'trailing';
  if (v === 'start') return 'leading';
  return isRoot ? 'leading' : 'center';
}

function alignH(v: string | undefined): any {
  if (v === 'start') return 'top';
  if (v === 'end') return 'bottom';
  return 'center';
}

function fontPropOf(n: NormalizedWidgetNode): any {
  const f = n.font;
  if (!f) return undefined;
  if (typeof f.size === 'string') {
    return f.size;
  }
  if (typeof f.size === 'number') {
    return f.family ? { name: f.family, size: f.size } : f.size;
  }
  return undefined;
}

function formatDateValue(raw: string | undefined, format: string | undefined): string {
  if (!raw) return '';
  try {
    const d = new Date(raw);
    if (isNaN(d.getTime())) return raw;
    const fmt = format || 'date';
    if (fmt === 'time') return d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
    if (fmt === 'relative') {
      const diff = d.getTime() - Date.now();
      const abs = Math.abs(diff);
      const mins = Math.round(abs / 60000);
      if (mins < 60) return `${diff >= 0 ? 'in ' : ''}${mins} min${diff >= 0 ? '' : ' ago'}`;
      const hrs = Math.round(mins / 60);
      if (hrs < 48) return `${diff >= 0 ? 'in ' : ''}${hrs} hour${hrs === 1 ? '' : 's'}${diff >= 0 ? '' : ' ago'}`;
      return d.toLocaleDateString('zh-CN');
    }
    return d.toLocaleDateString('zh-CN');
  } catch {
    return raw;
  }
}

function RenderNode({ node, isRoot }: { node: NormalizedWidgetNode; isRoot?: boolean }): any {
  const common = commonProps(node);
  if (node.type === 'widget' || node.type === 'stack') {
    const children = (node.children || []).map((c, i) => <RenderNode key={i} node={c} />);
    if (node.type === 'stack' && node.direction === 'row') {
      return (
        <HStack spacing={node.gap} alignment={alignH(node.alignItems)} {...common}>
          {children}
        </HStack>
      );
    }
    return (
      <VStack spacing={node.gap} alignment={alignV(node.alignItems, Boolean(isRoot))} {...common}>
        {children}
      </VStack>
    );
  }
  if (node.type === 'text') {
    const fp: any = common;
    const font = fontPropOf(node);
    if (font !== undefined) fp.font = font;
    if (node.font?.weight) fp.fontWeight = node.font.weight;
    if (node.textColor !== undefined) fp.foregroundStyle = colorOf(node.textColor);
    if (node.textAlign === 'center') fp.multilineTextAlignment = 'center';
    else if (node.textAlign === 'right') fp.multilineTextAlignment = 'trailing';
    if (node.maxLines !== undefined) fp.lineLimit = node.maxLines;
    if (node.minScale !== undefined) fp.minScaleFactor = node.minScale;
    return <Text {...fp}>{node.text || ''}</Text>;
  }
  if (node.type === 'image') {
    const ip: any = common;
    const src = String(node.src || '');
    if (src.startsWith('sf-symbol:')) {
      ip.systemName = src.slice('sf-symbol:'.length);
    } else {
      ip.systemName = 'photo';
    }
    if (node.color !== undefined) ip.foregroundStyle = colorOf(node.color);
    if (node.resizeMode === 'contain') ip.scaleToFit = true;
    if (node.resizeMode === 'cover') ip.scaleToFill = true;
    return <Image {...ip} />;
  }
  if (node.type === 'spacer') {
    const sp: any = {};
    if (node.spacerLength !== undefined) sp.frame = { minWidth: node.spacerLength, minHeight: node.spacerLength };
    return <Spacer {...sp} />;
  }
  if (node.type === 'date') {
    const dp: any = common;
    const font = fontPropOf(node);
    if (font !== undefined) dp.font = font;
    if (node.font?.weight) dp.fontWeight = node.font.weight;
    if (node.textColor !== undefined) dp.foregroundStyle = colorOf(node.textColor);
    if (node.textAlign === 'center') dp.multilineTextAlignment = 'center';
    else if (node.textAlign === 'right') dp.multilineTextAlignment = 'trailing';
    return <Text {...dp}>{formatDateValue(node.date, node.format)}</Text>;
  }
  return null;
}

async function main() {
  let family = 'systemSmall';
  try {
    family = String((Widget as any).family || 'systemSmall');
  } catch {}
  const dsl = await loadDsl(family);
  if (!dsl) {
    Widget.present(
      <VStack padding={16} spacing={6} alignment="leading">
        <Text font="headline">LocalDNS 小组件</Text>
        <Text font="caption" foregroundStyle="secondaryLabel">
          未获取到 Egern 小组件数据：请启动 LocalDNS 服务，或在 LocalDNS 网页端「模块 → 小组件」中设为当前小组件。
        </Text>
      </VStack>
    );
    return;
  }
  let reloadPolicy: any = 'atEnd';
  if (dsl.refreshAfter) {
    const t = Date.parse(dsl.refreshAfter);
    if (Number.isFinite(t) && t > Date.now()) reloadPolicy = { policy: 'after', date: new Date(t) };
  }
  try {
    Widget.present(<RenderNode node={dsl.root} isRoot />, reloadPolicy);
  } catch {
    Widget.present(
      <VStack padding={16}>
        <Text>小组件渲染失败</Text>
      </VStack>
    );
  }
}

void main();
