/* =============================================================================
 * 甍AI  js/draft-autosave.js — 雨漏り報告書・完了報告書 共通の自動保存と保存状態表示
 *   ・入力から約0.8秒で保存（入力が続いても3秒ごとに必ず保存）。終了時イベントだけに頼らない。
 *   ・画面が裏に回る／閉じるときは、待たずに保存を始める（補助）。
 *   ・名前のない新しい報告書も、最初の入力で「無題の下書き（日時）」として保存する。
 *   ・保存の内容はその瞬間に写し取り、書き込みは1本の列で順番に行う（重ならない）。
 *   ・「保存済み」は本文と写真の書き込み完了後、かつその後に新しい入力が無いときだけ。
 *   保存状態：未保存／保存中／保存済み／保存失敗（同期状態はクラウド同期が無いので表示しない）
 * ========================================================================== */
(function (root) {
  'use strict';
  var DS = root.IrakaDraftStore; if (!DS) return;
  var INJECT = DS.inject || {};
  var DEBOUNCE = INJECT.oldDebounce ? 30000 : 800, MAXWAIT = INJECT.oldDebounce ? 1e9 : 3000, RETRY = 5000;
  var A = { editSeq: 0, queuedSeq: 0, savedSeq: 0, cur: { id: null, rev: null }, timer: null, firstDirty: 0, chain: Promise.resolve(), state: 'saved', lastError: null, compatWarn: null, saving: 0 };

  // ---- 表示 ------------------------------------------------------------------------
  var LABEL = { unsaved: '🟡 未保存', saving: '🔄 保存中', saved: '🟢 保存済み', failed: '🔴 保存失敗' };
  var badge = null;
  function ensureBadge() {
    if (badge || !root.document || !document.body) return badge;
    badge = document.createElement('div'); badge.id = 'draftSaveState';
    badge.setAttribute('aria-live', 'polite');
    badge.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:30000;font:12px/1.4 sans-serif;background:#fff;border:1px solid #ccc;border-radius:6px;padding:4px 8px;box-shadow:0 1px 4px rgba(0,0,0,.15);max-width:70vw;';
    var st = document.createElement('style'); st.textContent = '@media print{#draftSaveState{display:none!important}}'; document.head.appendChild(st);
    document.body.appendChild(badge); return badge;
  }
  function esc(s) { return String(s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function render() {
    var b = ensureBadge(); if (!b) return;
    b.dataset.state = A.state; b.dataset.compat = A.compatWarn ? 'warn' : 'ok';
    var html = '<span class="st">' + LABEL[A.state] + '</span>';
    if (A.state === 'failed' && A.lastError) html += '<div style="color:#c0392b">' + esc(A.lastError) + '（入力は画面に残っています。自動で再試行します）</div>';
    if (A.compatWarn) html += '<div class="compat" style="color:#a66b00">⚠ ' + esc(A.compatWarn) + '</div>';
    b.innerHTML = html;
  }
  function setState(s, err) { A.state = s; A.lastError = err || null; render(); }
  function note(msg) { try { if (typeof root.showStatus === 'function') root.showStatus(msg); } catch (e) {} }
  DS.on(function (ev) {
    if (ev.type === 'compat') { A.compatWarn = ev.ok ? null : '下書き本体は保存済みです。ただし完了報告書の引用・復旧画面向けの書き出しに失敗しました。次の保存・次の起動で再試行します。'; render(); }
    if (ev.type === 'reconcile' && ev.result && ev.result.fallback) note('一時保存していた内容を正本に取り込みました（' + ev.result.fallback + '件）。通常の保存済みに戻りました。');
    if (ev.type === 'reconcile' && ev.result && ev.result.conflicts) note('別の画面で変更された下書きを「要確認」として別に保存しました（' + ev.result.conflicts + '件）。下書き一覧で確認してください。');
  });

  // ---- 写し取り（その瞬間の画面の内容） -------------------------------------------------
  function untitledName() { var d = new Date(); return '無題の下書き（' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') + '）'; }
  function snapshot(reason, idOverride, nameOverride) {
    // 自動保存の保存先は「このタブで開いた・作った下書き」だけ。共有の「今開いている下書き」の印は使わない
    //   （空の画面を開いて入力したとき、別のタブ・別の画面で開いている下書きを上書きしないため）
    var id = idOverride || A.cur.id;
    var head = id ? DS.getAny(id) : null;
    if (!idOverride && (!id || (head && head.deleted))) {
      if (INJECT.oldDebounce && reason === 'auto') return null;                // 旧動作の再現：保存済みの下書きが無ければ自動保存しない
      id = root.makeId(); head = null; nameOverride = untitledName();
      root.setCurrentDraftId(id); A.cur = { id: id, rev: 0 };
    }
    var name = nameOverride || (head && !head.deleted && head.name) || (A.cur.id === id && A.cur.name) || untitledName();
    if (A.cur.id === id) A.cur.name = name;
    root.collectReportData(id);                                               // 画面の内容はこの呼び出しの中で同期的に写し取られる
    var data = root.collectReportData.lastData, media = (root.collectReportData.lastMedia || []).slice();
    var baseRev = A.cur.id === id ? A.cur.rev : (head ? head.rev : null);
    // useCurRev：このタブの保存の続き。前の保存がまだ終わっていなくても、書き込む直前の「このタブが最後に保存した版」を元の版にする（自分の保存を別タブの変更と取り違えない）
    return { id: id, name: name, reason: reason, media: media, seq: A.editSeq, baseRev: baseRev, useCurRev: A.cur.id === id, data: data };
  }
  function toMediaPuts(id, media) {
    var out = [];
    media.forEach(function (m) {
      if (m.thumbBlob) out.push({ key: 'photo:' + id + ':' + m.id + ':thumb', blob: m.thumbBlob });
      if (m.fullBlob) out.push({ key: 'photo:' + id + ':' + m.id + ':full', blob: m.fullBlob });
    });
    return out;
  }

  // ---- 書き込み（1本の列） -------------------------------------------------------------
  function enqueue(snap) {
    if (!snap) return A.chain;
    A.queuedSeq = Math.max(A.queuedSeq, snap.seq);
    A.saving++; setState('saving');
    A.chain = A.chain.then(function () {
      return Promise.resolve().then(function () {
        if (root.__injectWriteFail) throw Object.assign(new Error('注入：書き込み失敗'), { name: root.__injectWriteFail });
        var base = (snap.useCurRev && !INJECT.staleBaseRev && A.cur.id === snap.id) ? A.cur.rev : snap.baseRev;
        return DS.save({ id: snap.id, name: snap.name, data: snap.data, media: toMediaPuts(snap.id, snap.media), reason: snap.reason, baseRev: base, copyPhotosFrom: snap.copyPhotosFrom });
      }).then(function (res) {
        A.saving--;
        var pm = root.pendingMediaRef ? root.pendingMediaRef() : {};
        snap.media.forEach(function (m) { if (pm[m.id] === m.ref) delete pm[m.id]; });   // 確定した写真だけ保存待ちから外す（その後に差し替えた写真は残す）
        if (res.conflict) {
          if (root.getCurrentDraftId() === snap.id) root.setCurrentDraftId(res.id);
          note('同じ下書きが別のタブで更新されていたため、この画面の内容を「' + res.head.name + '」として別に保存しました（どちらも残っています）。');
        }
        if (A.cur.id === snap.id) A.cur = { id: res.id, rev: res.rev, name: res.head ? res.head.name : A.cur.name };
        A.savedSeq = Math.max(A.savedSeq, snap.seq);
        var clean = INJECT.staleSavedFlag ? true : (A.editSeq === snap.seq && A.saving === 0);
        if (A.state !== 'failed' || clean) { if (clean) setState('saved'); else if (A.saving === 0) { setState('unsaved'); schedule(); } }
        if (snap.reason !== 'auto') note('✓ 下書きを保存しました（' + new Date().toLocaleString('ja-JP') + '）');
        try { root.renderDraftList(); root.updateCurrentDraftInfo(); } catch (e) {}
        return res;
      }, function (err) {
        A.saving--;
        var msg = /quota/i.test(String(err && (err.name + ' ' + err.message))) ? '端末の空き容量が足りません' : '端末に書き込めませんでした';
        setState('failed', msg);
        A.queuedSeq = Math.min(A.queuedSeq, snap.seq - 1);                    // 失敗した分は未保存として残す
        clearTimeout(A.timer); A.timer = setTimeout(function () { A.timer = null; flushNow(); }, RETRY);
        return { ok: false, error: msg };
      });
    });
    return A.chain;
  }

  // ---- 入力 → 保存の予定 ----------------------------------------------------------------
  function schedule() {
    var now = Date.now(); if (!A.firstDirty) A.firstDirty = now;
    var wait = Math.max(0, Math.min(DEBOUNCE, A.firstDirty + MAXWAIT - now));
    clearTimeout(A.timer); A.timer = setTimeout(function () { A.timer = null; flushNow(); }, wait);
  }
  function touch() { A.editSeq++; if (A.state !== 'failed') setState('unsaved'); schedule(); }
  function flushNow() {
    clearTimeout(A.timer); A.timer = null; A.firstDirty = 0;
    if (A.editSeq <= A.queuedSeq && A.state !== 'failed') return A.chain;
    return enqueue(snapshot('auto'));
  }
  function saveNow(id, name, reason, copyPhotosFrom) {                           // 手動保存・名前をつけて保存・上書き
    clearTimeout(A.timer); A.timer = null; A.firstDirty = 0;
    if (id && id !== A.cur.id) { var h = DS.get(id); A.cur = { id: id, rev: h ? h.rev : 0, name: name }; root.setCurrentDraftId(id); }
    var snap = snapshot(reason || 'manual', id, name);
    if (snap && copyPhotosFrom && copyPhotosFrom !== snap.id) snap.copyPhotosFrom = copyPhotosFrom;   // 別名で新規保存：元の下書きに保存済みの写真も新しい下書きへ写す
    return enqueue(snap);
  }
  function cancel() { clearTimeout(A.timer); A.timer = null; A.firstDirty = 0; A.queuedSeq = A.editSeq; if (A.saving === 0 && A.state !== 'failed') setState('saved'); }
  // リセット：この画面はどの下書きも開いていない状態に戻す（次の入力は新しい「無題の下書き」になり、前の下書きを上書きしない・実機検証 2026-12-09）
  function detach() { cancel(); if (!INJECT.noDetach) A.cur = { id: null, rev: null }; }
  function opened(id) { var h = DS.get(id); A.cur = { id: id, rev: h ? h.rev : null, name: h ? h.name : null }; A.queuedSeq = A.editSeq; if (A.saving === 0) setState('saved'); }

  // 画面が裏に回る・閉じる（補助。iPhone は予告なく終了することがあるため、本命は入力中の保存）
  if (!INJECT.noBackgroundFlush && root.document) {
    document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'hidden') flushNow(); });
    root.addEventListener('pagehide', function () { flushNow(); });
    root.addEventListener('freeze', function () { flushNow(); });
  }

  // 他のタブ・画面が保存したら一覧を最新にする（表示用。保存先の判定は常に端末の正本で行う）
  root.addEventListener && root.addEventListener('storage', function (e) { if (e.key === DS.LS_KEY) DS.refresh().then(function () { try { root.renderDraftList(); root.updateCurrentDraftInfo(); } catch (x) {} }); });
  if (root.document) document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') DS.refresh().then(function () { try { root.renderDraftList(); } catch (x) {} }); });

  // ---- 起動 ------------------------------------------------------------------------
  function start() {
    render();
    DS.init({ exporter: function (map) { return root.setDrafts(map); } }).then(function (r) {
      var id = root.getCurrentDraftId(); var h = id ? DS.get(id) : null;      // 前回の下書きは案内だけ（開くのは「📂 復元」）
      if (r && r.wasPending && r.compatOk === false) A.compatWarn = '前回から、完了報告書の引用・復旧画面向けの書き出しが未完了です（再試行に失敗）。下書き本体は保存済みです。';
      render();
      try { root.renderDraftList(); root.updateCurrentDraftInfo(); } catch (e) {}
      if (h) note('前回の下書き「' + h.name + '」が保存されています（📂 復元で開けます）');
      root.__draftReady = true;
    }, function () { setState('failed', '保存領域を開けませんでした'); root.__draftReady = true; });
  }
  if (root.document && document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();

  root.DraftAutosave = { touch: touch, flushNow: flushNow, saveNow: saveNow, cancel: cancel, detach: detach, opened: opened, state: function () { return { state: A.state, editSeq: A.editSeq, savedSeq: A.savedSeq, queuedSeq: A.queuedSeq, cur: A.cur, compatWarn: A.compatWarn, saving: A.saving }; } };
})(typeof window !== 'undefined' ? window : this);
