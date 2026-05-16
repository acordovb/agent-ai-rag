// DEPRECATED: replaced by agent.ts + tools.ts. Will be removed after stabilization.
import {
  BedrockRuntimeClient,
  ConverseCommand,
} from '@aws-sdk/client-bedrock-runtime';
import type { SearchResult } from './retriever';

const bedrockClient = new BedrockRuntimeClient({
  region: process.env.AWS_REGION ?? 'us-east-1',
});

const LLM_MODEL_ID =
  process.env.LLM_MODEL_ID ?? 'amazon.nova-pro-v1:0';

const SYSTEM_PROMPT = `Eres un asistente experto que responde preguntas basándose ÚNICAMENTE en el contexto proporcionado a continuación.

Reglas estrictas:
1. Si la respuesta a la pregunta NO está en el contexto proporcionado, responde exactamente: "No tengo información suficiente en los documentos disponibles para responder esta pregunta."
2. No inventes ni asumas información que no esté explícitamente en el contexto.
3. Cita las fuentes relevantes al final de tu respuesta usando el formato: [Fuente: nombre_archivo, página X] cuando la información de página esté disponible.
4. Responde en el mismo idioma en que se hace la pregunta.
5. Sé conciso y preciso.`;

export function buildUserPrompt(chunks: SearchResult[], question: string): string {
  if (chunks.length === 0) {
    return `Contexto:\n---\n(No se encontraron fragmentos relevantes en la base de conocimiento.)\n---\n\nPregunta del usuario: ${question}\n\nRespuesta:`;
  }

  const contextBlocks = chunks.map((chunk, index) => {
    const sourceInfo =
      chunk.page !== undefined
        ? `fuente: ${chunk.source}, página ${chunk.page}`
        : `fuente: ${chunk.source}`;
    return `[Fragmento ${index + 1} - ${sourceInfo}]\n${chunk.text}`;
  });

  return `Contexto:\n---\n${contextBlocks.join('\n\n')}\n---\n\nPregunta del usuario: ${question}\n\nRespuesta:`;
}

export async function generate(
  question: string,
  chunks: SearchResult[]
): Promise<string> {
  const userMessage = buildUserPrompt(chunks, question);

  const response = await bedrockClient.send(
    new ConverseCommand({
      modelId: LLM_MODEL_ID,
      system: [{ text: SYSTEM_PROMPT }],
      messages: [{ role: 'user', content: [{ text: userMessage }] }],
      inferenceConfig: { maxTokens: 1024 },
    })
  );

  const text = response.output?.message?.content?.[0]?.text;
  if (!text) {
    throw new Error(`Unexpected response format from model ${LLM_MODEL_ID}`);
  }
  return text;
}
