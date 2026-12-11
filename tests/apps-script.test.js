// apps-script/Code.gs（スプレッドシートの受け口）を、作り物のスプレッドシートの上で動かして確かめる
// 実行: node tests/apps-script.test.js
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const HEADERS = ['氏名', '会社名', '部署', '役職', 'ジャンル', '関係性', '重要度', '興味・タグ', '次のアクション', '次回連絡日', '名刺交換日', '交流会名', '会話メモ',
  '電話番号', '携帯電話番号', 'メールアドレス', '住所', '建物名', 'URL', 'お礼メール', '分類の出どころ', '登録日時', '更新日時', 'ID'];
const KEYWORDS = [
  ['IT・Web・AI', 'IT,AI,DX,Web,ウェブ,システム,ソフト,デジタル'],
  ['製造・メーカー', '製作所,製造,工業'],
  ['士業・コンサル', '税理士,会計,コンサル'],
  ['金融・保険', '銀行,保険,FP'],
  ['行政・団体・NPO', 'NPO,一般社団,協会']
];

function makeSheet(name, rows, maxRows) {
  const data = rows.map(function (r) { return r.slice(); });
  const sheet = {
    name: name, data: data, maxRows: maxRows || 1000,
    getName: function () { return name; },
    getLastRow: function () { let n = 0; data.forEach(function (r, i) { if (r.some(function (v) { return v !== ''; })) n = i + 1; }); return n; },
    getLastColumn: function () { return Math.max.apply(null, data.map(function (r) { return r.length; })); },
    getMaxRows: function () { return sheet.maxRows; },
    insertRowsAfter: function (after, n) { sheet.maxRows += n; },
    getRange: function (row, col, nRows, nCols) {
      nRows = nRows || 1; nCols = nCols || 1;
      function cell(r, c) { while (data.length < r) data.push([]); const line = data[r - 1]; while (line.length < c) line.push(''); return line; }
      return {
        getRow: function () { return row; }, getColumn: function () { return col; },
        getLastRow: function () { return row + nRows - 1; }, getLastColumn: function () { return col + nCols - 1; },
        getSheet: function () { return sheet; },
        getValues: function () { const out = []; for (let r = 0; r < nRows; r++) { const line = []; for (let c = 0; c < nCols; c++) line.push(cell(row + r, col + c)[col + c - 1]); out.push(line); } return out; },
        getFormulas: function () { return this.getValues().map(function (l) { return l.map(function (v) { return /^=/.test(String(v)) ? v : ''; }); }); },
        getValue: function () { return this.getValues()[0][0]; },
        setValues: function (vals) { vals.forEach(function (l, r) { l.forEach(function (v, c) { cell(row + r, col + c)[col + c - 1] = v; }); }); },
        setValue: function (v) { this.setValues([[v]]); }
      };
    }
  };
  return sheet;
}

function load(secret) {
  const src = fs.readFileSync(path.join(__dirname, '..', 'apps-script', 'Code.gs'), 'utf8')
    .replace("var SECRET = 'ここを合言葉に変える';", "var SECRET = " + JSON.stringify(secret) + ";");
  const main = makeSheet('名刺一覧', [HEADERS]);
  const list = makeSheet('分類リスト', [['ジャンル', '関係性', '重要度', '', 'ジャンル（自動推定用）', 'キーワード']].concat(KEYWORDS.map(function (k) { return ['', '', '', ''].concat(k); })));
  const ss = { getSheetByName: function (n) { return n === '名刺一覧' ? main : n === '分類リスト' ? list : null; }, getSpreadsheetTimeZone: function () { return 'Asia/Tokyo'; } };
  const ctx = {
    SpreadsheetApp: { getActiveSpreadsheet: function () { return ss; } },
    LockService: { getDocumentLock: function () { return { tryLock: function () { return true; }, releaseLock: function () {} }; } },
    Utilities: { formatDate: function (d) { return 'T' + d.getTime(); } },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: function (t) { return { text: t, setMimeType: function () { return this; } }; } }
  };
  vm.createContext(ctx);
  vm.runInContext(src, ctx, { filename: 'Code.gs' });
  return {
    main: main,
    post: function (body) { return JSON.parse(ctx.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).text); },
    ctx: ctx
  };
}
function row(env, id) { const i = HEADERS.indexOf('ID'); const r = env.main.data.filter(function (l) { return l[i] === id; })[0]; const o = {}; HEADERS.forEach(function (h, k) { o[h] = r ? (r[k] === undefined ? '' : r[k]) : null; }); return o; }
function card(id, extra) { return Object.assign({ id: id, name: '名前' + id, company: '', department: '', title: '', phone: '', mobile: '', email: '', address: '', building: '', url: '', metDate: '', eventName: '', memo: '', createdAt: 1, updatedAt: 2, mailOpenedAt: 0, cls: {} }, extra); }

const KEY = 'abcd1234efgh';
const cases = [];
function check(name, actual, expected) { cases.push({ name: name, ok: JSON.stringify(actual) === JSON.stringify(expected), actual: actual, expected: expected }); }

(function () {
  // 合言葉
  let env = load('ここを合言葉に変える');
  check('合言葉が未設定なら受け付けない', env.post({ kind: 'meishi-to-sheet', key: 'ここを合言葉に変える', cards: [] }).ok, false);
  env = load(KEY);
  check('合言葉が違えば受け付けない', env.post({ kind: 'meishi-to-sheet', key: 'wrong', cards: [card('c_1')] }), { ok: false, error: '合言葉が違います' });
  check('違う種類のデータは受け付けない', env.post({ kind: 'other', key: KEY, cards: [] }).ok, false);
  check('壊れたデータは受け付けない', env.post('{not json').ok, false);
  check('接続確認（0件）', env.post({ kind: 'meishi-to-sheet', key: KEY, cards: [] }), { added: 0, updated: 0, skipped: 0, ok: true });

  // 新規
  let r = env.post({ kind: 'meishi-to-sheet', key: KEY, cards: [
    card('c_1', { company: '株式会社AIラボ', phone: '03-1111-2222', metDate: '2026-12-01', memo: '=HYPERLINK("x")' }),
    card('c_2', { company: '山田税理士事務所', cls: { genre: '金融・保険', relation: '見込み客', nextDate: '2026-12-20' } }),
    card('c_3', { company: 'SMITH商店' }),
    card('bad id!', {})
  ] });
  check('新規3件・不正なID1件', r, { added: 3, updated: 0, skipped: 1, ok: true });
  let a = row(env, 'c_1');
  check('名刺の項目と自動推定', [a['会社名'], a['電話番号'], a['名刺交換日'], a['会話メモ'], a['ジャンル'], a['分類の出どころ']],
    ['株式会社AIラボ', '03-1111-2222', '2026/12/01', "'=HYPERLINK(\"x\")", 'IT・Web・AI', '自動推定（キーワード: AI）']);
  let b = row(env, 'c_2');
  check('ツールで入れた分類はそのまま（自動推定しない）', [b['ジャンル'], b['関係性'], b['次回連絡日'], b['分類の出どころ']], ['金融・保険', '見込み客', '2026/12/20', 'ツールで入力']);
  check('英字のキーワードは単語の一部には当てない（SMITH に IT を当てない）', row(env, 'c_3')['ジャンル'], '');

  // スプレッドシートで分類を直したあと、ツールから名刺だけ更新
  const gi = HEADERS.indexOf('ジャンル'), ri = HEADERS.indexOf('関係性'), si = HEADERS.indexOf('分類の出どころ');
  const line2 = env.main.data.filter(function (l) { return l[HEADERS.indexOf('ID')] === 'c_2'; })[0];
  line2[gi] = '士業・コンサル'; line2[si] = '手入力'; line2[ri] = '協業・パートナー候補';
  r = env.post({ kind: 'meishi-to-sheet', key: KEY, cards: [card('c_2', { company: '山田税理士事務所', memo: '更新', updatedAt: 5, cls: {} })] });
  b = row(env, 'c_2');
  check('名刺だけの更新では、スプレッドシートで直した分類を残す', [r.updated, b['会話メモ'], b['ジャンル'], b['関係性'], b['分類の出どころ']], [1, '更新', '士業・コンサル', '協業・パートナー候補', '手入力']);
  r = env.post({ kind: 'meishi-to-sheet', key: KEY, cards: [card('c_2', { company: '山田税理士事務所', cls: { relation: '取引先・仕入れ先' } })] });
  b = row(env, 'c_2');
  check('ツールで変えた分類だけ上書き', [b['ジャンル'], b['関係性']], ['士業・コンサル', '取引先・仕入れ先']);
  check('行は増えない', env.main.getLastRow(), 4);

  // お礼メールと日時
  r = env.post({ kind: 'meishi-to-sheet', key: KEY, cards: [card('c_3', { mailOpenedAt: 1000, createdAt: 10, updatedAt: 20 })] });
  const c3 = row(env, 'c_3');
  check('お礼メール・登録日時・更新日時', [c3['お礼メール'], c3['登録日時'], c3['更新日時']], ['T1000 下書き済み', 'T10', 'T20']);

  // メニューからの一括推定
  const ci = HEADERS.indexOf('会社名');
  env.main.data.filter(function (l) { return l[HEADERS.indexOf('ID')] === 'c_3'; })[0][ci] = 'NPO法人みらい';
  env.ctx.SpreadsheetApp.getUi = function () { return { alert: function () {} }; };
  env.ctx.fillEmptyGenres();
  check('空欄のジャンルを一括で推定', [row(env, 'c_3')['ジャンル'], row(env, 'c_1')['ジャンル']], ['行政・団体・NPO', 'IT・Web・AI']);

  // ジャンルを手で直すと出どころが「手入力」に
  const sheet = env.main;
  const line1No = 2;
  sheet.data[line1No - 1][gi] = '製造・メーカー';
  env.ctx.onEdit({ range: sheet.getRange(line1No, gi + 1) });
  check('ジャンルを手で直すと出どころが手入力になる', row(env, 'c_1')['分類の出どころ'], '手入力');
})();

let ng = 0;
cases.forEach(function (c) {
  console.log((c.ok ? '  [OK] ' : '  [NG] ') + c.name);
  if (!c.ok) { ng++; console.log('        結果: ' + JSON.stringify(c.actual)); console.log('        期待: ' + JSON.stringify(c.expected)); }
});
console.log('\n' + cases.length + ' 件中 ' + (cases.length - ng) + ' 件 OK、' + ng + ' 件 NG');
process.exit(ng ? 1 : 0);
