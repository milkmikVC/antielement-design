import { describe, expect, it } from 'vitest';
import { renderMarkdownToSafeHtml } from './markdownRenderer';

describe('renderMarkdownToSafeHtml', () => {
  it('extracts YAML front-matter and renders headings, tables, code, and escapes XSS', () => {
    const md = `---
schemaVersion: 2
name: "Cues Soft UI"
---

# Cues Soft UI

Use \`var(--sg-color-primary)\` and **bold** text.

| 不要 | 要 |
| --- | --- |
| \`rounded-lg\` | \`.soft-squircle-16\` |

\`\`\`tsx
<SoftButton>确认</SoftButton>
\`\`\`

<script>alert(1)</script>
`;
    const result = renderMarkdownToSafeHtml(md);
    expect(result.frontMatter).toContain('schemaVersion: 2');
    expect(result.html).toContain('<h1>Cues Soft UI</h1>');
    expect(result.html).toContain('<code class="ds-md-inline-code">var(--sg-color-primary)</code>');
    expect(result.html).toContain('<strong>bold</strong>');
    expect(result.html).toContain('<table>');
    expect(result.html).toContain('<th>不要</th>');
    expect(result.html).toContain('&lt;SoftButton&gt;确认&lt;/SoftButton&gt;');
    expect(result.html).not.toContain('<script>');
    expect(result.html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});
