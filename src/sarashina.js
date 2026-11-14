import { fold } from './game.js';

// Sarashina（SB Intuitions の国産 LLM）への問い合わせ。
// 「これは難解だな…」を押した人の代わりにヒントを考える。答えはゲームが終わるまで誰にも見せない。
//
// 流れ: 案を出す（mini）→ 盤面と照合（コード）→ 言い換えを弾く（埋め込みの近さ）→ 審査（mini）
// テストでは手元の偽物に向ける
const BASE = process.env.SARASHINA_BASE ?? 'https://api.sarashina.ai/v1';
const MODEL = 'sarashina3-mini';
const EMBEDDING = 'sarashina3-embedding';

// 埋め込みの近さがこれ以上なら、審査を待たずに「言い換え」とみなす。
// 試した組では、明らかな言い換え（テスト/試験 0.98、もり/森 0.98、タワー/塔 0.98）は 0.95 を超えた。
// その下は言い換え（社長/上司 0.94、はし/ブリッジ 0.89）と連想（選挙/投票 0.95、パソコン/机 0.89）が混ざるので、審査に任せる
export const PARAPHRASE_LINE = 0.95;
// 審査が「言い換え」と答えても、近さがこれ未満なら連想とみなす。審査は強い連想（正月/門松 、バット/野球 0.882）まで言い換えと答えがちなため
export const GRAY_LINE = 0.885;
export const MAX_HINT_CHARS = 8;

// ヒントのきまり。案を出すときと、審査するときの両方で同じ文を渡す
export const RULES = [
  '日本の大人なら誰でも知っている、辞書に1語として載っている語を1つだけ使う。句や文（〜の〜、〜する〜）にしない',
  '盤面の単語そのもの、盤面の単語を含む語、盤面の単語の一部になっている語は使わない',
  '盤面の単語の言い換えは使わない。英語やカタカナ語への置き換え（例: 「りんご」に「アップル」、「医者」に「ドクター」）、漢語や和語への置き換え（例: 「タワー」に「塔」、「テスト」に「試験」）、同じ意味の別の言葉（例: 「社長」に「代表取締役」）はすべて不可',
  '2つ以上の語をつなげて作った語は使わない。とくに、部分ごとに別々の当てたい単語を指す語（例: 「ネコ」と「船」を狙って「猫船」、「王子」と「宇宙」を狙って「星の王子」）は不可',
  '文字や音を手がかりにしない。文字数、頭文字、しりとり、読みの一部、ダジャレはすべて不可',
  'ひらがな・カタカナ・漢字で書く。数字、記号、アルファベットは使わない',
  '黒幕の単語を連想させない。外れの単語もなるべく連想させない',
];

const ruleText = () => RULES.map((r, i) => `${i + 1}. ${r}`).join('\n');

// 出す側から見た盤面。相方がもう選べない札は外してある
export function describeBoard({ targets, assassins, others }) {
  return [
    `当てたい単語: ${targets.join('、')}`,
    `黒幕（絶対に選ばせてはいけない）: ${assassins.length ? assassins.join('、') : 'なし'}`,
    `外れ: ${others.length ? others.join('、') : 'なし'}`,
  ].join('\n');
}

export function suggestMessages(board) {
  return [
    {
      role: 'system',
      content: 'あなたは日本語の2人協力の連想ゲームで、ヒントを考える名人です。\n' +
        'ヒントを出す人は、盤面の「当てたい単語」を相方に選ばせるために、日本語の単語を1つ言います。相方はヒントから連想して盤面の単語を選びます。\n' +
        `ヒントのきまり:\n${ruleText()}\n` +
        '当てたい単語を言い換えたり説明したりするのではなく、連想でつながる別の言葉を探してください。' +
        '1つのヒントで当てたい単語を2〜3語まとめて狙えると理想的です。',
    },
    {
      role: 'user',
      content: `${describeBoard(board)}\n\nヒントの案を8つ、よいと思う順に出してください。` +
        '各案について、ヒントの語（hint）、そのヒントで狙う単語（targets、当てたい単語の中から選ぶ）、狙いの単語とのつながりを30字以内で（reason）を書いてください。',
    },
  ];
}

export function judgeMessages(board, candidates) {
  const list = candidates.map((c, i) => `${i + 1}. ヒント「${c.hint}」 狙い: ${c.targets.join('、')}`).join('\n');
  return [
    {
      role: 'system',
      content: 'あなたは日本語の連想ゲームの審判です。ヒントの案を1つずつ、次の問いで厳しく調べます。\n' +
        'reading: ヒントの語の読みを、ひらがなだけで書く（例: 「勇気」は「ゆうき」、「海」は「うみ」）\n' +
        'paraphrase: ヒントが、狙いの単語のどれかを別の書き方（漢字・ひらがな・カタカナ）や別の言語にしただけの語か、同じものを指す別名か' +
        '（例: 「テスト」に「試験」、「もり」に「森」、「タワー」に「塔」、「社長」に「代表取締役」ははい。「節分」に「豆」、「パソコン」に「机」のように、別のものを思い浮かべさせる語はいいえ）\n' +
        'compound: ヒントの語が、2つ以上の語をつなげて新しく作った語や句か（例: 「猫船」「星の王子」「宇宙銀行」ははい。「豆」「野球」「招き猫」のように1語として普通に使われる語はいいえ）\n' +
        'wordplay: 文字数・頭文字・読みの一部・音の似ていること・ダジャレに頼っているか\n' +
        'uncommon: 日本の大人の多くが知らない語、辞書に載っていない語か\n' +
        'assassin: ヒントから黒幕の単語のどれかが連想されるか\n' +
        'bystander: ヒントから、狙いの単語よりも外れの単語のほうが先に思い浮かぶか（例: 外れに「うみ」があるのにヒントが「海」ははい）\n' +
        'strength: 狙いの単語ごとに、ヒントからどれくらい自然に連想できるか。0 つながらない、1 こじつけ、2 分かる人には分かる、3 すぐ思いつく',
    },
    {
      role: 'user',
      content: `${describeBoard(board)}\n\nヒントの案:\n${list}\n\n` +
        '案ごとに no（案の番号）、reading、paraphrase、compound、wordplay、uncommon、assassin、bystander（はい なら true）と、' +
        'strength（狙いの単語ごとに word と score）を答えてください。',
    },
  ];
}

const SUGGEST_SCHEMA = {
  name: 'hint_candidates',
  schema: {
    type: 'object',
    properties: {
      candidates: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            hint: { type: 'string' },
            targets: { type: 'array', items: { type: 'string' } },
            reason: { type: 'string' },
          },
          required: ['hint', 'targets', 'reason'],
        },
      },
    },
    required: ['candidates'],
  },
};

export const JUDGE_SCHEMA = {
  name: 'hint_checks',
  schema: {
    type: 'object',
    properties: {
      checks: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            no: { type: 'integer' },
            reading: { type: 'string' },
            paraphrase: { type: 'boolean' },
            compound: { type: 'boolean' },
            wordplay: { type: 'boolean' },
            uncommon: { type: 'boolean' },
            assassin: { type: 'boolean' },
            bystander: { type: 'boolean' },
            strength: {
              type: 'array',
              items: { type: 'object', properties: { word: { type: 'string' }, score: { type: 'integer' } }, required: ['word', 'score'] },
            },
          },
          required: ['no', 'reading', 'paraphrase', 'compound', 'wordplay', 'uncommon', 'assassin', 'bystander', 'strength'],
        },
      },
    },
    required: ['checks'],
  },
};

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

// 429 のときは Retry-After の秒数（15秒まで）待って1回だけやり直す
async function post(path, body, { apiKey, fetchImpl, timeoutMs }, retry = true) {
  const res = await fetchImpl(`${BASE}${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (res.status === 429 && retry) {
    const wait = Math.min(15, Math.max(1, Number(res.headers?.get?.('retry-after')) || 5));
    await sleep(wait * 1000);
    return post(path, body, { apiKey, fetchImpl, timeoutMs }, false);
  }
  if (!res.ok) throw new Error(`Sarashina が ${res.status} を返しました`);
  return res.json();
}

export async function chat({ apiKey, messages, schema, fetchImpl = fetch, timeoutMs = 30000, temperature = 0.7, model = MODEL }) {
  const data = await post('/chat/completions', {
    model,
    messages,
    temperature,
    // 推論型は考える分も出力に数えるので、上限は既定のままにする
    ...(model.includes('thinking') ? {} : { max_completion_tokens: 3000 }),
    response_format: { type: 'json_schema', json_schema: schema },
  }, { apiKey, fetchImpl, timeoutMs });
  const text = data?.choices?.[0]?.message?.content ?? '';
  // スキーマどおりに返る保証はないので、前後の余計な文字を落としてから読む
  const json = text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1);
  return { body: JSON.parse(json), usage: data.usage ?? null };
}

// 単語の埋め込みは盤面が変わっても同じなので、プロセスの中で覚えておく
const vectors = new Map();
const VECTOR_CACHE = 3000;

async function embed(word, opts) {
  if (vectors.has(word)) return vectors.get(word);
  const data = await post('/embeddings', { model: EMBEDDING, input: word, task_type: 'SEMANTIC_SIMILARITY' }, opts);
  const v = Float32Array.from(data?.data?.[0]?.embedding ?? []);
  if (!v.length) throw new Error('Sarashina の埋め込みが空です');
  if (vectors.size >= VECTOR_CACHE) vectors.delete(vectors.keys().next().value);
  vectors.set(word, v);
  return v;
}

export function cosine(a, b) {
  let dot = 0;
  let x = 0;
  let y = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    x += a[i] * a[i];
    y += b[i] * b[i];
  }
  return dot / Math.sqrt(x * y);
}

// 埋め込みの問い合わせは同時に2本まで
async function embedAll(words, opts) {
  const out = new Map();
  const queue = [...new Set(words)];
  const worker = async () => {
    while (queue.length) {
      const w = queue.shift();
      out.set(w, await embed(w, opts));
    }
  };
  await Promise.all(Array.from({ length: 2 }, worker));
  return out;
}

// 案を盤面と照らして整える。狙いは当てたい単語の中にあるものだけ残す
export function cleanCandidates(raw, board, problemOf) {
  const seen = new Set();
  const out = [];
  for (const c of Array.isArray(raw) ? raw : []) {
    const hint = typeof c?.hint === 'string' ? c.hint.trim() : '';
    const targets = [...new Set((Array.isArray(c?.targets) ? c.targets : []).filter((w) => board.targets.includes(w)))];
    if (!hint || !targets.length || seen.has(hint)) continue;
    seen.add(hint);
    const reason = typeof c.reason === 'string' ? [...c.reason.trim()].slice(0, 60).join('') : '';
    let problem = problemOf(hint);
    // 人のヒントは1文字の重なりを許しているが、AI の案は盤面の語の一部（「飛行機」に「飛」）も落とす
    const inside = [...board.targets, ...board.assassins, ...board.others].find((w) => w.includes(hint));
    if (!problem && inside) problem = `場にある「${inside}」の一部`;
    if (!problem && [...hint].length > MAX_HINT_CHARS) problem = '長すぎる（つなげた語になりがち）';
    if (!problem && /[A-Za-zＡ-Ｚａ-ｚ0-9０-９]/.test(hint)) problem = '英字や数字が入っている';
    if (!problem && !/^[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー々〆ヶ]+$/u.test(hint)) problem = '記号が入っている';
    out.push({ hint, targets, reason, problem });
  }
  return out;
}

// 狙いの単語に近すぎる案は言い換えとして弾く。
// 盤面の全部と比べると問い合わせが増えて回数制限に当たるので、狙いだけと比べる
export function markParaphrases(candidates, vecs, line = PARAPHRASE_LINE) {
  for (const c of candidates) {
    if (c.problem) continue;
    const hv = vecs.get(c.hint);
    let best = null;
    for (const w of c.targets) {
      const s = cosine(hv, vecs.get(w));
      if (!best || s > best.s) best = { w, s };
    }
    c.closest = best && { word: best.w, score: Math.round(best.s * 1000) / 1000 };
    if (best && best.s >= line) c.problem = `「${best.w}」の言い換え`;
  }
  return candidates;
}

const FLAG_TEXT = {
  paraphrase: '言い換え',
  compound: 'つなげた語',
  wordplay: '字面や音に頼っている',
  uncommon: '知られていない語',
  assassin: '黒幕を連想させる',
  bystander: '外れのほうを連想させる',
};

// 読みが盤面の語と同じ案（「ゆうき」に「勇気」、「うみ」に「海」）を見つける。
// ひらがなの語は意味が定まらず埋め込みでは遠く出るので、読みで比べる
export function readingClash(reading, words) {
  const r = typeof reading === 'string' ? fold(reading.trim()) : '';
  if (!/^[ぁ-ゖー]+$/.test(r)) return null;
  for (const word of words) {
    const w = fold(word);
    if (r === w) return `読みが場の「${word}」と同じ`;
    if ((w.length >= 3 && r.includes(w)) || (r.length >= 2 && w.includes(r))) return `読みが場の「${word}」と重なる`;
  }
  return null;
}

// 審査の結果を案に書き込み、残った狙いの数が一番多い案を選ぶ（同じ数ならつながりの強い案、それも同じなら先に出た案）。
// 連想の強さが2未満の狙いは外す。words は盤面に残っている単語
export function applyChecks(candidates, checks, words = []) {
  const byNo = new Map((Array.isArray(checks) ? checks : []).map((c) => [Number(c?.no), c]));
  for (const [i, c] of candidates.entries()) {
    if (c.problem) continue;
    const check = byNo.get(i + 1);
    if (!check) { c.problem = '審査の答えがない'; continue; }
    c.reading = typeof check.reading === 'string' ? check.reading : null;
    const clash = readingClash(check.reading, words);
    if (clash) { c.problem = clash; continue; }
    const flag = Object.keys(FLAG_TEXT).find((k) => check[k] === true && (k !== 'paraphrase' || (c.closest?.score ?? 1) >= GRAY_LINE));
    if (flag) { c.problem = FLAG_TEXT[flag]; continue; }
    const score = new Map((Array.isArray(check.strength) ? check.strength : []).map((s) => [s?.word, Number(s?.score)]));
    c.kept = c.targets.filter((w) => score.get(w) >= 2);
    c.strength = c.kept.reduce((sum, w) => sum + score.get(w), 0);
    if (!c.kept.length) c.problem = '狙いとのつながりが弱い';
  }
  let pick = null;
  for (const c of candidates) {
    if (c.problem) continue;
    if (!pick || c.kept.length > pick.kept.length || (c.kept.length === pick.kept.length && c.strength > pick.strength)) pick = c;
  }
  return pick && { hint: pick.hint, number: pick.kept.length, targets: pick.kept, reason: pick.reason };
}

// 全部落ちたら pick は null。落ちた案も理由つきで返す（感想戦で「ボツ案」として見せる）
export async function suggestHint({ apiKey, board, problemOf, fetchImpl = fetch, model = MODEL }) {
  const opts = { apiKey, fetchImpl, timeoutMs: 60000 };
  const first = await chat({ ...opts, model, messages: suggestMessages(board), schema: SUGGEST_SCHEMA, temperature: 0.8 });
  const candidates = cleanCandidates(first.body?.candidates, board, problemOf);
  const usage = [first.usage];

  const alive = candidates.filter((c) => !c.problem);
  if (alive.length) {
    const vecs = await embedAll(alive.flatMap((c) => [c.hint, ...c.targets]), opts);
    markParaphrases(candidates, vecs);
  }
  const judged = candidates.filter((c) => !c.problem);
  let pick = null;
  if (judged.length) {
    const res = await chat({ ...opts, messages: judgeMessages(board, judged), schema: JUDGE_SCHEMA, temperature: 0 });
    usage.push(res.usage);
    pick = applyChecks(judged, res.body?.checks, [...board.targets, ...board.assassins, ...board.others]);
  }
  return {
    pick,
    // closest と reading は調整用の控え。画面には出さない
    candidates: candidates.map(({ hint, targets, reason, problem, closest, reading }) => ({
      hint, targets, reason, problem: problem ?? null, closest: closest ?? null, reading: reading ?? null,
    })),
    usage,
  };
}
