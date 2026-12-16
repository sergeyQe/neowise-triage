import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createApp } from "./app.mjs";
import { classify as mockClassify } from "./mock-ai.mjs";

const MANUAL_REVIEW = { status: "manual_review", topic: null, draft: null };

async function post(t, body, classify = mockClassify) {
  const server = createApp({ classify }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/triage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
  });
  return { status: response.status, body: await response.json() };
}

const send = (t, text, classify) => post(t, JSON.stringify({ text }), classify);

for (const body of ['{"text":""}', '{"text":"  \\n "}', "{}", '{"text":5}', '{"text":null}', "null", "[]", "{oops", ""]) {
  test(`неверный ввод ${JSON.stringify(body)} → 400, модель не вызвана`, async (t) => {
    let calls = 0;
    const reply = await post(t, body, async () => {
      calls += 1;
      return "{}";
    });
    assert.deepEqual(reply, { status: 400, body: { status: "invalid_input" } });
    assert.equal(calls, 0);
  });
}

for (const [text, topic] of [["Когда доставка?", "delivery"], ["Какая цена?", "pricing"], ["Здравствуйте", "other"]]) {
  test(`успех: «${text}» → ${topic}`, async (t) => {
    assert.deepEqual(await send(t, text), {
      status: 200,
      body: { status: "ready", topic, draft: "Спасибо за обращение. Уточним детали заявки." },
    });
  });
}

for (const label of ["[error]", "[bad-json]", "[bad-topic]", "[empty-draft]"]) {
  test(`сбой имитатора ${label} → manual_review`, async (t) => {
    assert.deepEqual(await send(t, label), { status: 200, body: MANUAL_REVIEW });
  });
}

test("[timeout] → manual_review, не дожидаясь имитатора (1200 мс)", async (t) => {
  const started = performance.now();
  assert.deepEqual(await send(t, "[timeout]"), { status: 200, body: MANUAL_REVIEW });
  const elapsed = performance.now() - started;
  assert.ok(elapsed >= 290 && elapsed < 1_000, `ответ за ${Math.round(elapsed)} мс`);
});

test("модель зависла и игнорирует сигнал → manual_review", { timeout: 2_000 }, async (t) => {
  assert.deepEqual(await send(t, "заявка", () => new Promise(() => {})), { status: 200, body: MANUAL_REVIEW });
});

for (const raw of ["null", "[]", '{"topic":"other"}', '{"topic":"other","draft":7}', '{"topic":["other"],"draft":"x"}']) {
  test(`неподходящий ответ модели ${raw} → manual_review`, async (t) => {
    assert.deepEqual(await send(t, "заявка", async () => raw), { status: 200, body: MANUAL_REVIEW });
  });
}

test("модель не может подменить status и добавить поля", async (t) => {
  const classify = async () => JSON.stringify({ status: "sent", topic: "other", draft: "Текст", extra: 1 });
  assert.deepEqual(await send(t, "заявка", classify), {
    status: 200,
    body: { status: "ready", topic: "other", draft: "Текст" },
  });
});
