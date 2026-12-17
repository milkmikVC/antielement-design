import { iconName } from '@antielement/icon-forge';
import { parseHtmlFragment, type HtmlElementNode } from './lockGuard.js';

export function iconSlots(html: string) {
  const slots: { name: string; start: number; end: number; empty: boolean; managed: boolean }[] =
    [];
  if (!html.includes('data-ae-icon')) return slots;
  const stack: HtmlElementNode[] = [parseHtmlFragment(html)];
  while (stack.length) {
    const node = stack.pop()!;
    const name = node.attrs['data-ae-icon'];
    if ((node.tag === 'span' || node.tag === 'i') && name && iconName.test(name)) {
      const start = node.innerStartOffset,
        end = node.innerEndOffset;
      if (
        end < start ||
        !html
          .slice(end, node.endOffset)
          .toLowerCase()
          .startsWith('</' + node.tag)
      )
        continue;
      const body = html.slice(start, end).trim();
      const elements = node.children.filter((child) => child.kind !== 'text' || child.text.trim());
      const first = elements[0];
      const managed =
        elements.length === 1 &&
        first?.kind === 'element' &&
        (first.tag === 'svg' || first.tag === 'img') &&
        first.attrs['data-ae-generated'] === 'icon';
      slots.push({ name, start, end, empty: !body, managed });
      continue;
    }
    if (['script', 'style', 'textarea', 'title', 'template'].includes(node.tag)) continue;
    for (const child of node.children) if (child.kind === 'element') stack.push(child);
  }
  return slots.sort((a, b) => a.start - b.start);
}

export function inlineIcon(content: string) {
  const sizing = 'data-ae-generated="icon" aria-hidden="true" width="1em" height="1em"';
  return content.startsWith('data:image/png;base64,')
    ? `<img ${sizing} alt="" src="${content}"/>`
    : content.replace('<svg ', `<svg ${sizing} `);
}
