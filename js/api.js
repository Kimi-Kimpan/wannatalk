// Supabase 연결과 데이터 읽기/쓰기
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

export const configured = /^https:\/\/.+\.supabase\.co\/?$/.test(SUPABASE_URL) && !SUPABASE_ANON_KEY.startsWith('YOUR');

// 관리자 화면은 로그인을 따로 저장합니다. 그래서 학습자로 로그인한 채로 관리자 화면을 오갈 수 있어요.
export const ADMIN_STORAGE_KEY = 'wt-admin-auth';
const onAdminPage = /admin\.html$/.test(location.pathname);
export const sb = configured
  ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, ...(onAdminPage ? { storageKey: ADMIN_STORAGE_KEY } : {}) },
    })
  : null;
// 앱 화면에서 관리자 로그인을 받을 때만 쓰는 두 번째 연결
let adminSb = null;
export function adminClient() {
  if (onAdminPage) return sb;
  if (!adminSb && configured) {
    adminSb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: false, detectSessionInUrl: false, storageKey: ADMIN_STORAGE_KEY },
    });
  }
  return adminSb;
}
// 관리자 계정이 이 기기에 연결돼 있는지
export function adminConnected() {
  try { return !!localStorage.getItem(ADMIN_STORAGE_KEY); } catch (e) { return false; }
}
// 아이폰: 메일 속 링크는 Safari 에서 열려요. Safari 의 로그인을 홈 화면 앱으로 옮겨 줍니다.
export function inIOSBrowser() {
  const ios = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = navigator.standalone === true || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  return ios && !standalone;
}
export const freshLogin = !!window.__wtFresh;
// 로그인을 옮길 주소를 복사하고, 이 창(Safari)에서는 로그인을 지웁니다. (서버에는 손대지 않아 앱 쪽 로그인은 그대로)
export async function handoffCopy(client = sb, page = '') {
  const { data } = await client.auth.getSession();
  const ses = data && data.session;
  if (!ses) throw new Error('no_session');
  const base = location.origin + location.pathname.replace(/[^/]*$/, '') + page;
  const link = `${base}#access_token=${ses.access_token}&refresh_token=${ses.refresh_token}&type=handoff`;
  let copied = false;
  try { await navigator.clipboard.writeText(link); copied = true; } catch (e) { /* 권한 없음 */ }
  try { client.auth.stopAutoRefresh(); } catch (e) { /* 무시 */ }
  try {
    const key = client.auth.storageKey || (onAdminPage ? ADMIN_STORAGE_KEY : null);
    if (key) localStorage.removeItem(key);
    else Object.keys(localStorage).filter((k) => /^sb-.*-auth-token$/.test(k)).forEach((k) => localStorage.removeItem(k));
  } catch (e) { /* 무시 */ }
  return { link, copied };
}
export function disconnectAdmin() {
  try { localStorage.removeItem(ADMIN_STORAGE_KEY); } catch (e) { /* 무시 */ }
}

export class AIError extends Error {
  constructor(code) { super(code); this.code = code; }
}

// AI 선생님 호출
export async function ai(action, payload = {}, ms = 100000) {
  let timer;
  const timeout = new Promise((_, rej) => { timer = setTimeout(() => rej(new AIError('timeout')), ms); });
  let data, error;
  try {
    ({ data, error } = await Promise.race([sb.functions.invoke('tutor', { body: { action, ...payload } }), timeout]));
  } finally {
    clearTimeout(timer);
  }
  if (error) {
    let code = 'ai_error';
    try {
      const res = error.context;
      if (res && res.status === 429) code = 'busy';
      else if (res && res.status === 401) code = 'auth';
    } catch (e) { /* 무시 */ }
    if (String(error.name || '').includes('FetchError')) code = 'network';
    throw new AIError(code);
  }
  if (!data || data.error) throw new AIError(data && data.error === 'busy' ? 'busy' : 'ai_error');
  return data;
}

// 소리를 조각조각 받는 요청 (클라우디아 목소리를 바로 들려주려고). Response 를 그대로 돌려줘요.
export async function aiStream(action, payload = {}, signal) {
  const { data } = await sb.auth.getSession();
  const tok = data && data.session ? data.session.access_token : null;
  if (!tok) throw new AIError('auth');
  const res = await fetch(`${SUPABASE_URL.replace(/\/$/, '')}/functions/v1/tutor`, {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}`, apikey: SUPABASE_ANON_KEY },
    body: JSON.stringify({ action, ...payload }),
  });
  if (!res.ok || !res.body) throw new AIError(res.status === 401 ? 'auth' : 'ai_error');
  return res;
}

export function aiMessage(e) {
  const code = e && e.code;
  if (code === 'busy') return '클라우디아가 잠깐 쉬는 중이에요. 1분 뒤에 다시 눌러 주세요.';
  if (code === 'network') return '인터넷 연결을 확인하고 다시 눌러 주세요.';
  if (code === 'auth') return '다시 로그인해 주세요.';
  if (code === 'timeout') return '클라우디아 대답이 너무 늦어요. 잠시 뒤 다시 눌러 주세요.';
  return '클라우디아와 연결이 잘 안 돼요. 잠시 뒤 다시 눌러 주세요.';
}

// 로그인 -------------------------------------------------------------------------
export async function sendCode(email, { admin = false } = {}) {
  const base = location.origin + location.pathname.replace(/[^/]*$/, '');
  const back = admin ? base + 'admin.html' : base;
  const { error } = await sb.auth.signInWithOtp({ email, options: { shouldCreateUser: !admin, emailRedirectTo: back } });
  if (error) throw error;
}
export async function verifyCode(email, token) {
  const { data, error } = await sb.auth.verifyOtp({ email, token, type: 'email' });
  if (error) throw error;
  return data.session;
}
// 메일 속 로그인 링크를 붙여넣어 로그인 (아이폰 홈 화면 앱용)
export async function signInWithLink(raw, client = sb) {
  let text = String(raw || '').trim();
  for (let i = 0; i < 3; i++) { try { const d = decodeURIComponent(text); if (d === text) break; text = d; } catch (e) { break; } }
  const access = /[#&?]access_token=([^&#\s]+)/.exec(text);
  const refresh = /[#&?]refresh_token=([^&#\s]+)/.exec(text);
  if (access && refresh) {
    const { data, error } = await client.auth.setSession({ access_token: access[1], refresh_token: refresh[1] });
    if (error) throw error;
    return data.session;
  }
  const m = /[?&]token=([^&#\s]+)/.exec(text);
  if (!m) throw new Error('no_token');
  const typeM = /[?&]type=([a-z_]+)/.exec(text);
  const types = [...new Set([typeM ? typeM[1] : 'magiclink', 'magiclink', 'email', 'signup'])];
  let lastErr = null;
  for (const type of types) {
    const { data, error } = await client.auth.verifyOtp({ token_hash: m[1], type });
    if (!error && data && data.session) return data.session;
    lastErr = error;
  }
  throw lastErr || new Error('verify_failed');
}

// 아이디·비밀번호 ---------------------------------------------------------------------
export async function loginWithId(username, password, client = sb) {
  const { data, error } = await client.functions.invoke('tutor', { body: { action: 'login', username, password } });
  if (error) {
    const st = error.context && error.context.status;
    throw new Error(st === 429 ? 'too_many' : st === 401 ? 'invalid' : 'network');
  }
  if (!data || !data.access_token) throw new Error('invalid');
  const { data: d2, error: e2 } = await client.auth.setSession({ access_token: data.access_token, refresh_token: data.refresh_token });
  if (e2) throw e2;
  return d2.session;
}
export async function setUsername(u) {
  const { data, error } = await sb.rpc('set_username', { u });
  if (error) throw new Error(/taken/.test(error.message || '') ? 'taken' : /invalid/.test(error.message || '') ? 'invalid' : 'error');
  return data;
}
export async function setPassword(pw) {
  const { error } = await sb.auth.updateUser({ password: pw });
  if (error) throw error;
}

export async function currentUser() {
  const { data } = await sb.auth.getSession();
  return data.session ? data.session.user : null;
}
// 내 자료만 읽도록 항상 내 아이디로 걸러요 (관리자 계정은 다른 사람 자료도 읽을 수 있어서 꼭 필요해요)
async function myId() {
  const u = await currentUser();
  if (!u) throw new Error('not signed in');
  return u.id;
}
export async function signOut() {
  seenFacts.clear();
  factsLoaded = false;
  await sb.auth.signOut({ scope: 'local' });
}

// 프로필 -------------------------------------------------------------------------
export async function getProfile(uid) {
  const { data, error } = await sb.from('profiles').select('*').eq('id', uid).maybeSingle();
  if (error) throw error;
  return data;
}
// 처음 시작할 때 본인이 고른 배경 태그 (비어 있을 때만 저장돼요)
export async function setMyBackground(tags) {
  const { error } = await sb.rpc('set_my_background', { tags });
  if (error) throw error;
}
export async function updateProfile(uid, fields) {
  const { data, error } = await sb.from('profiles').update(fields).eq('id', uid).select('*').single();
  if (error) throw error;
  return data;
}
export async function ensureFamilyCode() {
  const { data, error } = await sb.rpc('ensure_family_code');
  if (error) throw error;
  return data;
}
export async function joinFamily(code) {
  const { data, error } = await sb.rpc('join_family', { code });
  if (error) throw error;
  return data === true;
}
export async function familyMembers(family) {
  if (!family) return [];
  const { data, error } = await sb.from('profiles').select('id,name,role').eq('family', family);
  if (error) throw error;
  return data || [];
}

// 이야기 노트 ---------------------------------------------------------------------
export async function recentNotes(limit = 40) {
  const { data, error } = await sb.from('story_notes').select('fact').eq('user_id', await myId()).order('created_at', { ascending: false }).limit(limit);
  if (error) return [];
  return (data || []).map((r) => r.fact);
}
// 이미 적어 둔 사실은 다시 적지 않습니다.
const seenFacts = new Set();
let factsLoaded = false;
const factKey = (f) => String(f).toLowerCase().replace(/[^a-z0-9가-힣]+/g, ' ').trim();
export async function addNotes(facts, topic) {
  if (!factsLoaded) { factsLoaded = true; (await recentNotes(200)).forEach((f) => seenFacts.add(factKey(f))); }
  const rows = [];
  for (const f of facts || []) {
    if (typeof f !== 'string' || !f.trim()) continue;
    const k = factKey(f);
    if (!k || seenFacts.has(k)) continue;
    seenFacts.add(k);
    rows.push({ fact: f.trim().slice(0, 300), topic });
    if (rows.length >= 5) break;
  }
  if (!rows.length) return;
  await sb.from('story_notes').insert(rows);
}

// 한국어 레슨은 같은 표에 day = KO_DAY0 + 번호로 저장해요
export const KO_DAY0 = 1000;

// 하루 패키지 ---------------------------------------------------------------------
export async function getPack(day) {
  const { data, error } = await sb.from('daily_packs').select('*').eq('user_id', await myId()).eq('day', day).maybeSingle();
  if (error) throw error;
  return data;
}
// 마친 레슨 목록 (최근 것부터)
export async function donePacks(limit = 12) {
  const { data, error } = await sb.from('daily_packs').select('day,topic,done_at').eq('user_id', await myId()).lt('day', KO_DAY0).not('done_at', 'is', null).order('day', { ascending: false }).limit(limit);
  if (error) throw error;
  return data || [];
}
export async function savePack(day, level, topic, content) {
  const { data, error } = await sb
    .from('daily_packs')
    .upsert({ day, level, topic, content }, { onConflict: 'user_id,day' })
    .select('*')
    .single();
  if (error) throw error;
  return data;
}
export async function finishPack(id, score) {
  await sb.from('daily_packs').update({ score, done_at: new Date().toISOString() }).eq('id', id).eq('user_id', await myId());
}
export async function cycleScores(fromDay, toDay) {
  const { data } = await sb.from('daily_packs').select('day,score').eq('user_id', await myId()).gte('day', fromDay).lte('day', toDay);
  return (data || []).map((r) => r.score && typeof r.score.total === 'number' ? r.score.total : null).filter((x) => x !== null);
}

// 편지 ---------------------------------------------------------------------------
export async function pendingLetter(uid) {
  const { data } = await sb
    .from('letters')
    .select('*')
    .eq('to_id', uid)
    .is('handled_at', null)
    .order('created_at', { ascending: false })   // 가장 최근 편지에 답해요 (답장하면 그 사람의 편지는 모두 읽음)
    .limit(1);
  return data && data[0] ? data[0] : null;
}
export async function countPending(uid) {
  const { count } = await sb.from('letters').select('id', { count: 'exact', head: true }).eq('to_id', uid).is('handled_at', null);
  return count || 0;
}
// 이 사람에게서 온 안 읽은 편지를 모두 읽음으로 (답장을 보냈을 때)
export async function markAllFrom(uid, fromId) {
  await sb.from('letters').update({ handled_at: new Date().toISOString() }).eq('to_id', uid).eq('from_id', fromId).is('handled_at', null);
}
export async function markLetter(id) {
  await sb.from('letters').update({ handled_at: new Date().toISOString() }).eq('id', id);
}
export async function sendLetter({ family = null, to_id, body, reply_to = null, translateTo = null }) {
  const { data, error } = await sb.from('letters').insert({ family, to_id, body, reply_to }).select('id').single();
  if (error) throw error;
  // 받는 사람이 다른 언어를 배우면 그 언어 번역을 미리 만들어 둬요 (실패해도 받는 쪽에서 다시 만들어요)
  if (data && translateTo && translateTo !== letterLang(body)) {
    ai('translate', { text: body, to: translateTo })
      .then((r) => r && r.text && sb.rpc('set_letter_translation', { lid: data.id, lang: translateTo, txt: r.text }))
      .catch(() => {});
  }
}

// 편지 번역 ----------------------------------------------------------------------------
// 편지가 쓰인 언어 (한글이 있으면 한국어)
export function letterLang(text) { return /[\uAC00-\uD7A3]/.test(String(text || '')) ? 'ko' : 'en'; }
// 내가 받은 편지 중 내가 배우는 언어가 아닌 것은 번역을 만들어 저장해요 (한 번만)
export async function ensureTranslations(letters, uid, learn) {
  const need = (letters || []).filter((l) => l && l.to_id === uid && letterLang(l.body) !== learn && !(l.translation && l.translation_lang === learn));
  await Promise.all(need.slice(0, 6).map(async (l) => {
    try {
      const r = await ai('translate', { text: l.body, to: learn });
      if (!r || !r.text) return;
      l.translation = r.text; l.translation_lang = learn;
      await sb.rpc('set_letter_translation', { lid: l.id, lang: learn, txt: r.text });
    } catch (e) { /* 원문으로 보여요 */ }
  }));
  return letters;
}

// 연락처 (코드로 추가) ---------------------------------------------------------------
export async function myCode() {
  const { data, error } = await sb.rpc('my_code');
  if (error) throw error;
  return data;
}
export async function myContacts() {
  const { data, error } = await sb.rpc('my_contacts');
  if (error) throw error;
  return data || [];
}
// 찾으면 {id, name, role}, 없으면 null. 너무 많이 틀리면 Error('too_many_tries')
export async function addContact(code) {
  const { data, error } = await sb.rpc('add_contact', { c: String(code || '').trim().toUpperCase() });
  if (error) throw new Error(/too_many_tries/.test(error.message || '') ? 'too_many_tries' : 'error');
  return Array.isArray(data) && data[0] ? data[0] : null;
}
// 나와 주고받은 편지 (최근 것부터)
export async function myLetters(uid, limit = 40) {
  const { data, error } = await sb.from('letters').select('*').or(`from_id.eq.${uid},to_id.eq.${uid}`).order('created_at', { ascending: false }).limit(limit);
  if (error) throw error;
  return data || [];
}
// 자서전 자료 (인터뷰 대답 원문) ----------------------------------------------------
export async function addEntry(row) {
  if (!row || !row.answer_en) return;
  const clean = {
    day: row.day ?? null,
    topic: row.topic ?? null,
    kind: row.kind,
    prompt_en: row.prompt_en ? String(row.prompt_en).slice(0, 2000) : null,
    answer_en: String(row.answer_en).slice(0, 2000),
    better_en: row.better_en ? String(row.better_en).slice(0, 2000) : null,
    answer_ko: row.answer_ko ? String(row.answer_ko).slice(0, 2000) : null,
  };
  await sb.from('story_entries').insert(clean);
}

// 마지막 접속 시간, 관리자 확인 -------------------------------------------------------
export async function touchSeen(uid) {
  await sb.from('profiles').update({ last_seen_at: new Date().toISOString() }).eq('id', uid);
}
export async function isAdmin() {
  const { data } = await sb.rpc('is_admin');
  return data === true;
}
