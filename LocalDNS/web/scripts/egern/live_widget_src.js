export default async function(ctx) {
  const fam = (typeof ctx.widgetFamily === 'string' && ctx.widgetFamily) ? ctx.widgetFamily : 'systemSmall';
  return {
    type: 'widget',
    padding: 12,
    gap: 6,
    backgroundColor: '#102030',
    children: [
      { type: 'stack', direction: 'row', alignItems: 'center', children: [
        { type: 'text', text: 'LocalDNS Widget Live' },
        { type: 'spacer' },
        { type: 'image', src: 'sf-symbol:wifi', width: 14, height: 14, color: '#ffffff' }
      ] },
      { type: 'text', text: 'family=' + fam, textColor: '#ffffff', font: { size: 'caption1' } },
      { type: 'text', text: 'env=' + [ctx.env.MODULE_MSG, ctx.env.WIDGET_MSG, ctx.env.SCRIPT_MSG].join('|'), textColor: '#9ad0ff', font: { size: 'caption2' } }
    ]
  };
}
