/**
 * 우리 아이 학원 노트 (대현 · 우현)
 * 학원 스케줄 & 학원비 관리 + 다중 사용자 실시간 동기화
 */

(function () {
  'use strict';

  /* ========================================================================
     앱 기본 실시간 연동 설정 (선택)
     - 여기에 구글 시트 웹앱 URL 또는 Firebase DB URL을 넣어 배포하면,
       공유 파라미터 없이 기본 링크만 열어도 모든 앱 사용자에게 실시간 반영됩니다!
     ======================================================================== */

  const APP_CONFIG = {
    defaultSyncMode: 'local', // 'local' | 'sheets' | 'firebase'
    defaultSheetsUrl: '',     // 예: 'https://script.google.com/macros/s/.../exec'
    defaultFirebaseUrl: '',   // 예: 'https://your-project-default-rtdb.asia-southeast1.firebasedatabase.app'
    defaultFirebaseRoom: 'daehyun-woohyun'
  };

  /* ========================================================================
     상수 & 설정
     ======================================================================== */

  const STORAGE_KEY_DATA = 'academy_note_data_v1';
  const STORAGE_KEY_SYNC = 'academy_note_sync_v1';
  const STORAGE_KEY_UI = 'academy_note_ui_v1';
  const BROADCAST_CHANNEL_NAME = 'academy_note_realtime_v1';

  const CHILDREN = {
    daehyun: { id: 'daehyun', name: '대현' },
    woohyun: { id: 'woohyun', name: '우현' }
  };

  // 과목별 시간표 바탕색 파스텔 팔레트 (화이트 톤에서 한눈에 구분)
  const SUBJECT_PALETTE = [
    { key: 'sky',      label: '하늘',   bg: '#e0f2fe', border: '#7dd3fc', text: '#075985' },
    { key: 'mint',     label: '민트',   bg: '#dcfce7', border: '#86efac', text: '#166534' },
    { key: 'amber',    label: '레몬',   bg: '#fef3c7', border: '#fcd34d', text: '#92400e' },
    { key: 'lavender', label: '라벤더', bg: '#f3e8ff', border: '#d8b4fe', text: '#6b21a8' },
    { key: 'rose',     label: '로즈',   bg: '#ffe4e6', border: '#fda4af', text: '#9f1239' },
    { key: 'peach',    label: '피치',   bg: '#ffedd5', border: '#fdba74', text: '#9a3412' },
    { key: 'teal',     label: '청록',   bg: '#ccfbf1', border: '#5eead4', text: '#115e59' },
    { key: 'indigo',   label: '인디고', bg: '#e0e7ff', border: '#a5b4fc', text: '#3730a3' },
    { key: 'lime',     label: '라임',   bg: '#ecfccb', border: '#bef264', text: '#3f6212' },
    { key: 'fuchsia',  label: '라일락', bg: '#fae8ff', border: '#f0abfc', text: '#86198f' }
  ];

  const SUBJECT_PALETTE_MAP = Object.fromEntries(SUBJECT_PALETTE.map((p) => [p.key, p]));

  function guessColorKeyByName(name) {
    const n = String(name || '');
    if (/수학|연산|사고력|셈/.test(n)) return 'sky';
    if (/영어|회화|파닉스|어학|토플/.test(n)) return 'mint';
    if (/태권|합기|유도|체육|축구|농구|줄넘기|운동/.test(n)) return 'amber';
    if (/코딩|컴퓨터|로봇|과학|실험|SW|sw/.test(n)) return 'lavender';
    if (/피아노|음악|바이올린|플룻|성악|기타|드럼/.test(n)) return 'rose';
    if (/미술|그림|드로잉|공예|클레이/.test(n)) return 'fuchsia';
    if (/국어|논술|독서|글쓰기|웅변/.test(n)) return 'teal';
    if (/한자|역사|사회|중국어|일본어/.test(n)) return 'indigo';
    if (/수영|발레|댄스|스케이트|인라인/.test(n)) return 'lime';
    return null;
  }

  function normalizeSubjectName(name) {
    return String(name || '').trim().replace(/\s+/g, ' ').toLowerCase();
  }

  // 같은 과목명은 항상 같은 색, 다른 과목은 서로 다른 바탕색을 갖도록 색상 맵 계산
  function buildAcademyColorMap(academiesList) {
    const map = {};
    const nameToTheme = {};
    const used = new Set();

    // 1) 사용자가 직접 선택한 색상 우선 등록 (동일 과목명은 하나의 색상으로 통일)
    academiesList.forEach((a) => {
      if (a.color && SUBJECT_PALETTE_MAP[a.color]) {
        const normName = normalizeSubjectName(a.name);
        if (normName && nameToTheme[normName]) {
          map[a.id] = nameToTheme[normName];
          return;
        }
        const theme = SUBJECT_PALETTE_MAP[a.color];
        map[a.id] = theme;
        if (normName) nameToTheme[normName] = theme;
        used.add(theme.key);
      }
    });

    // 2) 미지정 학원은 동일 과목명 매칭 -> 키워드 추천 -> 안 쓴 색 순으로 자동 배정
    academiesList.forEach((a, idx) => {
      if (map[a.id]) return;
      const normName = normalizeSubjectName(a.name);
      if (normName && nameToTheme[normName]) {
        map[a.id] = nameToTheme[normName];
        return;
      }

      const guessed = guessColorKeyByName(a.name);
      let chosen = null;
      if (guessed && !used.has(guessed)) {
        chosen = SUBJECT_PALETTE_MAP[guessed];
      } else {
        chosen = SUBJECT_PALETTE.find((p) => !used.has(p.key)) || SUBJECT_PALETTE[idx % SUBJECT_PALETTE.length];
      }

      map[a.id] = chosen;
      if (normName) nameToTheme[normName] = chosen;
      used.add(chosen.key);
    });

    return map;
  }

  function pickNextUnusedColorKey() {
    const colorMap = buildAcademyColorMap(state.academies);
    const used = new Set(Object.values(colorMap).map((p) => p.key));
    const unused = SUBJECT_PALETTE.find((p) => !used.has(p.key));
    return unused ? unused.key : SUBJECT_PALETTE[state.academies.length % SUBJECT_PALETTE.length].key;
  }

  // 월(1) ~ 토(6), 일(0) 순서
  const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
  const DAY_SHORT = { 0: '일', 1: '월', 2: '화', 3: '수', 4: '목', 5: '금', 6: '토' };
  const DAY_FULL = {
    0: '일요일',
    1: '월요일',
    2: '화요일',
    3: '수요일',
    4: '목요일',
    5: '금요일',
    6: '토요일'
  };

  const HOUR_HEIGHT = 60;      // 주간 시간표 1시간 높이(px)
  const SHEETS_POLL_MS = 4000; // 구글 시트 실시간 감지 주기 (4초)
  const FB_RECONNECT_MS = 3000;

  // 현재 탭/세션 고유 ID (자기 자신이 보낸 브로드캐스트 구분용)
  const CLIENT_ID = `cli_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

  // 모달 내 복사용 구글 Apps Script 코드 (google-apps-script.gs와 동일)
  const GAS_SOURCE_CODE = `// Google 스프레드시트 > 확장 프로그램 > Apps Script에 붙여넣고
// [배포 > 새 배포 > 웹 앱 > 액세스 권한: 모든 사용자]로 배포하세요.

const SHEET_DATA = '_AppData';
const SHEET_SCHEDULE = '주간_학원시간표';
const SHEET_FEES = '월별_학원비';

function doGet(e) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const dataSheet = getOrCreateSheet_(ss, SHEET_DATA);
  const raw = dataSheet.getRange('A1').getValue();

  let payload = { updatedAt: 0, academies: [] };
  if (raw) {
    try {
      payload = JSON.parse(raw);
    } catch (err) {}
  }

  return jsonOut_({
    ok: true,
    updatedAt: payload.updatedAt || 0,
    academies: payload.academies || []
  });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const body = JSON.parse((e.postData && e.postData.contents) || '{}');
    const academies = Array.isArray(body.academies) ? body.academies : [];
    const updatedAt = Number(body.updatedAt) || Date.now();

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const dataSheet = getOrCreateSheet_(ss, SHEET_DATA);
    dataSheet.getRange('A1').setValue(JSON.stringify({ updatedAt: updatedAt, academies: academies }));

    writeReadableSheets_(ss, academies);
    return jsonOut_({ ok: true, updatedAt: updatedAt });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

function writeReadableSheets_(ss, academies) {
  const dayNames = ['일', '월', '화', '수', '목', '금', '토'];
  const childNames = { daehyun: '대현', woohyun: '우현' };

  // 1) 주간 시간표 시트 자동 정리
  const schedSheet = getOrCreateSheet_(ss, SHEET_SCHEDULE);
  schedSheet.clear();
  const schedRows = [['아이', '과목/학원명', '요일', '시작시간', '종료시간', '위치', '메모']];
  academies.forEach(function (a) {
    (a.sessions || []).forEach(function (s) {
      schedRows.push([
        childNames[a.child] || a.child,
        a.name || '',
        dayNames[s.day] || '',
        s.start || '',
        s.end || '',
        a.location || '',
        a.memo || ''
      ]);
    });
  });
  schedSheet.getRange(1, 1, schedRows.length, 7).setValues(schedRows);
  schedSheet.getRange(1, 1, 1, 7).setFontWeight('bold');
  schedSheet.autoResizeColumns(1, 7);

  // 2) 월 학원비 시트 자동 정리
  const feeSheet = getOrCreateSheet_(ss, SHEET_FEES);
  feeSheet.clear();
  const feeRows = [['아이', '과목/학원명', '수업요일', '월 학원비(원)', '결제일']];
  academies.forEach(function (a) {
    const days = (a.sessions || []).map(function (s) { return dayNames[s.day]; }).join(', ');
    feeRows.push([
      childNames[a.child] || a.child,
      a.name || '',
      days,
      Number(a.fee) || 0,
      a.payDay ? ('매월 ' + a.payDay + '일') : '-'
    ]);
  });
  feeSheet.getRange(1, 1, feeRows.length, 5).setValues(feeRows);
  feeSheet.getRange(1, 1, 1, 5).setFontWeight('bold');
  feeSheet.autoResizeColumns(1, 5);
}

function getOrCreateSheet_(ss, name) {
  return ss.getSheetByName(name) || ss.insertSheet(name);
}

function jsonOut_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}`;

  /* ========================================================================
     앱 상태 (State)
     ======================================================================== */

  const now = new Date();

  const state = {
    academies: [],
    updatedAt: 0,
    localRevision: 0,        // 로컬 수정 횟수 (오래된 원격 응답 덮어쓰기 방지)
    filterChild: 'all',      // 'all' | 'daehyun' | 'woohyun'
    activeView: 'weekly',    // 'weekly' | 'daily' | 'fees'
    selectedDay: now.getDay(),
    weeklyMinHour: 13,       // 주간 시간표 빈 슬롯 클릭 계산용
    sync: {
      mode: APP_CONFIG.defaultSyncMode || 'local',
      sheetsUrl: APP_CONFIG.defaultSheetsUrl || '',
      firebaseUrl: APP_CONFIG.defaultFirebaseUrl || '',
      firebaseRoom: APP_CONFIG.defaultFirebaseRoom || 'daehyun-woohyun',
      status: 'local',       // 'local' | 'syncing' | 'connected' | 'error'
      lastSyncedAt: null,
      errorMsg: ''
    },
    formCustomMode: false
  };

  let sheetsPollTimer = null;
  let firebaseEventSource = null;
  let firebaseReconnectTimer = null;
  let broadcastChannel = null;

  // 쓰기 큐 (연속 수정 시 데이터 유실 및 경합 방지)
  let isPushing = false;
  let hasQueuedPush = false;
  let isPulling = false;

  /* ========================================================================
     DOM 캐시
     ======================================================================== */

  const dom = {};

  function cacheDom() {
    dom.todaySummary = document.getElementById('todaySummary');
    dom.btnOpenSync = document.getElementById('btnOpenSync');
    dom.syncDot = document.getElementById('syncDot');
    dom.syncLabel = document.getElementById('syncLabel');
    dom.btnDesktopAdd = document.getElementById('btnDesktopAdd');
    dom.btnMobileAdd = document.getElementById('btnMobileAdd');

    dom.childTabs = document.querySelectorAll('.child-tab');
    dom.countAll = document.getElementById('countAll');
    dom.countDaehyun = document.getElementById('countDaehyun');
    dom.countWoohyun = document.getElementById('countWoohyun');

    dom.viewTabs = document.querySelectorAll('.view-tab, .bottom-nav-item');
    dom.viewWeekly = document.getElementById('viewWeekly');
    dom.viewDaily = document.getElementById('viewDaily');
    dom.viewFees = document.getElementById('viewFees');

    // 주간 시간표
    dom.weeklyStats = document.getElementById('weeklyStats');
    dom.timetableGrid = document.getElementById('timetableGrid');

    // 요일별 상세
    dom.daySelector = document.getElementById('daySelector');
    dom.dailyTitle = document.getElementById('dailyTitle');
    dom.dailyCountBadge = document.getElementById('dailyCountBadge');
    dom.dailyList = document.getElementById('dailyList');

    // 학원비
    dom.feeSummaryLabel = document.getElementById('feeSummaryLabel');
    dom.feeTotalAmount = document.getElementById('feeTotalAmount');
    dom.feeAcademyCount = document.getElementById('feeAcademyCount');
    dom.feeRatioWrap = document.getElementById('feeRatioWrap');
    dom.feeRatioDaehyun = document.getElementById('feeRatioDaehyun');
    dom.feeRatioWoohyun = document.getElementById('feeRatioWoohyun');
    dom.feeChildSplit = document.getElementById('feeChildSplit');
    dom.feeDaehyunCount = document.getElementById('feeDaehyunCount');
    dom.feeWoohyunCount = document.getElementById('feeWoohyunCount');
    dom.feeDaehyunTotal = document.getElementById('feeDaehyunTotal');
    dom.feeWoohyunTotal = document.getElementById('feeWoohyunTotal');
    dom.feeList = document.getElementById('feeList');

    // 학원 추가/수정 모달
    dom.academyModal = document.getElementById('academyModal');
    dom.modalTitle = document.getElementById('modalTitle');
    dom.academyForm = document.getElementById('academyForm');
    dom.editAcademyId = document.getElementById('editAcademyId');
    dom.inputName = document.getElementById('inputName');
    dom.colorSwatchGrid = document.getElementById('colorSwatchGrid');
    dom.inputColor = document.getElementById('inputColor');
    dom.btnToggleCustomTimes = document.getElementById('btnToggleCustomTimes');
    dom.simpleScheduleBox = document.getElementById('simpleScheduleBox');
    dom.formDayPills = document.getElementById('formDayPills');
    dom.inputStartTime = document.getElementById('inputStartTime');
    dom.inputEndTime = document.getElementById('inputEndTime');
    dom.customScheduleBox = document.getElementById('customScheduleBox');
    dom.customSessionRows = document.getElementById('customSessionRows');
    dom.btnAddSessionRow = document.getElementById('btnAddSessionRow');
    dom.inputFee = document.getElementById('inputFee');
    dom.inputPayDay = document.getElementById('inputPayDay');
    dom.inputLocation = document.getElementById('inputLocation');
    dom.inputMemo = document.getElementById('inputMemo');
    dom.formError = document.getElementById('formError');
    dom.btnDeleteAcademy = document.getElementById('btnDeleteAcademy');
    dom.btnSaveAcademy = document.getElementById('btnSaveAcademy');

    // 동기화/공유 모달
    dom.syncModal = document.getElementById('syncModal');
    dom.syncModeBadge = document.getElementById('syncModeBadge');
    dom.syncStatusDesc = document.getElementById('syncStatusDesc');
    dom.btnSyncNow = document.getElementById('btnSyncNow');
    dom.shareLinkInput = document.getElementById('shareLinkInput');
    dom.shareLinkHelp = document.getElementById('shareLinkHelp');
    dom.btnCopyShareLink = document.getElementById('btnCopyShareLink');
    dom.syncTabs = document.querySelectorAll('.sync-tab');
    dom.panelSheets = document.getElementById('panelSheets');
    dom.panelFirebase = document.getElementById('panelFirebase');
    dom.panelBackup = document.getElementById('panelBackup');
    dom.inputSheetsUrl = document.getElementById('inputSheetsUrl');
    dom.btnConnectSheets = document.getElementById('btnConnectSheets');
    dom.btnDisconnectSheets = document.getElementById('btnDisconnectSheets');
    dom.gasCodePreview = document.getElementById('gasCodePreview');
    dom.btnCopyGasCode = document.getElementById('btnCopyGasCode');
    dom.inputFirebaseUrl = document.getElementById('inputFirebaseUrl');
    dom.inputFirebaseRoom = document.getElementById('inputFirebaseRoom');
    dom.btnConnectFirebase = document.getElementById('btnConnectFirebase');
    dom.btnDisconnectFirebase = document.getElementById('btnDisconnectFirebase');
    dom.btnExportJson = document.getElementById('btnExportJson');
    dom.inputImportJson = document.getElementById('inputImportJson');
    dom.btnLoadSample = document.getElementById('btnLoadSample');
    dom.btnClearAll = document.getElementById('btnClearAll');

    dom.toastContainer = document.getElementById('toastContainer');
  }

  /* ========================================================================
     유틸리티 함수
     ======================================================================== */

  function uid(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function timeToMin(t) {
    if (!t || !t.includes(':')) return 0;
    const [h, m] = t.split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  }

  function minToTime(totalMin) {
    const clamped = Math.max(0, Math.min(23 * 60 + 59, totalMin));
    const h = Math.floor(clamped / 60);
    const m = clamped % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  function formatDuration(start, end) {
    const diff = timeToMin(end) - timeToMin(start);
    if (diff <= 0) return '';
    const h = Math.floor(diff / 60);
    const m = diff % 60;
    if (h > 0 && m > 0) return `${h}시간 ${m}분`;
    if (h > 0) return `${h}시간`;
    return `${m}분`;
  }

  function formatCurrency(num) {
    const n = Number(num) || 0;
    return `${n.toLocaleString('ko-KR')}원`;
  }

  function formatClock(ts) {
    if (!ts) return '';
    const d = new Date(ts);
    return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
  }

  function showToast(msg) {
    const el = document.createElement('div');
    el.className = 'toast';
    el.textContent = msg;
    dom.toastContainer.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(6px)';
      el.style.transition = 'opacity 0.2s, transform 0.2s';
      setTimeout(() => el.remove(), 220);
    }, 2400);
  }

  function copyToClipboard(text, successMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => showToast(successMsg),
        () => fallbackCopy(text, successMsg)
      );
    } else {
      fallbackCopy(text, successMsg);
    }
  }

  function fallbackCopy(text, successMsg) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
      showToast(successMsg);
    } catch {
      showToast('복사에 실패했습니다. 직접 선택해 복사해 주세요.');
    }
    ta.remove();
  }

  function encodeBase64Utf8(str) {
    const bytes = new TextEncoder().encode(str);
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function decodeBase64Utf8(b64) {
    const norm = b64.replace(/-/g, '+').replace(/_/g, '/');
    const pad = norm.length % 4 ? '='.repeat(4 - (norm.length % 4)) : '';
    const bin = atob(norm + pad);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }

  /* ========================================================================
     샘플 데이터 & 로컬 저장소
     ======================================================================== */

  function createSampleAcademies() {
    return [
      {
        id: 'sample_1',
        child: 'daehyun',
        name: '수학 학원',
        color: 'sky',
        sessions: [
          { id: 's1', day: 1, start: '15:00', end: '16:30' },
          { id: 's2', day: 3, start: '15:00', end: '16:30' },
          { id: 's3', day: 5, start: '15:00', end: '16:30' }
        ],
        fee: 320000,
        payDay: 5,
        location: '센트럴타워 4층',
        memo: '오답노트 지참'
      },
      {
        id: 'sample_2',
        child: 'daehyun',
        name: '영어 회화',
        color: 'mint',
        sessions: [
          { id: 's4', day: 2, start: '16:00', end: '17:30' },
          { id: 's5', day: 4, start: '16:00', end: '17:30' }
        ],
        fee: 260000,
        payDay: 10,
        location: '글로벌어학원 2층',
        memo: '단어 시험 있는 날'
      },
      {
        id: 'sample_3',
        child: 'daehyun',
        name: '코딩 랩',
        color: 'lavender',
        sessions: [
          { id: 's6', day: 6, start: '10:00', end: '12:00' }
        ],
        fee: 180000,
        payDay: 15,
        location: '미래SW교육원',
        memo: '노트북 챙기기'
      },
      {
        id: 'sample_4',
        child: 'woohyun',
        name: '태권도',
        color: 'amber',
        sessions: [
          { id: 's7', day: 1, start: '15:30', end: '16:30' },
          { id: 's8', day: 3, start: '15:30', end: '16:30' },
          { id: 's9', day: 5, start: '15:30', end: '16:30' }
        ],
        fee: 150000,
        payDay: 5,
        location: '용인대 태권도장',
        memo: '셔틀 15:15 정문 탑승'
      },
      {
        id: 'sample_5',
        child: 'woohyun',
        name: '피아노',
        color: 'rose',
        sessions: [
          { id: 's10', day: 2, start: '14:30', end: '15:30' },
          { id: 's11', day: 4, start: '14:30', end: '15:30' }
        ],
        fee: 160000,
        payDay: 10,
        location: '하모니 음악학원',
        memo: '체르니 교재'
      },
      {
        id: 'sample_6',
        child: 'woohyun',
        name: '창의 미술',
        color: 'fuchsia',
        sessions: [
          { id: 's12', day: 6, start: '10:30', end: '12:00' }
        ],
        fee: 140000,
        payDay: 20,
        location: '아뜰리에 미술',
        memo: '앞치마 학원 보관'
      }
    ];
  }

  function loadLocalData() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_DATA);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed.academies)) {
          state.academies = parsed.academies;
          state.updatedAt = parsed.updatedAt || Date.now();
          return true;
        }
      }
    } catch (err) {
      console.warn('로컬 데이터 파싱 실패:', err);
    }
    return false;
  }

  function saveLocalData() {
    try {
      localStorage.setItem(
        STORAGE_KEY_DATA,
        JSON.stringify({ updatedAt: state.updatedAt, academies: state.academies })
      );
    } catch (err) {
      console.warn('로컬 저장 실패:', err);
    }
  }

  function loadSyncConfig() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_SYNC);
      if (raw) {
        const cfg = JSON.parse(raw);
        if (cfg.manuallyDisconnected) {
          state.sync.mode = 'local';
          state.sync.sheetsUrl = cfg.sheetsUrl || APP_CONFIG.defaultSheetsUrl || '';
          state.sync.firebaseUrl = cfg.firebaseUrl || APP_CONFIG.defaultFirebaseUrl || '';
          state.sync.firebaseRoom = cfg.firebaseRoom || APP_CONFIG.defaultFirebaseRoom || 'daehyun-woohyun';
          return;
        }
        state.sync.mode = (cfg.mode && cfg.mode !== 'local') ? cfg.mode : (APP_CONFIG.defaultSyncMode || 'local');
        state.sync.sheetsUrl = cfg.sheetsUrl || APP_CONFIG.defaultSheetsUrl || '';
        state.sync.firebaseUrl = cfg.firebaseUrl || APP_CONFIG.defaultFirebaseUrl || '';
        state.sync.firebaseRoom = cfg.firebaseRoom || APP_CONFIG.defaultFirebaseRoom || 'daehyun-woohyun';
      }
    } catch (err) {
      console.warn('동기화 설정 로드 실패:', err);
    }
  }

  function saveSyncConfig(manuallyDisconnected) {
    try {
      localStorage.setItem(
        STORAGE_KEY_SYNC,
        JSON.stringify({
          mode: state.sync.mode,
          sheetsUrl: state.sync.sheetsUrl,
          firebaseUrl: state.sync.firebaseUrl,
          firebaseRoom: state.sync.firebaseRoom,
          manuallyDisconnected: Boolean(manuallyDisconnected)
        })
      );
    } catch (err) {
      console.warn('동기화 설정 저장 실패:', err);
    }
  }

  function loadUiPrefs() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY_UI);
      if (raw) {
        const prefs = JSON.parse(raw);
        if (prefs.activeView) state.activeView = prefs.activeView;
        if (prefs.filterChild) state.filterChild = prefs.filterChild;
      }
    } catch {}
  }

  function saveUiPrefs() {
    try {
      localStorage.setItem(
        STORAGE_KEY_UI,
        JSON.stringify({
          activeView: state.activeView,
          filterChild: state.filterChild
        })
      );
    } catch {}
  }

  /* ========================================================================
     실시간 동기화 엔진
     1) 같은 브라우저 다른 탭: BroadcastChannel + storage 이벤트 즉시 반영
     2) 구글 시트: 쓰기 큐(누락 방지) + 4초 자동 폴링 + 포커스 복귀 즉시 동기화
     3) Firebase Realtime DB: EventSource(SSE) 실시간 푸시 + 자동 재연결
     ======================================================================== */

  function initSameDeviceRealtime() {
    if ('BroadcastChannel' in window) {
      try {
        broadcastChannel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
        broadcastChannel.onmessage = (evt) => {
          const msg = evt.data;
          if (!msg || msg.sender === CLIENT_ID) return;
          if (msg.type === 'DATA_UPDATE' && Array.isArray(msg.academies)) {
            applyRemoteData(msg.academies, msg.updatedAt, '다른 화면의');
          }
        };
      } catch (err) {
        console.warn('BroadcastChannel 초기화 실패:', err);
      }
    }

    // BroadcastChannel 미지원 환경 대비 storage 이벤트 병행
    window.addEventListener('storage', (evt) => {
      if (evt.key === STORAGE_KEY_DATA && evt.newValue) {
        try {
          const parsed = JSON.parse(evt.newValue);
          if (Array.isArray(parsed.academies)) {
            applyRemoteData(parsed.academies, parsed.updatedAt, '다른 화면의');
          }
        } catch {}
      }
    });
  }

  function notifyOtherTabs() {
    if (!broadcastChannel) return;
    try {
      broadcastChannel.postMessage({
        type: 'DATA_UPDATE',
        sender: CLIENT_ID,
        updatedAt: state.updatedAt,
        academies: state.academies
      });
    } catch {}
  }

  function commitLocalChange(toastMessage) {
    state.updatedAt = Math.max(Date.now(), state.updatedAt + 1);
    state.localRevision += 1;
    saveLocalData();
    notifyOtherTabs();
    renderAll();
    if (toastMessage) showToast(toastMessage);

    if (state.sync.mode === 'sheets' && state.sync.sheetsUrl) {
      enqueueCloudPush();
    } else if (state.sync.mode === 'firebase' && state.sync.firebaseUrl) {
      enqueueCloudPush();
    }
  }

  function enqueueCloudPush() {
    if (isPushing) {
      hasQueuedPush = true;
      return;
    }
    flushCloudPush();
  }

  async function flushCloudPush() {
    isPushing = true;
    hasQueuedPush = false;

    try {
      if (state.sync.mode === 'sheets' && state.sync.sheetsUrl) {
        await pushToSheets();
      } else if (state.sync.mode === 'firebase' && state.sync.firebaseUrl) {
        await pushToFirebase();
      }
    } finally {
      isPushing = false;
      if (hasQueuedPush) {
        flushCloudPush();
      }
    }
  }

  function flashUpdatedUi() {
    document.querySelectorAll('.tt-event, .daily-card, .fee-card').forEach((el) => {
      el.classList.remove('is-remote-flash');
      void el.offsetWidth;
      el.classList.add('is-remote-flash');
    });
  }

  function applyRemoteData(remoteAcademies, remoteUpdatedAt, sourceLabel) {
    if (!Array.isArray(remoteAcademies)) return;
    const rTime = Number(remoteUpdatedAt) || 0;
    const localJson = JSON.stringify(state.academies);
    const remoteJson = JSON.stringify(remoteAcademies);

    const shouldApply =
      rTime > state.updatedAt ||
      (rTime === 0 && state.academies.length === 0 && remoteAcademies.length > 0);

    if (shouldApply) {
      const changed = localJson !== remoteJson;
      state.academies = remoteAcademies;
      state.updatedAt = rTime || Date.now();
      saveLocalData();
      if (changed) {
        renderAll();
        flashUpdatedUi();
        if (sourceLabel) showToast(`${sourceLabel} 변경사항이 실시간 반영되었습니다.`);
      }
    }
  }

  function setSyncStatus(status, errorMsg) {
    state.sync.status = status;
    state.sync.errorMsg = errorMsg || '';
    if (status === 'connected') {
      state.sync.lastSyncedAt = Date.now();
    }
    renderSyncUi();
  }

  // --- 구글 시트 (Apps Script) ---
  async function pullFromSheets(silent) {
    if (!state.sync.sheetsUrl || isPushing || isPulling) return;
    isPulling = true;
    const revAtStart = state.localRevision;
    if (!silent) setSyncStatus('syncing');

    try {
      const sep = state.sync.sheetsUrl.includes('?') ? '&' : '?';
      const url = `${state.sync.sheetsUrl}${sep}action=get&_t=${Date.now()}`;
      const res = await fetch(url, { method: 'GET', redirect: 'follow', cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || '시트 응답 오류');

      // 요청 도중 로컬에서 새 수정이 발생했다면 오래된 응답 무시
      if (revAtStart !== state.localRevision) return;

      if ((!data.academies || data.academies.length === 0) && state.academies.length > 0 && !data.updatedAt) {
        enqueueCloudPush();
      } else {
        applyRemoteData(data.academies || [], data.updatedAt || 0, silent ? '가족의' : '');
      }
      setSyncStatus('connected');
    } catch (err) {
      console.error('구글 시트 동기화 오류:', err);
      setSyncStatus('error', '구글 시트 연결을 확인해 주세요 (웹 앱 권한: 모든 사용자).');
    } finally {
      isPulling = false;
    }
  }

  async function pushToSheets() {
    if (!state.sync.sheetsUrl) return;
    setSyncStatus('syncing');
    try {
      // CORS Preflight를 피하기 위해 text/plain 사용 (Apps Script 정석 패턴)
      const res = await fetch(state.sync.sheetsUrl, {
        method: 'POST',
        redirect: 'follow',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({
          action: 'save',
          updatedAt: state.updatedAt,
          academies: state.academies
        })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!data.ok) throw new Error(data.error || '저장 실패');
      setSyncStatus('connected');
    } catch (err) {
      console.error('구글 시트 저장 오류:', err);
      setSyncStatus('error', '구글 시트 저장에 실패했습니다. 네트워크/URL을 확인하세요.');
    }
  }

  // --- Firebase Realtime Database (REST + SSE 실시간 스트림) ---
  function getFirebaseEndpoint() {
    const base = state.sync.firebaseUrl.trim().replace(/\/+$/, '');
    const room = (state.sync.firebaseRoom || 'daehyun-woohyun').trim().replace(/[^a-zA-Z0-9_-]/g, '');
    return `${base}/family_schedules/${room || 'default'}.json`;
  }

  async function pullFromFirebase(silent) {
    if (!state.sync.firebaseUrl || isPushing) return;
    const revAtStart = state.localRevision;
    if (!silent) setSyncStatus('syncing');
    try {
      const res = await fetch(getFirebaseEndpoint(), { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (revAtStart !== state.localRevision) return;

      if (!data || !Array.isArray(data.academies)) {
        if (state.academies.length > 0) {
          enqueueCloudPush();
        }
      } else {
        applyRemoteData(data.academies, data.updatedAt || 0, silent ? '가족의' : '');
      }
      setSyncStatus('connected');
    } catch (err) {
      console.error('Firebase 불러오기 오류:', err);
      setSyncStatus('error', 'Firebase DB URL 또는 읽기/쓰기 권한을 확인해 주세요.');
    }
  }

  async function pushToFirebase() {
    if (!state.sync.firebaseUrl) return;
    setSyncStatus('syncing');
    try {
      const res = await fetch(getFirebaseEndpoint(), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          updatedAt: state.updatedAt,
          academies: state.academies
        })
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setSyncStatus('connected');
    } catch (err) {
      console.error('Firebase 저장 오류:', err);
      setSyncStatus('error', 'Firebase 저장에 실패했습니다.');
    }
  }

  function startFirebaseStream() {
    if (firebaseEventSource) {
      firebaseEventSource.close();
      firebaseEventSource = null;
    }
    if (firebaseReconnectTimer) {
      clearTimeout(firebaseReconnectTimer);
      firebaseReconnectTimer = null;
    }
    if (!state.sync.firebaseUrl) return;

    try {
      const es = new EventSource(getFirebaseEndpoint());
      firebaseEventSource = es;

      const handleStreamEvent = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          if (msg && msg.path === '/' && msg.data && Array.isArray(msg.data.academies)) {
            applyRemoteData(msg.data.academies, msg.data.updatedAt || 0, '가족의');
            setSyncStatus('connected');
          } else if (msg && msg.path && msg.path !== '/') {
            // 부분 변경 이벤트 발생 시 전체 최신 상태 동기화
            pullFromFirebase(true);
          }
        } catch {}
      };

      es.addEventListener('put', handleStreamEvent);
      es.addEventListener('patch', handleStreamEvent);

      es.onerror = () => {
        if (es.readyState === EventSource.CLOSED && state.sync.mode === 'firebase') {
          setSyncStatus('error', '실시간 연결을 재시도하는 중...');
          firebaseReconnectTimer = setTimeout(() => {
            if (state.sync.mode === 'firebase') startFirebaseStream();
          }, FB_RECONNECT_MS);
        }
      };
    } catch (err) {
      console.warn('SSE 구독 실패:', err);
    }
  }

  function stopSyncWatchers() {
    if (sheetsPollTimer) {
      clearInterval(sheetsPollTimer);
      sheetsPollTimer = null;
    }
    if (firebaseEventSource) {
      firebaseEventSource.close();
      firebaseEventSource = null;
    }
    if (firebaseReconnectTimer) {
      clearTimeout(firebaseReconnectTimer);
      firebaseReconnectTimer = null;
    }
  }

  function startSyncEngine() {
    stopSyncWatchers();
    if (state.sync.mode === 'sheets' && state.sync.sheetsUrl) {
      pullFromSheets(false);
      sheetsPollTimer = setInterval(() => {
        if (!document.hidden && navigator.onLine !== false) {
          pullFromSheets(true);
        }
      }, SHEETS_POLL_MS);
    } else if (state.sync.mode === 'firebase' && state.sync.firebaseUrl) {
      pullFromFirebase(false).then(() => startFirebaseStream());
    } else {
      setSyncStatus('local');
    }
  }

  // URL 파라미터로 전달된 가족 공유 링크 자동 연결
  function handleIncomingShareLink() {
    const params = new URLSearchParams(window.location.search);
    const mode = params.get('mode');
    const url = params.get('url');
    const room = params.get('room');

    if (mode === 'sheets' && url) {
      state.sync.mode = 'sheets';
      state.sync.sheetsUrl = url;
      saveSyncConfig();
      showToast('가족 구글 시트에 실시간 연결되었습니다!');
      return true;
    }

    if (mode === 'firebase' && url) {
      state.sync.mode = 'firebase';
      state.sync.firebaseUrl = url;
      state.sync.firebaseRoom = room || 'daehyun-woohyun';
      saveSyncConfig();
      showToast('가족 Firebase에 실시간 연결되었습니다!');
      return true;
    }

    // 로컬 스냅샷 공유 링크 (#data=...)
    if (window.location.hash && window.location.hash.startsWith('#data=')) {
      try {
        const encoded = window.location.hash.slice(6);
        const parsed = JSON.parse(decodeBase64Utf8(encoded));
        if (Array.isArray(parsed)) {
          state.academies = parsed;
          state.updatedAt = Date.now();
          saveLocalData();
          history.replaceState(null, '', window.location.pathname + window.location.search);
          showToast('가족이 공유한 시간표 데이터를 불러왔습니다!');
          return true;
        }
      } catch (err) {
        console.warn('공유 데이터 해석 실패:', err);
      }
    }

    return false;
  }

  function buildShareUrl() {
    const base = window.location.href.split(/[?#]/)[0];
    if (state.sync.mode === 'sheets' && state.sync.sheetsUrl) {
      if (APP_CONFIG.defaultSyncMode === 'sheets' && state.sync.sheetsUrl === APP_CONFIG.defaultSheetsUrl) {
        return base;
      }
      const p = new URLSearchParams({ mode: 'sheets', url: state.sync.sheetsUrl });
      return `${base}?${p.toString()}`;
    }
    if (state.sync.mode === 'firebase' && state.sync.firebaseUrl) {
      const p = new URLSearchParams({
        mode: 'firebase',
        url: state.sync.firebaseUrl,
        room: state.sync.firebaseRoom || 'daehyun-woohyun'
      });
      return `${base}?${p.toString()}`;
    }
    try {
      const encoded = encodeBase64Utf8(JSON.stringify(state.academies));
      return `${base}#data=${encoded}`;
    } catch {
      return base;
    }
  }

  /* ========================================================================
     필터 & 조회 헬퍼
     ======================================================================== */

  function getFilteredAcademies() {
    if (state.filterChild === 'all') return state.academies;
    return state.academies.filter((a) => a.child === state.filterChild);
  }

  function getFlattenedSessions(academiesList) {
    const out = [];
    academiesList.forEach((acad) => {
      (acad.sessions || []).forEach((sess) => {
        out.push({
          academyId: acad.id,
          sessionId: sess.id,
          child: acad.child,
          name: acad.name,
          day: Number(sess.day),
          start: sess.start,
          end: sess.end,
          startMin: timeToMin(sess.start),
          endMin: timeToMin(sess.end),
          fee: Number(acad.fee) || 0,
          payDay: acad.payDay || '',
          location: acad.location || '',
          memo: acad.memo || ''
        });
      });
    });
    return out;
  }

  /* ========================================================================
     렌더링 - 헤더 & 카운트
     ======================================================================== */

  function renderHeaderAndCounts() {
    const todayDay = new Date().getDay();
    const todayCount = getFlattenedSessions(state.academies).filter((s) => s.day === todayDay).length;
    dom.todaySummary.textContent = `오늘(${DAY_SHORT[todayDay]}) 수업 ${todayCount}건 · 대현·우현`;

    const daehyunCnt = state.academies.filter((a) => a.child === 'daehyun').length;
    const woohyunCnt = state.academies.filter((a) => a.child === 'woohyun').length;
    dom.countAll.textContent = state.academies.length;
    dom.countDaehyun.textContent = daehyunCnt;
    dom.countWoohyun.textContent = woohyunCnt;

    dom.childTabs.forEach((btn) => {
      const active = btn.dataset.child === state.filterChild;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-selected', String(active));
    });

    dom.viewTabs.forEach((btn) => {
      const active = btn.dataset.view === state.activeView;
      btn.classList.toggle('active', active);
      if (btn.getAttribute('role') === 'tab') {
        btn.setAttribute('aria-selected', String(active));
      }
    });

    dom.viewWeekly.classList.toggle('active', state.activeView === 'weekly');
    dom.viewDaily.classList.toggle('active', state.activeView === 'daily');
    dom.viewFees.classList.toggle('active', state.activeView === 'fees');
  }

  /* ========================================================================
     렌더링 - 1. 주간 시간표 (겹침 자동 열 분할 + 빈 슬롯 클릭 추가)
     ======================================================================== */

  function computeOverlapLayout(events) {
    if (!events.length) return [];
    const sorted = [...events].sort((a, b) => a.startMin - b.startMin || b.endMin - a.endMin);
    const positioned = [];

    let cluster = [];
    let clusterEnd = -1;

    function flushCluster() {
      if (!cluster.length) return;
      const colEnds = [];
      const placed = cluster.map((ev) => {
        let colIdx = colEnds.findIndex((endTime) => endTime <= ev.startMin);
        if (colIdx === -1) {
          colIdx = colEnds.length;
          colEnds.push(ev.endMin);
        } else {
          colEnds[colIdx] = ev.endMin;
        }
        return { ...ev, colIdx };
      });
      const totalCols = colEnds.length;
      placed.forEach((item) => {
        positioned.push({ ...item, totalCols });
      });
      cluster = [];
      clusterEnd = -1;
    }

    sorted.forEach((ev) => {
      if (cluster.length > 0 && ev.startMin >= clusterEnd) {
        flushCluster();
      }
      cluster.push(ev);
      if (ev.endMin > clusterEnd) clusterEnd = ev.endMin;
    });
    flushCluster();

    return positioned;
  }

  function renderWeeklyView() {
    const filtered = getFilteredAcademies();
    const sessions = getFlattenedSessions(filtered);
    const useSubjectColors = state.filterChild !== 'all';
    const colorMap = useSubjectColors ? buildAcademyColorMap(filtered) : {};

    const visibleDays = WEEK_ORDER;
    const colTemplate = `52px repeat(${visibleDays.length}, minmax(76px, 1fr))`;

    const totalMins = sessions.reduce((acc, s) => acc + Math.max(0, s.endMin - s.startMin), 0);
    const totalH = (totalMins / 60).toFixed(1).replace(/\.0$/, '');
    dom.weeklyStats.textContent = `주 ${sessions.length}회 · 총 ${totalH}시간`;

    let minHour = 13;
    let maxHour = 20;
    sessions.forEach((s) => {
      const sh = Math.floor(s.startMin / 60);
      const eh = Math.ceil(s.endMin / 60);
      if (sh < minHour) minHour = Math.max(7, sh);
      if (eh > maxHour) maxHour = Math.min(23, eh);
    });
    state.weeklyMinHour = minHour;
    const totalHours = Math.max(6, maxHour - minHour);
    const bodyHeight = totalHours * HOUR_HEIGHT;

    const today = new Date();
    const todayDay = today.getDay();
    const nowMin = today.getHours() * 60 + today.getMinutes();

    let headerHtml = `<div class="tt-header-row" style="grid-template-columns: ${colTemplate}">`;
    headerHtml += `<div class="tt-corner">시간</div>`;
    visibleDays.forEach((d) => {
      const isToday = d === todayDay;
      const cls = [
        'tt-day-head',
        isToday ? 'is-today' : '',
        d === 6 ? 'is-sat' : '',
        d === 0 ? 'is-sun' : ''
      ].filter(Boolean).join(' ');
      headerHtml += `
        <button type="button" class="${cls}" data-jump-day="${d}" title="${DAY_FULL[d]} 상세 보기">
          <span>${DAY_SHORT[d]}</span>
          ${isToday ? '<span class="tt-today-pill">오늘</span>' : ''}
        </button>`;
    });
    headerHtml += `</div>`;

    let timeLabelsHtml = '';
    for (let h = minHour; h <= maxHour; h++) {
      const top = (h - minHour) * HOUR_HEIGHT;
      if (h < maxHour) {
        timeLabelsHtml += `<div class="tt-hour-label" style="top: ${top + 10}px">${String(h).padStart(2, '0')}:00</div>`;
      }
    }

    let dayColsHtml = '';
    visibleDays.forEach((d) => {
      const isToday = d === todayDay;
      const dayEvents = computeOverlapLayout(sessions.filter((s) => s.day === d));

      let blocksHtml = '';
      dayEvents.forEach((ev) => {
        const topPx = ((ev.startMin - minHour * 60) / 60) * HOUR_HEIGHT;
        const heightPx = Math.max(30, ((ev.endMin - ev.startMin) / 60) * HOUR_HEIGHT - 2);
        const widthPct = 100 / ev.totalCols;
        const leftPct = ev.colIdx * widthPct;
        const childName = CHILDREN[ev.child]?.name || ev.child;
        const isCompact = heightPx < 48 || ev.totalCols > 1;
        const theme = useSubjectColors ? (colorMap[ev.academyId] || SUBJECT_PALETTE[0]) : null;
        const subjectStyle = theme
          ? `background-color:${theme.bg}; border-top-color:${theme.border}; border-right-color:${theme.border}; border-bottom-color:${theme.border}; color:${theme.text};`
          : '';

        blocksHtml += `
          <button
            type="button"
            class="tt-event child-${escapeHtml(ev.child)}"
            data-edit-academy="${escapeHtml(ev.academyId)}"
            style="top:${topPx + 1}px; height:${heightPx}px; left:calc(${leftPct}% + 2px); width:calc(${widthPct}% - 4px); ${subjectStyle}"
            title="${escapeHtml(childName)} - ${escapeHtml(ev.name)} (${ev.start}~${ev.end})"
          >
            <div class="tt-event-top">
              ${state.filterChild === 'all' ? `<span class="tt-event-child">${escapeHtml(childName)}</span>` : ''}
              <span class="tt-event-title">${escapeHtml(ev.name)}</span>
            </div>
            <span class="tt-event-time">${ev.start}~${ev.end}</span>
            ${!isCompact && ev.location ? `<span class="tt-event-loc">${escapeHtml(ev.location)}</span>` : ''}
          </button>`;
      });

      let nowLineHtml = '';
      if (isToday && nowMin >= minHour * 60 && nowMin <= maxHour * 60) {
        const nowTop = ((nowMin - minHour * 60) / 60) * HOUR_HEIGHT;
        nowLineHtml = `<div class="tt-now-line" style="top:${nowTop}px"></div>`;
      }

      dayColsHtml += `
        <div class="tt-day-col ${isToday ? 'is-today' : ''}" data-day-col="${d}" style="height:${bodyHeight}px; background-size: 100% ${HOUR_HEIGHT}px;">
          ${nowLineHtml}
          ${blocksHtml}
        </div>`;
    });

    dom.timetableGrid.innerHTML = `
      ${headerHtml}
      <div class="tt-body" style="grid-template-columns: ${colTemplate}">
        <div class="tt-time-col" style="height:${bodyHeight}px">${timeLabelsHtml}</div>
        ${dayColsHtml}
      </div>
    `;
  }

  /* ========================================================================
     렌더링 - 2. 요일별 상세 보기
     ======================================================================== */

  function renderDailyView() {
    const filtered = getFilteredAcademies();
    const allSessions = getFlattenedSessions(filtered);
    const todayDay = new Date().getDay();

    dom.daySelector.innerHTML = WEEK_ORDER.map((d) => {
      const dayItems = allSessions.filter((s) => s.day === d);
      const hasD = dayItems.some((s) => s.child === 'daehyun');
      const hasW = dayItems.some((s) => s.child === 'woohyun');
      const isActive = d === state.selectedDay;
      const isToday = d === todayDay;

      return `
        <button type="button" class="day-btn ${isActive ? 'active' : ''} ${isToday ? 'is-today' : ''}" data-select-day="${d}" role="tab" aria-selected="${isActive}">
          <span>${DAY_SHORT[d]}</span>
          <span class="day-btn-dots">
            ${hasD ? '<span class="dot dot-daehyun"></span>' : ''}
            ${hasW ? '<span class="dot dot-woohyun"></span>' : ''}
          </span>
        </button>`;
    }).join('');

    const selectedSessions = allSessions
      .filter((s) => s.day === state.selectedDay)
      .sort((a, b) => a.startMin - b.startMin || a.child.localeCompare(b.child));

    const isTodaySelected = state.selectedDay === todayDay;
    dom.dailyTitle.textContent = `${DAY_FULL[state.selectedDay]} 일정${isTodaySelected ? ' (오늘)' : ''}`;
    dom.dailyCountBadge.textContent = `${selectedSessions.length}개 수업`;

    if (!selectedSessions.length) {
      dom.dailyList.innerHTML = `
        <div class="empty-state">
          <div class="empty-state-icon">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
          </div>
          <h3>${DAY_FULL[state.selectedDay]}에 등록된 수업이 없어요</h3>
          <p>편안한 휴식 날이거나, 새 학원 일정을 추가해 보세요.</p>
          <button type="button" class="btn-primary-sm" data-add-for-day="${state.selectedDay}">+ ${DAY_SHORT[state.selectedDay]}요일 일정 추가</button>
        </div>`;
      return;
    }

    dom.dailyList.innerHTML = selectedSessions.map((ev) => {
      const childName = CHILDREN[ev.child]?.name || ev.child;
      const dur = formatDuration(ev.start, ev.end);
      return `
        <article class="daily-card child-${escapeHtml(ev.child)}">
          <div class="daily-card-main">
            <div class="daily-card-info">
              <div class="daily-card-badges">
                <span class="child-tag tag-${escapeHtml(ev.child)}">
                  <span class="dot dot-${escapeHtml(ev.child)}"></span>
                  ${escapeHtml(childName)}
                </span>
                ${dur ? `<span class="duration-tag">${dur}</span>` : ''}
                ${ev.fee > 0 ? `<span class="fee-mini-tag">월 ${formatCurrency(ev.fee)}</span>` : ''}
              </div>
              <h3 class="daily-card-title">${escapeHtml(ev.name)}</h3>
              <div class="daily-card-time">
                <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                <span>${ev.start} ~ ${ev.end}</span>
              </div>
              ${(ev.location || ev.memo) ? `
                <div class="daily-card-meta">
                  ${ev.location ? `<span>📍 ${escapeHtml(ev.location)}</span>` : ''}
                  ${ev.memo ? `<span>📝 ${escapeHtml(ev.memo)}</span>` : ''}
                </div>` : ''}
            </div>
          </div>

          <div class="daily-card-actions">
            <button type="button" class="card-action-btn" data-edit-academy="${escapeHtml(ev.academyId)}">수정</button>
            <button type="button" class="card-action-btn btn-card-delete" data-delete-session="${escapeHtml(ev.academyId)}|${escapeHtml(ev.sessionId)}">삭제</button>
          </div>
        </article>`;
    }).join('');
  }

  /* ========================================================================
     렌더링 - 3. 학원비 요약 보기 (월별 납부 체크 없음)
     ======================================================================== */

  function renderFeesView() {
    const filtered = getFilteredAcademies();
    const filterTitle = state.filterChild === 'all'
      ? '월 총 학원비 (대현 · 우현)'
      : `${CHILDREN[state.filterChild].name} 월 총 학원비`;
    dom.feeSummaryLabel.textContent = filterTitle;

    const totalFee = filtered.reduce((acc, a) => acc + (Number(a.fee) || 0), 0);
    dom.feeTotalAmount.textContent = formatCurrency(totalFee);
    dom.feeAcademyCount.textContent = `총 ${filtered.length}개 학원`;

    const daehyunList = state.academies.filter((a) => a.child === 'daehyun');
    const woohyunList = state.academies.filter((a) => a.child === 'woohyun');
    const daehyunSum = daehyunList.reduce((acc, a) => acc + (Number(a.fee) || 0), 0);
    const woohyunSum = woohyunList.reduce((acc, a) => acc + (Number(a.fee) || 0), 0);
    const allSum = daehyunSum + woohyunSum;

    dom.feeDaehyunCount.textContent = `${daehyunList.length}개`;
    dom.feeWoohyunCount.textContent = `${woohyunList.length}개`;
    dom.feeDaehyunTotal.textContent = formatCurrency(daehyunSum);
    dom.feeWoohyunTotal.textContent = formatCurrency(woohyunSum);

    const dPct = allSum > 0 ? Math.round((daehyunSum / allSum) * 100) : 50;
    const wPct = allSum > 0 ? 100 - dPct : 50;
    dom.feeRatioDaehyun.style.width = `${dPct}%`;
    dom.feeRatioWoohyun.style.width = `${wPct}%`;

    const showSplit = state.filterChild === 'all';
    dom.feeRatioWrap.classList.toggle('hidden', !showSplit || allSum === 0);
    dom.feeChildSplit.classList.toggle('hidden', !showSplit);

    if (!filtered.length) {
      dom.feeList.innerHTML = `
        <div class="empty-state">
          <h3>등록된 학원이 없습니다</h3>
          <p>학원 일정을 추가하면서 월 학원비를 함께 입력해 보세요.</p>
        </div>`;
      return;
    }

    const sorted = [...filtered].sort((a, b) => {
      if (a.child !== b.child) return a.child.localeCompare(b.child);
      return (Number(b.fee) || 0) - (Number(a.fee) || 0) || a.name.localeCompare(b.name, 'ko');
    });

    dom.feeList.innerHTML = sorted.map((a) => {
      const childName = CHILDREN[a.child]?.name || a.child;
      const uniqueDays = [...new Set((a.sessions || []).map((s) => Number(s.day)))]
        .sort((x, y) => WEEK_ORDER.indexOf(x) - WEEK_ORDER.indexOf(y))
        .map((d) => DAY_SHORT[d])
        .join('·');

      return `
        <div class="fee-card">
          <div class="fee-card-left">
            <div class="fee-card-top">
              <span class="child-tag tag-${escapeHtml(a.child)}">
                <span class="dot dot-${escapeHtml(a.child)}"></span>
                ${escapeHtml(childName)}
              </span>
              <h4 class="fee-card-name">${escapeHtml(a.name)}</h4>
            </div>
            <div class="fee-card-sub">
              <span>${uniqueDays ? `주 ${a.sessions.length}회 (${uniqueDays})` : '요일 미지정'}</span>
              ${a.payDay ? `<span>매월 ${a.payDay}일 결제</span>` : ''}
            </div>
          </div>

          <div class="fee-card-right">
            <div class="fee-card-price">${formatCurrency(a.fee)}</div>
            <button type="button" class="btn-fee-edit" data-edit-academy="${escapeHtml(a.id)}">수정</button>
          </div>
        </div>`;
    }).join('');
  }

  /* ========================================================================
     렌더링 - 동기화 상태 UI
     ======================================================================== */

  function renderSyncUi() {
    const { mode, status, lastSyncedAt, errorMsg } = state.sync;

    dom.btnOpenSync.classList.remove('is-connected', 'is-syncing', 'is-error');
    if (status === 'connected') dom.btnOpenSync.classList.add('is-connected');
    if (status === 'syncing') dom.btnOpenSync.classList.add('is-syncing');
    if (status === 'error') dom.btnOpenSync.classList.add('is-error');

    if (mode === 'sheets') {
      dom.syncLabel.textContent = status === 'syncing' ? '동기화 중...' : '실시간 연동됨';
    } else if (mode === 'firebase') {
      dom.syncLabel.textContent = status === 'syncing' ? '동기화 중...' : '실시간 연동됨';
    } else {
      dom.syncLabel.textContent = '실시간 공유';
    }

    dom.syncModeBadge.classList.toggle('connected', status === 'connected');
    if (mode === 'sheets') {
      dom.syncModeBadge.textContent = status === 'error' ? '구글 시트 오류' : '구글 시트 실시간 연동';
      dom.syncStatusDesc.textContent = status === 'error'
        ? errorMsg
        : `수정 즉시 저장되며 4초마다 가족의 변경사항을 자동 반영합니다.${lastSyncedAt ? ` (최근 확인: ${formatClock(lastSyncedAt)})` : ''}`;
      dom.btnDisconnectSheets.classList.remove('hidden');
      dom.btnDisconnectFirebase.classList.add('hidden');
      dom.shareLinkHelp.textContent = '이 링크를 가족에게 보내면, 링크를 연 모든 사용자에게 수정 내용이 실시간 자동 반영됩니다!';
    } else if (mode === 'firebase') {
      dom.syncModeBadge.textContent = status === 'error' ? 'Firebase 오류' : 'Firebase 실시간 연동';
      dom.syncStatusDesc.textContent = status === 'error'
        ? errorMsg
        : `실시간 스트림으로 연결되어 수정하는 즉시 모든 가족 화면에 반영됩니다.${lastSyncedAt ? ` (최근 동기화: ${formatClock(lastSyncedAt)})` : ''}`;
      dom.btnDisconnectFirebase.classList.remove('hidden');
      dom.btnDisconnectSheets.classList.add('hidden');
      dom.shareLinkHelp.textContent = '이 링크를 가족에게 보내면 누구나 수정하는 즉시 모든 스마트폰에 실시간 반영됩니다!';
    } else {
      dom.syncModeBadge.textContent = '로컬 모드 (같은 기기 탭 실시간)';
      dom.syncStatusDesc.textContent = '다른 기기·가족과 실시간으로 공유하려면 아래에서 구글 시트 또는 Firebase를 연결해 주세요.';
      dom.btnDisconnectSheets.classList.add('hidden');
      dom.btnDisconnectFirebase.classList.add('hidden');
      dom.shareLinkHelp.textContent = '현재는 시간표 스냅샷 링크가 생성됩니다. 실시간 반영을 위해 아래에서 구글 시트나 Firebase를 연결해 주세요.';
    }

    dom.shareLinkInput.value = buildShareUrl();
    if (window.location.protocol === 'file:') {
      dom.shareLinkHelp.textContent += ' (가족에게 공유하려면 GitHub Pages나 Netlify 등 웹에 배포한 주소에서 복사해 주세요.)';
    }
  }

  function renderAll() {
    renderHeaderAndCounts();
    renderWeeklyView();
    renderDailyView();
    renderFeesView();
    renderSyncUi();
  }

  /* ========================================================================
     학원 추가 / 수정 모달 로직
     ======================================================================== */

  function openModal(modalEl) {
    modalEl.classList.add('open');
    modalEl.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
  }

  function closeModal(modalEl) {
    modalEl.classList.remove('open');
    modalEl.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
  }

  function setFormScheduleMode(isCustom, initialSessions) {
    state.formCustomMode = isCustom;
    dom.simpleScheduleBox.classList.toggle('hidden', isCustom);
    dom.customScheduleBox.classList.toggle('hidden', !isCustom);
    dom.btnToggleCustomTimes.textContent = isCustom ? '요일 공통 시간으로 입력' : '요일별 시간 다르게';

    if (isCustom) {
      dom.customSessionRows.innerHTML = '';
      const rows = (initialSessions && initialSessions.length)
        ? initialSessions
        : getSelectedSimpleSessions();
      if (rows.length) {
        rows.forEach((r) => appendCustomSessionRow(r.day, r.start, r.end));
      } else {
        appendCustomSessionRow(state.selectedDay, '15:00', '16:30');
      }
    } else if (!initialSessions && dom.customSessionRows.children.length > 0) {
      const rows = [...dom.customSessionRows.querySelectorAll('.custom-session-row')];
      const daySet = new Set(rows.map((r) => Number(r.querySelector('.row-day').value)));
      const firstStart = rows[0].querySelector('.row-start').value;
      const firstEnd = rows[0].querySelector('.row-end').value;
      if (firstStart) dom.inputStartTime.value = firstStart;
      if (firstEnd) dom.inputEndTime.value = firstEnd;
      dom.formDayPills.querySelectorAll('.day-pill').forEach((btn) => {
        btn.classList.toggle('selected', daySet.has(Number(btn.dataset.day)));
      });
    }
  }

  function getSelectedSimpleSessions() {
    const start = dom.inputStartTime.value || '15:00';
    const end = dom.inputEndTime.value || '16:30';
    const selectedDays = [...dom.formDayPills.querySelectorAll('.day-pill.selected')]
      .map((btn) => Number(btn.dataset.day));
    return selectedDays.map((day) => ({ id: uid('sess'), day, start, end }));
  }

  function appendCustomSessionRow(day = 1, start = '15:00', end = '16:30') {
    const row = document.createElement('div');
    row.className = 'custom-session-row';
    const options = WEEK_ORDER.map(
      (d) => `<option value="${d}" ${Number(day) === d ? 'selected' : ''}>${DAY_SHORT[d]}요일</option>`
    ).join('');

    row.innerHTML = `
      <select class="form-input row-day">${options}</select>
      <input type="time" class="form-input row-start" value="${escapeHtml(start)}">
      <input type="time" class="form-input row-end" value="${escapeHtml(end)}">
      <button type="button" class="btn-remove-row" aria-label="행 삭제">&times;</button>
    `;
    row.querySelector('.btn-remove-row').addEventListener('click', () => {
      if (dom.customSessionRows.children.length > 1) {
        row.remove();
      } else {
        showToast('최소 1개 이상의 수업 시간이 필요합니다.');
      }
    });
    dom.customSessionRows.appendChild(row);
  }

  function initColorSwatches() {
    dom.colorSwatchGrid.innerHTML = SUBJECT_PALETTE.map(
      (p) => `
        <button
          type="button"
          class="color-swatch-btn"
          data-color-key="${p.key}"
          style="--swatch-bg:${p.bg}; --swatch-border:${p.border}; --swatch-text:${p.text};"
          title="${p.label}"
          aria-label="${p.label} 색상"
        ></button>`
    ).join('');
  }

  function selectFormColor(colorKey) {
    const validKey = SUBJECT_PALETTE_MAP[colorKey] ? colorKey : SUBJECT_PALETTE[0].key;
    dom.inputColor.value = validKey;
    dom.colorSwatchGrid.querySelectorAll('.color-swatch-btn').forEach((btn) => {
      btn.classList.toggle('selected', btn.dataset.colorKey === validKey);
    });
  }

  function openAddAcademyModal(presetDay, presetStartTime) {
    dom.academyForm.reset();
    dom.editAcademyId.value = '';
    dom.modalTitle.textContent = '새 학원 일정 추가';
    dom.btnSaveAcademy.textContent = '일정 저장';
    dom.btnDeleteAcademy.classList.add('hidden');
    dom.formError.classList.add('hidden');

    const defaultChild = state.filterChild === 'woohyun' ? 'woohyun' : 'daehyun';
    const radio = dom.academyForm.querySelector(`input[name="child"][value="${defaultChild}"]`);
    if (radio) radio.checked = true;

    selectFormColor(pickNextUnusedColorKey());

    const startVal = presetStartTime || '15:00';
    const endVal = presetStartTime ? minToTime(timeToMin(presetStartTime) + 60) : '16:30';
    dom.inputStartTime.value = startVal;
    dom.inputEndTime.value = endVal;

    const targetDay = typeof presetDay === 'number' ? presetDay : state.selectedDay;
    dom.formDayPills.querySelectorAll('.day-pill').forEach((btn) => {
      btn.classList.toggle('selected', Number(btn.dataset.day) === targetDay);
    });

    setFormScheduleMode(false);
    openModal(dom.academyModal);
    setTimeout(() => dom.inputName.focus(), 180);
  }

  function openEditAcademyModal(academyId) {
    const acad = state.academies.find((a) => a.id === academyId);
    if (!acad) return;

    dom.academyForm.reset();
    dom.editAcademyId.value = acad.id;
    dom.modalTitle.textContent = '학원 일정 수정';
    dom.btnSaveAcademy.textContent = '수정 완료';
    dom.btnDeleteAcademy.classList.remove('hidden');
    dom.formError.classList.add('hidden');

    const radio = dom.academyForm.querySelector(`input[name="child"][value="${acad.child}"]`);
    if (radio) radio.checked = true;

    dom.inputName.value = acad.name || '';
    const currentTheme = buildAcademyColorMap(state.academies)[acad.id] || SUBJECT_PALETTE[0];
    selectFormColor(acad.color || currentTheme.key);
    dom.inputFee.value = acad.fee ? String(acad.fee) : '';
    dom.inputPayDay.value = acad.payDay ? String(acad.payDay) : '';
    dom.inputLocation.value = acad.location || '';
    dom.inputMemo.value = acad.memo || '';

    const sessions = acad.sessions || [];
    const allSameTime = sessions.length > 0 && sessions.every(
      (s) => s.start === sessions[0].start && s.end === sessions[0].end
    );

    if (allSameTime) {
      dom.inputStartTime.value = sessions[0].start;
      dom.inputEndTime.value = sessions[0].end;
      const daySet = new Set(sessions.map((s) => Number(s.day)));
      dom.formDayPills.querySelectorAll('.day-pill').forEach((btn) => {
        btn.classList.toggle('selected', daySet.has(Number(btn.dataset.day)));
      });
      setFormScheduleMode(false);
    } else {
      setFormScheduleMode(true, sessions);
    }

    openModal(dom.academyModal);
  }

  function showFormError(msg) {
    dom.formError.textContent = msg;
    dom.formError.classList.remove('hidden');
  }

  function handleAcademyFormSubmit(e) {
    e.preventDefault();
    dom.formError.classList.add('hidden');

    const editId = dom.editAcademyId.value;
    const child = dom.academyForm.querySelector('input[name="child"]:checked')?.value || 'daehyun';
    const name = dom.inputName.value.trim();
    const color = dom.inputColor.value || pickNextUnusedColorKey();
    const fee = Math.max(0, Number(dom.inputFee.value) || 0);
    const payDay = dom.inputPayDay.value ? Number(dom.inputPayDay.value) : '';
    const location = dom.inputLocation.value.trim();
    const memo = dom.inputMemo.value.trim();

    if (!name) {
      showFormError('과목 또는 학원명을 입력해 주세요.');
      dom.inputName.focus();
      return;
    }

    let sessions = [];
    if (!state.formCustomMode) {
      const start = dom.inputStartTime.value;
      const end = dom.inputEndTime.value;
      const selectedDays = [...dom.formDayPills.querySelectorAll('.day-pill.selected')]
        .map((btn) => Number(btn.dataset.day));

      if (!selectedDays.length) {
        showFormError('수업 요일을 1개 이상 선택해 주세요.');
        return;
      }
      if (!start || !end || timeToMin(end) <= timeToMin(start)) {
        showFormError('종료 시간은 시작 시간보다 늦어야 합니다.');
        return;
      }
      sessions = selectedDays.map((day) => ({ id: uid('sess'), day, start, end }));
    } else {
      const rows = [...dom.customSessionRows.querySelectorAll('.custom-session-row')];
      for (const row of rows) {
        const day = Number(row.querySelector('.row-day').value);
        const start = row.querySelector('.row-start').value;
        const end = row.querySelector('.row-end').value;
        if (!start || !end || timeToMin(end) <= timeToMin(start)) {
          showFormError(`${DAY_SHORT[day]}요일의 종료 시간은 시작 시간보다 늦어야 합니다.`);
          return;
        }
        sessions.push({ id: uid('sess'), day, start, end });
      }
      if (!sessions.length) {
        showFormError('최소 1개 이상의 수업 시간을 입력해 주세요.');
        return;
      }
    }

    if (editId) {
      const idx = state.academies.findIndex((a) => a.id === editId);
      if (idx !== -1) {
        state.academies[idx] = {
          id: editId,
          child,
          name,
          color,
          sessions,
          fee,
          payDay,
          location,
          memo
        };
      }
    } else {
      state.academies.push({
        id: uid('acad'),
        child,
        name,
        color,
        sessions,
        fee,
        payDay,
        location,
        memo
      });
    }

    // 같은 아이의 동일한 과목/학원명 일정들도 같은 색상으로 통일
    const targetNormName = normalizeSubjectName(name);
    state.academies.forEach((a) => {
      if (a.child === child && normalizeSubjectName(a.name) === targetNormName) {
        a.color = color;
      }
    });

    closeModal(dom.academyModal);
    commitLocalChange(editId ? `'${name}' 일정을 수정했습니다.` : `'${name}' 일정을 추가했습니다.`);
  }

  function handleDeleteAcademy(academyId) {
    const acad = state.academies.find((a) => a.id === academyId);
    if (!acad) return;
    if (!confirm(`'${acad.name}' 학원의 모든 요일 일정과 학원비 정보를 삭제할까요?`)) return;
    state.academies = state.academies.filter((a) => a.id !== academyId);
    closeModal(dom.academyModal);
    commitLocalChange(`'${acad.name}' 일정을 삭제했습니다.`);
  }

  function handleDeleteSingleSession(academyId, sessionId) {
    const idx = state.academies.findIndex((a) => a.id === academyId);
    if (idx === -1) return;
    const acad = state.academies[idx];

    if (acad.sessions.length <= 1) {
      if (!confirm(`'${acad.name}' 일정을 삭제할까요?`)) return;
      state.academies.splice(idx, 1);
      commitLocalChange(`'${acad.name}' 일정을 삭제했습니다.`);
      return;
    }

    const sess = acad.sessions.find((s) => s.id === sessionId);
    const dayText = sess ? DAY_FULL[sess.day] : '선택한 요일';
    if (!confirm(`'${acad.name}'의 ${dayText} 수업만 삭제할까요?\n(학원 전체 삭제는 [수정] 화면에서 할 수 있어요)`)) {
      return;
    }

    acad.sessions = acad.sessions.filter((s) => s.id !== sessionId);
    commitLocalChange(`'${acad.name}' ${dayText} 수업을 삭제했습니다.`);
  }

  /* ========================================================================
     이벤트 바인딩
     ======================================================================== */

  function initPayDayOptions() {
    let html = '<option value="">미지정</option>';
    for (let d = 1; d <= 31; d++) {
      html += `<option value="${d}">매월 ${d}일</option>`;
    }
    dom.inputPayDay.innerHTML = html;
  }

  function bindEvents() {
    // 아이별 필터 탭
    dom.childTabs.forEach((btn) => {
      btn.addEventListener('click', () => {
        state.filterChild = btn.dataset.child;
        saveUiPrefs();
        renderAll();
      });
    });

    // 상단 & 하단 뷰 전환 탭
    dom.viewTabs.forEach((btn) => {
      btn.addEventListener('click', () => {
        state.activeView = btn.dataset.view;
        saveUiPrefs();
        renderAll();
        window.scrollTo({ top: 0, behavior: 'smooth' });
      });
    });

    // 주간 시간표 위임 이벤트 (블록 클릭 -> 수정 / 요일 헤더 -> 상세 / 빈 시간 클릭 -> 추가)
    dom.timetableGrid.addEventListener('click', (e) => {
      const evBtn = e.target.closest('[data-edit-academy]');
      if (evBtn) {
        openEditAcademyModal(evBtn.dataset.editAcademy);
        return;
      }
      const dayHead = e.target.closest('[data-jump-day]');
      if (dayHead) {
        state.selectedDay = Number(dayHead.dataset.jumpDay);
        state.activeView = 'daily';
        saveUiPrefs();
        renderAll();
        return;
      }
      const dayCol = e.target.closest('[data-day-col]');
      if (dayCol) {
        const rect = dayCol.getBoundingClientRect();
        const offsetY = Math.max(0, e.clientY - rect.top);
        const clickedHalfHours = Math.floor((offsetY / HOUR_HEIGHT) * 2);
        const startMin = state.weeklyMinHour * 60 + clickedHalfHours * 30;
        openAddAcademyModal(Number(dayCol.dataset.dayCol), minToTime(startMin));
      }
    });

    // 요일별 상세 - 요일 버튼 클릭
    dom.daySelector.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-select-day]');
      if (!btn) return;
      state.selectedDay = Number(btn.dataset.selectDay);
      renderDailyView();
    });

    // 요일별 상세 - 카드 액션 위임
    dom.dailyList.addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-edit-academy]');
      if (editBtn) {
        openEditAcademyModal(editBtn.dataset.editAcademy);
        return;
      }
      const delBtn = e.target.closest('[data-delete-session]');
      if (delBtn) {
        const [acadId, sessId] = delBtn.dataset.deleteSession.split('|');
        handleDeleteSingleSession(acadId, sessId);
        return;
      }
      const addDayBtn = e.target.closest('[data-add-for-day]');
      if (addDayBtn) {
        openAddAcademyModal(Number(addDayBtn.dataset.addForDay));
      }
    });

    // 학원비 카드 수정 버튼
    dom.feeList.addEventListener('click', (e) => {
      const editBtn = e.target.closest('[data-edit-academy]');
      if (editBtn) {
        openEditAcademyModal(editBtn.dataset.editAcademy);
      }
    });

    // 일정 추가 버튼 (데스크톱/모바일)
    dom.btnDesktopAdd.addEventListener('click', () => openAddAcademyModal());
    dom.btnMobileAdd.addEventListener('click', () => openAddAcademyModal());

    // 학원 모달 폼 이벤트
    dom.colorSwatchGrid.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-color-key]');
      if (btn) selectFormColor(btn.dataset.colorKey);
    });

    // 새 일정 입력 시 이미 같은 과목명이 있으면 기존 색상 자동 선택
    dom.inputName.addEventListener('input', () => {
      if (dom.editAcademyId.value) return;
      const child = dom.academyForm.querySelector('input[name="child"]:checked')?.value || 'daehyun';
      const normName = normalizeSubjectName(dom.inputName.value);
      if (!normName) return;
      const childAcademies = state.academies.filter((a) => a.child === child);
      const match = childAcademies.find((a) => normalizeSubjectName(a.name) === normName);
      if (match) {
        const theme = buildAcademyColorMap(childAcademies)[match.id];
        if (theme) selectFormColor(theme.key);
      }
    });

    dom.formDayPills.addEventListener('click', (e) => {
      const pill = e.target.closest('.day-pill');
      if (pill) pill.classList.toggle('selected');
    });

    dom.btnToggleCustomTimes.addEventListener('click', () => {
      setFormScheduleMode(!state.formCustomMode);
    });

    dom.btnAddSessionRow.addEventListener('click', () => {
      appendCustomSessionRow(1, '15:00', '16:30');
    });

    dom.academyForm.addEventListener('submit', handleAcademyFormSubmit);
    dom.btnDeleteAcademy.addEventListener('click', () => {
      handleDeleteAcademy(dom.editAcademyId.value);
    });

    // 동기화/공유 모달 열기
    dom.btnOpenSync.addEventListener('click', () => {
      dom.inputSheetsUrl.value = state.sync.sheetsUrl || '';
      dom.inputFirebaseUrl.value = state.sync.firebaseUrl || '';
      dom.inputFirebaseRoom.value = state.sync.firebaseRoom || 'daehyun-woohyun';
      renderSyncUi();
      openModal(dom.syncModal);
    });

    // 모달 닫기
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = document.getElementById(btn.dataset.closeModal);
        if (target) closeModal(target);
      });
    });

    [dom.academyModal, dom.syncModal].forEach((modal) => {
      modal.addEventListener('click', (e) => {
        if (e.target === modal) closeModal(modal);
      });
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (dom.academyModal.classList.contains('open')) closeModal(dom.academyModal);
        if (dom.syncModal.classList.contains('open')) closeModal(dom.syncModal);
      }
    });

    // 동기화 모달 탭 전환
    dom.syncTabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        const target = tab.dataset.syncTab;
        dom.syncTabs.forEach((t) => t.classList.toggle('active', t === tab));
        dom.panelSheets.classList.toggle('active', target === 'sheets');
        dom.panelFirebase.classList.toggle('active', target === 'firebase');
        dom.panelBackup.classList.toggle('active', target === 'backup');
      });
    });

    // 공유 링크 복사
    dom.btnCopyShareLink.addEventListener('click', () => {
      const url = buildShareUrl();
      dom.shareLinkInput.value = url;
      copyToClipboard(url, '가족 실시간 공유 링크를 복사했습니다!');
    });

    // 지금 동기화
    dom.btnSyncNow.addEventListener('click', () => {
      if (state.sync.mode === 'sheets') {
        pullFromSheets(false);
      } else if (state.sync.mode === 'firebase') {
        pullFromFirebase(false);
      } else {
        showToast('로컬 모드입니다. 실시간 연동을 설정하면 가족과 자동 동기화됩니다.');
      }
    });

    // 구글 시트 연결/해제
    dom.btnConnectSheets.addEventListener('click', () => {
      const url = dom.inputSheetsUrl.value.trim();
      if (!url || !url.startsWith('https://script.google.com/')) {
        showToast('올바른 Google Apps Script 웹 앱 URL(https://script.google.com/...)을 입력해 주세요.');
        return;
      }
      state.sync.mode = 'sheets';
      state.sync.sheetsUrl = url;
      saveSyncConfig();
      startSyncEngine();
      showToast('구글 시트 실시간 연결을 시작합니다!');
    });

    dom.btnDisconnectSheets.addEventListener('click', () => {
      state.sync.mode = 'local';
      saveSyncConfig(true);
      stopSyncWatchers();
      setSyncStatus('local');
      showToast('구글 시트 연결을 해제했습니다.');
    });

    dom.btnCopyGasCode.addEventListener('click', () => {
      copyToClipboard(GAS_SOURCE_CODE, 'Google Apps Script 코드를 복사했습니다!');
    });

    // Firebase 연결/해제
    dom.btnConnectFirebase.addEventListener('click', () => {
      const url = dom.inputFirebaseUrl.value.trim();
      const room = dom.inputFirebaseRoom.value.trim() || 'daehyun-woohyun';
      if (!url || !url.startsWith('https://')) {
        showToast('올바른 Firebase Realtime Database URL을 입력해 주세요.');
        return;
      }
      state.sync.mode = 'firebase';
      state.sync.firebaseUrl = url;
      state.sync.firebaseRoom = room;
      saveSyncConfig();
      startSyncEngine();
      showToast('Firebase 실시간 연결을 시작합니다!');
    });

    dom.btnDisconnectFirebase.addEventListener('click', () => {
      state.sync.mode = 'local';
      saveSyncConfig(true);
      stopSyncWatchers();
      setSyncStatus('local');
      showToast('Firebase 연결을 해제했습니다.');
    });

    // 백업 / 불러오기 / 샘플 / 초기화
    dom.btnExportJson.addEventListener('click', () => {
      const stamp = new Date().toISOString().slice(0, 10);
      const blob = new Blob(
        [JSON.stringify({ exportedAt: new Date().toISOString(), academies: state.academies }, null, 2)],
        { type: 'application/json' }
      );
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `daehyun-woohyun-schedule-${stamp}.json`;
      a.click();
      URL.revokeObjectURL(url);
      showToast('JSON 백업 파일을 다운로드했습니다.');
    });

    dom.inputImportJson.addEventListener('change', (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          const parsed = JSON.parse(String(reader.result));
          const list = Array.isArray(parsed) ? parsed : parsed.academies;
          if (!Array.isArray(list)) throw new Error('Invalid format');
          state.academies = list;
          commitLocalChange('백업 데이터를 불러왔습니다!');
          closeModal(dom.syncModal);
        } catch {
          showToast('올바른 백업 JSON 파일이 아닙니다.');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    dom.btnLoadSample.addEventListener('click', () => {
      if (state.academies.length > 0 && !confirm('현재 데이터를 예시 데이터로 덮어쓸까요?')) return;
      state.academies = createSampleAcademies();
      commitLocalChange('대현·우현 예시 데이터를 불러왔습니다.');
      closeModal(dom.syncModal);
    });

    dom.btnClearAll.addEventListener('click', () => {
      if (!confirm('등록된 모든 학원 일정과 학원비 내역을 비울까요?')) return;
      state.academies = [];
      commitLocalChange('모든 데이터를 비웠습니다.');
      closeModal(dom.syncModal);
    });

    // 앱 복귀·포커스·온라인 복구 시 즉시 최신 동기화
    const syncOnResume = () => {
      if (document.hidden) return;
      if (state.sync.mode === 'sheets' && state.sync.sheetsUrl) {
        pullFromSheets(true);
      } else if (state.sync.mode === 'firebase' && state.sync.firebaseUrl) {
        pullFromFirebase(true);
        if (!firebaseEventSource || firebaseEventSource.readyState === EventSource.CLOSED) {
          startFirebaseStream();
        }
      }
    };

    document.addEventListener('visibilitychange', syncOnResume);
    window.addEventListener('focus', syncOnResume);
    window.addEventListener('online', syncOnResume);
  }

  /* ========================================================================
     앱 초기화
     ======================================================================== */

  function init() {
    cacheDom();
    initPayDayOptions();
    initColorSwatches();
    dom.gasCodePreview.textContent = GAS_SOURCE_CODE;

    loadUiPrefs();
    loadSyncConfig();
    const hasLocal = loadLocalData();
    const fromLink = handleIncomingShareLink();

    if (!hasLocal && !fromLink && state.sync.mode === 'local') {
      state.academies = createSampleAcademies();
      state.updatedAt = Date.now();
      saveLocalData();
    }

    initSameDeviceRealtime();
    bindEvents();
    renderAll();
    startSyncEngine();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
