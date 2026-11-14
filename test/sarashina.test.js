import assert from 'node:assert/strict';
import test from 'node:test';
import { hintProblem, newGame } from '../src/game.js';
import { applyChecks, cleanCandidates, judgeMessages, markParaphrases, readingClash, suggestHint, suggestMessages } from '../src/sarashina.js';

const board = { targets: ['テスト', 'キツネ', '京都'], assassins: ['ビル'], others: ['プール', '海'] };
const words = [...board.targets, ...board.assassins, ...board.others];
const game = newGame([...words, ...Array.from({ length: 19 }, (_, i) => `語${i}`)], { timers: 9 });
const problemOf = (h) => hintProblem(game, h);

test('頼むときは出す側の面を分けて渡し、きまりを全部書く', () => {
  const [system, user] = suggestMessages(board);
  assert.match(user.content, /当てたい単語: テスト、キツネ、京都/);
  assert.match(user.content, /黒幕（絶対に選ばせてはいけない）: ビル/);
  assert.match(system.content, /言い換え/);
  assert.match(system.content, /2つ以上の語をつなげて/);
  assert.match(system.content, /文字や音/);
  assert.match(judgeMessages(board, [{ hint: '森', targets: ['キツネ'] }])[1].content, /1\. ヒント「森」 狙い: キツネ/);
});

test('盤面と重なる案、長すぎる案、英字の案は落とし、狙いは当てたい単語だけ残す', () => {
  const out = cleanCandidates([
    { hint: 'テスト勉強', targets: ['テスト'], reason: '' },
    { hint: 'しんかんせんのえき', targets: ['京都'], reason: '' },
    { hint: 'TOKYO', targets: ['京都'], reason: '' },
    { hint: '森', targets: ['キツネ', 'ビル', '富士山'], reason: 'キツネのすみか' },
    { hint: '森', targets: ['キツネ'], reason: '重複' },
    { hint: '寺', targets: ['ビル'], reason: '狙いが黒幕だけ' },
  ], board, problemOf);
  assert.deepEqual(out.map((c) => [c.hint, Boolean(c.problem)]), [['テスト勉強', true], ['しんかんせんのえき', true], ['TOKYO', true], ['森', false]]);
  assert.deepEqual(out[3].targets, ['キツネ']);
});

test('狙いに近すぎる案は言い換えとして落とす', () => {
  const vecs = new Map([['試験', [1, 0]], ['テスト', [0.99, 0.1]], ['森', [0, 1]], ['キツネ', [0.5, 0.8]]]);
  const out = markParaphrases([{ hint: '試験', targets: ['テスト'] }, { hint: '森', targets: ['キツネ'] }], vecs);
  assert.match(out[0].problem, /「テスト」の言い換え/);
  assert.equal(out[1].problem, undefined);
});

test('審査で引っかかった案は落とし、つながりの弱い狙いは外して、残りが多い案を選ぶ', () => {
  const candidates = [
    { hint: '猫船', targets: ['キツネ', '京都'], reason: '' },
    { hint: '森', targets: ['キツネ'], reason: 'すみか' },
    { hint: '稲荷', targets: ['キツネ', '京都', 'テスト'], reason: '伏見稲荷' },
  ];
  const pick = applyChecks(candidates, [
    { no: 1, compound: true, wordplay: false, uncommon: false, assassin: false, strength: [] },
    { no: 2, compound: false, wordplay: false, uncommon: false, assassin: false, strength: [{ word: 'キツネ', score: 3 }] },
    { no: 3, compound: false, wordplay: false, uncommon: false, assassin: false, strength: [{ word: 'キツネ', score: 3 }, { word: '京都', score: 2 }, { word: 'テスト', score: 0 }] },
  ]);
  assert.equal(candidates[0].problem, 'つなげた語');
  assert.deepEqual(pick, { hint: '稲荷', number: 2, targets: ['キツネ', '京都'], reason: '伏見稲荷' });
  assert.equal(applyChecks([{ hint: '森', targets: ['キツネ'] }], []), null);
  const two = [{ hint: '発明', targets: ['キツネ', '京都'] }, { hint: '稲荷', targets: ['キツネ', '京都'] }];
  const ok = { compound: false, wordplay: false, uncommon: false, assassin: false };
  assert.equal(applyChecks(two, [
    { no: 1, ...ok, strength: [{ word: 'キツネ', score: 2 }, { word: '京都', score: 2 }] },
    { no: 2, ...ok, strength: [{ word: 'キツネ', score: 3 }, { word: '京都', score: 3 }] },
  ]).hint, '稲荷');
});

test('審査の「言い換え」は、埋め込みでも近いときだけ採る', () => {
  const flag = { no: 1, paraphrase: true, compound: false, wordplay: false, uncommon: false, assassin: false, bystander: false, strength: [{ word: 'キツネ', score: 3 }] };
  const far = [{ hint: '森', targets: ['キツネ'], closest: { word: 'キツネ', score: 0.82 } }];
  assert.equal(applyChecks(far, [flag])?.hint, '森');
  const near = [{ hint: '狐', targets: ['キツネ'], closest: { word: 'キツネ', score: 0.91 } }];
  assert.equal(applyChecks(near, [flag]), null);
  assert.equal(near[0].problem, '言い換え');
  const decoy = [{ hint: '水', targets: ['キツネ'], closest: { word: 'キツネ', score: 0.5 } }];
  assert.equal(applyChecks(decoy, [{ ...flag, paraphrase: false, bystander: true }]), null);
  assert.equal(decoy[0].problem, '外れのほうを連想させる');
});

test('AI の案は、盤面の語の一部になっている1文字も落とす', () => {
  const [c] = cleanCandidates([{ hint: '京', targets: ['キツネ'], reason: '' }], board, problemOf);
  assert.equal(c.problem, '場にある「京都」の一部');
});

test('案を出す → 照合 → 言い換え → 審査 の順に問い合わせる', async () => {
  const calls = [];
  const vec = { 試験: [1, 0], テスト: [0.99, 0.1], 稲荷: [0, 1], キツネ: [0.7, 0.6], 京都: [0.6, 0.7] };
  const reply = (body) => ({ ok: true, status: 200, json: async () => body });
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push(url.split('/').pop());
    assert.equal(init.headers.Authorization, 'Bearer k');
    if (url.endsWith('/embeddings')) return reply({ data: [{ embedding: vec[body.input] }] });
    const content = calls.filter((c) => c === 'completions').length === 1
      ? { candidates: [{ hint: '試験', targets: ['テスト'], reason: '' }, { hint: '京都駅', targets: ['京都'], reason: '' }, { hint: '稲荷', targets: ['キツネ', '京都'], reason: '伏見稲荷' }] }
      : { checks: [{ no: 1, compound: false, wordplay: false, uncommon: false, assassin: false, strength: [{ word: 'キツネ', score: 3 }, { word: '京都', score: 3 }] }] };
    return reply({ choices: [{ message: { content: `\`\`\`json\n${JSON.stringify(content)}\n\`\`\`` } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });
  };
  const res = await suggestHint({ apiKey: 'k', board, problemOf, fetchImpl });
  assert.deepEqual(res.pick, { hint: '稲荷', number: 2, targets: ['キツネ', '京都'], reason: '伏見稲荷' });
  assert.deepEqual(res.candidates.map((c) => [c.hint, c.problem]), [['試験', '「テスト」の言い換え'], ['京都駅', '場にある「京都」に重なるヒントは使えません'], ['稲荷', null]]);
  assert.equal(calls[0], 'completions');
  assert.equal(calls.at(-1), 'completions');
});

test('エラー応答は例外になる', async () => {
  const fetchImpl = async () => ({ ok: false, status: 500, headers: new Headers() });
  await assert.rejects(suggestHint({ apiKey: 'k', board, problemOf, fetchImpl }), /500/);
});

test('読みが盤面の語と同じ案は落とす', () => {
  assert.equal(readingClash('ゆうき', ['ゆうき', '京都']), '読みが場の「ゆうき」と同じ');
  assert.equal(readingClash('うみ', ['ウミ']), '読みが場の「ウミ」と同じ');
  assert.equal(readingClash('しゃかい', ['かい']), null);
  assert.equal(readingClash('ふじさん', ['富士山']), null);
  assert.equal(readingClash('ひまわりばたけ', ['ひまわり']), '読みが場の「ひまわり」と重なる');
  assert.equal(readingClash('', ['かい']), null);
  const flag = { no: 1, reading: 'ゆうき', paraphrase: false, compound: false, wordplay: false, uncommon: false, assassin: false, bystander: false, strength: [{ word: 'ゆうき', score: 3 }] };
  const c = [{ hint: '勇気', targets: ['ゆうき'] }];
  assert.equal(applyChecks(c, [flag], ['ゆうき']), null);
  assert.equal(c[0].problem, '読みが場の「ゆうき」と同じ');
});
