/**
 * Tool definitions and dispatcher for the ReAct agent.
 *
 * Exports:
 *   - TOOL_CONFIG: the ToolConfiguration object passed to Bedrock Converse API
 *   - executeTool: dispatches a tool call by name to the appropriate retriever function
 *
 * Tool descriptions are production prompts — do not paraphrase or shorten them
 * without validating against the acceptance set in AGENTIC_LEVEL1.md §12.
 */
import type { ToolConfiguration } from '@aws-sdk/client-bedrock-runtime';
import { searchKnowledgeBase, listSources, getMetadata } from './retriever';

/** Bedrock ToolConfiguration containing the 3 tools available to the agent. */
export const TOOL_CONFIG: ToolConfiguration = {
  tools: [
    {
      toolSpec: {
        name: 'search_knowledge_base',
        description:
          'Busca semánticamente en los documentos indexados de la organización. ' +
          'Usa esto SIEMPRE que la pregunta del usuario requiera información ' +
          'contenida en los documentos. Reformula la pregunta del usuario en una ' +
          'query óptima para retrieval semántico (sin pronombres, con términos ' +
          'concretos). Puedes llamar esta tool varias veces con queries distintas ' +
          'si necesitas comparar o cruzar información.',
        inputSchema: {
          json: {
            type: 'object',
            properties: {
              query: {
                type: 'string',
                description:
                  'Frase de búsqueda reformulada. Ej: usuario pregunta "y eso ' +
                  'cuánto cuesta?", reformulá a "precio modelo Titan embeddings ' +
                  'AWS Bedrock". No uses pronombres ni referencias ambiguas.',
              },
              source_filter: {
                type: 'string',
                description:
                  'Opcional. Limitar la búsqueda a un archivo específico ' +
                  '(ej: "manual.pdf", "policies.md"). Úsalo cuando el usuario ' +
                  'mencione un documento por nombre.',
              },
              top_k: {
                type: 'number',
                description:
                  'Cuántos chunks devolver. Default 5. Usa 3 para preguntas ' +
                  'concretas, 8-10 para preguntas amplias o exploratorias. Max 10.',
                minimum: 1,
                maximum: 10,
              },
            },
            required: ['query'],
          },
        },
      },
    },
    {
      toolSpec: {
        name: 'list_available_sources',
        description:
          'Devuelve la lista de archivos actualmente indexados en la base de ' +
          'conocimiento. Úsala cuando el usuario pregunte qué documentos están ' +
          'disponibles, qué temas cubrís, o cuando necesites saber si un archivo ' +
          'mencionado por el usuario existe antes de filtrar por él.',
        inputSchema: { json: { type: 'object', properties: {} } },
      },
    },
    {
      toolSpec: {
        name: 'get_document_metadata',
        description:
          'Devuelve metadata de un archivo específico: número de chunks indexados, ' +
          'rango de páginas, fecha de última ingesta. NO devuelve el contenido — ' +
          'para eso usá search_knowledge_base con source_filter.',
        inputSchema: {
          json: {
            type: 'object',
            properties: {
              source: { type: 'string', description: 'Nombre exacto del archivo.' },
            },
            required: ['source'],
          },
        },
      },
    },
  ],
};

/**
 * Dispatches a tool call from the agent to the appropriate retriever function.
 *
 * Validates and clamps `top_k` for search_knowledge_base (invalid or out-of-range
 * values are replaced with the default of 5 or clamped to max 10).
 *
 * @param name  - Tool name as returned by the model in a toolUse block.
 * @param input - Raw input object from the model (may contain extra/invalid fields).
 * @returns The tool result to be sent back to the model as a toolResult block.
 * @throws Error for unknown tool names.
 */
export async function executeTool(
  name: string,
  input: Record<string, unknown>
): Promise<unknown> {
  switch (name) {
    case 'search_knowledge_base': {
      const query = input.query as string;
      const sourceFilter = input.source_filter as string | undefined;
      // Validate top_k: must be a number in [1, 10]; else default to 5
      const rawTopK = input.top_k;
      let topK = 5;
      if (typeof rawTopK === 'number' && rawTopK >= 1) {
        topK = Math.min(rawTopK, 10);
      }
      return searchKnowledgeBase({ query, sourceFilter, topK });
    }
    case 'list_available_sources':
      return listSources();
    case 'get_document_metadata':
      return getMetadata(input.source as string);
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}
