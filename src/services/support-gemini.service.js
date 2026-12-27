const { getEnvironment } = require('../config/environment');

const MAX_TOOL_CALLS = 4;
const ALLOWED_TOOLS = new Set([
  'get_order_snapshot',
  'get_assigned_rider_location',
  'calculate_order_eta',
  'get_payment_state',
  'classify_order_delay',
  'get_order_timeline',
]);

const FUNCTION_DECLARATIONS = [
  {
    name: 'get_order_snapshot',
    description: 'Get safe current order status and assigned rider facts.',
    parameters: {
      type: 'OBJECT',
      properties: {
        orderId: { type: 'STRING' },
      },
      required: ['orderId'],
    },
  },
  {
    name: 'get_assigned_rider_location',
    description: 'Get the latest online rider location when available.',
    parameters: {
      type: 'OBJECT',
      properties: {
        orderId: { type: 'STRING' },
      },
      required: ['orderId'],
    },
  },
  {
    name: 'calculate_order_eta',
    description: 'Calculate an estimated arrival time when coordinates are available.',
    parameters: {
      type: 'OBJECT',
      properties: {
        orderId: { type: 'STRING' },
      },
      required: ['orderId'],
    },
  },
  {
    name: 'get_payment_state',
    description: 'Get payment status and safe timestamps.',
    parameters: {
      type: 'OBJECT',
      properties: {
        orderId: { type: 'STRING' },
      },
      required: ['orderId'],
    },
  },
  {
    name: 'classify_order_delay',
    description: 'Classify supported delay indicators without inventing reasons.',
    parameters: {
      type: 'OBJECT',
      properties: {
        orderId: { type: 'STRING' },
      },
      required: ['orderId'],
    },
  },
  {
    name: 'get_order_timeline',
    description: 'Get available timestamps and status-history availability.',
    parameters: {
      type: 'OBJECT',
      properties: {
        orderId: { type: 'STRING' },
      },
      required: ['orderId'],
    },
  },
];

function parseJsonText(text) {
  const normalized = text
    .trim()
    .replace(/^```(?:json)?/i, '')
    .replace(/```$/, '')
    .trim();

  return JSON.parse(normalized);
}

function buildRequest(question, orderId, contents) {
  return {
    systemInstruction: {
      parts: [{
        text:
          'You are a support assistant for one authenticated customer order. '
          + 'Use only allowlisted tools and their results. Never infer missing facts, '
          + 'never expose PII or payment references, and say unavailable when a tool '
          + 'result is missing. Return JSON with answer, orderStatus, riderLocation, '
          + 'eta, confirmedFacts, possibleDelayExplanation, paymentState, and timeline.',
      }],
    },
    contents: [
      ...contents,
      {
        role: 'user',
        parts: [{
          text: `Order ID: ${orderId}\nQuestion: ${question}`,
        }],
      },
    ],
    tools: [{
      functionDeclarations: FUNCTION_DECLARATIONS,
    }],
    toolConfig: {
      functionCallingConfig: {
        mode: 'AUTO',
        allowedFunctionNames: [...ALLOWED_TOOLS],
      },
    },
    generationConfig: {
      responseMimeType: 'application/json',
      temperature: 0,
    },
  };
}

async function callGemini(environment, requestBody) {
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    environment.geminiTimeoutMs
  );

  try {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(environment.geminiModel)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': environment.geminiApiKey,
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      }
    );

    if (!response.ok) {
      throw new Error(`Gemini request failed with status ${response.status}.`);
    }

    return response.json();
  } finally {
    clearTimeout(timeout);
  }
}

function getParts(response) {
  return response?.candidates?.[0]?.content?.parts || [];
}

async function generateSupportAnswer(question, orderId, tools) {
  const environment = getEnvironment();

  if (!environment.geminiApiKey) {
    return null;
  }

  const contents = [];
  let toolCalls = 0;

  try {
    while (toolCalls < MAX_TOOL_CALLS) {
      const response = await callGemini(
        environment,
        buildRequest(question, orderId, contents)
      );
      const parts = getParts(response);
      const functionCall = parts.find((part) => part.functionCall);

      if (!functionCall) {
        const text = parts
          .filter((part) => typeof part.text === 'string')
          .map((part) => part.text)
          .join('');

        if (!text) {
          return null;
        }

        return parseJsonText(text);
      }

      const name = functionCall.functionCall.name;

      if (!ALLOWED_TOOLS.has(name) || toolCalls >= MAX_TOOL_CALLS) {
        return null;
      }

      const tool = tools[name];

      if (typeof tool !== 'function') {
        return null;
      }

      const result = await tool(orderId);
      toolCalls += 1;

      contents.push({
        role: 'model',
        parts: [functionCall],
      });
      contents.push({
        role: 'user',
        parts: [{
          functionResponse: {
            name,
            response: {
              result,
            },
          },
        }],
      });
    }

    return null;
  } catch (error) {
    return null;
  }
}

module.exports = {
  generateSupportAnswer,
};
