// 保証申請書メーカー：コアの自動テスト（node tests/hosho/hosho-core.test.mjs）
// 実際のお客様のPDFはリポジトリに置かない。読み取りは実物の見積書・図面から取り出した「行」の形をダミーの値で再現する。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import '../../js/hosho-core.js';

const C = globalThis.HoshoCore;
const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
let JSZip;
try { JSZip = require('jszip'); } catch (e) { console.log('jszip が無いので Excel のテストを飛ばします（npm i jszip）'); }

let pass = 0, fail = 0;
const ok = (cond, name, extra) => { if (cond) { pass++; console.log('  ✅ ' + name); } else { fail++; console.log('  ❌ ' + name + (extra ? '  → ' + extra : '')); } };
const eq = (a, b, name) => ok(JSON.stringify(a) === JSON.stringify(b), name, JSON.stringify(a) + ' ≠ ' + JSON.stringify(b));

console.log('■ 書類の判別');
eq(C.kind('確認申請書（建築物）\n【1.建築主】'), 'kakunin', '確認申請書');
eq(C.kind('御　見　積　書\n件名 テスト様邸'), 'mitsumori', '見積書（字間あり）');
eq(C.kind('工事名称 テスト 太郎様邸新築工事\n図面名称 立面図'), 'zumen', '建築確認図面');
eq(C.kind('請求書'), 'unknown', 'その他');

console.log('■ 確認申請書（第二号様式）');
const k = C.parseKakunin([
  '確認申請書（建築物） （第二面）', '【1.建築主】', '【イ.氏名のフリガナ】 テスト タロウ', '【ロ.氏 名】 試験 太郎',
  '【ハ.郵便番号】 350-0000', '【ニ.住 所】 埼玉県坂戸市テスト町1-2-3', '【1.地名地番】 埼玉県坂戸市テスト二丁目14番8',
]);
eq([k.name, k.addr, k.site, k.zip], ['試験 太郎', '埼玉県坂戸市テスト町1-2-3', '埼玉県坂戸市テスト二丁目14番8', '350-0000'], '氏名・住所・地名地番・郵便番号');

console.log('■ 見積書：ルーフィングの㎡（実物の行の形）');
const m1 = C.parseMitsumori(['件名 試験 太郎様邸 TEL/FAX 049-000-0000', '工事名 屋根工事 担当者 丸谷 宏伸', 'タディスセルフアーマー 114.41 ㎡ 1,350 154,454 片面粘着', '114.41 ㎡ 4,900 560,609']);
eq([m1.area, m1.person], [114.41, '丸谷 宏伸'], 'タディスセルフアーマー（品名に「ルーフィング」なし）');
const m2 = C.parseMitsumori(['アンダーがムロンK 77.12 ㎡ 1,400 107,968 ※ 片面粘着', 'ルーフィング値上がり分 77.12 ㎡ 200 15,424', 'ルーフィング値上り分 半額値引 1 式 -7,700']);
eq(m2.area, 77.12, 'アンダーがムロンK（ひらがな「が」）・値上がり分と値引きは除く');
const m3 = C.parseMitsumori(['タディスセルフ アーマー 92.9 ㎡ 1,350 125,415 片面粘着', 'ニューライナールーフィング 25.6 ㎡ 1,100 28,160', '118.5 ㎡ 4,900 580,650']);
eq([m3.area, m3.roofing.length], [118.5, 2], '2種類のルーフィングは合計（92.9＋25.6）');
const m4 = C.parseMitsumori(['IMAルーフコートSR 94.8 ㎡ 1,500 142,200 片面粘着']);
eq(m4.area, 94.8, 'IMAルーフコートSR');
const m5 = C.parseMitsumori(['改質アスファルトルーフィング １９３．６７ ㎡', '屋根 ３．５寸勾配']);
eq([m5.area, m5.pitch], [193.67, 35], '全角数字・3.5寸勾配 → 35');
const m6 = C.parseMitsumori(['勾配 2.5/10', 'ルーフィング 1,203.5 ㎡']);
eq([m6.area, m6.pitch], [1203.5, 25], '「勾配 2.5/10」・桁区切り');

console.log('■ 見積書：屋根材の行を優先（過去の提出分26件で確認した形）');
const b1 = C.parseMitsumori(['ルーフィング(ライナールーフ) 163.6 ㎡ 1,000 163,600', 'タディスセルフアーマー 26 ㎡ 1,350 35,100 片面粘着', '屋根工事 ビルトマテリアル デコルーフ', '187.1 ㎡ 5,000 935,500']);
eq([b1.area, b1.areaFrom, b1.roofingArea], [187.1, 'body', 189.6], 'ルーフィング合計（189.6）ではなく屋根材（187.1）＝提出済みの修正版と同じ');
const b2 = C.parseMitsumori(['IMAルーフコートSR 94.8 ㎡ 1,500 142,200 片面粘着', '屋根工事 ビルトマテリアル デコルーフ フ', '77.2 ㎡ 4,900 378,280', '17.6 ㎡ 5,400 95,040 １Fのみ裏張り']);
eq([b2.area, b2.body], [94.8, [77.2, 17.6]], '屋根材が2行（77.2＋17.6）は合計');
const b3 = C.parseMitsumori(['マスタールーフィング（ステープル部、防水テープ） 103 ㎡ 3,000 309,000', '103 ㎡ 4,900 504,700']);
eq(b3.area, 103, '単価3,000円のルーフィング（品名あり）は屋根材に数えない');
const b4 = C.parseMitsumori(['121 ㎡ 5,500 665,500 ６寸勾配割り増し']);
eq(b4.pitch, 60, '「６寸勾配割り増し」→ 60');

console.log('■ 施主名（個人・法人）');
eq(C.ownerFields('試験 太郎'), { owner: '試験 太郎様', koji: '試験 太郎様邸新築工事', key: '試験 太郎', corp: false }, '個人');
eq(C.ownerFields('テスト 株式会社 代表取締役 試験 太郎'), { owner: 'テスト株式会社 代表取締役 試験 太郎', koji: 'テスト株式会社様 新築工事', key: 'テスト株式会社', corp: true }, '法人（提出済みの申請書と同じ書き方）');
eq(C.fileName('テスト株式会社', false), '【保証申請書】　テスト株式会社様.xlsx', '法人のファイル名');
const kk = C.parseKakunin(['申請者氏名 試験 太郎 試験 花子', '【1.建築主】', '【ロ.氏 名】 試験 太郎', '【1.地名地番】 東京都テスト区七丁目283番3', '【2.住居表示】 東京都テスト区七丁目6-5']);
eq([kk.jukyo, kk.applicants], ['東京都テスト区七丁目6-5', '試験 太郎 試験 花子'], '住居表示・連名の申請者');

console.log('■ 図面：施主名と勾配の候補');
const pt = (s, x, y) => ({ s, x, y });
const z = C.parseZumen([
  { lines: ['工事名称 試験 太郎様・花子様邸新築工事', '図面名称 配置図', '建築地地番：埼玉県春日部市テスト一丁目 2387番 4'], points: [] },
  { lines: ['工事名称 試験 太郎様・花子様邸新築工事', '図面名称 立面図'], points: [pt('10', 100, 100), pt('2.5', 108, 110), pt('10', 300, 100), pt('1.5', 290, 112), pt('10', 500, 500), pt('4', 900, 900)] },
]);
eq([z.name, z.kojiRaw, z.site], ['試験 太郎', '試験 太郎様・花子様邸新築工事', '埼玉県春日部市テスト一丁目 2387番 4'], '施主名（連名は最初の方）・工事名・建築地');
eq(z.pitchCandidates, [1.5, 2.5], '立面図の勾配候補（「10」の近くの数字だけ）');
const z2 = C.parseZumen([{ lines: ['工事名称 試験 次郎様邸 新築工事', '平面図'], points: [pt('10', 1, 1), pt('3', 5, 5)] }]);
eq([z2.name, z2.pitchCandidates], ['試験 次郎', []], '立面図以外のページの「10」は拾わない');

console.log('■ 入力チェック・ファイル名');
const good = { site: 'a', owner: '試験 太郎様', area: 100, pitch: 35, start: { y: 2026, m: 12, d: 1 }, end: { y: 2026, m: 12, d: 5 }, writer: '丸谷　宏伸' };
eq(C.validate(good), [], '正常');
ok(C.validate({ ...good, start: { y: 2026, m: 12, d: 9 } }).some(e => /荷揚げ日/.test(e)), '荷揚げ日＞完了日はエラー');
ok(C.validate({ ...good, area: null, writer: '' })[0].includes('使用面積、記載者名'), '未入力の項目名');
ok(C.validate({ ...good, pitch: 3.5 }).some(e => /勾配/.test(e)), '勾配に「寸」のまま入れた（3.5）はエラー');
eq(C.fileName('試験 太郎', false), '【保証申請書】　試験太郎様邸.xlsx', 'ファイル名');
eq(C.fileName('試験 太郎様', true), '【保証申請書】　試験太郎様邸（角印）.xlsx', 'ファイル名（角印）');

if (JSZip) {
  console.log('■ Excel への書き込み');
  const tpl = fs.readFileSync(path.join(here, '../../assets/hosho/hosho-template.xlsx'));
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
  const d = { site: '埼玉県坂戸市テスト二丁目14番8', koji: '試験 太郎様邸新築工事', addr: '埼玉県坂戸市テスト町1-2-3', owner: '試験 太郎様',
    area: 114.41, pitch: 25, start: { y: 2026, m: 11, d: 20 }, end: { y: 2026, m: 12, d: 3 }, writer: '丸谷　宏伸', housing: '横葺', stamp: true, noYellow: true };
  const out = await C.fillXlsx(JSZip, tpl, d, png);
  const z = await JSZip.loadAsync(out);
  const s = await z.file('xl/worksheets/sheet1.xml').async('string');
  const cell = r => { const m = s.match(new RegExp('<c r="' + r + '"[^>]*?(?:/>|>([\\s\\S]*?)</c>)')); return m ? (m[1] || '').replace(/<[^>]+>/g, '') : null; };
  eq(['H6', 'H7', 'H9', 'H10'].map(cell), [d.site, d.koji, d.addr, d.owner], '①② 施工場所・工事名・施主住所・氏名');
  eq(['I25', 'I28'].map(cell), ['114.41', '25'], '⑤ 使用面積・勾配（数値）');
  eq(['F33', 'I33', 'L33', 'T33', 'W33', 'Z33'].map(cell), ['2026', '11', '20', '2026', '12', '3'], '⑧⑨ 施工期間');
  eq(cell('AL11'), ' 丸谷　宏伸', '⑫ 記載者名');
  ok(/<c r="I25" s="29"><v>/.test(s), '書式（s=）はそのまま');
  const dx = await z.file('xl/drawings/drawing1.xml').async('string');
  ok(/<xdr:from><xdr:col>4<\/xdr:col><xdr:colOff>\d+<\/xdr:colOff><xdr:row>21<\/xdr:row>(?:(?!<\/xdr:twoCellAnchor>)[\s\S])*?name="楕円 2"/.test(dx), '施工方式の○（楕円 2）を横葺へ移動');
  eq((dx.match(/name="楕円 \d"/g) || []).length, 5, '○（楕円）5つは消えていない');
  ok(/name="角印"/.test(dx) && !!z.file('xl/media/kakuin.png'), '角印の画像を追加');
  ok(/Extension="png"/.test(await z.file('[Content_Types].xml').async('string')), 'Content_Types に png');
  ok(/rIdStamp/.test(await z.file('xl/drawings/_rels/drawing1.xml.rels').async('string')), 'drawing の rels に角印');
  ok(!/FFFFFF00/.test(await z.file('xl/styles.xml').async('string')), '入力欄の黄色を消す');
  const s2 = await z.file('xl/worksheets/sheet1.xml').async('string');
  ok(/<pageSetup [^>]*paperSize="8"[^>]*orientation="landscape"/.test(s2), '印刷：A3 横');
  ok(/_xlnm\.Print_Area[^>]*>'保証申請書'!\$A\$1:\$BG\$36</.test(await z.file('xl/workbook.xml').async('string')), '印刷範囲 A1:BG36');
  const out2 = await JSZip.loadAsync(await C.fillXlsx(JSZip, tpl, { ...d, stamp: false, noYellow: false, housing: '立平葺' }, null));
  ok(!out2.file('xl/media/kakuin.png') && /FFFFFF00/.test(await out2.file('xl/styles.xml').async('string')), '角印なし・黄色あり');
  let threw = false; try { await C.fillXlsx(JSZip, tpl, d, null); } catch (e) { threw = /角印/.test(e.message); }
  ok(threw, '角印ありで画像が無いときはエラー（角印なしの申請書を角印ありの名前で出さない）');
}

console.log(`\n${pass} 合格 / ${fail} 不合格`);
process.exit(fail ? 1 : 0);
