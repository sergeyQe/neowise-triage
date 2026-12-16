import { createApp } from "./app.mjs";
import { classify } from "./mock-ai.mjs";

createApp({ classify }).listen(Number(process.env.PORT || 3000), "127.0.0.1");
