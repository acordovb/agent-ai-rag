/**
 * Text chunker for the RAG ingestion pipeline.
 *
 * Implements a recursive character text splitter similar to LangChain's
 * RecursiveCharacterTextSplitter. It tries progressively finer separators
 * until chunks fit within the desired size, then applies overlap between
 * consecutive chunks.
 *
 * Separator priority (highest to lowest):
 * 1. Double newline (\n\n) - paragraph boundary
 * 2. Single newline (\n)   - line boundary
 * 3. Period + space (". ") - sentence boundary
 * 4. Space (" ")           - word boundary
 * 5. Empty string ("")     - character boundary (last resort)
 */

/** A single text chunk with positional metadata. */
export interface Chunk {
  /** The text content of this chunk. */
  text: string;
  /** Zero-based index of this chunk within the document. */
  chunkIndex: number;
  /**
   * Optional page number (1-based) from the source document.
   * Only set for PDF documents where page boundaries are tracked.
   */
  page?: number;
}

/** Ordered list of separators to try, from coarsest to finest. */
const SEPARATORS = ['\n\n', '\n', '. ', ' ', ''];

/**
 * Splits text into overlapping chunks using a recursive character splitter.
 *
 * @param text      - The full document text to split.
 * @param chunkSize - Maximum number of characters per chunk.
 * @param overlap   - Number of characters to overlap between consecutive chunks.
 * @returns Array of Chunk objects in document order.
 */
export function chunkText(text: string, chunkSize: number, overlap: number): Chunk[] {
  if (!text || text.trim().length === 0) {
    return [];
  }

  // Clamp parameters to sensible ranges
  const size = Math.max(1, chunkSize);
  const ovlp = Math.max(0, Math.min(overlap, size - 1));

  const rawChunks = splitRecursive(text, size, ovlp, SEPARATORS);

  // Assign sequential chunk indices
  return rawChunks
    .filter((c) => c.trim().length > 0)
    .map((text, idx) => ({ text: text.trim(), chunkIndex: idx }));
}

/**
 * Recursively splits text into segments no longer than `chunkSize`,
 * trying each separator in order.
 *
 * @param text       - Text to split.
 * @param chunkSize  - Max chars per chunk.
 * @param overlap    - Overlap chars between chunks.
 * @param separators - Remaining separators to try.
 * @returns Array of text segments.
 */
function splitRecursive(
  text: string,
  chunkSize: number,
  overlap: number,
  separators: string[]
): string[] {
  // Base case: text fits in a single chunk
  if (text.length <= chunkSize) {
    return [text];
  }

  // Try each separator in order
  for (let i = 0; i < separators.length; i++) {
    const separator = separators[i];
    const remaining = separators.slice(i + 1);

    let parts: string[];
    if (separator === '') {
      // Last resort: split by character
      parts = splitBySize(text, chunkSize, overlap);
      return parts;
    } else {
      parts = text.split(separator);
    }

    // If this separator produced meaningful splits, use it
    if (parts.length > 1) {
      return mergeWithOverlap(parts, separator, chunkSize, overlap, remaining);
    }
  }

  // If no separator worked, split by raw character count
  return splitBySize(text, chunkSize, overlap);
}

/**
 * Merges split parts back into chunks of up to `chunkSize` characters,
 * then applies overlap between consecutive chunks.
 *
 * @param parts      - Text pieces from splitting by a separator.
 * @param separator  - The separator used to rejoin pieces.
 * @param chunkSize  - Max chars per chunk.
 * @param overlap    - Overlap chars between chunks.
 * @param remaining  - Finer separators available for sub-splitting.
 * @returns Array of merged text segments.
 */
function mergeWithOverlap(
  parts: string[],
  separator: string,
  chunkSize: number,
  overlap: number,
  remaining: string[]
): string[] {
  const chunks: string[] = [];
  let currentParts: string[] = [];
  let currentLength = 0;

  for (const part of parts) {
    const partLength = part.length + separator.length;

    if (currentLength + partLength > chunkSize && currentParts.length > 0) {
      // Flush current buffer as a chunk
      const chunkText = currentParts.join(separator);
      if (chunkText.trim().length > 0) {
        // Sub-split if still too large
        if (chunkText.length > chunkSize) {
          const subChunks = splitRecursive(chunkText, chunkSize, overlap, remaining);
          chunks.push(...subChunks);
        } else {
          chunks.push(chunkText);
        }
      }

      // Build overlap: take enough trailing parts to fill `overlap` characters
      const overlapParts: string[] = [];
      let overlapLength = 0;
      for (let i = currentParts.length - 1; i >= 0; i--) {
        const p = currentParts[i];
        if (overlapLength + p.length + separator.length > overlap) break;
        overlapParts.unshift(p);
        overlapLength += p.length + separator.length;
      }

      currentParts = overlapParts;
      currentLength = overlapLength;
    }

    currentParts.push(part);
    currentLength += partLength;
  }

  // Flush the last buffer
  if (currentParts.length > 0) {
    const chunkText = currentParts.join(separator);
    if (chunkText.trim().length > 0) {
      if (chunkText.length > chunkSize) {
        const subChunks = splitRecursive(chunkText, chunkSize, overlap, remaining);
        chunks.push(...subChunks);
      } else {
        chunks.push(chunkText);
      }
    }
  }

  return chunks;
}

/**
 * Splits text into fixed-size chunks with overlap (character-level fallback).
 *
 * @param text      - Text to split.
 * @param chunkSize - Max chars per chunk.
 * @param overlap   - Overlap chars between chunks.
 * @returns Array of text segments.
 */
function splitBySize(text: string, chunkSize: number, overlap: number): string[] {
  const chunks: string[] = [];
  let start = 0;

  while (start < text.length) {
    const end = Math.min(start + chunkSize, text.length);
    chunks.push(text.slice(start, end));
    if (end === text.length) break;
    start = end - overlap;
  }

  return chunks;
}
