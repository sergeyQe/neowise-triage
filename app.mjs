import { createServer } from "node:http";
import { readFile } from "node:fs/promises";

const MODEL_TIMEOUT_MS = 300;
const TOPICS = ["delivery", "pricing", "other"];
const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };

const html = await readFile(new URL("./index.html", import.meta.url));

function json(response, status, body) {
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(body));
}

const isFilledString = (value) => typeof value === "string" && value.trim() !== "";

// Ошибка с причиной, которую безопасно писать в лог.
const failure = (reason) => Object.assign(new Error(reason), { reason });

// Возвращает текст заявки или null, если ввод некорректен.
function parseInput(raw) {
  try {
    const text = JSON.parse(raw)?.text;
    return isFilledString(text) ? text : null;
  } catch {
    return null;
  }
}

// Сигнал просит модель остановиться, а race гарантирует ответ вовремя,
// даже если модель сигнал игнорирует.
async function callModel(classify, text) {
  const controller = new AbortController();
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      reject(failure("model timeout"));
      controller.abort();
    }, MODEL_TIMEOUT_MS);
  });
  try {
    return await Promise.race([classify(text, { signal: controller.signal }), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

// Берём только известные поля: ответ модели не должен менять status.
function parseModelReply(raw) {
  const reply = JSON.parse(raw);
  if (!TOPICS.includes(reply?.topic) || !isFilledString(reply.draft)) {
    throw failure("unexpected model reply");
  }
  return { topic: reply.topic, draft: reply.draft };
}

async function triage(classify, text) {
  try {
    return { status: "ready", ...parseModelReply(await callModel(classify, text)) };
  } catch (error) {
    // Чужой error.message не пишем: в нём может оказаться фрагмент ответа модели.
    console.warn(`manual_review: ${error?.reason ?? error?.name ?? "unknown error"}`);
    return MANUAL_REVIEW;
  }
}

async function handleTriage(classify, request, response) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  const text = parseInput(Buffer.concat(chunks).toString("utf8"));
  if (text === null) return json(response, 400, { status: "invalid_input" });
  return json(response, 200, await triage(classify, text));
}

export function createApp({ classify }) {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      response.end(html);
      return;
    }
    if (request.method !== "POST" || request.url !== "/api/triage") {
      return json(response, 404, { status: "not_found" });
    }
    try {
      await handleTriage(classify, request, response);
    } catch {
      json(response, 500, { status: "server_error" });
    }
  });
}
