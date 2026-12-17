import { paintIcon } from '@antielement/icon-forge';
import { renderGridPng } from '@antielement/font-forge';

export interface IconPreviewRow {
  name: string;
  previous?: string;
  content: string;
  adjusted?: string;
}

// All inputs are validated identifiers or generated local graphics. No model text/HTML.
export async function iconPreview(rows: IconPreviewRow[]) {
  const showAdjustment = rows.some(row => !!row.adjusted);
  const side = showAdjustment ? 440 : 296;
  let sheet = `<svg xmlns="http://www.w3.org/2000/svg" width="${side * 2}" height="${rows.length * 84}">`;
  const cards = rows.map(({ name, previous, content, adjusted }, i) => {
    const versions = showAdjustment ? [previous, content, adjusted] : [previous, content];
    const y = i * 84;
    for (const dark of [false, true]) {
      const left = dark ? side : 0;
      sheet += `<rect x="${left}" y="${y}" width="${side}" height="84" fill="${dark ? '#192328' : '#f8f8f5'}"/>`;
      versions.forEach((icon, k) => {
        if (!icon) return;
        const ink = dark ? '#ffffff' : '#182322';
        const accent = dark ? '#ff9840' : '#2563eb';
        const x = left + 14 + k * 144;
        for (const [offset, size] of [
          [0, 48],
          [56, 16],
          [80, 20],
          [106, 24],
        ] as const) {
          sheet += paintIcon(icon, x + offset, y + 42 - size / 2, size, ink, accent);
        }
      });
    }
    const cols = versions.map((icon) => {
      if (!icon) return '<td>—</td>';
      const graphic = icon.startsWith('data:') ? `<img alt="" src="${icon}">` : icon;
      return `<td><div>${[16, 20, 24, 48].map((s) => `<span style="width:${s}px">${graphic}</span>`).join('')}</div></td>`;
    });
    return `<tr><th>方案 ${i + 1}　<small>${name}</small></th>${cols.join('')}</tr>`;
  });
  const html = `<!doctype html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none';img-src data:;style-src 'unsafe-inline'">
<title>Antielement · 图标预览</title><style>
body{margin:4vh auto;padding:0 24px;max-width:1080px;color:#192527;background:#f6f7f4;font:15px/1.6 system-ui}
section{overflow:auto;margin-top:22px;border-radius:14px}table{background:white;width:100%;border-collapse:collapse}
th,td{padding:16px 12px;border-bottom:1px solid #91959840;text-align:left}div{display:flex;align-items:center;gap:12px}
small{font-weight:400;opacity:.72}span{flex-shrink:0}span,svg,img{display:block}svg,img{width:100%;aspect-ratio:1}input{accent-color:#00805c}
#dark:checked~section table{background:#192328;color:#fff;--icon-accent:#ff9840}
#large:checked~section span:last-child{width:96px!important}
</style><h1>图标预览</h1><p>每列按 16、20、24、48 px 排列。${showAdjustment ? '试加粗只供比较，注意孔洞与断线。' : ''}</p>
<input id="dark" type="checkbox"><label for="dark">深色背景</label>　<input id="large" type="checkbox"><label for="large">放大到 96 px</label>
<section><table><thead><tr><th>图标</th><th>当前 / 参考</th><th>新方案</th>${showAdjustment ? '<th>试加粗</th>' : ''}</tr></thead><tbody>${cards.join('')}</tbody></table></section></html>`;
  return { html, png: await renderGridPng(sheet + '</svg>') };
}
