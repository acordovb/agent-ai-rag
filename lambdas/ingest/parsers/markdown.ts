/**
 * Markdown parser for the RAG ingestion pipeline.
 *
 * Extracts plain text from markdown buffers. The strategy is to:
 * 1. Decode the buffer to a UTF-8 string.
 * 2. Remove markdown formatting artifacts (links, images, code fences, HTML tags).
 * 3. Preserve section structure by keeping header text.
 *
 * The result is clean text ready for chunking.
 */

/**
 * Parses a markdown buffer into plain text suitable for embedding.
 *
 * @param buffer - The raw file buffer read from S3.
 * @returns Plain text extracted from the markdown document.
 */
export function parseMarkdown(buffer: Buffer): string {
  const raw = buffer.toString('utf-8');
  return extractMarkdownText(raw);
}

/**
 * Converts a markdown string to clean plain text.
 *
 * @param markdown - The markdown string to convert.
 * @returns Cleaned plain text.
 */
export function extractMarkdownText(markdown: string): string {
  let text = markdown;

  // Remove fenced code blocks (``` ... ```) - preserve them as-is for now
  // but strip the fence markers so the content is still searchable
  text = text.replace(/```[\w]*\n([\s\S]*?)```/g, '\n$1\n');

  // Remove inline code (backticks)
  text = text.replace(/`([^`]+)`/g, '$1');

  // Convert links: [text](url) → text
  text = text.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');

  // Convert images: ![alt](url) → alt
  text = text.replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1');

  // Remove HTML tags
  text = text.replace(/<[^>]+>/g, '');

  // Remove markdown table separators (---|---) but keep row content
  text = text.replace(/^\|?[-\s|:]+\|?\s*$/gm, '');

  // Clean up table rows: | col1 | col2 | → col1 col2
  text = text.replace(/\|/g, ' ');

  // Remove bold/italic markers
  text = text.replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1');
  text = text.replace(/_{1,3}([^_]+)_{1,3}/g, '$1');

  // Remove strikethrough
  text = text.replace(/~~([^~]+)~~/g, '$1');

  // Remove blockquote markers
  text = text.replace(/^>\s*/gm, '');

  // Remove horizontal rules
  text = text.replace(/^[-*_]{3,}\s*$/gm, '');

  // Remove heading markers but keep the text (# Header → Header)
  text = text.replace(/^#{1,6}\s+/gm, '');

  // Remove bullet/list markers
  text = text.replace(/^[\s]*[-*+]\s+/gm, '');
  text = text.replace(/^[\s]*\d+\.\s+/gm, '');

  // Collapse multiple blank lines into a single blank line
  text = text.replace(/\n{3,}/g, '\n\n');

  // Trim leading/trailing whitespace
  text = text.trim();

  return text;
}
