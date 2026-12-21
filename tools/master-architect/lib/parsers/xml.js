import { SaxesParser } from 'saxes';

/** Parse XML without resolving external resources, retaining UTF-16 offsets. */
export function parseXml(source) {
  const parser = new SaxesParser({ xmlns: true });
  const roots = [];
  const stack = [];
  let start = 0;
  let error = null;

  parser.on('error', err => { error ??= err.message; });
  parser.on('opentagstart', () => {
    start = source.lastIndexOf('<', parser.position - 1);
  });
  parser.on('opentag', tag => {
    const identity = tag.attributes.name?.value ?? tag.attributes.id?.value;
    const name = identity ? `${tag.name} "${identity}"` : tag.name;
    const element = { name, start, end: 0, children: [] };
    const siblings = stack.at(-1)?.children ?? roots;
    siblings.push(element);
    stack.push(element);
  });
  parser.on('closetag', () => {
    const element = stack.pop();
    if (element) element.end = parser.position;
  });
  parser.write(source).close();
  return { elements: error ? [] : roots, error };
}

export default {
  language: 'xml',
  extensions: ['.xml'],

  parseFile(content) {
    const { elements, error } = parseXml(content);
    const analysis = { modules: [], imports: [], databases: [], sql_queries: [] };
    if (error) {
      analysis.parse_error = error;
      return analysis;
    }

    const lineStarts = [0];
    for (let i = 0; i < content.length; i++) {
      if (content[i] === '\n') lineStarts.push(i + 1);
    }
    function lineOf(offset) {
      let low = 0;
      let high = lineStarts.length;
      while (low + 1 < high) {
        const mid = (low + high) >>> 1;
        if (lineStarts[mid] <= offset) low = mid;
        else high = mid;
      }
      return low + 1;
    }
    const pending = [...elements].reverse();
    while (pending.length) {
      const element = pending.pop();
      analysis.modules.push({
        kind: 'element',
        name: element.name,
        line: lineOf(element.start),
        line_end: lineOf(element.end - 1),
      });
      for (let i = element.children.length - 1; i >= 0; i--) {
        pending.push(element.children[i]);
      }
    }
    return analysis;
  },

  resolveImport() { return null; },
};
