// Builds a valid multi-page PDF with a large "Page N" label per page. `shapes`
// adds that many small filled rectangles per page to make large, heavier files.
// `fanout` groups pages under intermediate /Pages nodes, as most writers do for
// long documents, so readers can find a page without visiting every page object.
export function samplePdf(pages = 3, label = 'Page', shapes = 0, fanout = 0) {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '', '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  const kids = [];
  // Reserve one object per intermediate node so page objects can name their parent.
  const groups = fanout ? Math.ceil(pages / fanout) : 0, firstGroup = objects.length + 1;
  for (let group = 0; group < groups; group++) objects.push('');
  for (let page = 1; page <= pages; page++) {
    let art = '';
    for (let shape = 0; shape < shapes; shape++) art += `${(shape * 7 + page) % 3 / 10 + .6} g ${72 + (shape * 13) % 460} ${150 + (shape * 29) % 400} ${2 + shape % 9} ${2 + shape % 5} re f\n`;
    const stream = art + `BT /F1 64 Tf 72 640 Td (${label} ${page}) Tj ET\nBT /F1 14 Tf 72 590 Td (Hydra whiteboard PDF fixture) Tj ET\n0.2 0.4 0.8 rg 72 120 ${(page * 37) % 400 + 60} 40 re f`;
    const parent = fanout ? firstGroup + Math.floor((page - 1) / fanout) : 2;
    objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    objects.push(`<< /Type /Page /Parent ${parent} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length} 0 R >>`);
    kids.push(`${objects.length} 0 R`);
  }
  if (fanout) {
    for (let group = 0; group < groups; group++) {
      const members = kids.slice(group * fanout, (group + 1) * fanout);
      objects[firstGroup - 1 + group] = `<< /Type /Pages /Parent 2 0 R /Kids [${members.join(' ')}] /Count ${members.length} >>`;
    }
    objects[1] = `<< /Type /Pages /Kids [${Array.from({length: groups}, (_, group) => `${firstGroup + group} 0 R`).join(' ')}] /Count ${pages} >>`;
  } else objects[1] = `<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pages} >>`;
  let body = '%PDF-1.4\n', offsets = [];
  objects.forEach((object, index) => {offsets.push(body.length); body += `${index + 1} 0 obj\n${object}\nendobj\n`;});
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}
