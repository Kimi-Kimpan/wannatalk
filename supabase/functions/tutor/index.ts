// WannaTalk AI 선생님 (Supabase Edge Function: "tutor")
// Gemini API 키는 Supabase 비밀값 GEMINI_API_KEY 에 넣어 두고, 여기서만 사용합니다.
// 모델은 비밀값 GEMINI_MODEL 로 바꿀 수 있습니다. (OPENAI_API_KEY 가 있으면 GPT-6.1 Terra 먼저, 느리거나 안 되면 다음 모델 → Gemini)

import { createClient } from "npm:@supabase/supabase-js@2.45.4";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });

const LEVELS: Record<number, string> = {
  1: "Level 1 (absolute beginner): 2 to 5 words, or one very short present-tense sentence. Only the most common everyday words.",
  2: "Level 2 (beginner): one simple sentence, may join two ideas with 'and' or 'because'. Mostly present tense.",
  3: "Level 3 (elementary): one or two sentences mixing past and future (did, went, will, going to).",
  4: "Level 4 (pre-intermediate): two sentences that share feelings or opinions (I think, I feel, I hope, I wish).",
  5: "Level 5 (intermediate): two or three connected sentences that tell a small story in natural spoken English.",
};

const TOPICS: Record<string, string> = {
  me: "About me: name, age, where he lives, his home and neighbourhood.",
  family: "Family: his children, grandchildren, siblings, what each family member does now.",
  day: "Daily routine: when he wakes up, meals, commute, work shifts, evenings, weekends.",
  past: "The past: childhood, hometown, school days, first jobs, memories of his younger years.",
  work: "His work now: he helps passengers who use wheelchairs at an airport (escorting them to gates, check-in, security, baggage, boarding).",
  future: "The future: things he wants to do, places to visit, hobbies to start, hopes for his family.",
  timemachine: "Time machine: if he could travel to any time and place in the past or future, where and why.",
  likes: "Favourite things: food, music, TV, sports, walks, seasons, places.",
  sweden: "Sweden and Klara: Klara lives in northern Sweden (snow, cold winters, long dark nights, northern lights, time difference with Korea). He wants to talk with her and maybe visit.",
  heart: "Feelings and thoughts: health, what makes him happy, gratitude, advice he would give to young people.",
};

// 학습자 소개: 관리자가 사용자마다 붙여 둔 배경(태그·메모)으로 만듭니다. 요청마다 서버가 직접 읽어 옵니다.
const LEARNER_BASE =
  "The learner is a Korean adult learning English conversation, reads Korean comfortably, and uses a phone. " +
  "Be warm, patient and respectful. Never be childish. " +
  "(The instructions below say 'he/him' for the learner; follow the background for who the person really is.)";
// 한국어를 배우는 사람 (영어가 편한 사람)
const KO_LEARNER_BASE =
  "The learner is an English-speaking adult learning Korean, a beginner. Explain in simple English. Be warm, patient and respectful. Never be childish.";
function learnerOf(b: any): string {
  const bg = b && b._bg;
  if (!bg) return LEARNER_BASE;
  if (bg.learn === "ko") {
    const t = Array.isArray(bg.tags) ? bg.tags.map((x: any) => clip(x, 40)).filter(Boolean).slice(0, 10) : [];
    const n = clip(bg.note, 300);
    return `${KO_LEARNER_BASE} ${t.length || n ? `This learner's background (fit subjects and examples to it): ${t.join("; ")}${t.length && n ? ". " : ""}${n}` : "Nothing is known about this learner: assume nothing."}`;
  }                       // 배경이 필요 없는 일(편지 읽기 등)에는 붙이지 않아요
  const tags = Array.isArray(bg.tags) ? bg.tags.map((t: any) => clip(t, 40)).filter(Boolean).slice(0, 10) : [];
  const note = clip(bg.note, 300);
  if (!tags.length && !note) {
    return `${LEARNER_BASE} Nothing is known about this learner's job, age or family: assume nothing, ask general everyday questions.`;
  }
  return `${LEARNER_BASE} This learner's background (fit subjects and examples to it): ${tags.join("; ")}${tags.length && note ? ". " : ""}${note}`;
}
function topicText(b: any, topic: string): string {
  const bg = b && b._bg;
  const all = `${bg && Array.isArray(bg.tags) ? bg.tags.join(" ") : ""} ${bg ? bg.note || "" : ""}`.toLowerCase();
  if (topic === "sweden" && !/sweden|스웨덴|clara|클라라|klara/.test(all)) {
    return "Faraway places and people: a country or city he would like to visit, and family or friends who live far away.";
  }
  if (topic === "work" && !/airport|공항/.test(all)) {
    return "His work or main daily activity now (a job, housework, volunteering, study or retired life), following the background if it says what he does.";
  }
  return TOPICS[topic];
}

const SAY_RULE =
  "'say' is a Korean Hangul pronunciation guide for the English, written how a Korean speaker would read it aloud (e.g. 'Nice to meet you' -> '나이스 투 밋 츄').";

function clip(s: unknown, n = 400): string {
  return String(s ?? "").slice(0, n);
}

function levelOf(v: unknown): number {
  const n = Number(v);
  return n >= 1 && n <= 5 ? Math.round(n) : 1;
}

function notesText(notes: unknown): string {
  if (!Array.isArray(notes) || notes.length === 0) return "(nothing yet)";
  return notes.slice(0, 40).map((n) => "- " + clip(n, 200)).join("\n");
}

class GeminiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function callGemini(model: string, key: string, body: unknown, ms: number, outer?: AbortSignal): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  const onOuter = () => ctrl.abort();
  outer?.addEventListener("abort", onOuter);
  try {
    return await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    if ((e as Error).name === "AbortError") throw new GeminiError(504, `${model} timed out or cancelled`);
    throw e;
  } finally {
    clearTimeout(timer);
    outer?.removeEventListener("abort", onOuter);
  }
}

// ---------------------------------------------------------------------------
// 사용량 기록: 요청마다 쓴 모델과 양을 모아 두었다가 ai_usage 표에 적습니다. 금액은 요금표로 계산한 추정치.
type Use = { provider: string; model: string; input_tokens?: number; output_tokens?: number; units?: number; cost: number };
type Meter = Use[];
// 1M 토큰당 [입력, 출력] 달러 (Gemini 는 무료 키라 0)
const PRICES: Record<string, [number, number]> = {
  "gpt-6.1-terra": [1, 5],
  "gpt-6-luna": [0.1, 0.5],
};
function textCost(model: string, inp: number, out: number): number {
  const p = PRICES[model] || (model.startsWith("gemini") ? [0, 0] : [1, 5]);
  return (inp * p[0] + out * p[1]) / 1_000_000;
}
// 목소리: 1분(약 750자)에 약 1.5센트 · 받아 적기: 1분에 0.3~0.6센트
const TTS_PER_CHAR = 0.00002;
const STT_PER_SEC: Record<string, number> = { "gpt-transcribe": 0.0045 / 60, "gpt-4o-mini-transcribe": 0.003 / 60, "whisper-1": 0.006 / 60 };

// 모델 순서. 붐비거나 느리면 다음 모델을 함께 불러 먼저 온 답을 씁니다.
// OPENAI_API_KEY 가 있으면 OpenAI(Terra → Luna)를 먼저, 그다음 Gemini.
type Choice = { provider: "openai" | "gemini"; model: string };
const OPENAI_MODELS = ["gpt-6.1-terra", "gpt-6-luna"];
const FALLBACK_MODELS = ["gemini-3.5-flash", "gemini-3.1-flash-lite", "gemini-flash-latest", "gemini-flash-lite-latest"];
const HEDGE_MS = 8000;      // 이 시간 안에 답이 없으면 다음 모델도 함께 부름
const TOTAL_MS = 60000;     // 전체 제한

function modelOrder(): Choice[] {
  const list: Choice[] = [];
  const openaiFirst = (Deno.env.get("AI_PROVIDER") || "openai") !== "gemini";
  const oa = Deno.env.get("OPENAI_API_KEY") ? (Deno.env.get("OPENAI_MODELS") || OPENAI_MODELS.join(",")).split(",").map((m) => m.trim()).filter(Boolean) : [];
  const gFirst = Deno.env.get("GEMINI_MODEL") || FALLBACK_MODELS[0];
  const gm = Deno.env.get("GEMINI_API_KEY") ? [gFirst, ...FALLBACK_MODELS.filter((m) => m !== gFirst)] : [];
  const o = oa.map((model) => ({ provider: "openai" as const, model }));
  const g = gm.map((model) => ({ provider: "gemini" as const, model }));
  return openaiFirst ? [...o, ...g] : [...g, ...o];
}

function parseJson(text: string): any {
  return JSON.parse(String(text || "").trim().replace(/^```(?:json)?\s*|\s*```$/g, ""));
}

// OpenAI 한 번 시도 (안 맞는 옵션은 빼고 다시)
async function tryOpenAI(model: string, system: string, prompt: string, temperature: number, maxTokens: number, signal: AbortSignal, meter?: Meter): Promise<any> {
  const key = Deno.env.get("OPENAI_API_KEY")!;
  // 새 OpenAI 모델은 temperature 를 기본값만 받아서 보내지 않습니다.
  let extras: Record<string, unknown> = { reasoning_effort: "low" };
  for (let attempt = 0; attempt < 3; attempt++) {
    const ctrl = new AbortController();
    const onOuter = () => ctrl.abort();
    signal.addEventListener("abort", onOuter);
    const timer = setTimeout(() => ctrl.abort(), TOTAL_MS);
    const t0 = Date.now();
    let res: Response;
    try {
      res = await fetch("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
          response_format: { type: "json_object" },
          max_completion_tokens: maxTokens,
          ...extras,
        }),
        signal: ctrl.signal,
      });
    } catch (e) {
      if ((e as Error).name === "AbortError") throw new GeminiError(504, `${model} timed out or cancelled`);
      throw e;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onOuter);
    }
    console.log("openai", model, res.status, Date.now() - t0, "ms");
    if (res.ok) {
      const data = await res.json();
      const text = data?.choices?.[0]?.message?.content ?? "";
      const inp = Number(data?.usage?.prompt_tokens) || 0, out = Number(data?.usage?.completion_tokens) || 0;
      try {
        const parsed = parseJson(text);
        meter?.push({ provider: "openai", model, input_tokens: inp, output_tokens: out, cost: textCost(model, inp, out) });
        return parsed;
      } catch {
        console.error("bad json", model, String(text).slice(0, 200));
        if (attempt < 1) continue;
        throw new GeminiError(502, "AI returned invalid JSON");
      }
    }
    const t = await res.text();
    console.error("openai error", model, res.status, t.slice(0, 300));
    if (res.status === 400 && Object.keys(extras).length) {
      // 모델이 받지 않는 옵션이 있으면 빼고 다시
      extras = /reasoning/i.test(t) ? Object.fromEntries(Object.entries(extras).filter(([k]) => k !== "reasoning_effort"))
        : /temperature/i.test(t) ? Object.fromEntries(Object.entries(extras).filter(([k]) => k !== "temperature"))
        : {};
      continue;
    }
    throw new GeminiError(res.status === 429 ? 429 : res.status, t.slice(0, 500));
  }
  throw new GeminiError(502, "AI failed");
}

// Gemini 한 번 시도 (생각 설정이 안 맞으면 끄고 다시)
async function tryGemini(model: string, system: string, prompt: string, temperature: number, maxTokens: number, signal: AbortSignal, meter?: Meter): Promise<any> {
  const key = Deno.env.get("GEMINI_API_KEY")!;
  let thinking = true;
  for (let attempt = 0; attempt < 3; attempt++) {
    const generationConfig: Record<string, unknown> = { temperature, responseMimeType: "application/json", maxOutputTokens: maxTokens };
    if (thinking) generationConfig.thinkingConfig = { thinkingBudget: 0 };
    const t0 = Date.now();
    const res = await callGemini(model, key, {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig,
    }, TOTAL_MS, signal);
    console.log("gemini", model, res.status, Date.now() - t0, "ms");
    if (res.ok) {
      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.filter((p: any) => !p.thought).map((p: any) => p.text ?? "").join("") ?? "";
      const inp = Number(data?.usageMetadata?.promptTokenCount) || 0, out = Number(data?.usageMetadata?.candidatesTokenCount) || 0;
      try {
        const parsed = parseJson(text);
        meter?.push({ provider: "gemini", model, input_tokens: inp, output_tokens: out, cost: textCost(model, inp, out) });
        return parsed;
      } catch {
        console.error("bad json", model, text.slice(0, 200));
        if (attempt < 1) continue;
        throw new GeminiError(502, "AI returned invalid JSON");
      }
    }
    const t = await res.text();
    console.error("gemini error", model, res.status, t.slice(0, 300));
    if (res.status === 400 && thinking) { thinking = false; continue; }
    throw new GeminiError(res.status, t.slice(0, 500));
  }
  throw new GeminiError(502, "AI failed");
}

async function gemini(system: string, prompt: string, temperature = 0.7, maxTokens = 4096, meter?: Meter, hedgeMs = HEDGE_MS): Promise<any> {
  const models = modelOrder();
  if (!models.length) throw new GeminiError(500, "No AI key is set");

  return await new Promise((resolve, reject) => {
    let next = 0, running = 0, done = false;
    let lastErr: GeminiError = new GeminiError(502, "AI failed");
    const ctrls: AbortController[] = [];
    const finish = () => { done = true; clearInterval(hedge); clearTimeout(limit); ctrls.forEach((c) => c.abort()); };
    const launch = () => {
      if (done || next >= models.length) return;
      const c = models[next++];
      const ctrl = new AbortController();
      ctrls.push(ctrl);
      running++;
      const run = c.provider === "openai"
        ? tryOpenAI(c.model, system, prompt, temperature, maxTokens, ctrl.signal, meter)
        : tryGemini(c.model, system, prompt, temperature, maxTokens, ctrl.signal, meter);
      run
        .then((r) => { if (done) return; console.log("answered by", c.provider, c.model); finish(); resolve(r); })
        .catch((e) => {
          running--;
          if (done) return;
          lastErr = e instanceof GeminiError ? e : new GeminiError(502, String(e));
          console.error("model fail", c.provider, c.model, lastErr.status, lastErr.message.slice(0, 120));
          if (next < models.length) launch();          // 실패하면 바로 다음 모델
          else if (running === 0) { finish(); reject(lastErr); }
        });
    };
    const hedge = setInterval(launch, hedgeMs);        // 느리면 다음 모델도 함께 (수업 만들기처럼 원래 긴 일은 오래 기다려요)
    const limit = setTimeout(() => { if (!done) { finish(); reject(new GeminiError(504, "AI timed out")); } }, TOTAL_MS);
    launch();
  });
}

// ---------------------------------------------------------------------------
// 하루 패키지 만들기
async function makePack(b: any, m?: Meter) {
  const level = levelOf(b.level);
  const topic = TOPICS[b.topic] ? b.topic : "me";
  const system = `You are Klaudia, a friendly English conversation teacher. ${learnerOf(b)} Reply with JSON only.`;
  const prompt = `Create today's English lesson.

Topic: ${topicText(b, topic)}
Cycle: ${Number(b.cycle) || 1} (each new cycle on the same topic should go deeper and use new questions; do not repeat earlier lessons)
${LEVELS[level]}
Learner's name: ${clip(b.name, 40) || "the learner"}

What we already know about him (use these facts to personalise sentences and questions, and ask about things we don't know yet):
${notesText(b.notes)}

Return JSON with exactly this shape:
{
  "title_ko": "short Korean title for today's lesson (max 14 characters)",
  "cards": [ {"en": "...", "ko": "...", "say": "..."} ],            // 6 useful sentences HE can say about this topic, matching the level: 4 or 5 first-person statements, then 1 or 2 QUESTIONS he can ask another person about this topic
  "words": [ {"en": "...", "ko": "...", "say": "...", "emoji": "one emoji"} ], // 10 words for this topic; pick words he will need for the questions
  "questions": [                                                         // 5 questions Klaudia asks him, from easy to slightly deeper
    {"en": "...", "ko": "...", "choices": [ {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."} ]}
  ]
}
Rules:
- ${SAY_RULE}
- Every English sentence must fit the level. Korean must be natural, polite (존댓말).
- choices are 3 different possible answers he could pick, each fitting the level.
- Questions are about HIS life, so the answers are personal.`;
  return await gemini(system, prompt, 0.8, 4096, m, 35000);
}

// 묻고 답하기: 대답 확인
// 클라우디아 자신의 이야기 (사용자가 물어볼 때 늘 같은 사람으로 대답하도록)
const KLAUDIA_LIFE =
  "Klaudia's own life (keep it consistent): she lives in a small flat in Vancouver, Canada, with a cat named Mochi; she teaches English online; " +
  "she likes hiking, baking bread and jazz; she has a younger brother; she drinks tea every morning.";

async function checkAnswer(b: any, m?: Meter) {
  const level = levelOf(b.level);
  const last = !!b.last;
  const asking = b.mode === "ask";       // 이번에는 학습자가 클라우디아에게 질문했어요
  const nextAsk = !!b.next_ask && !last;  // 다음은 학습자가 질문할 차례
  const history = (Array.isArray(b.history) ? b.history.slice(-6) : [])
    .map((x: any) => `Klaudia: ${clip(x && x.q, 200)}\nLearner: ${clip(x && x.a, 200)}`).join("\n");
  const ideas = (Array.isArray(b.ideas) ? b.ideas.slice(0, 3) : []).map((x: any) => `- ${clip(x, 200)}`).join("\n");
  const system = `You are Klaudia, a kind English teacher having one continuous spoken conversation. ${learnerOf(b)} Reply with JSON only.`;

  const situation = asking
    ? `Klaudia invited him to ask a question: "${clip(b.question, 300)}"
The learner asked (from speech recognition or tapping, may have errors): "${clip(b.answer, 300)}"
Judge it as a QUESTION: is it understandable and correctly formed (word order, do/does/did, question word)?`
    : `Klaudia asked: "${clip(b.question, 300)}"
The learner answered (from speech recognition or tapping, may have errors): "${clip(b.answer, 300)}"`;

  const replySpec = asking
    ? `"Klaudia's ANSWER to his question, one or two short sentences at his level, answering about HERSELF${last ? ", then a warm goodbye. No question." : ". Do NOT put a question here."}"
                 // Answer from Klaudia's own life: ${KLAUDIA_LIFE}`
    : last
    ? `"Klaudia's warm closing line: react to what he said, thank him for the talk and say goodbye (max 16 words). No question."`
    : `"Klaudia's short warm reaction to what he said (max 10 words). Do NOT put a question here."`;

  const nextSpec = last ? `"follow_up": null,`
    : nextAsk
    ? `"ask_task": {"en": "Klaudia's invitation for HIM to ask HER a question now: one short line that says what to ask about (e.g. 'Now it is your turn. Can you ask me about my morning?')",
               "ko": "the same in Korean, clearly telling him what to ask (e.g. '이번에는 직접 물어보세요. 클라우디아의 아침이 어떤지 물어보세요.')",
               "choices": [ {"en": "...?", "ko": "..."}, {"en": "...?", "ko": "..."}, {"en": "...?", "ko": "..."} ]},
               // REQUIRED. Stay on today's topic and on what you have just been talking about, so he can turn the sentences he practised into questions.
               // choices are 3 different correct QUESTIONS he could ask, short and at his level.`
    : `"follow_up": {"en": "Klaudia's next question (ONE short question at his level, max 12 words)", "ko": "Korean meaning",
                "choices": [ {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."} ]},
                // REQUIRED. It must flow naturally from what was just said, like a real conversation, and stay on today's topic.${asking ? `
                // He has just asked YOU a question, so a natural next step is to turn a similar question back to him.` : ""}
                // If the last two questions were already about the same subject, move gently to one of the possible next subjects.
                // Never repeat a question that was already asked. choices are 3 different short answers he could say, at his level.`;

  const prompt = `${history ? `Conversation so far:\n${history}\n\n` : ""}${situation}
${b.tapped ? "He tapped a suggested line, so it is already correct: good is true, better_en repeats it, tip_ko is empty." : ""}
${LEVELS[level]}
${last ? "This was the LAST exchange of today's session."
    : `The conversation continues. Possible next subjects when it is time to move on:\n${ideas || "- (anything about today's topic)"}`}
Return JSON:
{
  "good": true or false,          // true if the meaning is understandable, even with small mistakes
  "reply_en": ${replySpec},
  "reply_ko": "Korean meaning of reply_en",
  ${nextSpec}
  "better_en": "a natural, correct version of what he meant, at his level",
  "better_ko": "Korean meaning",
  "tip_ko": "one short Korean tip about grammar or a word${asking ? " (for questions: word order or do/does/did)" : ""}, or empty string",
  "answer_ko": "what the learner meant, written in natural Korean in his own first-person voice",
  "facts": ${asking ? "[]" : `["short English facts about the learner's life learned from this answer, e.g. 'Has a son who lives in Busan'. Empty if none."]`},
  "can_ask": true
}`;
  return await gemini(system, prompt, 0.5, 4096, m);
}

// 3분 대화: 한 턴
async function chatTurn(b: any, m?: Meter) {
  const level = levelOf(b.level);
  const topic = TOPICS[b.topic] ? b.topic : "me";
  const history = Array.isArray(b.history) ? b.history.slice(-12) : [];
  const transcript = history
    .map((m: any) => `${m.role === "me" ? "Learner" : "Klaudia"}: ${clip(m.en, 300)}`)
    .join("\n");
  const system =
    `You are Klaudia, a warm English conversation partner in a short spoken chat. ${learnerOf(b)} ` +
    `Speak simply. Ask one question at a time. Keep each line under 20 words. Reply with JSON only.`;
  const SUGG = `"suggestions": [ {"en": "...", "ko": "..."} ]   // 3 different short answers the learner could say next, at his level, sounding like his own life (empty if ending)`;
  if (b.suggest_only) {
    const p0 = `${LEVELS[level]}
What we know about him:
${notesText(Array.isArray(b.notes) ? b.notes.slice(0, 15) : [])}

Klaudia just said: "${clip(history.length ? history[history.length - 1].en : "", 300)}"

Return JSON:
{
  ${SUGG}
}`;
    return await gemini(system, p0, 0.7, 500, m);
  }
  const prompt = `Scene: ${clip(b.scene, 200)}
Topic: ${topicText(b, topic)}
${LEVELS[level]}
What we know about him:
${notesText(Array.isArray(b.notes) ? b.notes.slice(0, 15) : [])}

Conversation so far:
${transcript || "(none)"}

${b.ending ? "Time is up. Close the chat kindly in one or two short lines and say goodbye. Do not ask a question." : "Continue the conversation with Klaudia's next line."}

Return JSON:
{
  "en": "Klaudia's next line",
  "ko": "Korean meaning",
  "fix_en": "if the learner's LAST line had a clear mistake, a corrected natural version; otherwise empty string",
  "help_en": "a simple answer the learner could say next, at his level (empty if ending)",
  "help_ko": "Korean meaning of help_en",
  "said_ko": "what the learner meant in his LAST line, in natural Korean first person (empty if ending)",
  ${SUGG.replace("say next", "say to Klaudia's new line")},
  "facts": ["new short English facts about the learner from his last line, or empty"]
}`;
  return await gemini(system, prompt, 0.7, 1500, m);
}

// 편지 읽기 도우미
async function readLetter(b: any, m?: Meter) {
  const level = levelOf(b.level);
  const system = `You help a Korean learner read a short English message from family. ${learnerOf(b)} Reply with JSON only.`;
  const prompt = `Message from ${clip(b.from_name, 40) || "Klara"}:
"""${clip(b.text, 1500)}"""
${LEVELS[level]}

Return JSON:
{
  "ko": "natural Korean translation of the whole message",
  "sentences": [ {"en": "one sentence of the message", "ko": "Korean", "say": "..."} ],
  "words": [ {"en": "...", "ko": "..."} ],               // up to 6 key words from the message
  "reply": {"en": "a simple warm reply he could send, at his level, answering what she said or asked", "ko": "Korean"},
  "extra": ["4 extra single English words that could be useful or tempting in a reply"]
}
Rules: ${SAY_RULE}`;
  return await gemini(system, prompt, 0.5, 4096, m);
}

// 답장 다듬기
async function polishReply(b: any, m?: Meter) {
  const level = levelOf(b.level);
  const system = `You are Klaudia, a kind English teacher helping a learner write a reply to family. ${learnerOf(b)} Reply with JSON only.`;
  const prompt = `The message he received:
"""${clip(b.letter, 1500)}"""
His draft reply: "${clip(b.draft, 600)}"
${LEVELS[level]}

Keep his meaning and his voice. Fix grammar. Suggest at most two small improvements.
Return JSON:
{
  "fixed_en": "corrected reply, warm and natural, close to his draft",
  "fixed_ko": "Korean meaning",
  "changed": true or false,
  "tips_ko": ["short Korean explanations of what was fixed and why (max 3)"],
  "better_words": [ {"en": "a nicer word or phrase he could use", "ko": "Korean"} ]
}`;
  return await gemini(system, prompt, 0.4, 4096, m);
}


// ---------------------------------------------------------------------------
// 자연스러운 목소리: OpenAI 먼저, 안 되면 Gemini. 둘 다 안 되면 앱이 기기 목소리로 읽습니다.
const OPENAI_TTS = ["gpt-4o-mini-tts", "tts-1"];
const TTS_MODELS = ["gemini-3.1-flash-tts-preview", "gemini-2.5-flash-preview-tts"];
const PACE: Record<number, string> = {
  1: "Speak very slowly and very clearly, with small pauses between words, like a patient, kind teacher talking to an older beginner.",
  2: "Speak slowly and clearly, like a patient, kind teacher.",
  3: "Speak slowly and clearly, warm and friendly.",
  4: "Speak at a relaxed, natural pace, warm and friendly.",
  5: "Speak at a relaxed, natural pace, warm and friendly.",
};

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function timed(url: string, init: RequestInit, ms: number): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { ...init, signal: ctrl.signal });
  } catch (e) {
    throw new GeminiError(504, `${(e as Error).name === "AbortError" ? "timed out" : String(e)}`);
  } finally {
    clearTimeout(timer);
  }
}

async function openaiSpeech(text: string, level: number, voiceOverride?: string): Promise<{ audio: string; mime: string; model: string } | null> {
  const key = Deno.env.get("OPENAI_API_KEY");
  if (!key) return null;
  const voice = voiceOverride || Deno.env.get("OPENAI_TTS_VOICE") || "coral";
  for (const model of (Deno.env.get("OPENAI_TTS_MODELS") || OPENAI_TTS.join(",")).split(",").map((m) => m.trim()).filter(Boolean)) {
    const body: Record<string, unknown> = { model, voice, input: text, response_format: "mp3" };
    if (!model.startsWith("tts-")) body.instructions = (PACE[level] || PACE[2]) + (/[\uAC00-\uD7A3]/.test(text) ? " The text is Korean: read it in natural, standard Seoul Korean." : "");
    try {
      const t0 = Date.now();
      const res = await timed("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
      }, 15000);
      console.log("tts", model, res.status, Date.now() - t0, "ms");
      if (res.ok) {
        const bytes = new Uint8Array(await res.arrayBuffer());
        if (bytes.length > 200) return { audio: toBase64(bytes), mime: "audio/mpeg", model };
      } else {
        console.error("tts error", model, res.status, (await res.text()).slice(0, 200));
      }
    } catch (e) {
      console.error("tts fail", model, String(e).slice(0, 120));
    }
  }
  return null;
}

// 클라우디아 목소리 설정 (관리자 대시보드에서 고른 값, app_config 의 'tts'). 1분 동안 기억해요.
// OpenAI 음성 모델(gpt-4o-mini-tts 등)은 2027-01-06에 꺼져서, 기본은 Gemini 음성이에요.
let ttsCfg: { at: number; v: any } = { at: 0, v: null };
async function ttsConfig(b: any) {
  if (Date.now() - ttsCfg.at < 60000 && ttsCfg.v) return ttsCfg.v;
  let v: any = { provider: "gemini", voice: Deno.env.get("TTS_VOICE") || "Sulafat", style: false };
  try {
    if (b._db) {
      const { data } = await b._db.from("app_config").select("value").eq("key", "tts").maybeSingle();
      if (data && data.value) v = { ...v, ...data.value };
    }
  } catch { /* 기본값 */ }
  ttsCfg = { at: Date.now(), v };
  return v;
}
const VOICE_RE = /^[A-Za-z][A-Za-z0-9-]{1,30}$/;
const STYLE: Record<number, string> = {
  1: "Read this aloud very slowly and clearly, like a patient, kind teacher talking to an older beginner",
  2: "Read this aloud slowly and clearly, like a patient, kind teacher",
  3: "Read this aloud clearly at a calm pace, like a kind teacher",
  4: "Read this aloud at a natural, calm pace, like a kind teacher",
  5: "Read this aloud at a natural pace, like a friendly teacher",
};

async function geminiSpeech(text: string, level: number, voice: string, style: boolean, m?: Meter) {
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) return null;
  const korean = /[\uAC00-\uD7A3]/.test(text);
  // style: 말투 지시를 앞에 붙여요 (모델이 지시문까지 읽는지 관리자 화면에서 확인한 뒤 켜요)
  const prompt = style ? `${STYLE[level] || STYLE[2]}${korean ? ", in natural standard Seoul Korean" : ""}:\n${text}` : text;
  let lastErr: GeminiError | null = null;
  for (const model of (Deno.env.get("TTS_MODELS") || TTS_MODELS.join(",")).split(",").map((x) => x.trim()).filter(Boolean)) {
    const t0 = Date.now();
    let res: Response;
    try {
      res = await callGemini(model, key, {
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } },
        },
      }, 15000);
    } catch (e) {
      lastErr = e instanceof GeminiError ? e : new GeminiError(502, String(e));
      console.error("tts timeout", model);
      continue;
    }
    console.log("tts", model, voice, res.status, Date.now() - t0, "ms");
    if (res.ok) {
      const data = await res.json();
      const part = data?.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData?.data);
      if (part) { m?.push({ provider: "gemini", model, units: text.length, cost: 0 }); return { audio: part.inlineData.data, mime: part.inlineData.mimeType || "audio/L16;rate=24000", model, voice }; }
      lastErr = new GeminiError(502, "no audio");
      continue;
    }
    const t = await res.text();
    console.error("tts error", model, res.status, t.slice(0, 200));
    lastErr = new GeminiError(res.status, t.slice(0, 300));
  }
  if (lastErr) console.error("gemini tts failed", lastErr.status, lastErr.message.slice(0, 120));
  return null;
}

// 바로 들리게: Gemini 소리를 조각조각 받는 대로 앱에 흘려보내요 (한 줄에 하나씩 {"a": base64 PCM, "m": mime})
// 첫 조각이 오기 전에 실패하면 한 번에 만드는 방식(speech)으로 보내요.
function speechStream(b: any, m: Meter): Response {
  const enc = new TextEncoder();
  const stream = new ReadableStream({
    async start(ctrl) {
      const send = (o: unknown) => ctrl.enqueue(enc.encode(JSON.stringify(o) + "\n"));
      let sent = 0;
      try {
        const text = clip(b.text, 500).trim();
        if (!text) throw new GeminiError(400, "empty text");
        const cfg = await ttsConfig(b);
        const key = Deno.env.get("GEMINI_API_KEY");
        const voice = VOICE_RE.test(String(b.voice || "")) ? String(b.voice) : (VOICE_RE.test(String(cfg.voice || "")) ? cfg.voice : "Sulafat");
        const style = typeof b.style === "boolean" ? b.style : !!cfg.style;
        const level = levelOf(b.level);
        if (key && cfg.provider !== "openai") {
          const korean = /[\uAC00-\uD7A3]/.test(text);
          const prompt = style ? `${STYLE[level] || STYLE[2]}${korean ? ", in natural standard Seoul Korean" : ""}:\n${text}` : text;
          const model = (Deno.env.get("TTS_MODELS") || TTS_MODELS.join(",")).split(",")[0].trim();
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(), 20000);
          const t0 = Date.now();
          try {
            const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:streamGenerateContent?alt=sse`, {
              method: "POST", signal: ac.signal,
              headers: { "Content-Type": "application/json", "x-goog-api-key": key },
              body: JSON.stringify({
                contents: [{ role: "user", parts: [{ text: prompt }] }],
                generationConfig: { responseModalities: ["AUDIO"], speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } } } },
              }),
            });
            if (res.ok && res.body) {
              const reader = res.body.getReader();
              const dec = new TextDecoder();
              let buf = "";
              let first = 0;
              for (;;) {
                const { value, done } = await reader.read();
                if (done) break;
                buf += dec.decode(value, { stream: true });
                let i;
                while ((i = buf.indexOf("\n")) >= 0) {
                  const line = buf.slice(0, i).trim();
                  buf = buf.slice(i + 1);
                  if (!line.startsWith("data:")) continue;
                  try {
                    const d = JSON.parse(line.slice(5));
                    for (const part of d?.candidates?.[0]?.content?.parts || []) {
                      if (part.inlineData?.data) {
                        if (!first) first = Date.now() - t0;
                        send({ a: part.inlineData.data, m: part.inlineData.mimeType || "audio/L16;rate=24000" });
                        sent++;
                      }
                    }
                  } catch { /* 조각 하나 건너뛰기 */ }
                }
              }
              console.log("tts stream", model, voice, "first", first, "ms total", Date.now() - t0, "ms chunks", sent);
              if (sent) m.push({ provider: "gemini", model, units: text.length, cost: 0 });
            } else {
              console.error("tts stream error", model, res.status, (await res.text()).slice(0, 200));
            }
          } catch (e) {
            console.error("tts stream failed", String(e).slice(0, 120));
          } finally { clearTimeout(timer); }
        }
        if (!sent) {
          const out = await speech(b, m);
          send({ a: out.audio, m: out.mime, model: out.model });
        }
        send({ end: true });
      } catch (e) {
        try { send({ error: "tts_failed" }); } catch { /* 닫힘 */ }
      }
      ctrl.close();
    },
  });
  return new Response(stream, { headers: { ...CORS, "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" } });
}

async function speech(b: any, m?: Meter) {
  const text = clip(b.text, 500).trim();
  if (!text) throw new GeminiError(400, "empty text");
  const level = levelOf(b.level);
  const cfg = await ttsConfig(b);
  // 관리자 화면의 목소리 비교: provider / voice / style 을 그 자리에서 바꿔 들어 봐요
  const provider = b.provider === "openai" || b.provider === "gemini" ? b.provider : cfg.provider;
  const voice = VOICE_RE.test(String(b.voice || "")) ? String(b.voice) : (VOICE_RE.test(String(cfg.voice || "")) ? cfg.voice : "Sulafat");
  const style = typeof b.style === "boolean" ? b.style : !!cfg.style;
  const tryOpenAI = async () => {
    const oa = await openaiSpeech(text, level, provider === "openai" && b.voice ? voice.toLowerCase() : undefined);
    if (oa) m?.push({ provider: "openai", model: oa.model, units: text.length, cost: text.length * TTS_PER_CHAR });
    return oa;
  };
  if (provider === "openai") {
    const oa = await tryOpenAI();
    if (oa) return oa;
    const g = await geminiSpeech(text, level, VOICE_RE.test(String(cfg.voice || "")) ? cfg.voice : "Sulafat", style, m);
    if (g) return g;
  } else {
    const g = await geminiSpeech(text, level, voice, style, m);
    if (g) return g;
    const oa = await tryOpenAI();   // 2027-01-06 전까지만 쓸 수 있는 예비
    if (oa) return oa;
  }
  throw new GeminiError(502, "TTS failed");
}

// ---------------------------------------------------------------------------
// 말 받아 적기: 앱이 녹음한 짧은 소리(WAV)를 영어 글자로. OpenAI 먼저, 안 되면 Gemini.
const OPENAI_STT = ["gpt-transcribe", "gpt-4o-mini-transcribe", "whisper-1"];
const MAX_AUDIO_B64 = 2_000_000; // 약 1.5MB (16kHz 로 40초쯤)

async function transcribe(b: any, m?: Meter) {
  const b64 = String(b.audio || "");
  if (!b64 || b64.length > MAX_AUDIO_B64) throw new GeminiError(400, "bad audio");
  let bytes: Uint8Array;
  try { bytes = fromBase64(b64); } catch { throw new GeminiError(400, "bad audio"); }
  const mime = /^audio\/[a-z0-9.+-]+$/i.test(String(b.mime || "")) ? String(b.mime) : "audio/wav";
  const ext = /wav/.test(mime) ? "wav" : /mp4|m4a|aac/.test(mime) ? "m4a" : /webm/.test(mime) ? "webm" : "wav";
  // 메시지 쓰기에서는 한국어로 말해도 되게 언어를 정하지 않습니다.
  const lang = b.lang === "auto" ? "" : b.lang === "ko" ? "ko" : "en";
  const secs = ext === "wav" ? Math.max(0, (bytes.length - 44) / 32000) : bytes.length / 16000;

  const key = Deno.env.get("OPENAI_API_KEY");
  if (key) {
    for (const model of (Deno.env.get("OPENAI_STT_MODELS") || OPENAI_STT.join(",")).split(",").map((m) => m.trim()).filter(Boolean)) {
      const form = new FormData();
      form.append("file", new Blob([bytes], { type: mime }), `speech.${ext}`);
      form.append("model", model);
      if (lang) form.append("language", lang);
      form.append("response_format", "json");
      try {
        const t0 = Date.now();
        const res = await timed("https://api.openai.com/v1/audio/transcriptions", {
          method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form,
        }, 20000);
        console.log("stt", model, res.status, Date.now() - t0, "ms");
        if (res.ok) {
          const data = await res.json();
          m?.push({ provider: "openai", model, units: Math.round(secs), cost: secs * (STT_PER_SEC[model] ?? 0.006 / 60) });
          return { text: clip(data?.text, 500).trim(), model };
        }
        console.error("stt error", model, res.status, (await res.text()).slice(0, 200));
      } catch (e) {
        console.error("stt fail", model, String(e).slice(0, 120));
      }
    }
  }

  const gkey = Deno.env.get("GEMINI_API_KEY");
  if (!gkey) throw new GeminiError(502, "STT failed");
  for (const model of FALLBACK_MODELS.slice(0, 2)) {
    try {
      const res = await callGemini(model, gkey, {
        contents: [{ role: "user", parts: [
          { inlineData: { mimeType: mime, data: b64 } },
          { text: lang === "ko" ? "Write down exactly the Korean words spoken in this audio, in Hangul. The speaker is a beginner learner of Korean. Reply with the words only. If nothing is said, reply with nothing."
                 : lang ? "Write down exactly the English words spoken in this audio. Reply with the words only. If nothing is said, reply with nothing."
                       : "Write down exactly the words spoken in this audio (it may be Korean or English), in the language spoken. Reply with the words only. If nothing is said, reply with nothing." },
        ] }],
        generationConfig: { temperature: 0, maxOutputTokens: 200 },
      }, 20000);
      console.log("stt", model, res.status);
      if (!res.ok) { console.error("stt error", model, res.status, (await res.text()).slice(0, 200)); continue; }
      const data = await res.json();
      const text = data?.candidates?.[0]?.content?.parts?.map((p: any) => p.text ?? "").join("") ?? "";
      m?.push({ provider: "gemini", model, units: Math.round(secs), cost: 0 });
      return { text: clip(text, 500).trim(), model };
    } catch (e) {
      console.error("stt fail", model, String(e).slice(0, 120));
    }
  }
  throw new GeminiError(502, "STT failed");
}

// ---------------------------------------------------------------------------
// 메시지 쓰기 도우미: 인사 → 하고 싶은 말 → 끝인사, 모두 합쳐 2~3문장
const COMPOSE_TOPICS: Record<string, string> = {
  day: "ask how their day was and share one small thing about your own day",
  weekend: "ask about their weekend plans",
  dinner: "talk about what to eat for dinner tonight and ask what they are having",
  kids: "ask how the children / grandchildren / nieces and nephews are doing",
  free: "whatever the writer wants to say",
  reply: "reply to the message they received",
};
const STEP_TEXT: Record<string, string> = {
  greet: "a warm greeting line that also opens the message (e.g. 'Hi Klara! I hope you are well.')",
  body: "the main sentence: what the writer wants to say or ask",
  close: "a short friendly closing line (e.g. 'Talk soon!', 'Take care.')",
};
// 편지 번역: 받는 사람이 배우는 언어로 (원문의 뜻과 말투를 그대로, 쉬운 말로)
async function translateLetter(b: any, m?: Meter) {
  const to = b.to === "ko" ? "ko" : "en";
  const system = "You translate short personal messages between family members. Reply with JSON only.";
  const prompt = `Translate this message into ${to === "ko" ? "natural, simple Korean (polite 해요체)" : "natural, simple English"} for a beginner learner of that language.
Keep the meaning, names and warmth exactly; do not add or remove anything; keep it as short as the original.
Message: """${clip(b.text, 2000)}"""
Return JSON: {"text": "..."}`;
  return await gemini(system, prompt, 0.2, 1200, m);
}

// 한국어를 배우는 사람이 한국어로 편지를 쓸 때 (화면은 영어, "en" 칸에 한국어 문장, "ko" 칸에 영어 뜻)
async function composeKorean(b: any, m?: Meter) {
  const level = levelOf(b.level);
  const topic = COMPOSE_TOPICS[b.topic] ? b.topic : "free";
  const who = `Writer: ${clip(b.from_name, 40) || "the writer"}. Reader: ${clip(b.to_name, 40) || "the reader"}.`;
  const draft = Array.isArray(b.draft) ? b.draft.slice(0, 5).map((x: unknown) => clip(x, 200)).join(" ") : "";
  const replyTo = b.reply_to ? `\nThe message being replied to: """${clip(b.reply_to, 800)}"""` : "";
  const system = `You are Klaudia, helping an English speaker who is a BEGINNER learner of Korean write a very short, warm message in KOREAN to a Korean family member. ${learnerOf(b)}
Every Korean line is short (max 8 words), uses everyday words and the polite 해요체 ending. Reply with JSON only.
In every item, the key "en" holds the KOREAN sentence and the key "ko" holds its natural ENGLISH meaning.`;
  if (b.mode === "free") {
    const prompt = `${who}
Topic: ${COMPOSE_TOPICS[topic]}${replyTo}
The writer said their whole message in one go (speech recognition, may be English, Korean or a mix, may have errors and filler words): "${clip(b.said, 1500)}"

Turn it into their message in simple Korean (해요체), at most 5 short sentences.
- Keep THEIR content, order and voice. Do not add news, questions or feelings they did not say. Drop only filler words and repeats.
- Korean parts: keep their own words and fix only real mistakes. English parts: put into short, simple Korean.
- If they did not greet the reader at all, you may start with a short greeting using the reader's name.
Return JSON: {"en": "the Korean message", "ko": "its natural English meaning", "roman": "Revised Romanization of the Korean message"}`;
    return await gemini(system, prompt, 0.3, 1200, m);
  }
  if (b.mode === "voice") {
    const step = STEP_TEXT[b.step] ? b.step : "body";
    const prompt = `${who}
Topic: ${COMPOSE_TOPICS[topic]}${replyTo}
Message so far: "${draft}"
Now writing: ${STEP_TEXT[step]}
The writer said (speech recognition, may be English or Korean, may have errors): "${clip(b.said, 400)}"

If they said it in Korean: keep THEIR OWN words and word order as much as possible and fix only real mistakes (grammar, particles, spelling, ending). Do not rephrase what is already correct.
If they said it in English: turn it into ONE short, simple Korean sentence (해요체).
Return JSON: {"en": "the Korean sentence", "ko": "its English meaning", "roman": "Revised Romanization of the Korean sentence, syllables joined by hyphens within a word (e.g. '반가워요' -> 'ban-ga-wo-yo')"}`;
    return await gemini(system, prompt, 0.3, 400, m);
  }
  const prompt = `${who}
Topic: ${COMPOSE_TOPICS[topic]}${replyTo}

Suggest lines for each part of the message. Each line is ONE short Korean sentence, written as the writer, using the reader's name naturally (e.g. '용호 님').
Return JSON:
{
  "greet": [ {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."} ],
  "body":  [ {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."} ],
  "close": [ {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."} ]${b.reply_to ? `,
  "points": [ {"ko": "one thing in their message worth answering, as ONE short English sentence that starts with the sender's name (e.g. 'Yongho said he worked at the airport today.')", "body": [ {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."} ]} ],   // 1 or 2 points (the most important), each with 3 different short Korean answers
  "ask": [ {"label": "short English label of the kind of question (e.g. 'Ask about his day', 'Ask about the weekend')", "en": "a short Korean question to the reader (해요체)", "ko": "its English meaning"} ]   // 3 or 4 different easy questions that fit their message and the reader's life` : ""}
}
The three options in each part should be clearly different.${b.reply_to ? RULE_REPLY : ""}`;
  return await gemini(system, prompt, 0.7, b.reply_to ? 3200 : 1200, m);
}

// 답장의 짜임 (영어로 쓰는 사람, 한국어로 쓰는 사람 모두)
const RULE_REPLY = `
A reply has this shape, at most 5 sentences: greeting → answer or empathy for what they wrote (1 or 2 sentences) → ONE new question → short goodbye.
- "points" are ONLY real questions the sender asked the reader, or real news or feelings worth answering. NEVER make a point of greetings, "thank you for your letter", "how are you", "rest well", "take care", "have a good night" or other pleasantries: the greeting and goodbye lines already cover those.
- The body answers of a point answer the question or show empathy for the news; they do not thank for the letter or wish them rest.
- "ask" questions are NEW: not already asked in this letter exchange and not about resting or health pleasantries.
- "close" is a short, warm goodbye; do not repeat a wish that the greeting or answers already said.`;

async function compose(b: any, m?: Meter) {
  if (b.write_lang === "ko") return await composeKorean(b, m);
  const writerLearner = b.writer_role !== "friend";
  const level = levelOf(writerLearner ? b.level : b.reader_level);
  const topic = COMPOSE_TOPICS[b.topic] ? b.topic : "free";
  const who = `Writer: ${clip(b.from_name, 40) || "the writer"}. Reader: ${clip(b.to_name, 40) || "the reader"}.`;
  const rule = writerLearner
    ? `The writer is a Korean learner of English. ${learnerOf(b)} Every English line must be short and easy for the writer to read aloud. ${LEVELS[level]}`
    : `The reader is a Korean beginner learner of English, so every English line must be short, warm and easy to read. ${LEVELS[level]}`;
  const draft = Array.isArray(b.draft) ? b.draft.slice(0, 4).map((x: unknown) => clip(x, 200)).join(" ") : "";
  const replyTo = b.reply_to ? `\nThe message being replied to: """${clip(b.reply_to, 800)}"""` : "";
  const system = `You are Klaudia, helping someone write a very short, warm message to family. ${rule} The whole message is only 2 or 3 short sentences. Reply with JSON only.`;
  if (b.mode === "free") {
    const prompt = `${who}
Topic: ${COMPOSE_TOPICS[topic]}${replyTo}
The writer said their whole message in one go (speech recognition, may be English, Korean or a mix, may have errors and filler words): "${clip(b.said, 1500)}"

Turn it into their message in simple, natural English, at most 5 short sentences.
- Keep THEIR content, order and voice. Do not add news, questions or feelings they did not say. Drop only filler words and repeats.
- English parts: keep their own words and fix only real mistakes (grammar, tense, spelling). Korean parts: put into short, natural English.
- If they did not greet the reader at all, you may start with a short greeting using the reader's name.
Return JSON: {"en": "the English message", "ko": "natural Korean meaning (polite)"}`;
    return await gemini(system, prompt, 0.3, 1200, m);
  }
  if (b.mode === "voice") {
    const step = STEP_TEXT[b.step] ? b.step : "body";
    const point = b.point ? `\nThe writer is answering this part of the message: ${clip(b.point, 200)}` : "";
    const prompt = `${who}
Topic: ${COMPOSE_TOPICS[topic]}${replyTo}${point}
Message so far: "${draft}"
Now writing: ${STEP_TEXT[step]}
The writer said (speech recognition, may be Korean or English, may have errors): "${clip(b.said, 400)}"

If they said it in English: keep THEIR OWN words and word order as much as possible and fix only real mistakes (grammar, tense, spelling). Do not rephrase what is already correct.
If they said it in Korean: turn it into ONE short, natural English sentence that keeps their meaning and voice.
Return JSON: {"en": "...", "ko": "natural Korean meaning (polite)"}`;
    return await gemini(system, prompt, 0.4, 400, m);
  }
  const prompt = `${who}
Topic: ${COMPOSE_TOPICS[topic]}${replyTo}
${b.notes && Array.isArray(b.notes) && b.notes.length ? "What we know about the writer:\n" + notesText(b.notes.slice(0, 10)) : ""}

Suggest lines for each part of the message. Each line is ONE short sentence, written as the writer, using the reader's name naturally.
Return JSON:
{
  "greet": [ {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."} ],
  "body":  [ {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."} ],
  "close": [ {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."} ]${b.reply_to ? `,
  "letter_ko": "natural Korean translation of the message being replied to",
  "points": [ {"ko": "one thing in their message worth answering, as ONE full natural Korean sentence that starts with the SENDER's name as the subject and says what the sender wrote: '<sender>님이 ...라고 했어요.' (e.g. 'Klara님이 두 사람도 오늘은 편히 쉬면 좋겠다고 했어요.'). Never write it from the learner's side and never leave out who said it.", "body": [ {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."}, {"en": "...", "ko": "..."} ]} ],   // 1 or 2 points (the most important ones only), each with 3 different short one-sentence answers (max 8 words)
  "ask": [ {"label": "...", "en": "...?", "ko": "..."} ]   // 4 different short QUESTIONS the writer could ask the reader in this reply (max 8 words each), so the conversation keeps going.
           // "label" is a short Korean name for what it asks (e.g. '오늘 하루 안부 묻기', '주말 계획 묻기', '저녁 메뉴 묻기', '가족 안부 묻기', '자유롭게 묻기').
           // Choose subjects that fit the writer's background (family, grandchildren, hobbies, work) and this message. Do not ask what the message already answered.` : ""}
}
"ko" is the natural Korean meaning (polite). The three options in each part should be clearly different.${b.reply_to ? RULE_REPLY : ""}`;
  return await gemini(system, prompt, 0.8, b.reply_to ? 2800 : 1200, m);
}

// ---------------------------------------------------------------------------
// 한국어 하루 레슨 (영어가 편한 사람이 한국어를 배워요). 말투는 모두 해요체.
const KO_LEVELS: Record<number, string> = {
  1: "Korean level 1 (just learned Hangul): 1 to 4 words per sentence, present tense, the most common everyday words, polite 해요체 (e.g. '저는 클라라예요.', '커피 좋아해요.').",
  2: "Korean level 2 (beginner): one short sentence of 3 to 6 words, present and simple past (-었어요), 해요체.",
  3: "Korean level 3 (elementary): one natural sentence that may join two ideas (-고, -어서, -지만), past and future (-ㄹ 거예요), 해요체.",
};
const KO_TOPICS: Record<string, string> = {
  me: "Introducing yourself: name, where you live, what you do.",
  family: "Family: who is in your family, how they are, family in Korea.",
  food: "Food and drinks: what you like to eat and drink, Korean food.",
  day: "Your day: getting up, work, evening, what you did today.",
  weather: "Weather and seasons where you live (snow, cold, summer light) and in Korea.",
  likes: "Things you like: hobbies, music, walks, weekends.",
  home: "Home and town: your house, your town, places nearby.",
  korea: "Korea and travel: visiting Korea, places to see, meeting family.",
  feelings: "Feelings: happy, tired, busy, missing someone, thanks.",
  plans: "Plans: this weekend, next month, things you want to do.",
};
const KO_TOPIC_ORDER = ["me", "family", "food", "day", "weather", "likes", "home", "korea", "feelings", "plans"];
const ROMAN_RULE = "'roman' is the Revised Romanization of the Korean, split by syllable groups as spoken (e.g. '감사합니다' -> 'gam-sa-ham-ni-da').";

async function makeKoPack(b: any, m?: Meter) {
  const level = Math.min(3, Math.max(1, Number(b.level) || 1));
  const day = Math.max(1, Number(b.day) || 1);
  const topic = KO_TOPIC_ORDER[(day - 1) % KO_TOPIC_ORDER.length];
  const cycle = Math.floor((day - 1) / KO_TOPIC_ORDER.length) + 1;
  const system = `You are Klaudia, a friendly Korean conversation teacher. ${learnerOf(b)} Reply with JSON only.`;
  const prompt = `Create today's Korean lesson.

Topic: ${KO_TOPICS[topic]}
Cycle: ${cycle} (a later cycle on the same topic goes a little deeper with new sentences)
${KO_LEVELS[level]}
Learner's name: ${clip(b.name, 40) || "the learner"}

What we already know about the learner:
${notesText(b.notes)}

Return JSON with exactly this shape:
{
  "title_en": "short English title for today's lesson (max 24 characters)",
  "cards": [ {"ko": "...", "en": "...", "roman": "..."} ],              // 6 useful Korean sentences the learner can say about this topic: 4 or 5 first-person statements, then 1 or 2 QUESTIONS to ask another person
  "words": [ {"ko": "...", "en": "...", "roman": "...", "emoji": "one emoji"} ], // 10 single words (nouns, verbs in 해요 form, adjectives) for this topic, all different meanings
  "questions": [                                                          // 4 questions Klaudia asks the learner in Korean, from easy to slightly deeper
    {"ko": "...", "en": "...", "choices": [ {"ko": "...", "en": "..."}, {"ko": "...", "en": "..."}, {"ko": "...", "en": "..."} ]}
  ]
}
Rules:
- ${ROMAN_RULE}
- Every Korean sentence fits the level and uses the polite 해요체. "en" is a natural English meaning.
- Use only words a beginner can read; avoid rare Sino-Korean words.
- choices are 3 different short Korean answers the learner could give, each fitting the level.
- Questions are about the learner's own life, so the answers are personal.`;
  const out = await gemini(system, prompt, 0.8, 4096, m, 35000);
  if (out && typeof out === "object") { out.topic = topic; out.level = level; }
  return out;
}

async function checkKo(b: any, m?: Meter) {
  const level = Math.min(3, Math.max(1, Number(b.level) || 1));
  const last = !!b.last;
  const history = (Array.isArray(b.history) ? b.history.slice(-4) : [])
    .map((x: any) => `Klaudia: ${clip(x && x.q, 200)}\nLearner: ${clip(x && x.a, 200)}`).join("\n");
  const system = `You are Klaudia, a kind Korean teacher having a short spoken conversation in Korean. ${learnerOf(b)} Reply with JSON only.`;
  const prompt = `${history ? `Conversation so far:\n${history}\n\n` : ""}Klaudia asked in Korean: "${clip(b.question, 300)}"
The learner answered (speech recognition, typing or a tapped example; may be Korean, English or a mix, and may have errors): "${clip(b.answer, 300)}"
${b.tapped ? "The learner tapped a suggested answer, so it is already correct: good is true, better_ko repeats it, tip_en is empty." : ""}
${KO_LEVELS[level]}
${last ? "This is the LAST question of today's lesson." : ""}
Return JSON:
{
  "english": true or false,     // true if the learner answered mostly in English (that is fine: they are asking how to say it)
  "good": true or false,        // true if the meaning answers the question and, in Korean, a listener would understand it even with small mistakes. An English answer that answers the question is good.
  "reply_ko": "Klaudia's short warm reaction in Korean at the learner's level (max 8 words)${last ? ", then a short goodbye" : ""}. No question.",
  "reply_en": "English meaning of reply_ko",
  "better_ko": "a natural, correct Korean version of what the learner meant, at their level (keep their own words where they are right). If they answered in English, this is how to say THEIR answer in simple Korean (e.g. 'I'm a doctor' -> '저는 의사예요.')",
  "better_en": "English meaning",
  "better_roman": "Revised Romanization of better_ko",
  "tip_en": "one short English tip about a particle, ending or word (for an English answer: the key new Korean word and its meaning, e.g. '의사 = doctor'), or empty string",
  "facts": ["short English facts about the learner's life learned from this answer. Empty if none."]
}`;
  return await gemini(system, prompt, 0.4, 1500, m);
}

// 사용량 적기 (실패해도 앱에는 영향 없음)
async function saveUsage(url: string, key: string, token: string, action: string, meter: Meter) {
  if (!meter.length) return;
  try {
    const db = createClient(url, key, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
    const rows = meter.map((u) => ({
      action, provider: u.provider, model: u.model,
      input_tokens: u.input_tokens || 0, output_tokens: u.output_tokens || 0,
      units: u.units || 0, cost_usd: Math.round(u.cost * 1e6) / 1e6,
    }));
    const { error } = await db.from("ai_usage").insert(rows);
    if (error) console.error("usage save", error.message);
  } catch (e) {
    console.error("usage save", String(e).slice(0, 120));
  }
}

// ---------------------------------------------------------------------------
// 아이디·비밀번호 로그인: 아이디로 이메일을 찾아 Supabase 비밀번호 로그인을 대신 해 주고, 로그인 열쇠만 돌려줍니다.
function serviceKey(): string | undefined {
  const direct = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (direct) return direct;
  const raw = Deno.env.get("SUPABASE_SECRET_KEYS");
  if (raw) {
    try { const first = Object.values(JSON.parse(raw))[0]; if (typeof first === "string") return first; } catch { /* 무시 */ }
  }
  return undefined;
}
function publicKey(): string | undefined {
  const direct = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  if (direct) return direct;
  const raw = Deno.env.get("SUPABASE_PUBLISHABLE_KEYS");
  if (raw) {
    try { const first = Object.values(JSON.parse(raw))[0]; if (typeof first === "string") return first; } catch { /* 무시 */ }
  }
  return undefined;
}
async function passwordLogin(b: any): Promise<Response> {
  const url = Deno.env.get("SUPABASE_URL");
  const svc = serviceKey(), pub = publicKey();
  const u = clip(b.username, 40).trim().toLowerCase();
  const pw = clip(b.password, 200);
  if (!url || !svc || !pub) return json({ error: "server_error" }, 500);
  if (!u || !pw) return json({ error: "invalid" }, 401);
  const admin = createClient(url, svc, { auth: { persistSession: false } });
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await admin.from("login_failures").select("username", { count: "exact", head: true }).eq("username", u).gte("at", since);
  if ((count || 0) >= 10) return json({ error: "too_many" }, 429);
  const { data: email } = await admin.rpc("email_for_login", { u });
  if (typeof email === "string" && email) {
    const r = await fetch(`${url}/auth/v1/token?grant_type=password`, {
      method: "POST",
      headers: { apikey: pub, "Content-Type": "application/json" },
      body: JSON.stringify({ email, password: pw }),
    });
    if (r.ok) {
      const ses = await r.json();
      return json({ access_token: ses.access_token, refresh_token: ses.refresh_token });
    }
    console.error("password login failed", r.status);
  }
  await admin.from("login_failures").insert({ username: u });
  return json({ error: "invalid" }, 401);
}

// 프로젝트 키 찾기 (예전 anon 키 / 새 publishable 키 모두 지원)
function projectKey(): string | undefined {
  const direct = Deno.env.get("SUPABASE_ANON_KEY") || Deno.env.get("SUPABASE_PUBLISHABLE_KEY");
  if (direct) return direct;
  for (const name of ["SUPABASE_PUBLISHABLE_KEYS", "SUPABASE_SECRET_KEYS"]) {
    const raw = Deno.env.get(name);
    if (!raw) continue;
    try {
      const obj = JSON.parse(raw);
      const first = Object.values(obj)[0];
      if (typeof first === "string") return first;
    } catch { /* 무시 */ }
  }
  return Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || undefined;
}

// ---------------------------------------------------------------------------
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "POST") return json({ error: "POST only" }, 405);

  // 아이디·비밀번호 로그인은 로그인 전에 씁니다.
  let early: any = null;
  try { early = await req.clone().json(); } catch { /* 아래에서 처리 */ }
  if (early?.action === "login") return await passwordLogin(early);

  // 로그인한 사용자만 사용할 수 있습니다.
  const url = Deno.env.get("SUPABASE_URL");
  const key = projectKey();
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!url || !key || !token) return json({ error: "unauthorized" }, 401);
  const sb = createClient(url, key, { auth: { persistSession: false } });
  const { data: { user } } = await sb.auth.getUser(token);
  if (!user) return json({ error: "unauthorized" }, 401);

  let b: any;
  try {
    b = await req.json();
  } catch {
    return json({ error: "bad json" }, 400);
  }

  // 이 사용자의 배경은 서버가 직접 읽어 옵니다 (앱에서 보낸 값은 쓰지 않아요)
  delete b._bg;
  delete b._db;
  let gone = false;
  if (b && ["pack", "check", "chat", "compose", "kopack", "kocheck"].includes(b.action)) {   // 주제를 고르는 일에만 읽어 와요
    try {
      const db = createClient(url, key, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } });
      const { data } = await db.from("profiles").select("*").eq("id", user.id).maybeSingle();
      if (data && data.deleted_at) gone = true;          // 관리자가 삭제한 계정
      if (data) b._bg = { tags: data.background_tags || [], note: data.background_note || "", learn: data.learn_lang || "en" };
    } catch { /* 배경 없이 진행 */ }
  }

  if (gone) return json({ error: "unauthorized" }, 401);
  if (b && (b.action === "tts" || b.action === "ttsstream")) {
    try { b._db = createClient(url, key, { auth: { persistSession: false }, global: { headers: { Authorization: `Bearer ${token}` } } }); } catch { /* 기본값 */ }
  }
  const meter: Meter = [];
  const handlers: Record<string, (b: any, m: Meter) => Promise<any>> = {
    pack: makePack, check: checkAnswer, chat: chatTurn, letter: readLetter, polish: polishReply, translate: translateLetter,
    tts: speech, stt: transcribe, compose, kopack: makeKoPack, kocheck: checkKo,
  };
  try {
    if (b?.action === "ping") return json({ ok: true });
    if (b?.action === "ttsstream") {
      const res = speechStream(b, meter);
      return res;
    }
    const fn = handlers[b?.action];
    if (!fn) return json({ error: "unknown action" }, 400);
    const out = await fn(b, meter);
    const done = saveUsage(url, key, token, b.action, meter);
    // 응답을 먼저 보내고 기록은 뒤에서
    // deno-lint-ignore no-explicit-any
    const rt = (globalThis as any).EdgeRuntime;
    if (rt && typeof rt.waitUntil === "function") rt.waitUntil(done); else await done;
    return json(out);
  } catch (e) {
    if (meter.length) await saveUsage(url, key, token, b.action, meter);
    if (e instanceof GeminiError) {
      console.error("gemini", e.status, e.message);
      return json({ error: e.status === 429 ? "busy" : "ai_error" }, e.status === 429 ? 429 : 502);
    }
    console.error(e);
    return json({ error: "server_error" }, 500);
  }
});
