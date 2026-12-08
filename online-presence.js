import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, setDoc, deleteDoc,
  serverTimestamp, onSnapshot
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

const button = document.getElementById("onlinePlayersButton");
const countNode = document.getElementById("onlinePlayersCount");
const modal = document.getElementById("onlinePlayersModal");
const listNode = document.getElementById("onlinePlayersList");
const summaryNode = document.getElementById("onlinePlayersSummary");
const closeButton = document.getElementById("closeOnlinePlayersModal");
const TEACHER_EMAIL = "afterdark706@gmail.com";
const ONLINE_WINDOW_MS = 75_000;
const HEARTBEAT_MS = 25_000;

let presenceRows = [];
let statsByUid = new Map();
let presenceReady = false;
let statsReady = false;
let heartbeatTimer = null;
let activePresenceRef = null;
let activeUid = null;
let lastIdentity = null;

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, ch => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[ch]));
}
function classLabel(value) {
  return String(value || "").replace(/^Class\s+/i, "1م");
}
function timestampMs(value) {
  if (value?.toMillis) return value.toMillis();
  if (value?.seconds) return value.seconds * 1000;
  return 0;
}
function isOnline(row, now = Date.now()) {
  const seen = timestampMs(row.lastSeen);
  return seen > 0 && now - seen <= ONLINE_WINDOW_MS;
}
function openModal() {
  modal.classList.remove("hidden");
  modal.style.display = "flex";
  document.body.style.overflow = "hidden";
  renderList();
}
function closeModal() {
  modal.classList.add("hidden");
  modal.style.display = "";
  document.body.style.overflow = "";
}
button?.addEventListener("click", openModal);
closeButton?.addEventListener("click", closeModal);
modal?.addEventListener("click", event => {
  if (event.target === modal) closeModal();
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && modal && !modal.classList.contains("hidden")) closeModal();
});

function renderList() {
  if (!listNode || !countNode) return;
  const now = Date.now();
  const freshestByUid = new Map();
  for (const row of presenceRows) {
    if (!row.uid || !isOnline(row, now)) continue;
    const previous = freshestByUid.get(row.uid);
    if (!previous || timestampMs(row.lastSeen) > timestampMs(previous.lastSeen)) {
      freshestByUid.set(row.uid, row);
    }
  }
  const online = [...freshestByUid.values()];
  const teacher = online.find(row => row.role === "teacher") || null;
  const pupils = online
    .filter(row => row.role === "student")
    .sort((a, b) => String(a.name || "").localeCompare(String(b.name || ""), "ar"));
  countNode.textContent = String(online.length);
  if (!presenceReady || !statsReady) {
    summaryNode.textContent = "جارٍ تحديث حالة الاتصال...";
  } else {
    summaryNode.textContent = online.length
      ? `${online.length} مستخدماً متصلاً الآن`
      : "لا يوجد تلاميذ متصلون حالياً";
  }
  const teacherStatus = teacher
    ? '<span class="online-status"><i class="online-dot"></i> متصل الآن</span>'
    : '<span class="online-status offline"><i class="offline-dot"></i> غير متصل</span>';
  const teacherHtml = `
    <div class="online-person teacher-person">
      <div class="online-person-main">
        <span class="online-avatar">👨‍🏫</span>
        <div class="online-person-name"><strong>الأستاذ</strong><small>المعلم</small></div>
      </div>
      <div class="online-person-meta">${teacherStatus}</div>
    </div>`;
  const pupilsHtml = pupils.length ? pupils.map(pupil => {
    const stats = statsByUid.get(pupil.uid) || {};
    const wins = Number.isSafeInteger(stats.wins) && stats.wins >= 0 ? stats.wins : 0;
    const losses = Number.isSafeInteger(stats.losses) && stats.losses >= 0 ? stats.losses : 0;
    return `
      <div class="online-person">
        <div class="online-person-main">
          <span class="online-avatar">👨‍🎓</span>
          <div class="online-person-name">
            <strong>${escapeHtml(pupil.name || "تلميذ")}</strong>
            <small>${escapeHtml(classLabel(pupil.studentClass))}</small>
          </div>
        </div>
        <div class="online-person-meta">
          <span class="online-record" title="الفوز / الخسارة">
            <b class="online-wins">${wins}</b><span>/</span><b class="online-losses">${losses}</b>
          </span>
          <span class="online-status"><i class="online-dot"></i> متصل</span>
        </div>
      </div>`;
  }).join("") : '<p class="online-empty">لا يوجد تلاميذ متصلون حالياً.</p>';
  listNode.innerHTML = `
    <div class="online-list-heading">الأستاذ</div>
    ${teacherHtml}
    <div class="online-list-heading pupils-heading">التلاميذ المتصلون</div>
    ${pupilsHtml}
  `;
}

onSnapshot(collection(db, "onlinePresence"), snapshot => {
  presenceRows = snapshot.docs.map(item => item.data());
  presenceReady = true;
  renderList();
}, error => {
  console.error("Online presence listener failed:", error);
  if (summaryNode) summaryNode.textContent = "تعذر تحميل قائمة المتصلين.";
  if (listNode) listNode.innerHTML = '<p class="online-empty">تعذر تحميل القائمة حالياً.</p>';
});
onSnapshot(collection(db, "challengeStats"), snapshot => {
  statsByUid = new Map(snapshot.docs.map(item => [item.id, item.data()]));
  statsReady = true;
  renderList();
}, error => {
  console.warn("Challenge statistics are not available yet:", error);
  statsReady = true;
  renderList();
});
setInterval(renderList, 10_000);

async function stopPresence() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = null;
  const oldRef = activePresenceRef;
  activePresenceRef = null;
  activeUid = null;
  lastIdentity = null;
  if (oldRef) {
    try { await deleteDoc(oldRef); } catch (error) {
      console.warn("Could not immediately clear presence; it will expire automatically.", error);
    }
  }
}
async function startPresence(user) {
  if (!user) {
    await stopPresence();
    return;
  }
  const isTeacher = user.email?.toLowerCase() === TEACHER_EMAIL;
  let identity;
  if (isTeacher) {
    identity = { uid: user.uid, role: "teacher", name: "الأستاذ", studentClass: "" };
  } else {
    try {
      const profile = await getDoc(doc(db, "studentProfiles", user.uid));
      if (!profile.exists()) {
        await stopPresence();
        return;
      }
      const data = profile.data();
      identity = {
        uid: user.uid, role: "student",
        name: String(data.name || "").slice(0, 100),
        studentClass: String(data.studentClass || "")
      };
    } catch (error) {
      console.warn("Could not load profile for online presence:", error);
      return;
    }
  }
  if (activeUid === user.uid && lastIdentity) return;
  await stopPresence();
  const tabId = (globalThis.crypto?.randomUUID?.() || `${Date.now()}_${Math.random().toString(36).slice(2)}`);
  const presenceRef = doc(db, "onlinePresence", `${user.uid}__${tabId}`);
  activeUid = user.uid;
  activePresenceRef = presenceRef;
  lastIdentity = identity;
  const heartbeat = async () => {
    try {
      await setDoc(presenceRef, { ...identity, lastSeen: serverTimestamp() });
    } catch (error) {
      console.warn("Online presence heartbeat failed:", error);
    }
  };
  await heartbeat();
  heartbeatTimer = setInterval(heartbeat, HEARTBEAT_MS);
}
onAuthStateChanged(auth, user => {
  startPresence(user).catch(error => console.error("Presence startup failed:", error));
});
window.addEventListener("pagehide", () => {
  if (activePresenceRef) deleteDoc(activePresenceRef).catch(() => {});
});

const style = document.createElement("style");
style.textContent = `
  #onlinePlayersModal .online-list-heading { margin:14px 0 7px;color:#173b67;font-size:13px;font-weight:900; }
  #onlinePlayersModal .online-person { display:flex;align-items:center;justify-content:space-between;gap:12px;padding:11px 10px;border:1px solid #e2e8f0;border-radius:12px;margin:7px 0;background:#fff; }
  #onlinePlayersModal .teacher-person { background:#f8fafc;border-color:#cbd5e1; }
  #onlinePlayersModal .online-person-main,#onlinePlayersModal .online-person-meta { display:flex;align-items:center;gap:9px;min-width:0; }
  #onlinePlayersModal .online-avatar { width:37px;height:37px;display:grid;place-items:center;flex:0 0 37px;border-radius:50%;background:#eff6ff;font-size:19px; }
  #onlinePlayersModal .online-person-name { display:flex;flex-direction:column;gap:3px;min-width:0; }
  #onlinePlayersModal .online-person-name strong { color:#1e293b;font-size:13px;overflow-wrap:anywhere; }
  #onlinePlayersModal .online-person-name small { color:#64748b;font-size:11px; }
  #onlinePlayersModal .online-status { display:inline-flex;align-items:center;gap:5px;white-space:nowrap;color:#15803d;font-size:11px;font-weight:800; }
  #onlinePlayersModal .online-status.offline { color:#64748b; }
  #onlinePlayersModal .online-dot,#onlinePlayersModal .offline-dot { width:8px;height:8px;border-radius:50%;background:#22c55e;display:inline-block; }
  #onlinePlayersModal .offline-dot { background:#94a3b8; }
  #onlinePlayersModal .online-record { display:inline-flex;align-items:center;gap:4px;font-size:12px;white-space:nowrap; }
  #onlinePlayersModal .online-wins { color:#16a34a; }
  #onlinePlayersModal .online-losses { color:#dc2626; }
  #onlinePlayersModal .online-empty { text-align:center;padding:16px;color:#94a3b8;font-size:13px; }
  @media(max-width:430px) { #onlinePlayersModal .online-person { align-items:flex-start; } #onlinePlayersModal .online-person-meta { flex-direction:column;align-items:flex-end;gap:5px; } }
`;
document.head.appendChild(style);
