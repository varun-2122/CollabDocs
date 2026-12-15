import type { JSONContent } from '@tiptap/react';

function renderInlineMarks(node: JSONContent): string {
  if (node.type === 'hardBreak') return '  \n';
  if (node.type !== 'text' || !node.text) return '';

  let text = node.text;
  const marks = node.marks || [];
  for (const mark of marks) {
    switch (mark.type) {
      case 'code':
        text = `\`${text}\``;
        break;
      case 'bold':
        text = `**${text}**`;
        break;
      case 'italic':
        text = `*${text}*`;
        break;
      case 'underline':
        text = `<u>${text}</u>`;
        break;
      case 'strike':
        text = `~~${text}~~`;
        break;
      default:
        break;
    }
  }
  return text;
}

function renderInlineChildren(nodes?: JSONContent[]): string {
  if (!nodes) return '';
  return nodes.map(renderInlineMarks).join('');
}

function renderListItems(items: JSONContent[] | undefined, ordered: boolean, indent = ''): string {
  if (!items) return '';
  return items
    .map((item, index) => {
      const prefix = ordered ? `${index + 1}. ` : '- ';
      const blocks = item.content || [];
      const parts = blocks.map((child, childIdx) => {
        if (child.type === 'bulletList') {
          return renderListItems(child.content, false, `${indent}  `);
        }
        if (child.type === 'orderedList') {
          return renderListItems(child.content, true, `${indent}  `);
        }
        const line = renderInlineChildren(child.content);
        return childIdx === 0 ? `${indent}${prefix}${line}` : `${indent}  ${line}`;
      });
      return parts.join('\n');
    })
    .join('\n');
}

export function tiptapJsonToMarkdown(doc: JSONContent): string {
  const blocks = doc.content || [];
  const rendered = blocks
    .map((node) => {
      switch (node.type) {
        case 'heading': {
          const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1));
          return `${'#'.repeat(level)} ${renderInlineChildren(node.content)}`;
        }
        case 'paragraph':
          return renderInlineChildren(node.content);
        case 'bulletList':
          return renderListItems(node.content, false);
        case 'orderedList':
          return renderListItems(node.content, true);
        case 'blockquote': {
          const inner = (node.content || [])
            .map((child) => `> ${renderInlineChildren(child.content)}`)
            .join('\n');
          return inner;
        }
        case 'codeBlock': {
          const lang = typeof node.attrs?.language === 'string' ? node.attrs.language : '';
          const codeText = (node.content || []).map((c) => c.text || '').join('');
          return `\`\`\`${lang}\n${codeText}\n\`\`\``;
        }
        case 'horizontalRule':
          return '---';
        default:
          return renderInlineChildren(node.content);
      }
    })
    .filter((block, idx, arr) => !(block === '' && arr[idx - 1] === ''));

  return rendered.join('\n\n').trim() + '\n';
}
