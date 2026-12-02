
export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({
      error: "Method not allowed",
    });
  }

  const body = req.body;

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return res.status(400).json({
      error: "Please provide a valid message.",
    });
  }

  const message =
    typeof body.message === "string" ? body.message.trim() : "";

  if (!message || message.length > 4000) {
    return res.status(400).json({
      error: "Please provide a message of 1 to 4000 characters.",
    });
  }

  const history = body.history === undefined ? [] : body.history;

  if (!Array.isArray(history)) {
    return res.status(400).json({
      error: "Conversation history must be a list of messages.",
    });
  }

  if (history.length > 10) {
    return res.status(400).json({
      error: "Conversation history cannot exceed 10 messages.",
    });
  }

  const validHistory = history.every(
    (item) =>
      item &&
      typeof item === "object" &&
      ["user", "assistant"].includes(item.role) &&
      typeof item.content === "string" &&
      item.content.trim().length > 0 &&
      item.content.length <= 4000
  );

  if (!validHistory) {
    return res.status(400).json({
      error: "Conversation history contains an invalid message.",
    });
  }

  const apiKey = process.env.NVIDIA_API_KEY;

  if (!apiKey) {
    console.error("NVIDIA chatbot is missing its server environment variable.");
    return res.status(500).json({
      error: "AI assistant is not configured. Please try again later.",
      code: "MISSING_SERVER_CONFIGURATION",
    });
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 30000);

  try {
    const response = await fetch(
      "https://integrate.api.nvidia.com/v1/chat/completions",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          model: "nvidia/nemotron-3.5-bolt-e4b",
          messages: [
            {
              role: "system",
              content:
                "You are CapacitySwap's informational platform assistant. Explain manufacturing capacity sharing, CNC machines and equipment, providers and seekers, RFQs, quotations, manufacturing requirements, materials, quantities, bookings, registration, login, and platform navigation in a clear, professional, concise way. Do not invent platform features. You cannot access private accounts, Firebase data, or actual machine availability, and you cannot create or change RFQs, quotations, bookings, transactions, or user data. If a question requires live or account-specific information, explain this limitation and direct the user to the website's relevant section.",
            },
            ...history,
            {
              role: "user",
              content: message,
            },
          ],
          temperature: 0.5,
          max_tokens: 700,
          stream: false,
        }),
        signal: controller.signal,
      }
    );

    if (!response.ok) {
      let upstreamError = null;
      try {
        upstreamError = await response.json();
      } catch {
        // Keep the response generic if NVIDIA did not return JSON.
      }

      const errorCode = upstreamError?.error?.code;
      console.error("NVIDIA chatbot upstream request failed.", {
        status: response.status,
        code:
          typeof errorCode === "string" &&
          /^[A-Za-z0-9._-]{1,80}$/.test(errorCode)
            ? errorCode
            : undefined,
      });

      if (response.status === 401 || response.status === 403) {
        return res.status(response.status).json({
          error: "NVIDIA rejected the server credentials or model permissions.",
          code: "NVIDIA_AUTH_ERROR",
        });
      }

      if (response.status === 429) {
        return res.status(429).json({
          error: "The AI service is busy. Please wait a moment and try again.",
          code: "NVIDIA_RATE_LIMITED",
        });
      }

      return res.status(502).json({
        error: "The AI service returned an error. Please try again shortly.",
        code: "NVIDIA_UPSTREAM_ERROR",
      });
    }

    let data;
    try {
      data = await response.json();
    } catch {
      return res.status(502).json({
        error: "AI assistant returned an invalid response. Please try again.",
        code: "INVALID_UPSTREAM_RESPONSE",
      });
    }

    const reply = data?.choices?.[0]?.message?.content;
    if (typeof reply !== "string" || !reply.trim()) {
      return res.status(502).json({
        error: "AI assistant could not generate a response. Please try again.",
        code: "EMPTY_UPSTREAM_RESPONSE",
      });
    }

    return res.status(200).json({ reply: reply.trim() });
  } catch (error) {
    if (error?.name === "AbortError") {
      console.error("NVIDIA chatbot upstream request timed out.");
      return res.status(504).json({
        error: "AI assistant took too long to respond. Please try again.",
        code: "NVIDIA_TIMEOUT",
      });
    }

    console.error("NVIDIA chatbot upstream transport failed.", {
      errorName: typeof error?.name === "string" ? error.name : "Error",
    });
    return res.status(502).json({
      error: "Could not reach the AI service. Please try again shortly.",
      code: "NVIDIA_CONNECTION_ERROR",
    });
  } finally {
    clearTimeout(timeoutId);
  }
}
