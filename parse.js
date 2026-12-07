/* File parsing: .txt natively, .pdf via pdf.js, .docx via mammoth. Vendors are
   local files so everything also works offline. */

export async function parseFile(file) {
  const name = file.name.toLowerCase();
  if (name.endsWith(".pdf")) return parsePdf(await file.arrayBuffer());
  if (name.endsWith(".docx")) return parseDocx(await file.arrayBuffer());
  if (name.endsWith(".doc"))
    throw new Error("Legacy .doc is not supported; save as .docx or PDF first.");
  return file.text();
}

async function parsePdf(buf) {
  const pdfjs = window.pdfjsLib;
  if (!pdfjs) throw new Error("PDF support failed to load.");
  pdfjs.GlobalWorkerOptions.workerSrc = "vendor/pdf.worker.min.js";
  const doc = await pdfjs.getDocument({ data: buf }).promise;
  const parts = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    const content = await page.getTextContent();
    parts.push(content.items.map(it => it.str).join(" "));
  }
  return parts.join("\n\n");
}

async function parseDocx(buf) {
  const mammoth = window.mammoth;
  if (!mammoth) throw new Error("DOCX support failed to load.");
  const result = await mammoth.extractRawText({ arrayBuffer: buf });
  return result.value || "";
}
