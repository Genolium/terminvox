import { parseSafeJson } from "@terminvox/core";
import {
  HttpError,
  MAX_AI_RESPONSE_BYTES,
  assertValidEndpointUrl,
  readBoundedText,
} from "./httpUtils.js";

export interface VoxAiResolveParams {
  provider: "gemini" | "openai" | "ollama";
  apiKey?: string;
  endpoint?: string;
  model?: string;
  prompt: string;
  osHint?: string;
  terminalTail?: string;
}

export interface VoxAiResolveResult {
  command: string;
  explanation: string;
  risk: "safe" | "modifies" | "destructive";
}

export function normalizeVoxAiEndpoint(rawBase: string, suffixes: string[]): string {
  let clean = rawBase.replace(/\/+$/, "");
  for (const sfx of suffixes) {
    if (clean.toLowerCase().endsWith(sfx)) {
      clean = clean.slice(0, -sfx.length).replace(/\/+$/, "");
      break;
    }
  }
  return clean;
}

export function parseSafeAiJson(raw: string): VoxAiResolveResult | null {
  try {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (typeof obj.command === "string" && typeof obj.explanation === "string") {
      const risk = obj.risk === "modifies" || obj.risk === "destructive" ? obj.risk : "safe";
      return { command: obj.command, explanation: obj.explanation, risk };
    }
  } catch {
    // Fall through
  }
  return null;
}

export async function resolveVoxAi(
  params: VoxAiResolveParams,
  disableHostLocal = false
): Promise<VoxAiResolveResult> {
  if (params.prompt.length > 16_000) {
    throw new HttpError(400, "Запрос VoxAI превышает допустимый лимит (16 000 символов)");
  }
  const sys = `You are VoxAI inside Terminvox SSH. Convert the user's request into a single exact shell command for ${params.osHint || "Linux"}. Reply strictly as JSON: {"command":"...","explanation":"...","risk":"safe|modifies|destructive"}.`;
  const cleanTail = typeof params.terminalTail === "string" ? params.terminalTail.trim().slice(-4000) : "";
  const userPrompt = cleanTail
    ? `Request: ${params.prompt}\n\nRecent terminal output:\n\`\`\`\n${cleanTail}\n\`\`\``
    : `Request: ${params.prompt}`;
  const timeoutSignal = AbortSignal.timeout(15_000);

  const mapFetchError = (err: unknown, label: string): HttpError => {
    if (err instanceof HttpError) return err;
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      return new HttpError(504, `VoxAI (${label}) превысил таймаут ответа`);
    }
    return new HttpError(502, `VoxAI (${label}) недоступен: ${err instanceof Error ? err.message : String(err)}`);
  };

  if (params.provider === "ollama") {
    const base = normalizeVoxAiEndpoint(
      await assertValidEndpointUrl(params.endpoint || "http://127.0.0.1:11434", disableHostLocal),
      ["/api/generate", "/api/chat"]
    );
    try {
      const res = await fetch(`${base}/api/generate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        redirect: "error",
        signal: timeoutSignal,
        body: JSON.stringify({
          model: params.model || "qwen2.5-coder:7b",
          prompt: `${sys}\n${userPrompt}`,
          stream: false,
          format: "json",
        }),
      });
      if (!res.ok) {
        if (params.endpoint) {
          throw new HttpError(502, `VoxAI (Ollama) вернул HTTP ${res.status}`);
        }
      } else {
        const rawText = await readBoundedText(res, MAX_AI_RESPONSE_BYTES);
        const json = parseSafeJson<{ response?: string }>(rawText, undefined, MAX_AI_RESPONSE_BYTES);
        const parsed = json.response ? parseSafeAiJson(json.response) : null;
        if (parsed) return parsed;
        if (params.endpoint) {
          throw new HttpError(502, "VoxAI (Ollama) вернул некорректный JSON");
        }
      }
    } catch (err) {
      if (err instanceof HttpError || params.endpoint) throw mapFetchError(err, "Ollama");
    }
  }

  if (params.provider === "gemini" && params.apiKey) {
    const model = encodeURIComponent(params.model || "gemini-2.5-flash");
    let res: Response;
    try {
      res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": params.apiKey,
        },
        redirect: "error",
        signal: timeoutSignal,
        body: JSON.stringify({
          contents: [{ parts: [{ text: `${sys}\n${userPrompt}` }] }],
          generationConfig: { responseMimeType: "application/json" },
        }),
      });
    } catch (err) {
      throw mapFetchError(err, "Gemini");
    }
    if (!res.ok) {
      throw new HttpError(502, `VoxAI (Gemini) вернул HTTP ${res.status}`);
    }
    const rawText = await readBoundedText(res, MAX_AI_RESPONSE_BYTES);
    const data = parseSafeJson<{
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    }>(rawText, undefined, MAX_AI_RESPONSE_BYTES);
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    const parsed = text ? parseSafeAiJson(text) : null;
    if (parsed) return parsed;
    throw new HttpError(502, "VoxAI (Gemini) вернул некорректный JSON");
  }

  if (params.provider === "openai" && params.apiKey) {
    const base = normalizeVoxAiEndpoint(
      await assertValidEndpointUrl(params.endpoint || "https://api.openai.com/v1", disableHostLocal),
      ["/chat/completions"]
    );
    let res: Response;
    try {
      res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${params.apiKey}`,
        },
        redirect: "error",
        signal: timeoutSignal,
        body: JSON.stringify({
          model: params.model || "gpt-4o-mini",
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: sys },
            { role: "user", content: userPrompt },
          ],
        }),
      });
    } catch (err) {
      throw mapFetchError(err, "OpenAI");
    }
    if (!res.ok) {
      throw new HttpError(502, `VoxAI (OpenAI) вернул HTTP ${res.status}`);
    }
    const rawText = await readBoundedText(res, MAX_AI_RESPONSE_BYTES);
    const data = parseSafeJson<{ choices?: Array<{ message?: { content?: string } }> }>(
      rawText,
      undefined,
      MAX_AI_RESPONSE_BYTES
    );
    const text = data.choices?.[0]?.message?.content;
    const parsed = text ? parseSafeAiJson(text) : null;
    if (parsed) return parsed;
    throw new HttpError(502, "VoxAI (OpenAI) вернул некорректный JSON");
  }

  const q = params.prompt.toLowerCase();
  if (q.includes("порт") || q.includes("port") || q.includes("8080")) {
    return {
      command: "ss -lptn | grep -E 'LISTEN|State'",
      explanation: "Показывает все открытые слушающие TCP-порты и PID процессов (безопасное чтение).",
      risk: "safe",
    };
  }
  if (q.includes("диск") || q.includes("disk") || q.includes("место") || q.includes("файл")) {
    return {
      command: "df -hT && du -sh /* 2>/dev/null | sort -hr | head -n 10",
      explanation: "Выводит занятость разделов и топ-10 самых тяжёлых директорий.",
      risk: "safe",
    };
  }
  if (q.includes("docker") || q.includes("контейнер")) {
    return {
      command: "docker ps --format 'table {{.Names}}\\t{{.Status}}\\t{{.Ports}}'",
      explanation: "Список запущенных Docker-контейнеров, их статус и проброшенные порты.",
      risk: "safe",
    };
  }
  return {
    command: "journalctl -n 50 --no-pager",
    explanation: "Укажите API-ключ Gemini/OpenAI или локальный Ollama в настройках VoxAI для генерации произвольных команд.",
    risk: "safe",
  };
}
