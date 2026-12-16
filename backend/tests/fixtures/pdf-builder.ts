// Gera PDFs de teste em memória, com dados fictícios. Sem dependências novas.
import { createCanvas } from "@napi-rs/canvas";

function assemble(objects: Buffer[]): Buffer {
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n", "latin1")];
  let offset = parts[0].length;
  const offsets: number[] = [];

  objects.forEach((object, index) => {
    const chunk = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`, "latin1"),
      object,
      Buffer.from("\nendobj\n", "latin1"),
    ]);
    offsets.push(offset);
    offset += chunk.length;
    parts.push(chunk);
  });

  const table =
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.map((value) => `${String(value).padStart(10, "0")} 00000 n \n`).join("") +
    `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${offset}\n%%EOF\n`;
  parts.push(Buffer.from(table, "latin1"));

  return Buffer.concat(parts);
}

const text = (value: string) => Buffer.from(value, "latin1");

function escapePdf(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/\(/g, "\\(").replace(/\)/g, "\\)");
}

// PDF digital, com camada de texto. Um elemento de `pages` por página.
export function textPdf(pages: string[][]): Buffer {
  const first = 4;
  const kids = pages.map((_, index) => `${first + index * 2} 0 R`).join(" ");
  const objects = [
    text("<< /Type /Catalog /Pages 2 0 R >>"),
    text(`<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`),
    text("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"),
  ];

  pages.forEach((lines, index) => {
    const content =
      "BT /F1 12 Tf 50 780 Td 18 TL " +
      lines.map((line) => `(${escapePdf(line)}) Tj T*`).join(" ") +
      " ET";
    objects.push(
      text(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${first + index * 2 + 1} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`),
      text(`<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`),
    );
  });

  return assemble(objects);
}

// PDF só com imagem, como uma digitalização: obriga a passar pelo OCR real.
export function scannedPdf(lines: string[]): Buffer {
  const width = 1240;
  const height = 800;
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#000000";
  context.font = "36px sans-serif";
  lines.forEach((line, index) => context.fillText(line, 80, 90 + index * 70));

  const jpeg = canvas.toBuffer("image/jpeg");
  const content = `q ${width / 2} 0 0 ${height / 2} 0 0 cm /Im0 Do Q`;

  return assemble([
    text("<< /Type /Catalog /Pages 2 0 R >>"),
    text("<< /Type /Pages /Kids [3 0 R] /Count 1 >>"),
    text(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width / 2} ${height / 2}] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>`),
    text(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`),
    Buffer.concat([
      text(`<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`),
      jpeg,
      text("\nendstream"),
    ]),
  ]);
}

// Página em branco: sem texto e sem nada que o OCR consiga ler.
export function blankPdf(): Buffer {
  return textPdf([[]]);
}

export function corruptedPdf(): Buffer {
  return Buffer.from("%PDF-1.4\nisto nao e um documento valido\n%%EOF\n", "latin1");
}
