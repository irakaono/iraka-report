/* 甍AI 保証申請書メーカー — コア（PDF の文字読み取り＋Excel 様式への書き込み）
 * 画面（hosho.html）とテスト（tests/hosho/）の両方から使う。ブラウザでも Node でも動く。
 *
 * 試作版（Claude のページ）の core.js からの変更点
 *  - 見積書：ルーフィングの行を「全部足す」（2種類に分かれる見積書がある）。
 *            品名に「ルーフィング」が無い行（タディスセルフアーマー／アンダーガムロンK／IMAルーフコートSR 等）も拾う。
 *            値上がり分・値引きの行は除く。内訳を返す。
 *  - 図面（建築確認図面のPDF）を判別：工事名称から施主名・工事名、立面図から勾配の候補（寸）を拾う。
 *            勾配が複数あるとき（主屋根と下屋）は自動で入れず、候補として出す。
 *  - 確認申請書の読み取りは試作版のまま（実物で検証済み）。
 *  - Excel 書き込みは試作版のまま（JSZip で XML を直接置換。ExcelJS は図形が消えるので使わない）。
 */
(function (root, factory) {
  const Core = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = Core;
  else root.HoshoCore = Core;
})(typeof globalThis !== 'undefined' ? globalThis : self, function () {
  'use strict';

  const z2h = s => String(s).replace(/[０-９．，－／]/g, c => ({ '．': '.', '，': ',', '－': '-', '／': '/' }[c] || String.fromCharCode(c.charCodeAt(0) - 0xFEE0)));
  const clean = s => String(s || '').replace(/\s+/g, ' ').trim();
  const round2 = n => Math.round(n * 100) / 100;

  // ---- PDF の文字 → 行 ----
  // pdf.js の textContent.items（1ページ分）から、y 座標が近い文字を1行にまとめる
  function linesFromItems(items) {
    const rows = [];
    for (const it of items) {
      if (!it.str || !it.str.trim()) continue;
      const y = it.transform[5], x = it.transform[4];
      let r = rows.find(r => Math.abs(r.y - y) < 3);
      if (!r) { r = { y, parts: [] }; rows.push(r); }
      r.parts.push({ x, s: it.str });
    }
    rows.sort((a, b) => b.y - a.y);
    return rows.map(r => r.parts.sort((a, b) => a.x - b.x).map(p => p.s).join(' ').replace(/\s+/g, ' ').trim());
  }

  // 1文字列ずつの位置（勾配の「10」の近くの数字を探すのに使う）
  function pointsFromItems(items) {
    return items.filter(it => it.str && it.str.trim()).map(it => ({ s: it.str.trim(), x: it.transform[4], y: it.transform[5] }));
  }

  // ---- 書類の判別 ----
  function kind(text) {
    if (/確認申請書/.test(text) && /建築主/.test(text)) return 'kakunin';
    if (/見\s*積\s*書/.test(text)) return 'mitsumori';
    if (/工事名称/.test(text) && /(立面図|配置図|平面図|仕様書|仕上表)/.test(text)) return 'zumen';
    return 'unknown';
  }

  // ---- 確認申請書（第二号様式）----
  function parseKakunin(lines) {
    const out = {};
    const i0 = lines.findIndex(l => /【\s*1\s*\.\s*建築主\s*】/.test(l));
    const seg = i0 >= 0 ? lines.slice(i0, i0 + 12) : lines;
    for (const l of seg) {
      let m;
      if (!out.name && (m = l.match(/【\s*ロ\s*\.\s*氏\s*名\s*】\s*(.+)/))) out.name = clean(m[1]);
      if (!out.addr && (m = l.match(/【\s*ニ\s*\.\s*住\s*所\s*】\s*(.+)/))) out.addr = clean(m[1]);
      if (!out.zip && (m = l.match(/【\s*ハ\s*\.\s*郵便番号\s*】\s*([\d-]+)/))) out.zip = m[1];
    }
    for (const l of lines) {
      let m;
      if (!out.site && (m = l.match(/【\s*1\s*\.\s*地名地番\s*】\s*(.+)/))) out.site = clean(m[1]);
      if (!out.jukyo && (m = l.match(/【\s*2\s*\.\s*住居表示\s*】\s*(.+)/))) out.jukyo = clean(m[1]);
      if (!out.applicants && (m = l.match(/^申請者氏名\s+(.+)/))) out.applicants = clean(m[1]);
      if (!out.use && (m = l.match(/【\s*8\s*\.\s*主要用途\s*】.*?[）)]\s*(.+)/))) out.use = clean(m[1]);
      if (!out.zone && (m = l.match(/【\s*ロ\s*\.\s*用途地域等\s*】\s*[（(]\s*([^）)]+?)\s*[）)]/))) out.zone = clean(m[1]);
      if (!out.roof && (m = l.match(/【\s*13\s*\.\s*屋根\s*】\s*(.+)/))) out.roof = clean(m[1]);
    }
    return out;
  }

  // ---- 甍の見積書 ----
  // ルーフィング（下葺材）の行：品名に下記のどれかを含み、値上がり分・値引きではない行
  const ROOFING_RE = /ルーフィング|ルーフコート|タディス|セルフ\s*アーマー|[ガが]ムロン|ゴムアス|改質アスファルト|ライナー\s*ルーフ|下葺/;
  const ROOFING_EXCLUDE_RE = /値上|値引|値下|割引|撤去|処分/;

  function parseMitsumori(lines) {
    const out = { roofing: [] };
    for (const l of lines) {
      const t = z2h(l);
      let m;
      if (ROOFING_RE.test(t) && !ROOFING_EXCLUDE_RE.test(t) && (m = t.match(/([\d,]+(?:\.\d+)?)\s*(?:㎡|m2|ｍ2)/))) {
        const label = clean(t.slice(0, m.index)).replace(/\s*\d[\d,.]*$/, '');
        out.roofing.push({ label: label || 'ルーフィング', area: parseFloat(m[1].replace(/,/g, '')) });
      }
      if (out.pitch == null && (m = t.match(/(\d+(?:\.\d+)?)\s*寸\s*勾配/))) out.pitch = Math.round(parseFloat(m[1]) * 10);
      if (out.pitch == null && (m = t.match(/勾配\s*(\d+(?:\.\d+)?)\s*\/\s*10\b/))) out.pitch = Math.round(parseFloat(m[1]) * 10);
      if (!out.person && (m = t.match(/担当者\s*(\S+\s*\S+)/))) out.person = clean(m[1]).replace(/\s*携帯.*$/, '');
      if (!out.kenmei && (m = t.match(/件名\s*(.+?様邸)/))) out.kenmei = clean(m[1]);
    }
    // 屋根材（デコルーフ等）の行：品名が別の行にあり、数量の行は「187.1 ㎡ 5,000 935,500」の形。単価2,000円以上
    out.body = [];
    for (const l of lines) {
      const t = z2h(l).trim(); let m;
      if ((m = t.match(/^([\d,]+(?:\.\d+)?)\s*(?:㎡|m2)\s+([\d,]+)\s+[\d,]+/)) && parseFloat(m[2].replace(/,/g, '')) >= 2000)
        out.body.push(parseFloat(m[1].replace(/,/g, '')));
    }
    if (out.roofing.length) out.roofingArea = round2(out.roofing.reduce((a, r) => a + r.area, 0));
    if (out.body.length) out.bodyArea = round2(out.body.reduce((a, b) => a + b, 0));
    // 使用面積＝屋根材の㎡（過去の提出分26件と一致）。屋根材の行が無いときはルーフィングの合計
    out.area = out.bodyArea != null ? out.bodyArea : out.roofingArea;
    out.areaFrom = out.bodyArea != null ? 'body' : (out.roofingArea != null ? 'roofing' : null);
    return out;
  }

  // ---- 建築確認図面（WITHDOM の図面セット）----
  // 工事名称 → 施主名・工事名、立面図 → 勾配の候補（寸）
  function parseZumen(pages) {
    // pages: [{ lines: [...], points: [...] }]
    const out = { pitchCandidates: [] };
    const allLines = pages.flatMap(p => p.lines);
    for (const l of allLines) {
      let m;
      if (!out.kojiRaw && (m = l.match(/工事名称\s*(.+?様邸)\s*(新築工事|新築|工事)?/))) {
        out.kojiRaw = clean(m[1]) + (m[2] ? clean(m[2]) : '');
        const first = clean(m[1]).split(/様/)[0];             // 「試験 太郎様・花子様邸」→「試験 太郎」
        out.name = clean(first);
      }
      if (!out.site && (m = z2h(l).match(/(?:建築地|地名地番)\s*(?:地番)?\s*[:：]\s*(.+)/))) out.site = clean(m[1]);
    }
    const set = new Set();
    for (const p of pages) {
      const text = p.lines.join('\n');
      if (!/立面図/.test(text)) continue;
      for (const v of pitchFromPoints(p.points)) set.add(v);
    }
    out.pitchCandidates = [...set].sort((a, b) => a - b);       // 寸（例 2.5）
    return out;
  }

  // 立面図の勾配記号：「10」の文字の近く（50pt 以内）にある 0.5〜12 の数字を寸として拾う
  function pitchFromPoints(points) {
    const res = [];
    const nums = points.map(p => ({ v: Number(z2h(p.s)), x: p.x, y: p.y })).filter(p => isFinite(p.v));
    for (const t of nums.filter(p => p.v === 10)) {
      let best = null;
      for (const o of nums) {
        if (o === t || o.v === 10 || o.v < 0.5 || o.v > 12) continue;
        const d = Math.hypot(o.x - t.x, o.y - t.y);
        if (d <= 50 && (!best || d < best.d)) best = { v: o.v, d };
      }
      if (best) res.push(best.v);
    }
    return res;
  }

  // ---- Excel（保証申請書.xlsx）への書き込み ----
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  function setCell(xml, ref, val) {
    const re = new RegExp('<c r="' + ref + '"([^>]*?)(?:/>|>[\\s\\S]*?</c>)');
    const m = xml.match(re);
    if (!m) throw new Error('cell ' + ref + ' not found');
    const attrs = m[1].replace(/\s+t="[^"]*"/, '');
    let cell;
    if (val === '' || val == null) cell = '<c r="' + ref + '"' + attrs + '/>';
    else if (typeof val === 'number') cell = '<c r="' + ref + '"' + attrs + '><v>' + val + '</v></c>';
    else cell = '<c r="' + ref + '"' + attrs + ' t="inlineStr"><is><t xml:space="preserve">' + esc(val) + '</t></is></c>';
    return xml.replace(re, cell);
  }

  // 「楕円 2」＝施工方式の○。アンカー（from col,row → to col,row、0始まり）
  const HOUSING = {
    '立平葺': [7, 21, 10, 22],
    '横葺': [4, 21, 7, 22],
    '瓦棒葺': [4, 22, 7, 23],
  };
  function moveEllipse(dxml, name, c1, r1, c2, r2) {
    const re = new RegExp('(<xdr:twoCellAnchor>\\s*<xdr:from><xdr:col>)(\\d+)(</xdr:col><xdr:colOff>\\d+</xdr:colOff><xdr:row>)(\\d+)(</xdr:row><xdr:rowOff>\\d+</xdr:rowOff></xdr:from><xdr:to><xdr:col>)(\\d+)(</xdr:col><xdr:colOff>\\d+</xdr:colOff><xdr:row>)(\\d+)(</xdr:row>(?:(?!</xdr:twoCellAnchor>)[\\s\\S])*?name="' + name + '")');
    if (!re.test(dxml)) throw new Error('図形「' + name + '」が様式に見つかりません');
    return dxml.replace(re, (all, a, _c1, b, _r1, c, _c2, d, _r2, e) => a + c1 + b + r1 + c + c2 + d + r2 + e);
  }

  function stampAnchor() {
    // ⑫申請者 社名欄の「印」(BD10) に重ねる。印刷倍率86%で実寸約21mm
    const sz = 880000;
    return '<xdr:oneCellAnchor><xdr:from><xdr:col>54</xdr:col><xdr:colOff>60000</xdr:colOff><xdr:row>8</xdr:row><xdr:rowOff>70000</xdr:rowOff></xdr:from>' +
      '<xdr:ext cx="' + sz + '" cy="' + sz + '"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="50" name="角印"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>' +
      '<xdr:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rIdStamp"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>' +
      '<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + sz + '" cy="' + sz + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>';
  }

  // d: {site, koji, addr, owner, area, pitch, start:{y,m,d}, end:{y,m,d}, writer, housing, stamp, noYellow}
  async function fillXlsx(JSZip, templateBytes, d, stampBytes) {
    const zip = await JSZip.loadAsync(templateBytes);
    const sp = 'xl/worksheets/sheet1.xml', dp = 'xl/drawings/drawing1.xml';
    let s = await zip.file(sp).async('string');
    s = setCell(s, 'H6', d.site || '');
    s = setCell(s, 'H7', d.koji || '');
    s = setCell(s, 'H9', d.addr || '');
    s = setCell(s, 'H10', d.owner || '');
    s = setCell(s, 'I25', d.area === '' || d.area == null ? '' : Number(d.area));
    s = setCell(s, 'I28', d.pitch === '' || d.pitch == null ? '' : Number(d.pitch));
    if (d.start) { s = setCell(s, 'F33', d.start.y); s = setCell(s, 'I33', d.start.m); s = setCell(s, 'L33', d.start.d); }
    if (d.end) { s = setCell(s, 'T33', d.end.y); s = setCell(s, 'W33', d.end.m); s = setCell(s, 'Z33', d.end.d); }
    s = setCell(s, 'AL11', ' ' + (d.writer || ''));
    zip.file(sp, s);

    let dx = await zip.file(dp).async('string');
    const h = HOUSING[d.housing] || HOUSING['立平葺'];
    dx = moveEllipse(dx, '楕円 2', h[0], h[1], h[2], h[3]);
    if (d.stamp) {
      if (!stampBytes) throw new Error('角印の画像を読み込めませんでした');
      dx = dx.replace('</xdr:wsDr>', stampAnchor() + '</xdr:wsDr>');
      zip.file('xl/media/kakuin.png', stampBytes);
      const rp = 'xl/drawings/_rels/drawing1.xml.rels';
      const rel = '<Relationship Id="rIdStamp" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/kakuin.png"/>';
      const f = zip.file(rp);
      if (f) zip.file(rp, (await f.async('string')).replace('</Relationships>', rel + '</Relationships>'));
      else zip.file(rp, '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + rel + '</Relationships>');
      let ct = await zip.file('[Content_Types].xml').async('string');
      if (!/Extension="png"/.test(ct)) ct = ct.replace('<Default Extension="rels"', '<Default Extension="png" ContentType="image/png"/><Default Extension="rels"');
      zip.file('[Content_Types].xml', ct);
    }
    zip.file(dp, dx);
    // 印刷は A3 横・印刷範囲 A1:BG36（1ページ）に固定する
    let sx = await zip.file(sp).async('string');
    sx = sx.replace(/<pageSetup [^>]*?(\/?)>/, (m, close) => {
      let a = m.replace(/\s(paperSize|orientation)="[^"]*"/g, '');
      return a.replace('<pageSetup', '<pageSetup paperSize="8" orientation="landscape"');
    });
    zip.file(sp, sx);
    let wb = await zip.file('xl/workbook.xml').async('string');
    const pa = '<definedName name="_xlnm.Print_Area" localSheetId="0">\'保証申請書\'!$A$1:$BG$36</definedName>';
    if (!/_xlnm\.Print_Area/.test(wb)) {
      wb = /<definedNames>/.test(wb) ? wb.replace('<definedNames>', '<definedNames>' + pa) : wb.replace('</sheets>', '</sheets><definedNames>' + pa + '</definedNames>');
      zip.file('xl/workbook.xml', wb);
    }
    if (d.noYellow) {
      const st = await zip.file('xl/styles.xml').async('string');
      zip.file('xl/styles.xml', st.replace(/<fgColor rgb="FFFFFF00"\/>/g, '<fgColor theme="0"/>'));
    }
    return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  }

  // 建築主の氏名から、申請書の「氏名」「工事名」とファイル名用の名前を作る
  //  個人：試験 太郎 → 氏名「試験 太郎様」・工事名「試験 太郎様邸新築工事」
  //  法人：〇〇 株式会社 代表取締役 〇〇 〇〇 → 氏名「〇〇株式会社 代表取締役 〇〇 〇〇」・工事名「〇〇株式会社様 新築工事」
  function ownerFields(name) {
    const n = clean(name);
    if (!n) return null;
    const corp = n.match(/^(.*?(?:株式会社|有限会社|合同会社|合資会社|一般社団法人|医療法人|社会福祉法人)(?:\s*[^\s代]+)?)\s*(代表.*)?$/);
    if (corp && /株式会社|有限会社|合同会社|合資会社|法人/.test(n)) {
      const company = corp[1].replace(/\s+/g, '');
      return { owner: company + (corp[2] ? ' ' + clean(corp[2]) : ''), koji: company + '様 新築工事', key: company, corp: true };
    }
    return { owner: n + '様', koji: n + '様邸新築工事', key: n, corp: false };
  }

  // 出力ファイル名：【保証申請書】　<施主名（空白なし）>様邸.xlsx（角印ありは末尾に（角印））
  function fileName(ownerName, stamp) {
    const n = String(ownerName || '').replace(/様$/, '').replace(/\s+/g, '');
    const corp = /株式会社|有限会社|合同会社|合資会社|法人/.test(n);
    return '【保証申請書】　' + n + (corp ? '様' : '様邸') + (stamp ? '（角印）' : '') + '.xlsx';
  }

  // 入力チェック（出力前）
  function validate(d) {
    const miss = [];
    if (!d.site) miss.push('施工場所');
    if (!d.owner) miss.push('施主 氏名');
    if (d.area == null || !isFinite(d.area)) miss.push('使用面積');
    if (d.pitch == null || !isFinite(d.pitch)) miss.push('勾配');
    if (!d.start) miss.push('荷揚げ日');
    if (!d.end) miss.push('施工完了日');
    if (!d.writer) miss.push('記載者名');
    const errs = [];
    if (miss.length) errs.push('未入力：' + miss.join('、'));
    if (d.start && d.end && new Date(d.start.y, d.start.m - 1, d.start.d) > new Date(d.end.y, d.end.m - 1, d.end.d)) errs.push('荷揚げ日が施工完了日より後になっています');
    if (d.area != null && isFinite(d.area) && (d.area <= 0 || d.area > 2000)) errs.push('使用面積が範囲外です（' + d.area + '㎡）');
    if (d.pitch != null && isFinite(d.pitch) && (d.pitch < 5 || d.pitch > 120)) errs.push('勾配が範囲外です（' + d.pitch + '/100）');
    return errs;
  }

  return { linesFromItems, pointsFromItems, kind, parseKakunin, parseMitsumori, parseZumen, pitchFromPoints, ownerFields, fillXlsx, fileName, validate, z2h, HOUSING };
});
