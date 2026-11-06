import MarkdownIt from 'markdown-it';
import {Schema, type NodeSpec} from 'prosemirror-model';
import {MarkdownParser, MarkdownSerializer, defaultMarkdownParser, defaultMarkdownSerializer, schema as baseSchema} from 'prosemirror-markdown';

function cell(tag: 'th' | 'td'): NodeSpec {
  return {
    content: 'inline*', isolating: true,
    attrs: {align: {default: null}},
    parseDOM: [{tag, getAttrs: node => ({align: (node as HTMLElement).style.textAlign || null})}],
    toDOM: node => [tag, node.attrs.align ? {style: `text-align: ${node.attrs.align}`} : {}, 0],
  };
}

export const schema = new Schema({
  nodes: baseSchema.spec.nodes.append({
    table: {group: 'block', content: 'table_head table_body', isolating: true, parseDOM: [{tag: 'table'}], toDOM: () => ['table', 0]},
    table_head: {content: 'table_row', parseDOM: [{tag: 'thead'}], toDOM: () => ['thead', 0]},
    table_body: {content: 'table_row*', parseDOM: [{tag: 'tbody'}], toDOM: () => ['tbody', 0]},
    table_row: {content: '(table_header | table_cell)+', parseDOM: [{tag: 'tr'}], toDOM: () => ['tr', 0]},
    table_header: cell('th'), table_cell: cell('td'),
  }),
  marks: baseSchema.spec.marks,
});

export const parser = new MarkdownParser(schema, new MarkdownIt('commonmark', {html: false}).enable('table'), {
  ...defaultMarkdownParser.tokens,
  // The default keeps only the first child, cutting alt text at any escape.
  image: {node: 'image', getAttrs: token => ({src: token.attrGet('src'), title: token.attrGet('title') || null, alt: token.children?.map(child => child.content).join('') || null})},
  table: {block: 'table'}, thead: {block: 'table_head'}, tbody: {block: 'table_body'}, tr: {block: 'table_row'},
  th: {block: 'table_header', getAttrs: token => ({align: token.attrGet('style')?.replace('text-align:', '') || null})},
  td: {block: 'table_cell', getAttrs: token => ({align: token.attrGet('style')?.replace('text-align:', '') || null})},
});

export const serializer = new MarkdownSerializer({
  ...defaultMarkdownSerializer.nodes,
  table(state, table) {
    table.forEach((section, _offset, sectionIndex) => section.forEach(row => {
      const cells: string[] = [];
      row.forEach(cell => {
        const paragraph = schema.nodes.paragraph.create(null, cell.content);
        // Escape pipes after inline serialization, including pipes in code and links.
        cells.push(defaultMarkdownSerializer.serialize(schema.nodes.doc.create(null, paragraph)).replace(/\|/g, '\\|').replace(/\n/g, ' '));
      });
      state.write('| ' + cells.join(' | ') + ' |\n');
      if (sectionIndex === 0) {
        const separators: string[] = [];
        row.forEach(cell => separators.push(({left: ':---', center: ':---:', right: '---:'} as Record<string, string>)[cell.attrs.align] || '---'));
        state.write('| ' + separators.join(' | ') + ' |\n');
      }
    }));
    state.closeBlock(table);
  },
}, defaultMarkdownSerializer.marks);
