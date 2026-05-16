/**
 * Unit tests for the prompt builder (generator.ts).
 *
 * Tests the buildUserPrompt helper that constructs the user message sent to Claude,
 * combining retrieved context chunks and the user's question.
 */
import { buildUserPrompt } from '../lambdas/query/generator';
import type { SearchResult } from '../lambdas/query/retriever';

describe('buildUserPrompt', () => {
  // ── Basic structure ─────────────────────────────────────────────────────────

  it('includes the user question at the end of the prompt', () => {
    const question = 'What is the capital of France?';
    const chunks: SearchResult[] = [
      {
        text: 'France is a country in Western Europe. Its capital is Paris.',
        source: 'geography.md',
        chunk_index: 0,
      },
    ];

    const prompt = buildUserPrompt(chunks, question);

    // The question must appear in the prompt
    expect(prompt).toContain(question);
    // The question should be near the end
    const questionPos = prompt.lastIndexOf(question);
    expect(questionPos).toBeGreaterThan(prompt.length * 0.5);
  });

  it('includes the context section header', () => {
    const chunks: SearchResult[] = [
      { text: 'Some context text.', source: 'doc.md', chunk_index: 0 },
    ];
    const prompt = buildUserPrompt(chunks, 'A question');

    expect(prompt).toContain('Contexto:');
  });

  // ── Context blocks ──────────────────────────────────────────────────────────

  it('includes the text content of each chunk', () => {
    const chunks: SearchResult[] = [
      { text: 'First chunk content here.', source: 'file1.md', chunk_index: 0 },
      { text: 'Second chunk content here.', source: 'file2.md', chunk_index: 1 },
    ];

    const prompt = buildUserPrompt(chunks, 'A question');

    expect(prompt).toContain('First chunk content here.');
    expect(prompt).toContain('Second chunk content here.');
  });

  it('includes the source filename for each chunk', () => {
    const chunks: SearchResult[] = [
      { text: 'Content from a markdown file.', source: 'manual.md', chunk_index: 0 },
      { text: 'Content from a PDF file.', source: 'report.pdf', chunk_index: 0 },
    ];

    const prompt = buildUserPrompt(chunks, 'A question');

    expect(prompt).toContain('manual.md');
    expect(prompt).toContain('report.pdf');
  });

  it('includes page number when chunk has page metadata', () => {
    const chunks: SearchResult[] = [
      {
        text: 'Content from page 5 of a PDF.',
        source: 'document.pdf',
        chunk_index: 0,
        page: 5,
      },
    ];

    const prompt = buildUserPrompt(chunks, 'A question');

    expect(prompt).toContain('5');
    expect(prompt).toContain('document.pdf');
  });

  it('omits page reference when chunk has no page metadata', () => {
    const chunks: SearchResult[] = [
      {
        text: 'Content from a markdown file.',
        source: 'guide.md',
        chunk_index: 0,
        // page intentionally omitted
      },
    ];

    const prompt = buildUserPrompt(chunks, 'A question');

    // Should NOT contain "página" (page in Spanish) when page is not set
    expect(prompt).not.toContain('página');
  });

  // ── Multiple chunks ─────────────────────────────────────────────────────────

  it('labels chunks sequentially starting from Fragmento 1', () => {
    const chunks: SearchResult[] = [
      { text: 'Alpha content.', source: 'alpha.md', chunk_index: 0 },
      { text: 'Beta content.', source: 'beta.md', chunk_index: 0 },
      { text: 'Gamma content.', source: 'gamma.md', chunk_index: 0 },
    ];

    const prompt = buildUserPrompt(chunks, 'A question');

    expect(prompt).toContain('Fragmento 1');
    expect(prompt).toContain('Fragmento 2');
    expect(prompt).toContain('Fragmento 3');
  });

  it('preserves the order of chunks as provided', () => {
    const chunks: SearchResult[] = [
      { text: 'First chunk.', source: 'a.md', chunk_index: 0 },
      { text: 'Second chunk.', source: 'b.md', chunk_index: 1 },
    ];

    const prompt = buildUserPrompt(chunks, 'Question');

    const pos1 = prompt.indexOf('First chunk.');
    const pos2 = prompt.indexOf('Second chunk.');
    expect(pos1).toBeLessThan(pos2);
  });

  // ── Empty chunks ─────────────────────────────────────────────────────────────

  it('handles empty chunks array gracefully', () => {
    const prompt = buildUserPrompt([], 'What is AI?');

    // Should still include the question
    expect(prompt).toContain('What is AI?');
    // Should indicate no context was found
    expect(prompt).toContain('No se encontraron');
  });

  // ── Question placement ────────────────────────────────────────────────────────

  it('places the question after all context blocks', () => {
    const chunks: SearchResult[] = [
      { text: 'Context content.', source: 'doc.md', chunk_index: 0 },
    ];
    const question = 'This is the user question?';

    const prompt = buildUserPrompt(chunks, question);

    const contextPos = prompt.indexOf('Context content.');
    const questionPos = prompt.indexOf(question);

    expect(contextPos).toBeLessThan(questionPos);
  });

  it('includes context delimiter markers (---)', () => {
    const chunks: SearchResult[] = [
      { text: 'Content.', source: 'doc.md', chunk_index: 0 },
    ];

    const prompt = buildUserPrompt(chunks, 'Question');

    // Context should be delimited
    expect(prompt).toContain('---');
  });
});
