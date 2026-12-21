import MarkdownIt from 'markdown-it';

const parser = new MarkdownIt({ html: true });

export function parseMarkdown(source) {
  const tokens = parser.parse(source, {});
  const lines = source.split('\n');
  const starts = [0];
  for (let i = 0; i < source.length; i++) {
    if (source[i] === '\n') starts.push(i + 1);
  }

  const blocks = [];
  const sections = [];
  const hasHeadings = tokens.some(token => token.type === 'heading_open' && token.level === 0);
  function block(kind, name, startLine, endLine) {
    while (endLine > startLine + 1 && !lines[endLine - 1]?.trim()) endLine--;
    const first = starts[startLine];
    let last = starts[endLine] ?? source.length;
    if (source[last - 1] === '\n') {
      last--;
      if (source[last - 1] === '\r') last--;
    }
    return { kind, name, start: first, end: last, line: startLine + 1, lineEnd: endLine, children: [] };
  }

  function closeSections(level, endLine) {
    while (sections.length && sections.at(-1).level >= level) {
      const { node, startLine } = sections.pop();
      const range = block(node.kind, node.name, startLine, endLine);
      node.end = range.end;
      node.lineEnd = range.lineEnd;
    }
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (!token.map) continue;
    const [startLine, endLine] = token.map;
    if (token.type === 'heading_open' && token.level === 0) {
      const level = Number(token.tag.slice(1));
      closeSections(level, startLine);
      const name = tokens[i + 1].content.trim() || '(empty heading)';
      const node = block('section', name, startLine, endLine);
      (sections.at(-1)?.node.children ?? blocks).push(node);
      sections.push({ level, node, startLine });
    } else if (token.type === 'fence') {
      const language = token.info.trim().split(/\s+/, 1)[0];
      const node = block('code_block', language ? `Code: ${language}` : 'Code block', startLine, endLine);
      (sections.at(-1)?.node.children ?? blocks).push(node);
    } else if (token.type === 'paragraph_open' && token.level === 0 && (!hasHeadings || !sections.length)) {
      const name = tokens[i + 1].content.split('\n', 1)[0].trim().slice(0, 100);
      blocks.push(block('paragraph', name || 'Paragraph', startLine, endLine));
    }
  }
  closeSections(0, lines.length);
  return blocks;
}

export default {
  language: 'markdown',
  extensions: ['.md', '.markdown'],

  parseFile(content) {
    const analysis = { modules: [], imports: [], databases: [], sql_queries: [] };
    function add(blocks) {
      for (const block of blocks) {
        analysis.modules.push({
          kind: block.kind,
          name: block.name,
          line: block.line,
          line_end: block.lineEnd,
        });
        add(block.children);
      }
    }
    add(parseMarkdown(content));
    return analysis;
  },

  resolveImport() { return null; },
};
