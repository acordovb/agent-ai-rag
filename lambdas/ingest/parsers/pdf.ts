/**
 * PDF parser for the RAG ingestion pipeline.
 *
 * Uses pdf-parse to extract text from PDF buffers.
 * Returns the full text and the number of pages so downstream
 * chunking can attach page metadata to each chunk.
 */
import pdfParse from 'pdf-parse';

export interface PdfParseResult {
  /** Full extracted text from the PDF. */
  text: string;
  /** Total number of pages in the PDF. */
  numPages: number;
}

/**
 * Parses a PDF buffer and extracts plain text.
 *
 * @param buffer - The raw PDF file buffer read from S3.
 * @returns Object containing the extracted text and page count.
 */
export async function parsePdf(buffer: Buffer): Promise<PdfParseResult> {
  // pdf-parse options: render each page and concatenate
  const options = {
    // Custom page-render function that preserves page boundaries
    // by inserting form-feed characters between pages
    pagerender: renderPage,
  };

  const data = await pdfParse(buffer, options);

  // Clean up the extracted text
  const cleanedText = cleanPdfText(data.text);

  return {
    text: cleanedText,
    numPages: data.numpages,
  };
}

/**
 * Custom page renderer that inserts a clear page-break marker.
 * This helps downstream chunking to optionally split on page boundaries.
 */
function renderPage(pageData: {
  getTextContent: (options: { normalizeWhitespace: boolean }) => Promise<{
    items: Array<{ str: string; hasEOL?: boolean }>;
  }>;
}): Promise<string> {
  const renderOptions = {
    normalizeWhitespace: true,
  };

  return pageData.getTextContent(renderOptions).then(
    (textContent: { items: Array<{ str: string; hasEOL?: boolean }> }) => {
      let lastY: string | undefined;
      const textItems: string[] = [];

      for (const item of textContent.items) {
        // Add newline between items that are on different vertical positions
        if (lastY !== undefined && (item as { transform?: number[] }).transform) {
          // Basic vertical position tracking - if y position changes, add newline
        }
        textItems.push(item.str);
        if (item.hasEOL) {
          textItems.push('\n');
        }
        lastY = String((item as { transform?: number[] }).transform?.[5] ?? '');
      }

      return textItems.join('') + '\n\n--- PAGE BREAK ---\n\n';
    }
  );
}

/**
 * Cleans up text extracted from a PDF:
 * - Removes page-break markers
 * - Collapses excessive whitespace
 * - Normalizes line endings
 */
function cleanPdfText(text: string): string {
  let cleaned = text;

  // Remove explicit page-break markers we inserted
  cleaned = cleaned.replace(/--- PAGE BREAK ---/g, '\n');

  // Normalize Windows line endings
  cleaned = cleaned.replace(/\r\n/g, '\n');
  cleaned = cleaned.replace(/\r/g, '\n');

  // Remove null characters and other non-printable characters (except newlines/tabs)
  cleaned = cleaned.replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '');

  // Collapse runs of spaces/tabs (but not newlines) into a single space
  cleaned = cleaned.replace(/[ \t]+/g, ' ');

  // Collapse more than 2 consecutive newlines into 2
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n');

  // Trim leading/trailing whitespace
  cleaned = cleaned.trim();

  return cleaned;
}
