/**
 * 名刺データベース（Googleスプレッドシート）の受け口
 *
 * 名刺読み取りツール（meishi-tool）の「スプレッドシートへ送る」から届いた名刺を、
 * 「名刺一覧」シートに書き込みます。同じ名刺（同じID）は同じ行を上書きします。
 *
 * 使い方
 *   1. スプレッドシート「名刺データベース」を開き、拡張機能 → Apps Script を開く
 *   2. このファイルの中身をすべて貼り付け、下の SECRET を自分だけの合言葉に変えて保存
 *   3. デプロイ → 新しいデプロイ → 種類「ウェブアプリ」
 *      次のユーザーとして実行: 自分 ／ アクセスできるユーザー: 全員
 *   4. 表示された「ウェブアプリのURL（…/exec）」と合言葉を、ツールの「スプレッドシート連携」に入れる
 *
 * 書き込みのルール
 *   - 名刺の項目（氏名・会社名・電話・メモなど）は、送るたびにツールの内容で上書きします
 *   - 分類の項目（ジャンル・関係性・重要度・興味タグ・次のアクション・次回連絡日）は、
 *     ツール側で変えたときだけ上書きします。スプレッドシートで直した分類は残ります
 *   - ジャンルが空欄なら、「分類リスト」シートのキーワードで会社名・部署・役職から推定して入れます
 *   - 写真とお礼メールの本文は届きません。ツールで削除しても、ここの行は消えません
 */

// ここを自分だけの合言葉（8文字以上）に変えてください。ツールに入れるものと同じにします
var SECRET = 'ここを合言葉に変える';

var SHEET_NAME = '名刺一覧';
var LIST_SHEET_NAME = '分類リスト';

// ツールの項目名 → スプレッドシートの見出し
var CARD_MAP = {
  name: '氏名', company: '会社名', department: '部署', title: '役職',
  metDate: '名刺交換日', eventName: '交流会名', memo: '会話メモ',
  phone: '電話番号', mobile: '携帯電話番号', email: 'メールアドレス',
  address: '住所', building: '建物名', url: 'URL'
};
var CLASS_MAP = {
  genre: 'ジャンル', relation: '関係性', priority: '重要度', tags: '興味・タグ',
  nextAction: '次のアクション', nextDate: '次回連絡日'
};
var DATE_KEYS = { metDate: true, nextDate: true };
var H_ID = 'ID', H_SOURCE = '分類の出どころ', H_MAIL = 'お礼メール', H_CREATED = '登録日時', H_UPDATED = '更新日時', H_GENRE = 'ジャンル';

function doGet() {
  return json_({ ok: true, app: 'meishi-sheet' });
}

function doPost(e) {
  var data;
  try {
    data = JSON.parse(e && e.postData ? e.postData.contents : '');
  } catch (err) {
    return json_({ ok: false, error: '送られてきたデータが読めません' });
  }
  if (!data || data.kind !== 'meishi-to-sheet') return json_({ ok: false, error: '名刺ツールからのデータではありません' });
  if (!SECRET || SECRET === 'ここを合言葉に変える' || String(SECRET).length < 8) {
    return json_({ ok: false, error: '受け口のコードの合言葉（SECRET）がまだ設定されていません' });
  }
  if (data.key !== SECRET) return json_({ ok: false, error: '合言葉が違います' });
  var cards = Array.isArray(data.cards) ? data.cards : [];
  if (cards.length > 200) return json_({ ok: false, error: '一度に送れるのは200件までです' });

  var lock = LockService.getDocumentLock();
  if (!lock.tryLock(30000)) return json_({ ok: false, error: '混み合っています。少し待ってからもう一度送ってください' });
  try {
    var result = upsertCards_(cards);
    result.ok = true;
    return json_(result);
  } catch (err) {
    return json_({ ok: false, error: 'スプレッドシートに書き込めませんでした：' + (err && err.message ? err.message : err) });
  } finally {
    lock.releaseLock();
  }
}

function upsertCards_(cards) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) throw new Error('「' + SHEET_NAME + '」シートが見つかりません');
  var tz = ss.getSpreadsheetTimeZone();
  var lastCol = sheet.getLastColumn();
  var headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  var col = {};
  headers.forEach(function (h, i) { if (h) col[h] = i; });
  if (!(H_ID in col)) throw new Error('「' + H_ID + '」の列が見つかりません');

  // IDの列から、すでにある行を探す
  var lastRow = Math.max(sheet.getLastRow(), 1);
  var idValues = lastRow > 1 ? sheet.getRange(2, col[H_ID] + 1, lastRow - 1, 1).getValues() : [];
  var rowOf = {};
  idValues.forEach(function (r, i) { if (r[0]) rowOf[String(r[0])] = i + 2; });
  var nextRow = lastRow + 1;
  // 新しい名刺は、いま使っている最後の行の次に足す
  var keywords = loadKeywords_(ss);
  var added = 0, updated = 0, skipped = 0;

  cards.forEach(function (c) {
    var id = String(c && c.id || '');
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(id)) { skipped++; return; }
    var rowNo = rowOf[id];
    var isNew = !rowNo;
    if (isNew) {
      rowNo = nextRow++;
      if (rowNo > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), 100);
      rowOf[id] = rowNo;
    }
    var range = sheet.getRange(rowNo, 1, 1, lastCol);
    var row = isNew ? headers.map(function () { return ''; }) : range.getValues()[0];
    var formulas = isNew ? null : range.getFormulas()[0];
    if (formulas) formulas.forEach(function (f, i) { if (f) row[i] = f; });
    function put(header, value) { if (header in col) row[col[header]] = value; }
    function get(header) { return header in col ? row[col[header]] : ''; }

    Object.keys(CARD_MAP).forEach(function (k) {
      put(CARD_MAP[k], DATE_KEYS[k] ? dateText_(c[k]) : safeText_(c[k]));
    });
    var cls = c.cls && typeof c.cls === 'object' ? c.cls : {};
    Object.keys(CLASS_MAP).forEach(function (k) {
      if (!(k in cls)) return;
      put(CLASS_MAP[k], DATE_KEYS[k] ? dateText_(cls[k]) : safeText_(cls[k]));
      if (k === 'genre') put(H_SOURCE, cls[k] ? 'ツールで入力' : '');
    });
    if (!String(get(H_GENRE)).trim()) {
      var guess = guessGenre_(keywords, [c.company, c.department, c.title].join(' '));
      if (guess) {
        put(H_GENRE, guess.genre);
        put(H_SOURCE, '自動推定（キーワード: ' + guess.word + '）');
      }
    }
    put(H_MAIL, c.mailOpenedAt ? Utilities.formatDate(new Date(Number(c.mailOpenedAt)), tz, 'yyyy/MM/dd HH:mm') + ' 下書き済み' : '');
    put(H_CREATED, c.createdAt ? Utilities.formatDate(new Date(Number(c.createdAt)), tz, 'yyyy/MM/dd HH:mm') : get(H_CREATED));
    put(H_UPDATED, c.updatedAt ? Utilities.formatDate(new Date(Number(c.updatedAt)), tz, 'yyyy/MM/dd HH:mm') : get(H_UPDATED));
    put(H_ID, id);
    range.setValues([row]);
    if (isNew) added++; else updated++;
  });
  return { added: added, updated: updated, skipped: skipped };
}

// 「=」「+」「-」「@」で始まる文字は、数式と取り違えないよう先頭に ' を付ける
function safeText_(v) {
  var s = v == null ? '' : String(v);
  if (s.length > 5000) s = s.slice(0, 5000);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

// ツールの日付（2026-12-20）を、スプレッドシートが日付として読める形（2026/12/20）にする
function dateText_(v) {
  var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || ''));
  return m ? m[1] + '/' + m[2] + '/' + m[3] : safeText_(v);
}

// 「分類リスト」シートの E 列（ジャンル）と F 列（カンマ区切りのキーワード）を読む
function loadKeywords_(ss) {
  var sheet = ss.getSheetByName(LIST_SHEET_NAME);
  if (!sheet || sheet.getLastRow() < 2) return [];
  return sheet.getRange(2, 5, sheet.getLastRow() - 1, 2).getValues()
    .filter(function (r) { return r[0] && r[1]; })
    .map(function (r) {
      return { genre: String(r[0]).trim(), words: String(r[1]).split(/[,、，]/).map(function (w) { return w.trim(); }).filter(String) };
    });
}

// 会社名・部署・役職にキーワードが入っていたら、そのジャンルを返す（上の行から順に調べる）
function guessGenre_(keywords, text) {
  var t = String(text || '');
  if (!t.trim()) return null;
  for (var i = 0; i < keywords.length; i++) {
    for (var j = 0; j < keywords[i].words.length; j++) {
      var w = keywords[i].words[j];
      var hit;
      if (/^[A-Za-z0-9]+$/.test(w)) {
        // 英字のキーワードは、前後が英字でないときだけ当てはめる（「IT」が「SMITH」に当たらないように）
        hit = new RegExp('(^|[^A-Za-z])' + w + '($|[^A-Za-z])', 'i').test(t);
      } else {
        hit = t.indexOf(w) !== -1;
      }
      if (hit) return { genre: keywords[i].genre, word: w };
    }
  }
  return null;
}

// スプレッドシートでジャンルを直したら、「分類の出どころ」を「手入力」にする
function onEdit(e) {
  try {
    var sheet = e.range.getSheet();
    if (sheet.getName() !== SHEET_NAME || e.range.getRow() < 2) return;
    var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
    var genreCol = headers.indexOf(H_GENRE) + 1, sourceCol = headers.indexOf(H_SOURCE) + 1;
    if (!genreCol || !sourceCol) return;
    if (e.range.getColumn() > genreCol || e.range.getLastColumn() < genreCol) return;
    for (var r = e.range.getRow(); r <= e.range.getLastRow(); r++) {
      var v = sheet.getRange(r, genreCol).getValue();
      sheet.getRange(r, sourceCol).setValue(v ? '手入力' : '');
    }
  } catch (err) { /* 編集の邪魔をしない */ }
}

function onOpen() {
  SpreadsheetApp.getUi().createMenu('名刺')
    .addItem('空欄のジャンルを自動推定する', 'fillEmptyGenres')
    .addToUi();
}

// メニューから：ジャンルが空欄の行を、キーワードで推定して埋める
function fillEmptyGenres() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME);
  var lastRow = sheet.getLastRow();
  if (lastRow < 2) { SpreadsheetApp.getUi().alert('名刺がまだありません'); return; }
  var headers = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(String);
  var c = function (h) { return headers.indexOf(h); };
  var values = sheet.getRange(2, 1, lastRow - 1, headers.length).getValues();
  var keywords = loadKeywords_(ss);
  var count = 0;
  values.forEach(function (row, i) {
    if (String(row[c(H_GENRE)]).trim()) return;
    var guess = guessGenre_(keywords, [row[c('会社名')], row[c('部署')], row[c('役職')]].join(' '));
    if (!guess) return;
    sheet.getRange(i + 2, c(H_GENRE) + 1).setValue(guess.genre);
    sheet.getRange(i + 2, c(H_SOURCE) + 1).setValue('自動推定（キーワード: ' + guess.word + '）');
    count++;
  });
  SpreadsheetApp.getUi().alert(count + ' 人のジャンルを推定して入れました。「分類の出どころ」が「自動推定」の行は、合っているか見て直してください。');
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
