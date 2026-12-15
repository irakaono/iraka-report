/* =============================================================================
 * 甍AI  js/draft-store.js — 下書き保存の共通処理（雨漏り報告書・完了報告書・復旧画面・救出画面）
 * -----------------------------------------------------------------------------
 * 契約（2026-11-27 承認）
 *   ・正本は IndexedDB `iraka_media_db` / ストア `media`（既存の写真と同じ場所・DBの版は 1 のまま変えない）
 *       draft:<下書きID>                    … 下書き本文の正本（1件1レコード）
 *       draftrev:<下書きID>:<版>:<時刻>      … 復元できる履歴（自動では削除しない）
 *       photorev:<元の写真キー>:<時刻>       … 復元で上書きされる前の写真（内容が同じなら作らない）
 *       draftmeta:state                     … 互換出力の未完了フラグなど
 *     既存の写真キー photo:<下書きID>:… とは接頭辞で区別（既存の photo: 削除・一覧は新しいキーに触れない）。
 *   ・本文と写真は 1 回の書き込み（durability:'strict'）で確定。完了してから「保存済み」。
 *   ・localStorage `iraka_report_drafts_v1` は互換出力（従来の画面・復旧画面が読む）。
 *     そこから来た内容は「取り込み規則」で判定し、正本に取り込んでから使う。更新日時では判定しない。
 *       正本と同じ内容                         → 何もしない
 *       過去に互換出力した内容（_ds 印つき・未改変）→ 取り込まない（互換出力に失敗して残った古い内容も同じ）
 *       復旧画面・救出画面からの明示的な入力      → 正本の今の状態を履歴に残してから取り込む
 *       出所不明の異なる内容                    → 正本はそのまま。別の下書き（要確認）として両方残す
 *       正本が無い（初回・旧形式のみ）           → 旧形式から正本を作る（旧データは変換も削除もしない）
 * ========================================================================== */
(function (root) {
  'use strict';
  var DB_NAME = 'iraka_media_db', STORE = 'media', LS_KEY = 'iraka_report_drafts_v1';
  var EXPLICIT_KEY = 'iraka_draft_explicit_import_v1';   // 復旧画面・救出画面が書き戻したことを示す印
  var META_KEY = 'draftmeta:state';
  var STRICT = { durability: 'strict' };
  var INJECT = {};                                       // 検証用の失敗注入（保護を外す）
  try { (new URLSearchParams(root.location.search).get('inject') || '').split(',').forEach(function (k) { if (k) INJECT[k] = true; }); } catch (e) {}

  // ---- 内容ハッシュ（cyrb53・同期） ------------------------------------------------
  function hashStr(str) {
    var h1 = 0xdeadbeef, h2 = 0x41c6ce57;
    for (var i = 0, ch; i < str.length; i++) { ch = str.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }
  function contentHash(name, data) { return hashStr(JSON.stringify([name || '', data == null ? null : data])); }
  function stamp() { return new Date().toISOString().replace(/[-:.TZ]/g, '') + Math.random().toString(36).slice(2, 6); }

  // ---- DB（media-manager と同じ開き方：版 1・無ければ media ストアを作る） ---------------
  var _db = null;
  function open() {
    if (_db) return Promise.resolve(_db);
    return new Promise(function (resolve, reject) {
      var req = root.indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () { if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE); };
      req.onsuccess = function () {
        var db = req.result;
        // 他の画面が版を指定せずに開いて「中身の無い空のデータベース」ができていた場合：保存領域が1つも無い＝失うデータが無いので作り直す
        if (!db.objectStoreNames.contains(STORE) && db.objectStoreNames.length === 0 && !open._repaired) {
          open._repaired = true; db.close();
          var del = root.indexedDB.deleteDatabase(DB_NAME);
          del.onsuccess = del.onerror = del.onblocked = function () { open().then(resolve, reject); };
          return;
        }
        _db = db; _db.onversionchange = function () { _db.close(); _db = null; }; resolve(_db);
      };
      req.onerror = function () { reject(req.error); };
    });
  }
  function tx(mode) { return open().then(function (db) { return db.transaction(STORE, mode, mode === 'readwrite' && !INJECT.relaxed ? STRICT : undefined); }); }
  function done(t) { return new Promise(function (res, rej) { t.oncomplete = function () { res(); }; t.onabort = function () { rej(t.error || new Error('abort')); }; t.onerror = function () {}; }); }
  function reqP(r) { return new Promise(function (res, rej) { r.onsuccess = function () { res(r.result); }; r.onerror = function () { rej(r.error); }; }); }

  function readAllDrafts() {
    return tx('readonly').then(function (t) {
      var s = t.objectStore(STORE), heads = {};
      var range = IDBKeyRange.bound('draft:', 'draft:￿');
      return Promise.all([reqP(s.getAll(range)), reqP(s.getAllKeys(range)), reqP(s.get(META_KEY))]).then(function (r) {
        r[1].forEach(function (k, i) { heads[String(k).slice(6)] = r[0][i]; });
        return { heads: heads, meta: r[2] || null };
      });
    });
  }

  // ---- 状態 ------------------------------------------------------------------------
  var S = { ready: false, heads: {}, meta: { compatPending: false }, exporter: null, lastWrittenRaw: null, listeners: [] };
  function emit(ev) { S.listeners.forEach(function (fn) { try { fn(ev); } catch (e) {} }); }
  function liveHeads() { var out = {}; Object.keys(S.heads).forEach(function (id) { var h = S.heads[id]; if (h && !h.deleted) out[id] = h; }); return out; }
  function legacyEntry(h) { return { id: h.id, name: h.name, updatedAt: h.updatedAt, data: h.data, _ds: { rev: h.rev, hash: h.hash } }; }
  function legacyMap() { var m = {}, live = liveHeads(); Object.keys(live).forEach(function (id) { m[id] = legacyEntry(live[id]); }); return m; }
  function newHead(id, name, data, rev, origin, extra) {
    var h = { t: 'iraka-draft', v: 1, id: id, name: name || '無題の下書き', data: data, rev: rev, hash: contentHash(name || '無題の下書き', data), updatedAt: new Date().toISOString(), origin: origin || 'app' };
    if (extra) Object.keys(extra).forEach(function (k) { h[k] = extra[k]; });
    return h;
  }
  function copyPhotos(store, fromId, toId, skipKeys) {                         // 同じトランザクション内で photo:<from>: → photo:<to>:（skipKeys＝この保存で新しく書く写真は上書きしない）
    var pre = 'photo:' + fromId + ':', cur = store.openCursor(IDBKeyRange.bound(pre, pre + '￿'));
    cur.onsuccess = function () { var c = cur.result; if (!c) return; var nk = 'photo:' + toId + ':' + String(c.key).slice(pre.length); if (!skipKeys || !skipKeys[nk]) store.put(c.value, nk); c.continue(); };
  }
  function revRecord(h, reason) { return { t: 'iraka-draft-rev', id: h.id, rev: h.rev, reason: reason, at: new Date().toISOString(), head: h }; }

  // ---- 互換出力（localStorage） -------------------------------------------------------
  function writeMeta(store, patch) { var m = {}; Object.keys(S.meta || {}).forEach(function (k) { m[k] = S.meta[k]; }); Object.keys(patch).forEach(function (k) { m[k] = patch[k]; }); m.t = 'iraka-draft-meta'; store.put(m, META_KEY); return m; }
  function safeGetRaw() { try { return root.localStorage.getItem(LS_KEY); } catch (e) { return null; } }
  function exportCompat(_again) {
    return refresh().then(function (before) { return exportOnce().then(function (ok) {
      if (!ok || _again) return ok;
      return refresh().then(function (after) {                               // 書いている間に他のタブが保存していたら、もう一度書く
        var changed = Object.keys(after).some(function (id) { return !before[id] || before[id].rev !== after[id].rev; });
        return changed ? exportCompat(true) : ok;
      });
    }); });
  }
  function exportOnce() {
    var map = legacyMap(), ok = false, err = null;
    try {
      if (INJECT.compatFail || (function () { try { return root.localStorage.getItem('__inject_compatFail') === '1'; } catch (e) { return false; } })()) throw new Error('注入：互換出力の失敗');
      if (S.exporter) ok = S.exporter(map) !== false; else { root.localStorage.setItem(LS_KEY, JSON.stringify(map)); ok = true; }
    } catch (e) { ok = false; err = String(e && e.message || e); }
    if (ok) S.lastWrittenRaw = safeGetRaw();
    var patch = ok ? { compatPending: false, compatError: null, compatOkAt: new Date().toISOString() } : { compatPending: true, compatError: err || '書き込めませんでした（容量不足の可能性）', compatFailedAt: new Date().toISOString() };
    var fin = function () { emit({ type: 'compat', ok: ok, error: patch.compatError }); return ok; };
    return tx('readwrite').then(function (t) { S.meta = writeMeta(t.objectStore(STORE), patch); return done(t); }).then(fin, fin);
  }

  // ---- 取り込み（localStorage → 正本） ----------------------------------------------------
  function readExplicitMarker(raw) {
    try {
      var m = JSON.parse(root.localStorage.getItem(EXPLICIT_KEY) || 'null');
      if (!m || !m.source) return null;
      if (raw == null || m.len !== raw.length) return null;                 // 書き戻した直後の内容と一致するときだけ有効
      if (Date.now() - Date.parse(m.at) > 7 * 86400000) return null;
      return m.source;
    } catch (e) { return null; }
  }
  function clearMarker() { try { root.localStorage.removeItem(EXPLICIT_KEY); } catch (e) {} }
  function reconcile(opts) {
    opts = opts || {};
    var raw = safeGetRaw();
    var none = { imported: 0, conflicts: 0, adopted: 0, ignored: 0, same: 0 };
    if (raw == null) return Promise.resolve(none);
    if (raw === S.lastWrittenRaw && !opts.source) return Promise.resolve(none);   // 自分が直前に書いた内容
    var source = opts.source || readExplicitMarker(raw);                     // 'recovery' | 'rescue' | null
    var map; try { map = JSON.parse(raw) || {}; } catch (e) { return Promise.resolve(none); }
    var res = { imported: 0, conflicts: 0, adopted: 0, ignored: 0, same: 0, source: source };
    // 判定と書き込みを同じトランザクションで行う（他のタブが同時に保存しても、最新の正本に対して判定する）
    return tx('readwrite').then(function (t) {
      var s = t.objectStore(STORE), range = IDBKeyRange.bound('draft:', 'draft:￿');
      return Promise.all([reqP(s.getAll(range)), reqP(s.getAllKeys(range))]).then(function (r) {
        var heads = {}; r[1].forEach(function (k, i) { heads[String(k).slice(6)] = r[0][i]; });
        var wrote = false;
        Object.keys(map).forEach(function (id) {
          var e = map[id]; if (!e || typeof e !== 'object') return;
          var eh = contentHash(e.name || '無題の下書き', e.data), head = heads[id];
          if (!head) {                                                     // 正本に無い：初回（旧形式のみ）／別経路で新しく作られた下書き
            var h0 = newHead(id, e.name, e.data, 1, source ? 'import-' + source : 'legacy');
            if (e.updatedAt) h0.updatedAt = e.updatedAt;
            s.put(h0, 'draft:' + id); heads[id] = h0; wrote = true; res.imported++; return;
          }
          if (eh === head.hash && !head.deleted) { res.same++; return; }   // 正本と同じ
          // 退避経路（保存用の部品が読めなかった画面）で保存された内容：元にした版が今の正本と同じなら、次の版として取り込む
          if (!INJECT.noFastForward && e._ds && e._ds.fallback && e._ds.baseHash && !head.deleted && e._ds.baseHash === head.hash && e._ds.baseRev === head.rev) {
            s.put(revRecord(head, 'before-fallback'), 'draftrev:' + id + ':' + head.rev + ':' + stamp());
            var hf = newHead(id, e.name, e.data, head.rev + 1, 'fallback');
            s.put(hf, 'draft:' + id); heads[id] = hf; wrote = true; res.adopted++; res.fallback = (res.fallback || 0) + 1; return;
          }
          var ownExport = !!(e._ds && e._ds.hash === eh);                  // 甍が以前に互換出力した内容（未改変）
          if (!INJECT.adoptAnyDiff && !source && ownExport) { res.ignored++; return; }   // 古い互換出力・互換出力失敗で残った古い内容 → 取り込まない
          if (source || INJECT.adoptAnyDiff) {                             // 明示的な復旧・救出：今の正本を履歴に残してから取り込む
            s.put(revRecord(head, 'before-' + (source || 'import')), 'draftrev:' + id + ':' + head.rev + ':' + stamp());
            var h1 = newHead(id, e.name, e.data, head.rev + 1, 'import-' + (source || 'any-diff'));
            s.put(h1, 'draft:' + id); heads[id] = h1; wrote = true; res.adopted++; return;
          }
          // 出所不明の異なる内容：正本はそのまま、別の下書き（要確認）として残す。同じ内容なら同じIDなので増えない。
          var cid = id + '~chk~' + eh.slice(0, 10);
          if (heads[cid]) { res.same++; return; }
          var hc = newHead(cid, (e.name || '無題') + '（要確認：別の画面で変更された内容）', e.data, 1, 'legacy-conflict', { needsReview: true, conflictOf: id });
          s.put(hc, 'draft:' + cid); copyPhotos(s, id, cid); heads[cid] = hc; wrote = true; res.conflicts++;
        });
        if (wrote) S.meta = writeMeta(s, { compatPending: true });
        S.heads = heads;
      }).then(function () { return done(t); });
    }).then(function () { if (source) clearMarker(); if (res.imported || res.adopted || res.conflicts) emit({ type: 'reconcile', result: res }); return res; });
  }
  function refresh() { return readAllDrafts().then(function (r) { S.heads = r.heads; if (r.meta) S.meta = r.meta; return S.heads; }); }

  // ---- 保存（本文＋写真を 1 回で確定） ------------------------------------------------------
  //   req: { id, name, data, media:[{key, blob}], reason:'auto'|'manual'|'overwrite'|'new', baseRev }
  function save(req) {
    var media0 = req.media || [];
    if (INJECT.splitPhotos) req = Object.assign({}, req, { media: [] });       // 失敗注入：写真を本文と別の書き込みにする
    var delay = INJECT.slowSave ? new Promise(function (r) { setTimeout(r, 1500); }) : Promise.resolve();
    return delay.then(function () { return saveTx(req); }).then(function (res) {
      if (!INJECT.splitPhotos || !media0.length) return res;
      return new Promise(function (r) { setTimeout(r, 400); }).then(function () { return tx('readwrite'); })
        .then(function (t) { media0.forEach(function (m) { t.objectStore(STORE).put(m.blob, m.key); }); return done(t); }).then(function () { return res; });
    });
  }
  function saveTx(req) {
    var name = req.name || '無題の下書き', newHash = contentHash(name, req.data), result = null;
    return tx('readwrite').then(function (t) {
      var s = t.objectStore(STORE);
      return reqP(s.get('draft:' + req.id)).then(function (head) {
        var media = req.media || [];
        if (head && !head.deleted && head.hash === newHash && !media.length && req.reason === 'auto') { result = { ok: true, rev: head.rev, unchanged: true, id: req.id }; return; }
        // 複数タブ：読み込んだ版より新しい版がある → 上書きせず、この画面の内容を別の下書きとして保存（両方残す）
        if (!INJECT.noRevCheck && head && !head.deleted && req.baseRev != null && head.rev !== req.baseRev && head.hash !== newHash) {
          var cid = req.id + '~conf~' + stamp();
          var copy = newHead(cid, name + '（同時編集の別版・要確認）', req.data, 1, 'tab-conflict', { needsReview: true, conflictOf: req.id });
          copyPhotos(s, req.id, cid);                                          // 別版でも元の写真が開けるように（競合時のみ）
          media.forEach(function (m) { s.put(m.blob, m.key.replace('photo:' + req.id + ':', 'photo:' + cid + ':')); });
          s.put(copy, 'draft:' + cid);
          S.meta = writeMeta(s, { compatPending: true });
          result = { ok: true, rev: 1, id: cid, conflict: true, conflictOf: req.id, head: copy };
          return;
        }
        var rev = (head ? head.rev : 0) + 1;
        if (head && !head.deleted && req.reason === 'overwrite' && head.hash !== newHash) s.put(revRecord(head, 'before-overwrite'), 'draftrev:' + req.id + ':' + head.rev + ':' + stamp());
        // 別名で新規保存：元の下書きに保存済みの写真を、同じトランザクション内で新しい下書きへ写す（本文だけ増えて写真が欠ける状態を作らない）
        if (req.copyPhotosFrom && req.reason === 'new' && !head && !INJECT.noPhotoCopy) { var sk = {}; media.forEach(function (m) { sk[m.key] = 1; }); copyPhotos(s, req.copyPhotosFrom, req.id, sk); }
        media.forEach(function (m) { s.put(m.blob, m.key); });                 // 写真
        var h = newHead(req.id, name, req.data, rev, 'app', head && head.needsReview ? { needsReview: true, conflictOf: head.conflictOf } : null);
        if (req.reason === 'manual' || req.reason === 'new' || req.reason === 'overwrite') {    // 手動保存＝復元ポイント（同じ内容なら作らない）
          if (!head || head.pointHash !== newHash) s.put(revRecord(h, 'point-' + req.reason), 'draftrev:' + req.id + ':' + rev + ':' + stamp());
          h.pointHash = newHash;
        } else if (head && head.pointHash) h.pointHash = head.pointHash;
        s.put(h, 'draft:' + req.id);                                           // 本文
        S.meta = writeMeta(s, { compatPending: true });
        result = { ok: true, rev: rev, id: req.id, head: h };
      }).then(function () { return done(t); });
    }).then(function () {
      if (result && result.head) S.heads[result.id] = result.head;
      if (result && !result.unchanged) exportCompatSoon();
      return result;
    });
  }
  var _expTimer = null;
  function exportCompatSoon() {                                                // 正本の確定後に互換出力（取り込みを先に行い、未取り込みの内容を消さない）
    clearTimeout(_expTimer);
    _expTimer = setTimeout(function () { reconcile().then(exportCompat, exportCompat); }, INJECT.slowCompat ? 3000 : 0);
  }

  // ---- 削除（印を残す・本体は履歴に残す） -------------------------------------------------
  function remove(id) {
    var head = S.heads[id]; if (!head || head.deleted) return Promise.resolve(false);
    return tx('readwrite').then(function (t) {
      var s = t.objectStore(STORE);
      s.put(revRecord(head, 'before-delete'), 'draftrev:' + id + ':' + head.rev + ':' + stamp());
      var tomb = { t: 'iraka-draft', v: 1, id: id, name: head.name, rev: head.rev + 1, hash: head.hash, deleted: true, deletedAt: new Date().toISOString(), updatedAt: new Date().toISOString(), data: null, origin: 'delete' };
      s.put(tomb, 'draft:' + id); S.heads[id] = tomb; S.meta = writeMeta(s, { compatPending: true });
      return done(t);
    }).then(function () { exportCompatSoon(); return true; });
  }

  // ---- 復旧画面：読み込み前に、上書きされる正本と写真を履歴に残す -----------------------------
  //   rows: 復旧ファイルの iraka_media_db / media の行 [{key, value}]（値は復元後の形）
  function blobHash(b) {
    if (!b || typeof b.arrayBuffer !== 'function') return Promise.resolve(null);
    return b.arrayBuffer().then(function (buf) {
      if (!(root.crypto && root.crypto.subtle)) return 'len' + buf.byteLength;
      return root.crypto.subtle.digest('SHA-256', buf).then(function (d) { return Array.from(new Uint8Array(d)).map(function (x) { return x.toString(16).padStart(2, '0'); }).join(''); });
    });
  }
  function preserveBeforeRestore(rows, source) {
    source = source || 'recovery'; rows = Array.isArray(rows) ? rows : [];
    return tx('readonly').then(function (t) {
      var s = t.objectStore(STORE);
      return Promise.all(rows.map(function (r) { var k = String(r.key); return (k.indexOf('draft:') === 0 || k.indexOf('photo:') === 0) ? reqP(s.get(k)).then(function (cur) { return { key: k, cur: cur, inc: r.value }; }) : null; }));
    }).then(function (pairs) {
      pairs = pairs.filter(function (p) { return p && p.cur != null; });
      return Promise.all(pairs.map(function (p) {
        if (p.key.indexOf('draft:') === 0) return (p.inc && p.inc.hash === p.cur.hash && !!p.inc.deleted === !!p.cur.deleted) ? null : { key: 'draftrev:' + p.cur.id + ':' + p.cur.rev + ':' + stamp(), val: revRecord(p.cur, 'before-' + source) };
        return Promise.all([blobHash(p.cur), blobHash(p.inc)]).then(function (h) { return (h[0] && h[0] === h[1]) ? null : { key: 'photorev:' + p.key + ':' + stamp(), val: p.cur }; });
      }));
    }).then(function (puts) {
      puts = puts.filter(Boolean); if (!puts.length) return 0;
      return tx('readwrite').then(function (t) { var s = t.objectStore(STORE); puts.forEach(function (p) { s.put(p.val, p.key); }); return done(t); }).then(function () { return puts.length; });
    });
  }
  // 復旧・救出で localStorage を書き戻した直後に呼ぶ（その画面で取り込めない場合も、印で次回起動時に取り込まれる）
  function markExplicitImport(source) {
    try { var raw = safeGetRaw(); root.localStorage.setItem(EXPLICIT_KEY, JSON.stringify({ source: source, at: new Date().toISOString(), len: raw == null ? -1 : raw.length })); } catch (e) {}
  }
  function afterRestore(source) {                                              // 復旧画面での読み込み完了後：正本を読み直して取り込む
    _initP = null; S.ready = false; S.lastWrittenRaw = null;
    return init({ noExport: true }).then(function () { return reconcile({ source: source }); }).then(function (r) { return exportCompat().then(function () { return r; }); });
  }

  function compatMatches() {
    var raw = safeGetRaw(), m; if (raw == null) return Object.keys(liveHeads()).length === 0;
    try { m = JSON.parse(raw) || {}; } catch (e) { return false; }
    var live = liveHeads(), ids = Object.keys(live);
    if (Object.keys(m).length !== ids.length) return false;
    return ids.every(function (id) { return m[id] && m[id]._ds && m[id]._ds.hash === live[id].hash && m[id]._ds.rev === live[id].rev; });
  }
  // 修正前の形式（_ds 印なし）の下書きが最初に見つかったとき、その原文を1回だけそのまま正本側に保存しておく
  //   （互換出力で localStorage を書き直す前の状態を、変換せずに残すため）
  function keepLegacyOriginal() {
    var raw = safeGetRaw();
    if (raw == null || (S.meta && S.meta.legacyOriginalSaved) || raw.indexOf('"_ds":') !== -1) return Promise.resolve();
    return tx('readwrite').then(function (t) {
      var s = t.objectStore(STORE);
      s.put({ t: 'iraka-draft-legacy-original', at: new Date().toISOString(), key: LS_KEY, raw: raw }, 'draftmeta:legacy-original:' + stamp());
      S.meta = writeMeta(s, { legacyOriginalSaved: true });
      return done(t);
    });
  }

  // ---- 起動 ------------------------------------------------------------------------
  var _initP = null;
  function init(opts) {
    opts = opts || {};
    if (opts.exporter) S.exporter = opts.exporter;
    if (_initP) return _initP;
    _initP = readAllDrafts().then(function (r) {
      S.heads = r.heads; S.meta = r.meta || { compatPending: false }; S.ready = true;
      var wasPending = !!S.meta.compatPending;
      if (opts.noExport) return { wasPending: wasPending };
      return keepLegacyOriginal().then(reconcile).then(function (rec) {
        // 互換出力が正本と食い違っていれば書き直す（旧画面での復元・他の経路の書き込みの後など）
        var need = wasPending || rec.imported || rec.adopted || rec.conflicts || !compatMatches();
        return (need ? exportCompat() : Promise.resolve(null)).then(function (ok) { return { wasPending: wasPending, reconcile: rec, compatOk: ok }; });
      });
    });
    return _initP;
  }

  root.IrakaDraftStore = {
    init: init, save: save, remove: remove, reconcile: reconcile, exportCompat: exportCompat,
    preserveBeforeRestore: preserveBeforeRestore, refresh: refresh, markExplicitImport: markExplicitImport, afterRestore: afterRestore,
    legacyMap: legacyMap, get: function (id) { var h = S.heads[id]; return h && !h.deleted ? h : null; },
    getAny: function (id) { return S.heads[id] || null; },
    meta: function () { return S.meta; }, ready: function () { return S.ready; },
    on: function (fn) { S.listeners.push(fn); }, contentHash: contentHash, inject: INJECT,
    LS_KEY: LS_KEY, EXPLICIT_KEY: EXPLICIT_KEY,
  };
})(typeof window !== 'undefined' ? window : this);
