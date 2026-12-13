import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
  getFirestore, collection, doc, getDoc, getDocs, setDoc, deleteDoc,
  addDoc, serverTimestamp, Timestamp, onSnapshot, query, where, runTransaction
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import { triggerKadriNotification } from "./push-trigger.js";

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
const button = document.getElementById("onlinePlayersButton");
const countNode = document.getElementById("onlinePlayersCount");
const modal = document.getElementById("onlinePlayersModal");
const listNode = document.getElementById("onlinePlayersList");
const summaryNode = document.getElementById("onlinePlayersSummary");
const closeButton = document.getElementById("closeOnlinePlayersModal");
const inboxNode = document.getElementById("duelInbox");
const topInboxNode = document.getElementById("duelInboxTop");
const TEACHER_EMAIL = "afterdark706@gmail.com";
const ONLINE_WINDOW_MS = 150_000;
const HEARTBEAT_MS = 60_000;
const INVITE_WINDOW_MS = 15_000;
const LOCK_WINDOW_MS = 210_000;

let presenceRows = [];
let registeredPupils = [];
let statsByUid = new Map();
let presenceReady = false;
let statsReady = true;
const statsStops = new Map();
let heartbeatTimer = null;
let activePresenceRef = null;
let activeDuelStop = null;
let activeDuelLockAt = 0;
let activeUid = null;
let lastIdentity = null;
let currentUser = null;
let currentProfile = null;
let incomingInvites = [];
let incomingStop = null;
let outgoingStop = null;
let outgoingExpiryTimer = null;
let outgoingInviteId = null;
let sendingInvite = false;
let currentBusy = false;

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
  renderInbox();
}
function stopStatsListeners() {
  for (const stop of statsStops.values()) stop();
  statsStops.clear();
}
function syncStatsListeners(pupils) {
  const isOpen = modal && !modal.classList.contains("hidden");
  if (!isOpen) { stopStatsListeners(); return; }
  const ids = new Set(pupils.map(p => p.uid));
  for (const [uid, stop] of statsStops.entries()) {
    if (!ids.has(uid)) { stop(); statsStops.delete(uid); }
  }
  for (const uid of ids) {
    if (statsStops.has(uid)) continue;
    const stop = onSnapshot(doc(db, "challengeStats", uid), snap => {
      statsByUid.set(uid, snap.exists() ? snap.data() : { wins: 0, losses: 0, draws: 0 });
      renderList();
    }, error => console.warn("Could not load challenge totals for", uid, error));
    statsStops.set(uid, stop);
  }
}
function closeModal() {
  modal.classList.add("hidden");
  modal.style.display = "";
  document.body.style.overflow = "";
  stopStatsListeners();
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
    if (!previous || timestampMs(row.lastSeen) > timestampMs(previous.lastSeen)) freshestByUid.set(row.uid, row);
  }
  const online = [...freshestByUid.values()];
  const teacher = online.find(row => row.role === "teacher") || null;
  const connectedPupilIds = new Set(online.filter(row => row.role === "student").map(row => row.uid));
  const pupils = registeredPupils.map(profile => ({
    ...profile,
    online: connectedPupilIds.has(profile.uid),
    presence: freshestByUid.get(profile.uid) || null
  })).sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    return String(a.name || "").localeCompare(String(b.name || ""), "ar");
  });
  syncStatsListeners(pupils);
  countNode.textContent = String(online.length);
  summaryNode.textContent = !presenceReady || !statsReady
    ? "جارٍ تحديث حالة الاتصال..."
    : `${online.length} من ${registeredPupils.length} تلميذاً متصل الآن`;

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
    const presence = pupil.presence || {};
    const canChallenge = pupil.online && currentProfile && currentUser && pupil.uid !== currentUser.uid;
    const challengeButton = canChallenge && !currentBusy && !presence.busy
      ? `<button class="duel-challenge-btn" type="button" data-challenge-uid="${escapeHtml(pupil.uid)}" data-challenge-name="${escapeHtml(pupil.name || "تلميذ")}" ${outgoingInviteId || sendingInvite ? "disabled" : ""}>⚔️ تحدّاه</button>`
      : "";
    const status = pupil.online
      ? `<span class="online-status"><i class="online-dot"></i> ${presence.activity === "game" ? "يلعب الآن" : presence.busy ? "في تحدٍّ" : "متصل"}</span>`
      : '<span class="online-status offline"><i class="offline-dot"></i> غير متصل</span>';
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
          ${challengeButton}
          <span class="online-record" title="الفوز / الخسارة">
            <b class="online-wins">${wins}</b><span>/</span><b class="online-losses">${losses}</b>
          </span>
          ${status}
        </div>
      </div>`;
  }).join("") : '<p class="online-empty">لا يوجد تلاميذ مسجلون بعد.</p>';

  listNode.innerHTML = `
    <div class="online-list-heading">الأستاذ</div>${teacherHtml}
    <div class="online-list-heading pupils-heading" style="display:flex;justify-content:space-between;gap:8px;align-items:center;"><span>جميع التلاميذ المسجلين (${pupils.length})</span><small style="font-size:10px;color:#64748b;">التحديات: فوز / خسارة</small></div>${pupilsHtml}
    ${!currentUser ? '<p class="online-login-hint">سجّل الدخول كتلميذ لتحدّي زملائك.</p>' : ''}
  `;
  listNode.querySelectorAll("[data-challenge-uid]").forEach(btn => {
    btn.addEventListener("click", () => sendChallenge(btn.dataset.challengeUid, btn.dataset.challengeName));
  });
}

function renderInbox() {
  const targets = [topInboxNode, inboxNode].filter(Boolean);
  // Always mount the invitation popup globally, not only inside the game.
  // This makes incoming challenges visible on the home page and profile pages too.
  let gamePopup = document.getElementById("duelGamePopup");
  if (!gamePopup) {
    gamePopup = document.createElement("div");
    gamePopup.id = "duelGamePopup";
    gamePopup.setAttribute("role", "dialog");
    gamePopup.setAttribute("aria-modal", "true");
    gamePopup.setAttribute("aria-label", "دعوة تحدٍّ");
    document.body.appendChild(gamePopup);
  }
  targets.push(gamePopup);
  if (!targets.length) return;
  const now = Date.now();
  // Show one invitation at a time. Simultaneous invitations must never
  // create a vertical stack of competing accept/reject dialogs.
  const valid = incomingInvites.filter(inv => inv.status === "pending"
    && timestampMs(inv.createdAt) > 0
    && now - timestampMs(inv.createdAt) >= 0
    && now - timestampMs(inv.createdAt) <= INVITE_WINDOW_MS)
    .sort((a, b) => timestampMs(b.createdAt) - timestampMs(a.createdAt))
    .slice(0, 1);
  const markup = !currentProfile || currentBusy || !valid.length ? "" : valid.map(inv => `
    <div class="duel-invite-card">
      <div class="duel-invite-title">⚔️ تحدٍّ جديد من <strong>${escapeHtml(inv.fromName)}</strong></div>
      <div class="duel-invite-sub">${escapeHtml(classLabel(inv.fromClass))} يريد منافستك لمدة 3 دقائق.</div>
      <div class="duel-invite-actions">
        <button type="button" class="duel-accept-btn" data-accept-invite="${escapeHtml(inv.id)}">قبول التحدّي</button>
        <button type="button" class="duel-reject-btn" data-reject-invite="${escapeHtml(inv.id)}">رفض</button>
      </div>
    </div>`).join("");
  for (const target of targets) {
    target.innerHTML = markup;
    if (target === topInboxNode) target.style.display = markup ? "block" : "none";
    if (target.id === "duelGamePopup") target.style.display = markup ? "flex" : "none";
    target.querySelectorAll("[data-accept-invite]").forEach(btn => {
      btn.addEventListener("click", () => respondToInvite(btn.dataset.acceptInvite, true));
    });
    target.querySelectorAll("[data-reject-invite]").forEach(btn => {
      btn.addEventListener("click", () => respondToInvite(btn.dataset.rejectInvite, false));
    });
  }
}

function showToast(message) {
  let toast = document.getElementById("duelToast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "duelToast";
    toast.style.cssText = "position:fixed;z-index:5000;bottom:20px;left:50%;transform:translateX(-50%);max-width:90vw;padding:12px 18px;border-radius:12px;background:#173b67;color:#fff;font-weight:800;box-shadow:0 8px 28px #0003;text-align:center;";
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.style.display = "block";
  clearTimeout(toast._hideTimer);
  toast._hideTimer = setTimeout(() => { toast.style.display = "none"; }, 3500);
}

async function clearMyDuelLock() {
  if (!currentUser) return;
  try { await deleteDoc(doc(db, "duelActive", currentUser.uid)); } catch (error) {
    console.warn("Could not clear duel lock; it will expire automatically.", error);
  }
}

async function sendChallenge(targetUid, targetName) {
  if (!currentUser || !currentProfile || currentUser.email?.toLowerCase() === TEACHER_EMAIL) {
    showToast("يجب تسجيل الدخول بحساب تلميذ لإرسال تحدٍّ.");
    return;
  }
  if (sendingInvite || outgoingInviteId) {
    showToast("لديك دعوة تحدٍّ قيد الانتظار بالفعل.");
    return;
  }
  if (targetUid === currentUser.uid) return;
  sendingInvite = true;
  renderList();
  try {
    const inviteRef = doc(collection(db, "duelInvitations"));
    const lockRef = doc(db, "duelActive", currentUser.uid);
    await runTransaction(db, async tx => {
      const lockSnap = await tx.get(lockRef);
      if (lockSnap.exists() && timestampMs(lockSnap.data().createdAt) + LOCK_WINDOW_MS > Date.now()) {
        throw new Error("أنت داخل تحدٍّ أو لديك دعوة معلّقة بالفعل.");
      }
      tx.set(inviteRef, {
        fromUid: currentUser.uid,
        fromName: currentProfile.name,
        fromClass: currentProfile.studentClass,
        toUid: targetUid,
        toName: targetName,
        toClass: pupilsClassFor(targetUid),
        status: "pending",
        createdAt: serverTimestamp()
      });
      tx.set(lockRef, { uid: currentUser.uid, inviteId: inviteRef.id, createdAt: serverTimestamp() });
    });
    outgoingInviteId = inviteRef.id;
    listenToOutgoingInvite(inviteRef.id);
    showToast("تم إرسال التحدّي. انتظر قبول اللاعب.");
    triggerKadriNotification("challenge_invitation_sent", { invitationId: inviteRef.id })
      .catch(error => console.warn("Challenge sent, but push notification could not be queued:", error));
  } catch (error) {
    console.error("Challenge invitation failed:", error);
    showToast(error.message || "تعذر إرسال التحدّي.");
  } finally {
    sendingInvite = false;
    renderList();
  }
}

function pupilsClassFor(uid) {
  const row = presenceRows.find(item => item.uid === uid && item.role === "student");
  return row?.studentClass || "";
}

function listenToOutgoingInvite(inviteId) {
  if (outgoingStop) outgoingStop();
  if (outgoingExpiryTimer) clearTimeout(outgoingExpiryTimer);
  outgoingExpiryTimer = null;
  outgoingStop = onSnapshot(doc(db, "duelInvitations", inviteId), async snap => {
    if (!snap.exists()) return;
    const invite = snap.data();
    if (invite.status === "accepted") {
      if (outgoingStop) outgoingStop();
      outgoingStop = null;
      if (outgoingExpiryTimer) clearTimeout(outgoingExpiryTimer);
      outgoingExpiryTimer = null;
      location.href = "./unified-math-game.html?duel=" + encodeURIComponent(inviteId);
      return;
    }
    if (invite.status === "rejected" || invite.status === "expired") {
      if (outgoingStop) outgoingStop();
      outgoingStop = null;
      if (outgoingExpiryTimer) clearTimeout(outgoingExpiryTimer);
      outgoingExpiryTimer = null;
      outgoingInviteId = null;
      await clearMyDuelLock();
      showToast(invite.status === "rejected" ? "رفض اللاعب التحدّي." : "انتهت مهلة قبول التحدّي.");
      renderList();
      return;
    }
    if (invite.status === "pending" && timestampMs(invite.createdAt) > 0) {
      const remainingMs = INVITE_WINDOW_MS - (Date.now() - timestampMs(invite.createdAt));
      if (remainingMs <= 0) {
        let finalStatus = "missing";
        try {
          finalStatus = await runTransaction(db, async tx => {
            const fresh = await tx.get(doc(db, "duelInvitations", inviteId));
            if (!fresh.exists()) return "missing";
            const data = fresh.data();
            if (data.status !== "pending") return data.status;
            // Use the Firestore timestamp and re-check inside the transaction.
            if (Date.now() - timestampMs(data.createdAt) < INVITE_WINDOW_MS) return "pending";
            tx.update(fresh.ref, { status: "expired", respondedAt: serverTimestamp() });
            return "expired";
          });
        } catch (error) {
          console.warn("Could not expire invitation yet:", error);
        }
        if (outgoingInviteId === inviteId && finalStatus === "pending") {
          // The browser clock may be slightly ahead of Firestore's server clock.
          // Keep the invitation locked and retry instead of exposing a second challenge.
          outgoingExpiryTimer = setTimeout(() => {
            outgoingExpiryTimer = null;
            listenToOutgoingInvite(inviteId);
          }, 500);
        } else if (outgoingInviteId === inviteId && finalStatus === "accepted") {
          location.href = "./unified-math-game.html?duel=" + encodeURIComponent(inviteId);
        } else if (outgoingInviteId === inviteId
          && ["expired", "rejected", "missing"].includes(finalStatus)) {
          outgoingInviteId = null;
          if (outgoingStop) outgoingStop();
          outgoingStop = null;
          if (outgoingExpiryTimer) clearTimeout(outgoingExpiryTimer);
          outgoingExpiryTimer = null;
          try {
            await runTransaction(db, async tx => {
              const lockRef = doc(db, "duelActive", currentUser.uid);
              const lockSnap = await tx.get(lockRef);
              if (lockSnap.exists() && lockSnap.data().inviteId === inviteId) tx.delete(lockRef);
            });
          } catch (error) { console.warn("Could not clear finished invitation lock:", error); }
          renderList();
        }
      } else if (!outgoingExpiryTimer) {
        outgoingExpiryTimer = setTimeout(async () => {
          outgoingExpiryTimer = null;
          let finalStatus = "missing";
          try {
            finalStatus = await runTransaction(db, async tx => {
              const fresh = await tx.get(doc(db, "duelInvitations", inviteId));
              if (!fresh.exists()) return "missing";
              const data = fresh.data();
              if (data.status !== "pending") return data.status;
              const elapsed = Date.now() - timestampMs(data.createdAt);
              if (elapsed < INVITE_WINDOW_MS) return "pending";
              tx.update(fresh.ref, { status: "expired", respondedAt: serverTimestamp() });
              return "expired";
            });
          } catch (error) {
            console.warn("Could not expire invitation:", error);
          }

          // Firestore rules use server time. If the transaction still sees
          // the invitation as pending (client/server clock skew), retry shortly
          // instead of releasing the lock while the invitation is still valid.
          if (outgoingInviteId === inviteId && finalStatus === "pending") {
            outgoingExpiryTimer = setTimeout(() => {
              outgoingExpiryTimer = null;
              listenToOutgoingInvite(inviteId);
            }, 500);
            return;
          }
          if (outgoingInviteId === inviteId && finalStatus === "accepted") {
            location.href = "./unified-math-game.html?duel=" + encodeURIComponent(inviteId);
            return;
          }
          if (outgoingInviteId === inviteId && ["expired", "rejected", "missing"].includes(finalStatus)) {
            outgoingInviteId = null;
            if (outgoingStop) outgoingStop();
            outgoingStop = null;
            try {
              await runTransaction(db, async tx => {
                const lockRef = doc(db, "duelActive", currentUser.uid);
                const lockSnap = await tx.get(lockRef);
                if (lockSnap.exists() && lockSnap.data().inviteId === inviteId) {
                  tx.delete(lockRef);
                }
              });
            } catch (error) {
              console.warn("Could not clear finished invitation lock:", error);
            }
            renderList();
          }
        }, remainingMs);
      }
    }
  });
}

async function respondToInvite(inviteId, accept) {
  if (!currentUser || !currentProfile) return;
  const inviteRef = doc(db, "duelInvitations", inviteId);
  const lockRef = doc(db, "duelActive", currentUser.uid);
  const matchRef = doc(db, "duelMatches", inviteId);
  try {
    await runTransaction(db, async tx => {
      const inviteSnap = await tx.get(inviteRef);
      if (!inviteSnap.exists()) throw new Error("الدعوة لم تعد موجودة.");
      const invite = inviteSnap.data();
      if (invite.status !== "pending") throw new Error("تم الرد على هذه الدعوة مسبقاً.");
      if (Date.now() - timestampMs(invite.createdAt) > INVITE_WINDOW_MS) throw new Error("انتهت مهلة قبول الدعوة.");
      if (!accept) {
        tx.update(inviteRef, { status: "rejected", respondedAt: serverTimestamp() });
        return;
      }
      const lockSnap = await tx.get(lockRef);
      if (lockSnap.exists() && timestampMs(lockSnap.data().createdAt) + LOCK_WINDOW_MS > Date.now()) {
        throw new Error("أنت داخل تحدٍّ آخر بالفعل.");
      }
      tx.update(inviteRef, { status: "accepted", respondedAt: serverTimestamp() });
      tx.set(lockRef, { uid: currentUser.uid, inviteId, createdAt: serverTimestamp() });
      tx.set(matchRef, {
        inviteId,
        p1Uid: invite.fromUid, p1Name: invite.fromName, p1Class: invite.fromClass,
        p2Uid: invite.toUid, p2Name: invite.toName, p2Class: invite.toClass,
        status: "active",
        startedAt: serverTimestamp(),
        p1Score: 0, p2Score: 0,
        p1ScoreUpdatedAt: serverTimestamp(),
        p2ScoreUpdatedAt: serverTimestamp(),
        winnerUid: null, completedAt: null,
        statsAppliedFor: []
      });
    });
    if (accept) {
      location.href = "./unified-math-game.html?duel=" + encodeURIComponent(inviteId);
    } else {
      showToast("تم رفض التحدّي.");
      incomingInvites = incomingInvites.filter(inv => inv.id !== inviteId);
      renderInbox();
    }
  } catch (error) {
    console.error("Challenge response failed:", error);
    showToast(error.message || "تعذر الرد على التحدّي.");
  }
}

async function applyDuelStats(matchId) {
  if (!currentUser || !db) return;
  const matchRef = doc(db, "duelMatches", matchId);
  const statsRef = doc(db, "challengeStats", currentUser.uid);
  try {
    await runTransaction(db, async tx => {
      const matchSnap = await tx.get(matchRef);
      if (!matchSnap.exists()) return;
      const match = matchSnap.data();
      if (match.status !== "completed"
        || ![match.p1Uid, match.p2Uid].includes(currentUser.uid)
        || (match.statsAppliedFor || []).includes(currentUser.uid)) return;
      const statsSnap = await tx.get(statsRef);
      const old = statsSnap.exists() ? statsSnap.data() : { wins: 0, losses: 0, draws: 0 };
      const win = match.winnerUid === currentUser.uid;
      const draw = match.winnerUid == null;
      const next = {
        wins: (Number(old.wins) || 0) + (win ? 1 : 0),
        losses: (Number(old.losses) || 0) + (!win && !draw ? 1 : 0),
        draws: (Number(old.draws) || 0) + (draw ? 1 : 0),
        lastMatchId: matchId,
        updatedAt: serverTimestamp()
      };
      tx.update(matchRef, { statsAppliedFor: [...(match.statsAppliedFor || []), currentUser.uid] });
      tx.set(statsRef, next);
    });
  } catch (error) {
    console.warn("Could not update public challenge statistics:", error);
  }
}

async function finalizeExpiredDuel(matchId) {
  const matchRef = doc(db, "duelMatches", matchId);
  try {
    await runTransaction(db, async tx => {
      const snap = await tx.get(matchRef);
      if (!snap.exists() || snap.data().status !== "active") return;
      const match = snap.data();
      const startedAt = timestampMs(match.startedAt);
      if (!startedAt || Date.now() < startedAt + 180500) return;
      const winnerUid = match.p1Score > match.p2Score ? match.p1Uid
        : match.p2Score > match.p1Score ? match.p2Uid : null;
      tx.update(matchRef, { status: "completed", winnerUid, completedAt: serverTimestamp() });
    });
  } catch (error) {
    console.warn("Could not finalize an expired duel yet:", error);
  }
}
async function reconcileCompletedDuels(uid) {
  if (!uid) return;
  try {
    const [asFirst, asSecond] = await Promise.all([
      getDocs(query(collection(db, "duelMatches"), where("p1Uid", "==", uid))),
      getDocs(query(collection(db, "duelMatches"), where("p2Uid", "==", uid)))
    ]);
    const matches = [...asFirst.docs, ...asSecond.docs];
    for (const snap of matches) {
      const match = snap.data();
      if (match.status === "active" && Date.now() >= timestampMs(match.startedAt) + 180500) {
        await finalizeExpiredDuel(snap.id);
      }
      if (match.status === "completed" || (match.status === "active" && Date.now() >= timestampMs(match.startedAt) + 180500)) {
        await applyDuelStats(snap.id);
        try { await deleteDoc(doc(db, "duelActive", uid)); } catch (error) {
          console.warn("Duel lock cleanup will happen automatically:", error);
        }
      }
    }
  } catch (error) {
    console.warn("Could not reconcile completed duels:", error);
  }
}

if (listNode && countNode) {
  onSnapshot(collection(db, "studentProfiles"), snapshot => {
    registeredPupils = snapshot.docs.map(item => ({ uid: item.id, ...item.data() }));
    renderList();
  }, error => {
    console.error("Registered pupils listener failed:", error);
    if (summaryNode) summaryNode.textContent = "تعذر تحميل قائمة التلاميذ المسجلين.";
  });

  onSnapshot(query(
    collection(db, "onlinePresence"),
    where("lastSeen", ">", Timestamp.fromMillis(Date.now() - ONLINE_WINDOW_MS))
  ), snapshot => {
    presenceRows = snapshot.docs.map(item => item.data());
    presenceReady = true;
    renderList();
  }, error => {
    console.error("Online presence listener failed:", error);
    if (summaryNode) summaryNode.textContent = "تعذر تحميل قائمة المتصلين.";
    if (listNode) listNode.innerHTML = '<p class="online-empty">تعذر تحميل القائمة حالياً.</p>';
  });
}
setInterval(() => { renderList(); renderInbox(); }, 5_000);

async function stopPresence() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = null;
  if (activeDuelStop) activeDuelStop();
  activeDuelStop = null;
  activeDuelLockAt = 0;
  currentBusy = false;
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
window.addEventListener("pagehide", () => {
  if (activePresenceRef) deleteDoc(activePresenceRef).catch(() => {});
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && activePresenceRef && lastIdentity) {
    if (activeDuelLockAt && Date.now() - activeDuelLockAt >= LOCK_WINDOW_MS) {
      lastIdentity.busy = false;
      currentBusy = false;
      renderList();
    }
    setDoc(activePresenceRef, { ...lastIdentity, lastSeen: serverTimestamp() })
      .catch(error => console.warn("Presence refresh failed:", error));
  }
});

async function startPresence(user) {
  if (!user) {
    await stopPresence();
    return;
  }
  const isTeacher = user.email?.toLowerCase() === TEACHER_EMAIL;
  let identity;
  if (isTeacher) {
    identity = {
      uid: user.uid, role: "teacher", name: "الأستاذ", studentClass: "",
      activity: location.pathname.toLowerCase().includes("unified-math-game.html") ? "game" : "home",
      busy: false
    };
  } else {
    const profileSnap = await getDoc(doc(db, "studentProfiles", user.uid));
    if (!profileSnap.exists()) { await stopPresence(); return; }
    const data = profileSnap.data();
    identity = {
      uid: user.uid, role: "student",
      name: String(data.name || "").slice(0, 100),
      studentClass: String(data.studentClass || ""),
      activity: location.pathname.toLowerCase().includes("unified-math-game.html") ? "game" : "home",
      busy: false
    };
    currentProfile = data;
  }
  if (activeUid === user.uid && lastIdentity) return;
  await stopPresence();
  const tabId = globalThis.crypto?.randomUUID?.() || `${Date.now()}_${Math.random().toString(36).slice(2)}`;
  const presenceRef = doc(db, "onlinePresence", `${user.uid}__${tabId}`);
  activeUid = user.uid;
  activePresenceRef = presenceRef;
  lastIdentity = identity;
  const heartbeat = async () => {
    if (!isTeacher && activeDuelLockAt && Date.now() - activeDuelLockAt >= LOCK_WINDOW_MS) {
      identity.busy = false;
      currentBusy = false;
      renderList();
    }
    try { await setDoc(presenceRef, { ...identity, lastSeen: serverTimestamp() }); }
    catch (error) { console.warn("Online presence heartbeat failed:", error); }
  };
  await heartbeat();
  if (!isTeacher) {
    activeDuelStop = onSnapshot(doc(db, "duelActive", user.uid), async lockSnap => {
      const createdAt = lockSnap.exists() ? timestampMs(lockSnap.data().createdAt) : 0;
      activeDuelLockAt = createdAt;
      identity.busy = !!createdAt && Date.now() - createdAt < LOCK_WINDOW_MS;
      currentBusy = identity.busy;
      lastIdentity = identity;
      renderList();
      try { await setDoc(presenceRef, { ...identity, lastSeen: serverTimestamp() }); }
      catch (error) { console.warn("Could not refresh duel availability:", error); }
    }, error => console.warn("Duel availability listener failed:", error));
  }
  heartbeatTimer = setInterval(heartbeat, HEARTBEAT_MS);
}
function setupInviteListeners(user) {
  if (incomingStop) incomingStop();
  if (outgoingStop) outgoingStop();
  incomingStop = outgoingStop = null;
  outgoingInviteId = null;
  if (!user || user.email?.toLowerCase() === TEACHER_EMAIL) {
    currentProfile = null;
    incomingInvites = [];
    renderList(); renderInbox();
    return;
  }
  incomingStop = onSnapshot(query(collection(db, "duelInvitations"), where("toUid", "==", user.uid)), snapshot => {
    const previousIds = new Set(incomingInvites.filter(x => x.status === "pending").map(x => x.id));
    incomingInvites = snapshot.docs.map(d => ({ id: d.id, ...d.data() }));
    const fresh = incomingInvites.find(inv => inv.status === "pending"
      && !previousIds.has(inv.id) && timestampMs(inv.createdAt) > 0
      && Date.now() - timestampMs(inv.createdAt) <= INVITE_WINDOW_MS);
    if (fresh) showToast("⚔️ وصلك تحدٍّ جديد! اقبله من الشريط أعلى الصفحة.");
    renderInbox();
  }, error => console.warn("Incoming duel invitations unavailable:", error));
  reconcileCompletedDuels(user.uid);
}
async function restoreDuelSession(user) {
  if (!user || user.email?.toLowerCase() === TEACHER_EMAIL
    || location.pathname.toLowerCase().includes("unified-math-game.html")) return;
  try {
    const lockRef = doc(db, "duelActive", user.uid);
    const lockSnap = await getDoc(lockRef);
    if (!lockSnap.exists()) return;
    const lock = lockSnap.data();
    const inviteId = lock.inviteId;
    if (!inviteId) { await deleteDoc(lockRef); return; }

    const matchSnap = await getDoc(doc(db, "duelMatches", inviteId));
    if (matchSnap.exists()) {
      location.href = "./unified-math-game.html?duel=" + encodeURIComponent(inviteId);
      return;
    }

    const inviteRef = doc(db, "duelInvitations", inviteId);
    const inviteSnap = await getDoc(inviteRef);
    if (!inviteSnap.exists()) { await deleteDoc(lockRef); return; }
    const invite = inviteSnap.data();
    if (invite.status === "pending" && timestampMs(invite.createdAt) > 0
      && Date.now() - timestampMs(invite.createdAt) <= INVITE_WINDOW_MS) {
      outgoingInviteId = inviteId;
      listenToOutgoingInvite(inviteId);
      return;
    }
    if (invite.status === "pending" && invite.fromUid === user.uid) {
      try {
        await runTransaction(db, async tx => {
          const fresh = await tx.get(inviteRef);
          if (fresh.exists() && fresh.data().status === "pending") {
            tx.update(inviteRef, { status: "expired", respondedAt: serverTimestamp() });
          }
        });
      } catch (error) { console.warn("Could not expire restored invitation:", error); }
    }
    await deleteDoc(lockRef);
  } catch (error) {
    console.warn("Could not restore the previous duel state:", error);
  }
}

onAuthStateChanged(auth, async user => {
  currentUser = user || null;
  currentProfile = null;
  if (!user) {
    setupInviteListeners(null);
    await stopPresence();
    renderList(); renderInbox();
    return;
  }
  try {
    await startPresence(user);
  } catch (error) {
    console.warn("Online presence startup failed:", error);
  }
  setupInviteListeners(user);
  await restoreDuelSession(user);
  renderList(); renderInbox();
});

const style = document.createElement("style");
style.textContent = `
  #duelGamePopup { position:fixed;inset:0;z-index:10000;display:none;align-items:center;justify-content:center;padding:20px;background:rgba(15,23,42,.72);backdrop-filter:blur(4px); }
  #duelGamePopup .duel-invite-card { width:min(100%,430px);background:#fff;border:2px solid #f59e0b;border-radius:20px;padding:22px;box-shadow:0 20px 60px #0006;text-align:center; }
  #duelGamePopup .duel-invite-title { color:#173b67;font-weight:900;font-size:20px;line-height:1.7; }
  #duelGamePopup .duel-invite-sub { color:#475569;font-size:15px;margin-top:9px;line-height:1.8; }
  #duelGamePopup .duel-invite-actions { display:flex;gap:12px;margin-top:20px; }
  #duelGamePopup .duel-accept-btn,#duelGamePopup .duel-reject-btn { flex:1;border:0;border-radius:12px;padding:13px 10px;font-size:15px;font-weight:900;cursor:pointer; }
  #duelGamePopup .duel-accept-btn { background:#16a34a;color:#fff; }
  #duelGamePopup .duel-reject-btn { background:#fee2e2;color:#991b1b; }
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
  #onlinePlayersModal .online-login-hint { text-align:center;color:#64748b;font-size:11px;margin:10px 0 0; }
  #onlinePlayersModal .duel-challenge-btn,#onlinePlayersModal .duel-accept-btn { background:#2563eb;color:#fff;border:0;border-radius:9px;padding:7px 10px;font-size:11px;font-weight:900;white-space:nowrap; }
  #onlinePlayersModal .duel-challenge-btn { display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;width:auto;max-width:none;margin:0; }
  #onlinePlayersModal .duel-challenge-btn:disabled { opacity:.45; }
  #onlinePlayersModal .online-person-meta { flex-wrap:nowrap;justify-content:center;gap:7px; }
  #onlinePlayersModal .duel-invite-card { background:#eff6ff;border:1px solid #93c5fd;border-radius:13px;padding:12px;margin:8px 0; }
  #duelInboxTop .duel-invite-title { color:#92400e;font-weight:900;font-size:16px; }
  #duelInboxTop .duel-invite-sub { color:#78350f;font-size:13px;margin-top:5px; }
  #duelInboxTop .duel-invite-actions { display:flex;gap:10px;margin-top:12px; }
  #duelInboxTop .duel-accept-btn { background:#16a34a;color:#fff;border:0;border-radius:10px;padding:10px 14px;font-size:14px;font-weight:900;flex:1;cursor:pointer; }
  #duelInboxTop .duel-reject-btn { background:#fee2e2;color:#991b1b;border:0;border-radius:10px;padding:10px 14px;font-size:14px;font-weight:900;flex:1;cursor:pointer; }
  #duelInboxTop .duel-invite-card { background:#fff;border:1px solid #fcd34d;border-radius:12px;padding:14px;margin:0; }
  #onlinePlayersModal .duel-invite-title { color:#173b67;font-weight:800;font-size:13px; }
  #onlinePlayersModal .duel-invite-sub { color:#64748b;font-size:11px;margin-top:5px; }
  #onlinePlayersModal .duel-invite-actions { display:flex;gap:8px;margin-top:10px; }
  #onlinePlayersModal .duel-accept-btn { background:#16a34a;flex:1; }
  #onlinePlayersModal .duel-reject-btn { background:#fee2e2;color:#991b1b;border:0;border-radius:9px;padding:7px 10px;font-size:11px;font-weight:900;flex:1; }
  @media(max-width:520px) {
    #onlinePlayersModal .online-person { align-items:center;gap:7px; }
    #onlinePlayersModal .online-person-meta { flex-direction:row;flex-wrap:nowrap;align-items:center;justify-content:center;gap:5px; }
    #onlinePlayersModal .duel-challenge-btn { flex-basis:auto; }
  }
`;
document.head.appendChild(style);
