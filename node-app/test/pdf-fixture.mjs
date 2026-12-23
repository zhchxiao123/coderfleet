// Two small, visibly different pages. No NUL in the header: this used to be returned as text.
export function twoPagePdf() {
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  const add = value => {
    offsets.push(pdf.length);
    pdf += offsets.length + ' 0 obj\n' + value + '\nendobj\n';
  };
  add('<< /Type /Catalog /Pages 2 0 R >>');
  add('<< /Type /Pages /Count 2 /Kids [3 0 R 5 0 R] >>');
  for (const [id, rgb] of [[4, '1 0 0'], [6, '0 0 1']]) {
    add('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 100] /Resources << >> /Contents ' + id + ' 0 R >>');
    const paint = rgb + ' rg 0 0 200 100 re f\n';
    add('<< /Length ' + paint.length + ' >>\nstream\n' + paint + 'endstream');
  }
  const xref = pdf.length;
  pdf += 'xref\n0 7\n0000000000 65535 f \n' + offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('');
  return Buffer.from(pdf + 'trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n');
}
