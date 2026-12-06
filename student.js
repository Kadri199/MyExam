
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";

import {
  getFirestore, doc, getDoc, collection, serverTimestamp,
  getDocs, query, where, setDoc, writeBatch, onSnapshot
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

import {
  getAuth, createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

import { firebaseConfig } from "./firebase-config.js";
import { triggerKadriNotification } from "./push-trigger.js";

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
const $ = id => document.getElementById(id);

let quiz, name = "", studentClass = "", page = 0;
let activeRevisionDraft = null;
let authMode = "login";
let answers = {};
let answerFile = null;
let activeTestId="wazifa2", activeTestName="وظيفة 2";

// Public ranking real-time listener
let rankingUnsubscribe = null;
let rankingSelectedClass = null;

const classes = ["Class 9", "Class 10", "Class 11", "Class 12"];

const defaultQuiz = {
  title: "اختبار الرياضيات",
  mcq: Array.from({ length: 16 }, (_, i) => ({
    q: `السؤال ${i + 1} — أضف نص السؤال من لوحة الأستاذ`,
    options: ["الخيار الأول", "الخيار الثاني", "الخيار الثالث"],
    correct: 0
  })),
  imageQuestions: [
    { q: "السؤال 17 — أرفق صورة الحل الكامل" }
  ]
};

function notice(message) {
  $("notice").textContent = message;
  $("notice").classList.remove("hidden");
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;",
    '"': "&quot;", "'": "&#39;"
  }[c]));
}

// Public announcements are visible to every visitor, even before login.
// Keep the list live so new teacher posts appear without refreshing.
function watchHomeAnnouncements() {
  const container = $("homeAnnouncementsList");
  if (!container) return;

  onSnapshot(collection(db, "announcements"), snapshot => {
    const announcements = snapshot.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => {
        const time = value => value?.toMillis?.() ?? (value?.seconds ? value.seconds * 1000 : 0);
        return time(b.createdAt) - time(a.createdAt);
      });

    container.innerHTML = announcements.length
      ? announcements.map(item => {
          const date = item.createdAt?.toDate
            ? item.createdAt.toDate().toLocaleString("ar-DZ")
            : "";
          return `
            <article style="padding:12px 0;border-top:1px solid #7f1d1d;color:#ef4444;">
              <h3 style="margin:0 0 5px;color:#ef4444;font-size:17px;">${esc(item.title || "إشعار هام")}</h3>
              <p style="margin:0;color:#f87171;white-space:pre-wrap;line-height:1.8;">${esc(item.message || "")}</p>
              ${date ? `<small style="display:block;margin-top:6px;color:#fca5a5;">${esc(date)}</small>` : ""}
            </article>`;
        }).join("")
      : '<p style="margin:0;color:#f87171;">لا توجد إشعارات جديدة من الأستاذ حالياً.</p>';
  }, error => {
    console.error("Home announcements listener error:", error);
    container.innerHTML = '<p style="margin:0;color:#f87171;">تعذر تحميل الإشعارات حالياً.</p>';
  });
}


// Create a private Firebase Auth alias from the pupil's name, class and PIN.
// Pupils never see or need to enter this generated alias.
async function makeStudentAuthEmail(fullName, classId, pin) {
  if (!globalThis.crypto?.subtle) {
    throw new Error("المتصفح لا يدعم إنشاء الحساب الآمن. حدّث المتصفح وحاول مجدداً.");
  }
  const normalizedName = String(fullName).normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
  const source = classId + "|" + normalizedName + "|" + pin;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
  const hash = [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
  return "student-" + hash + "@kadri-class.com";
}

// Safely render the limited rich-text tags used by question 17 and inline LaTeX.
function formatMathText(value) {
  const source = String(value ?? "");
  const safeTokens = source.split(/(<\/?div\b[^>]*>|<\/?strong>|<br\s*\/?>)/gi);

  function formatLatex(text) {
    const open = "\\(";
    const close = "\\)";
    let result = "";
    let position = 0;

    while (position < text.length) {
      const start = text.indexOf(open, position);
      if (start === -1) {
        result += esc(text.slice(position));
        break;
      }
      result += esc(text.slice(position, start));
      const end = text.indexOf(close, start + open.length);
      if (end === -1) {
        result += esc(text.slice(start));
        break;
      }
      const latex = text.slice(start + open.length, end);
      result += `
        <math-field
          read-only
          virtual-keyboard-mode="off"
          data-math-latex="${esc(latex)}"
          style="display:inline-block;border:none;background:transparent;padding:0 2px;margin:0 2px;pointer-events:none;vertical-align:middle;min-width:0;max-width:100%;"
        ></math-field>
      `;
      position = end + close.length;
    }
    return result;
  }

  return safeTokens.map(token => {
    if (/^<div\b/i.test(token)) {
      return '<div dir="rtl" style="direction:rtl;text-align:right;line-height:2.1;white-space:normal;">';
    }
    if (/^<\/div\s*>$/i.test(token)) return '</div>';
    if (/^<strong\s*>$/i.test(token)) return '<strong>';
    if (/^<\/strong\s*>$/i.test(token)) return '</strong>';
    if (/^<br\s*\/?>$/i.test(token)) return '<br>';
    return formatLatex(token);
  }).join("");
}
// Activate mathematical expressions after rendering.
function activateMathFields() {
  document.querySelectorAll("#questions math-field[data-math-latex]")
    .forEach(field => {
      field.value = field.dataset.mathLatex;
      field.readOnly = true;
    });
}

async function loadQuiz() {
  const snap = await getDoc(doc(db, "examTests", activeTestId));
  quiz = snap.exists() ? snap.data() : defaultQuiz;

  if (!Array.isArray(quiz.mcq) || quiz.mcq.length !== 16) {
    throw new Error("يجب أن يحتوي الاختبار على 16 سؤال اختيار من متعدد.");
  }

  if (!Array.isArray(quiz.imageQuestions) ||
      !quiz.imageQuestions.length) {
    quiz.imageQuestions = defaultQuiz.imageQuestions;
  }
}

/* =========================================
   PUBLIC RANKING ON HOME PAGE
========================================= */

// Stop the previous real-time listener.
function stopRankingListener() {
  if (rankingUnsubscribe) {
    rankingUnsubscribe();
    rankingUnsubscribe = null;
  } 
}
function getFinalScore(student) {
  const manual = student.handwrittenMark;

  if (manual === null || manual === undefined || manual === "") {
    return null;
  }

  return Number(student.score || 0) + Number(manual);
}

function getRankMedal(rank) {
  if (rank === 1) return '<span class="rank-medal gold" title="ذهبية">ذهبية</span>';
  if (rank === 2) return '<span class="rank-medal silver" title="فضية">فضية</span>';
  if (rank === 3) return '<span class="rank-medal bronze" title="برونزية">برونزية</span>';
  return "";
}

// Use the corrected /20 mark when available; otherwise rank provisionally by MCQ /16.
function getRankingScore(student) {
  const manual = student.handwrittenMark;
  return Number(student.score || 0) + (manual === null || manual === undefined || manual === "" ? 0 : Number(manual));
}

function sortByFinalScore(a, b) {
  // Tie-break order: final mark /20, then MCQ mark /16, then earliest submission.
  const finalDifference = getRankingScore(b) - getRankingScore(a);
  if (finalDifference !== 0) return finalDifference;

  const mcqDifference = Number(b.score || 0) - Number(a.score || 0);
  if (mcqDifference !== 0) return mcqDifference;

  const submittedAt = student => {
    const value = student.createdAt;
    if (value?.toMillis) return value.toMillis();
    if (value?.toDate) return value.toDate().getTime();
    if (value instanceof Date) return value.getTime();
    if (typeof value === "number") return value;
    if (typeof value?.seconds === "number") return value.seconds * 1000;
    return 0;
  };
  return submittedAt(a) - submittedAt(b);
}

// Render public ranking.
function renderPublicRanking(snapshot, selectedClass) {
  const students = snapshot.docs.map(d => ({
    id: d.id,
    ...d.data()
  }));

  // Sort by final mark /20; uncorrected pupils stay at the bottom.
students.sort(sortByFinalScore);

  if (!students.length) {
    $("rankingResults").innerHTML = `
      <h3>🏆 ترتيب ${esc(selectedClass)}</h3>
      <p>لا توجد نتائج في هذا القسم حالياً.</p>
    `;
    return;
  }

  let rows = "";

students.forEach((student, index) => {
  const studentScore = Number(student.score || 0);
  // Always show a visible position, including while handwritten marks are pending.
  const currentRank = index + 1;

    const manual = student.handwrittenMark;

    const finalMark =
      manual === null || manual === undefined || manual === ""
        ? "—"
        : `${(studentScore + Number(manual)).toFixed(2)}`;

    rows += `
      <tr>
        <td style="padding:10px;text-align:center;">
          ${currentRank <= 3 ? getRankMedal(currentRank) : currentRank}
        </td>

        <td style="padding:10px;">
          ${esc(student.name)}
        </td>

        <td style="padding:10px;text-align:center;direction:ltr;">
          <strong>${studentScore}</strong> /16
        </td>

        <td style="padding:10px;text-align:center;direction:ltr;">
          <strong>${finalMark}</strong> /20
        </td>
      </tr>
    `;
  });

  $("rankingResults").innerHTML = `
    <h3 style="margin-bottom:12px;">
      🏆 ترتيب ${esc(selectedClass)}
    </h3>

    <div style="overflow-x:auto;">
      <table style="width:100%;border-collapse:collapse;text-align:right;">
        <thead>
          <tr style="background:#f1f1f1;">
            <th style="padding:10px;text-align:center;">الترتيب والجوائز</th>
            <th style="padding:10px;">اسم التلميذ</th>
            <th style="padding:10px;text-align:center;">العلامة /16</th>
            <th style="padding:10px;text-align:center;">العلامة النهائية /20</th>
          </tr>
        </thead>

        <tbody>${rows}</tbody>
      </table>
    </div>
  `;
}

// Open the ranking page.
$("showRankingBtn").onclick = async () => {
  stopRankingListener();
  let rankingTests=[{id:"wazifa2",title:"وظيفة 2"}];
  let activeRankingTestId="wazifa2";
  try {
    const metaSnap=await getDoc(doc(db,"settings","exams"));
    if(metaSnap.exists()) {
      const metaData=metaSnap.data();
      if(Array.isArray(metaData.tests) && metaData.tests.length) rankingTests=metaData.tests;
      // Always open the public ranking on the currently active/published exam.
      activeRankingTestId=metaData.activeTestId || activeRankingTestId;
    }
  } catch(e){ console.warn("Could not load active exam for public ranking:",e); }
  if(!rankingTests.some(t=>t.id===activeRankingTestId)) {
    rankingTests.unshift({id:activeRankingTestId,title:activeRankingTestId==="wazifa3"?"وظيفة 3":"الاختبار النشط"});
  }

  $("startCard").classList.add("hidden");
  $("rankingCard").classList.remove("hidden");
  $("notice").classList.add("hidden");

  $("rankingClasses").innerHTML = `
    <label for="rankingTestSelect">اختر الاختبار</label>
    <select id="rankingTestSelect" style="width:100%;margin-bottom:12px;">
      ${rankingTests.map(t=>`<option value="${esc(t.id)}" ${t.id===activeRankingTestId?"selected":""}>${esc(t.title)}</option>`).join("")}
    </select>
    <div style="display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin:18px 0;">
      ${classes.map(className => `
        <button
          type="button"
          class="secondary ranking-class-btn"
          data-class="${className}"
          style="width:100%;"
        >
          ${className}
        </button>
      `).join("")}
    </div>
  `;

  $("rankingResults").innerHTML = `
    <p class="muted small">اختر الاختبار ثم القسم لعرض الترتيب.</p>
  `;
  const testSelect = $("rankingTestSelect");
  if (testSelect) testSelect.onchange = () => {
    const chosen = [...document.querySelectorAll(".ranking-class-btn")].find(b => b.dataset.class === rankingSelectedClass);
    if (chosen) chosen.click();
    else $("rankingResults").innerHTML = '<p class="muted small">اختر القسم لعرض الترتيب.</p>';
  };
};

// Select a class and listen for live ranking updates.
$("rankingClasses").onclick = event => {
  const button = event.target.closest("[data-class]");

  if (!button) return;

  const selectedClass = button.dataset.class;
  rankingSelectedClass = selectedClass;
  const selectedTest = $("rankingTestSelect")?.value || "wazifa2";

  if (!classes.includes(selectedClass)) return;

  // Stop listening to the previously selected class.
  stopRankingListener();

  document.querySelectorAll(".ranking-class-btn").forEach(btn => {
    btn.disabled = false;
    btn.style.opacity = btn.dataset.class === selectedClass ? "1" : "0.7";
  });

  $("rankingResults").innerHTML = `
    <p class="muted">جارٍ تحميل الترتيب...</p>
  `;

  const rankingQuery = query(
    collection(db, "publicRankings"),
    where("studentClass", "==", selectedClass)
  );

  rankingUnsubscribe = onSnapshot(
    rankingQuery,
    snapshot => {
      const filtered = { docs: snapshot.docs.filter(d => (d.data().testId || "wazifa2") === selectedTest) };
      renderPublicRanking(filtered, selectedClass);
    },
    error => {
      console.error("Public ranking error:", error);

      $("rankingResults").innerHTML = `
        <p>تعذر تحميل الترتيب حالياً. يرجى المحاولة لاحقاً.</p>
      `;
    }
  );
};

// Return to the home page.
$("closeRankingBtn").onclick = () => {
  stopRankingListener();

  $("rankingCard").classList.add("hidden");
  $("startCard").classList.remove("hidden");
  $("notice").classList.add("hidden");
};


/* =========================================
   STUDENT PROFILE
========================================= */
async function openStudentProfile() {
  const user = auth.currentUser;
  if (!user || user.email?.toLowerCase() === "afterdark706@gmail.com") {
    notice("سجّل الدخول بحساب التلميذ أولاً لعرض ملفك الشخصي.");
    return;
  }

  $("startCard").classList.add("hidden");
  $("rankingCard").classList.add("hidden");
  $("studentProfileCard").classList.remove("hidden");
  $("studentProfileContent").innerHTML = '<p class="muted">جارٍ تحميل ملفك الشخصي...</p>';

  try {
    const profileSnap = await getDoc(doc(db, "studentProfiles", user.uid));
    if (!profileSnap.exists()) throw new Error("لم يتم العثور على ملفك الشخصي.");
    const profile = profileSnap.data();
    name = profile.name || name;
    studentClass = profile.studentClass || studentClass;

    const metaSnap = await getDoc(doc(db, "settings", "exams"));
    const examsMeta = metaSnap.exists() ? metaSnap.data() : {};
    const publishedTestId = examsMeta.activeTestId || "";
    const ownResult = publishedTestId
      ? await getDoc(doc(db, "publicRankings", user.uid + "__" + publishedTestId))
      : await getDoc(doc(db, "publicRankings", user.uid));
    let completed = ownResult.exists() ? 1 : 0;
    let bestMark = "—";
    let resultHtml = '<p class="muted">لم تنجز أي وظيفة بعد.</p>';

    // The teacher's exam editor maintains this list for every created/published test.
    const testEntries = Array.isArray(examsMeta.tests) ? [...examsMeta.tests] : [];
    if (publishedTestId && !testEntries.some(item => item.id === publishedTestId)) {
      testEntries.unshift({ id: publishedTestId, title: "الوظيفة المنشورة" });
    }
    const testCards = [];
    for (const entry of testEntries) {
      if (!entry?.id) continue;
      const testSnap = await getDoc(doc(db, "examTests", entry.id));
      if (!testSnap.exists()) continue;
      const test = { id: entry.id, ...testSnap.data() };
      const submission = await getDoc(doc(db, "publicRankings", user.uid + "__" + test.id));
      const legacySubmission = test.id === "wazifa2"
        ? await getDoc(doc(db, "publicRankings", user.uid))
        : { exists: () => false };
      const alreadyDone = submission.exists() || legacySubmission.exists();
      // Temporary schedule bypass: every listed Wazifa stays open until submitted.
      const status = alreadyDone
        ? "✓ أرسلت إجابتك — لا يمكن إعادة المحاولة"
        : "متاحة الآن — دون موعد انتهاء";
      const disabled = alreadyDone;
      testCards.push(`
        <button type="button" data-start-test="${esc(test.id)}" ${disabled ? "disabled" : ""}
          style="display:block;width:100%;text-align:right;margin:9px 0;padding:13px 15px;border:2px solid ${disabled ? "#d1d5db" : "#2563eb"};border-radius:12px;background:${disabled ? "#f1f5f9" : "#eff6ff"};color:${disabled ? "#9ca3af" : "#1e3a8a"};font:inherit;cursor:${disabled ? "not-allowed" : "pointer"};opacity:${disabled ? ".78" : "1"};">
          <strong>${esc(test.title || entry.title || "وظيفة")}</strong>
          <span style="display:block;font-size:.88rem;margin-top:4px;">${esc(status)}</span>
        </button>`);
    }
    const publishedHtml = testCards.length
      ? `<div class="profile-result" style="margin:16px 0;border:2px solid #2563eb;">
          <button id="profileStartExamBtn" class="primary start-button" type="button" style="width:100%;">ابدأ الوظيفة ←</button>
          <div id="profileTestChoices" hidden style="margin-top:12px;">
            <p class="muted small">اختر وظيفة واحدة. لا يمكن إنجاز الوظيفة نفسها أكثر من مرة.</p>
            ${testCards.join("")}
          </div>
        </div>`
      : '<p class="muted">لا توجد وظائف منشورة حالياً.</p>';

    // Load every published exam revision. Older single-revision documents are
    // migrated in memory so pupils can still access the original revision.
    let revisionEntries = [];
    try {
      // New revisions live in their own documents; each exercise image is a
      // separate document so the Firestore 1 MiB document limit is respected.
      const revisionSnapshot = await getDocs(collection(db, "examRevisions"));
      for (const revisionDoc of revisionSnapshot.docs) {
        const metadata = revisionDoc.data();
        if (metadata.published === false) continue;
        const exerciseSnaps = await Promise.all([1, 2].map(number =>
          getDoc(doc(db, "examRevisions", revisionDoc.id, "exercises", "exercise" + number))
        ));
        const exercises = exerciseSnaps.map(snap => snap.exists() ? snap.data().imageData : "");
        if (exercises.every(Boolean)) {
          revisionEntries.push({ id: revisionDoc.id, title: metadata.title, exercises });
        }
      }

      // Backward compatibility for the original single-revision document.
      const legacySnap = await getDoc(doc(db, "settings", "examRevision"));
      if (legacySnap.exists()) {
        const legacy = legacySnap.data();
        const legacyItems = Array.isArray(legacy.revisions)
          ? legacy.revisions
          : (Array.isArray(legacy.exercises) && legacy.exercises.length === 2
              ? [{ id: "revision-legacy", title: legacy.title, exercises: legacy.exercises, published: legacy.published }]
              : []);
        for (const item of legacyItems) {
          if (item?.id && item.published !== false && Array.isArray(item.exercises) && item.exercises.length === 2
              && !revisionEntries.some(existing => existing.id === item.id)) {
            revisionEntries.push(item);
          }
        }
      }
    } catch (revisionError) {
      console.error("Exam revisions loading error:", revisionError);
    }

    const revisionCards = [];
    const revisionHistoryItems = [];
    for (const revision of revisionEntries) {
      const submissionId = user.uid + "__" + revision.id;
      const [submissionSnap, ...answerSnaps] = await Promise.all([
        getDoc(doc(db, "examRevisionSubmissions", submissionId)),
        ...[1, 2].map(number => getDoc(doc(db, "examRevisionSubmissions", submissionId, "answers", "exercise" + number)))
      ]);
      const submissionData = submissionSnap.exists() ? submissionSnap.data() : {};
      const answerData = answerSnaps.map(snap => snap.exists() ? snap.data() : null);
      const alreadySubmitted = submissionData.status === "submitted" || answerData.every(answer => answer?.imageData);
      if (alreadySubmitted) {
        revisionHistoryItems.push({
          id: submissionId, isRevision: true,
          title: revision.title || "مراجعة الاختبار",
          revisionMark: submissionData.revisionMark,
          createdAt: submissionData.updatedAt || answerData[1]?.submittedAt || answerData[0]?.submittedAt
        });
      }
      revisionCards.push(`
        <article style="border:1px solid #cbd5e1;border-radius:12px;margin:10px 0;overflow:hidden;">
          <div style="padding:14px;background:#eff6ff;color:#1e3a8a;">
            <strong>${esc(revision.title || "مراجعة الاختبار")}</strong>
            <p style="font-size:.88rem;margin:6px 0 0;">${alreadySubmitted ? "✓ تم إرسال التمرينين معاً — بانتظار التصحيح أو ظهور العلامة." : "تمرين واحد في كل خطوة. أرسل الحلين معاً في النهاية."}</p>
            ${alreadySubmitted ? "" : `<button type="button" data-open-revision="${esc(revision.id)}" style="width:100%;margin-top:10px;">ابدأ المراجعة</button>`}
          </div>
          <div id="revisionDetails-${esc(revision.id)}" hidden style="padding:12px;">
            <div id="revisionStep1-${esc(revision.id)}">
              <h4 style="margin:0 0 10px;">التمرين 1 من 2</h4>
              <img src="${esc(revision.exercises[0])}" alt="صورة التمرين 1" style="display:block;width:100%;max-width:760px;height:auto;margin:8px auto;border-radius:8px;border:1px solid #e5e7eb;">
              <label for="revisionAnswerFile-${esc(revision.id)}-1">أرفق صورة حل التمرين الأول</label>
              <input id="revisionAnswerFile-${esc(revision.id)}-1" type="file" accept="image/*" capture="environment" style="display:block;width:100%;margin:8px 0;">
              <button type="button" class="primary" data-next-revision="${esc(revision.id)}" style="width:100%;">التالي ←</button>
            </div>
            <div id="revisionStep2-${esc(revision.id)}" hidden>
              <h4 style="margin:0 0 10px;">التمرين 2 من 2</h4>
              <img src="${esc(revision.exercises[1])}" alt="صورة التمرين 2" style="display:block;width:100%;max-width:760px;height:auto;margin:8px auto;border-radius:8px;border:1px solid #e5e7eb;">
              <label for="revisionAnswerFile-${esc(revision.id)}-2">أرفق صورة حل التمرين الثاني</label>
              <input id="revisionAnswerFile-${esc(revision.id)}-2" type="file" accept="image/*" capture="environment" style="display:block;width:100%;margin:8px 0;">
              <button type="button" class="secondary" data-back-revision="${esc(revision.id)}" style="width:48%;">→ السابق</button>
              <button type="button" class="primary" data-submit-revision="${esc(revision.id)}" style="width:48%;">إرسال الحلين ✓</button>
            </div>
          </div>
        </article>`);
    }
    const publishedRevisionsHtml = `
      <div class="profile-result" style="margin:12px 0;border:2px solid #0f766e;">
        <button id="profileStartRevisionBtn" class="primary start-button" type="button" style="width:100%;background:#0f766e;">ابدأ المراجعة للاختبار ←</button>
        <div id="profileRevisionChoices" hidden style="margin-top:12px;">
          ${revisionCards.length
            ? '<p class="muted small">اختر المراجعة، ثم أرسل حل التمرين الأول وبعده الثاني. لا يتم إرسال الحلين إلا معاً عند الضغط على «إرسال الحلين».</p>' + revisionCards.join("")
            : '<p class="muted">لا توجد مراجعات منشورة حالياً.</p>'}
        </div>
        <p id="revisionSubmitStatus" class="muted small" aria-live="polite"></p>
      </div>`;

    const classSnap = await getDocs(query(
      collection(db, "publicRankings"),
      where("studentClass", "==", studentClass)
    ));
    const classRecords = classSnap.docs.map(d => ({ id: d.id, ...d.data() }));
    const historyItems = classRecords.filter(item =>
      item.studentUid === user.uid || item.id === user.uid || item.id.startsWith(user.uid + "__")
    );
    if (ownResult.exists() && !historyItems.some(item => item.id === ownResult.id)) {
      historyItems.push({ id: ownResult.id, ...ownResult.data() });
    }
    const allHistoryItems = [
      ...historyItems.map(item => ({ ...item, isRevision: false })),
      ...revisionHistoryItems
    ];
    completed = allHistoryItems.length;
    const finalMarks = allHistoryItems.map(item => item.isRevision
      ? (item.revisionMark == null ? null : Number(item.revisionMark))
      : getFinalScore(item)).filter(value => value !== null && Number.isFinite(value));
    bestMark = finalMarks.length
      ? Math.max(...finalMarks).toFixed(2) + " / 20"
      : (allHistoryItems.length ? "بانتظار التصحيح" : "—");
    allHistoryItems.sort((a, b) => {
      const time = value => value?.toMillis?.() ?? (value?.seconds ? value.seconds * 1000 : 0);
      return time(b.createdAt) - time(a.createdAt);
    });
    resultHtml = allHistoryItems.length ? `
      <div class="profile-result" style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;text-align:right;">
          <thead><tr style="background:#f1f5f9;">
            <th style="padding:9px;">الإنجاز</th>
            <th style="padding:9px;text-align:center;">العلامة</th>
          </tr></thead>
          <tbody>${allHistoryItems.map(item => {
            if (item.isRevision) {
              const marked = item.revisionMark != null;
              return `<tr>
                <td style="padding:9px;">مراجعة الاختبار: ${esc(item.title)}</td>
                <td style="padding:9px;text-align:center;">
                  ${marked
                    ? `<strong style="direction:ltr;display:block;">${Number(item.revisionMark).toFixed(2)} /20</strong>`
                    : "بانتظار التصحيح"}
                </td>
              </tr>`;
            }
            const final = getFinalScore(item);
            return `<tr>
              <td style="padding:9px;">${esc(item.testName || item.testId || "وظيفة")}</td>
              <td style="padding:9px;text-align:center;direction:ltr;">${final === null ? "بانتظار التصحيح" : final.toFixed(2) + " /20"}</td>
            </tr>`;
          }).join("")}</tbody>
        </table>
      </div>` : '<p class="muted">لم تنجز أي وظيفة أو مراجعة بعد.</p>';


    let announcementsHtml = '<div style="border:2px solid #dc2626;background:#fff1f2;color:#b91c1c;border-radius:12px;padding:14px;margin:12px 0;"><strong>لا توجد إشعارات جديدة من الأستاذ.</strong></div>';
    try {
      const announcementsSnap = await getDocs(collection(db, "announcements"));
      const announcements = announcementsSnap.docs
        .map(d => ({ id: d.id, ...d.data() }))
        .sort((a, b) => {
          const time = value => value?.toMillis?.() ?? (value?.seconds ? value.seconds * 1000 : 0);
          return time(b.createdAt) - time(a.createdAt);
        });
      announcementsHtml = announcements.length
        ? announcements.map(item => {
            const date = item.createdAt?.toDate
              ? item.createdAt.toDate().toLocaleString("ar-DZ")
              : "";
            return `
              <article style="border:2px solid #dc2626;background:#fff1f2;color:#b91c1c;border-radius:12px;padding:14px;margin:10px 0;">
                <h3 style="margin:0 0 8px;color:#b91c1c;">📢 ${esc(item.title || "إشعار هام")}</h3>
                <p style="margin:0;color:#b91c1c;white-space:pre-wrap;line-height:1.8;">${esc(item.message || "")}</p>
                ${date ? `<small style="display:block;margin-top:8px;color:#991b1b;">${esc(date)}</small>` : ""}
              </article>`;
          }).join("")
        : '<div style="border:2px solid #dc2626;background:#fff1f2;color:#b91c1c;border-radius:12px;padding:14px;margin:12px 0;"><strong>لا توجد إشعارات جديدة من الأستاذ.</strong></div>';
    } catch (error) {
      console.error("Student announcements loading error:", error);
      announcementsHtml = '<p class="muted small">تعذر تحميل الإشعارات حالياً.</p>';
    }

    $("studentProfileContent").innerHTML = `
      <div class="profile-grid">
        <div class="profile-item"><span>الاسم واللقب</span><strong>${esc(name)}</strong></div>
        <div class="profile-item"><span>القسم</span><strong>${esc(studentClass.replace("Class ", "1م"))}</strong></div>
        <div class="profile-item"><span>طريقة الدخول</span><strong>الاسم + القسم + الرمز السري</strong></div>
        <div class="profile-item"><span>الاختبارات المكتملة</span><strong>${completed}</strong></div>
        <div class="profile-item"><span>أفضل علامة مسجلة</span><strong>${bestMark}</strong></div>
      </div>
      <div id="studentPushPanel" style="margin:14px 0;padding:14px;border:1px solid #93c5fd;border-radius:12px;background:#eff6ff;">
        <strong>🔔 فعّل إشعارات Kadri_Class</strong>
        <p class="muted small" style="margin:6px 0 10px;">لتصلك التذكيرات اليومية والإشعارات الهامة والوظائف الجديدة.</p>
        <button id="enableStudentPushBtn" class="primary" type="button" style="width:100%;">تفعيل الإشعارات</button>
        <p id="studentPushStatus" class="muted small" aria-live="polite"></p>
      </div>
      <h3 style="color:#b91c1c;">📢 إشعارات هامة من الأستاذ</h3>
      ${announcementsHtml}
      <h3>📚 الوظائف</h3>
      ${publishedHtml}
      ${publishedRevisionsHtml}
      <h3>📖 سجل الوظائف والمراجعات المنجزة</h3>
      ${resultHtml}
      <div id="profileExamNotice" class="notice hidden" role="alert" aria-live="polite" style="margin:16px 0;"></div>
      <button id="studentLogoutBtn" class="secondary" type="button" style="width:100%;margin-top:18px;border:2px solid #b45353;color:#9b2c2c;">تسجيل الخروج</button>
    `;
    $("studentProfileCard").scrollIntoView({ behavior: "smooth", block: "start" });

    const pushPanel = $("studentPushPanel");
    const pushButton = $("enableStudentPushBtn");
    const pushStatus = $("studentPushStatus");

    const registerStudentPush = async (silent = false) => {
      pushButton.disabled = true;
      if (!silent) pushStatus.textContent = "جارٍ تسجيل جهازك...";
      try {
        const { enableKadriNotifications } = await import("./push-client.js");
        await enableKadriNotifications("student");
        pushPanel.hidden = true;
      } catch (error) {
        console.error("Student push setup error:", error);
        pushStatus.textContent = error.message || "تعذر تفعيل الإشعارات. حاول مجدداً.";
        pushButton.textContent = "إعادة المحاولة";
        pushButton.disabled = false;
      }
    };

    pushButton.onclick = () => registerStudentPush(false);

    // If this device already allows notifications, register its token quietly
    // for the signed-in pupil and hide the activation panel after success.
    (async () => {
      try {
        const { hasKadriNotificationPermission } = await import("./push-client.js");
        if (await hasKadriNotificationPermission()) {
          await registerStudentPush(true);
        }
      } catch (error) {
        console.warn("Could not check existing notification permission:", error);
      }
    })();

    $("studentLogoutBtn").onclick = async () => {
      const button = $("studentLogoutBtn");
      button.disabled = true;
      try {
        await signOut(auth);
        $("studentProfileCard").classList.add("hidden");
        $("startCard").classList.remove("hidden");
        $("studentProfileContent").innerHTML = "";
        $("studentName").value = "";
        $("studentPin").value = "";
        setAuthMode("login");
watchHomeAnnouncements();
      } catch (error) {
        console.error("Student logout error:", error);
        const message = $("profileExamNotice");
        message.textContent = "تعذر تسجيل الخروج. حاول مجدداً.";
        message.classList.remove("hidden");
        button.disabled = false;
      }
    };

    if ($("profileStartExamBtn")) $("profileStartExamBtn").onclick = () => {
      const choices = $("profileTestChoices");
      if (choices) {
        choices.hidden = !choices.hidden;
        $("profileStartExamBtn").textContent = choices.hidden ? "ابدأ الوظيفة ←" : "اختر الوظيفة المناسبة ↑";
      }
    };

    if ($("profileStartRevisionBtn")) $("profileStartRevisionBtn").onclick = () => {
      const choices = $("profileRevisionChoices");
      if (choices) {
        choices.hidden = !choices.hidden;
        $("profileStartRevisionBtn").textContent = choices.hidden
          ? "ابدأ المراجعة للاختبار ←"
          : "اختر المراجعة المناسبة ↑";
      }
    };

    document.querySelectorAll("[data-open-revision]").forEach(button => {
      button.onclick = () => {
        const revisionId = button.dataset.openRevision;
        const details = $("revisionDetails-" + revisionId);
        if (!details) return;
        activeRevisionDraft = { revisionId, exercise1Image: null };
        const placeholder = document.createComment("revision-workspace-placeholder");
        details.parentNode.insertBefore(placeholder, details);
        const workspace = document.createElement("section");
        workspace.id = "revisionWorkspace";
        workspace.style.cssText = "position:fixed;inset:0;z-index:10000;overflow-y:auto;background:#f1f5f9;padding:16px;box-sizing:border-box;";
        workspace.innerHTML = `
          <div style="max-width:850px;margin:0 auto;">
            <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;background:#173b67;color:white;padding:14px 16px;border-radius:12px;margin-bottom:14px;">
              <strong>${esc(button.closest("article")?.querySelector("strong")?.textContent || "مراجعة الاختبار")}</strong>
              <button type="button" id="closeRevisionWorkspace" class="secondary" style="white-space:nowrap;">✕ خروج</button>
            </div>
            <div id="revisionWorkspaceContent" class="panel" style="max-width:100%;margin:0 auto;"></div>
            <p id="revisionWorkspaceStatus" class="muted small" aria-live="polite" style="background:#fff;padding:12px;border-radius:8px;margin-top:12px;"></p>
          </div>`;
        document.body.appendChild(workspace);
        $("revisionWorkspaceContent").appendChild(details);
        details.hidden = false;
        $("revisionStep1-" + revisionId).hidden = false;
        $("revisionStep2-" + revisionId).hidden = true;
        document.body.style.overflow = "hidden";
        $("closeRevisionWorkspace").onclick = () => {
          placeholder.parentNode?.insertBefore(details, placeholder);
          placeholder.remove();
          workspace.remove();
          document.body.style.overflow = "";
          $("studentProfileCard").classList.remove("hidden");
          activeRevisionDraft = null;
        };
        $("studentProfileCard").classList.add("hidden");
        $("startCard").classList.add("hidden");
        $("rankingCard").classList.add("hidden");
      };
    });
    document.querySelectorAll("[data-next-revision]").forEach(button => {
      button.onclick = async () => {
        const revisionId = button.dataset.nextRevision;
        const status = $("revisionWorkspaceStatus") || $("revisionSubmitStatus");
        const file = $("revisionAnswerFile-" + revisionId + "-1")?.files?.[0];
        if (!file) { status.textContent = "أرفق صورة حل التمرين الأول أولاً."; return; }
        button.disabled = true;
        status.textContent = "جارٍ تجهيز صورة التمرين الأول...";
        try {
          const image = await compressImage(file);
          activeRevisionDraft = { revisionId, exercise1Image: image };
          $("revisionStep1-" + revisionId).hidden = true;
          $("revisionStep2-" + revisionId).hidden = false;
          status.textContent = "تم تجهيز الحل الأول. انتقل الآن إلى التمرين الثاني.";
        } catch (error) {
          status.textContent = "تعذر تجهيز الصورة: " + (error.message || "حاول مجدداً.");
        } finally { button.disabled = false; }
      };
    });
    document.querySelectorAll("[data-back-revision]").forEach(button => {
      button.onclick = () => {
        const revisionId = button.dataset.backRevision;
        $("revisionStep2-" + revisionId).hidden = true;
        $("revisionStep1-" + revisionId).hidden = false;
      };
    });
    document.querySelectorAll("[data-submit-revision]").forEach(button => {
      button.onclick = async () => {
        const revisionId = button.dataset.submitRevision;
        const status = $("revisionWorkspaceStatus") || $("revisionSubmitStatus");
        const file = $("revisionAnswerFile-" + revisionId + "-2")?.files?.[0];
        if (!activeRevisionDraft || activeRevisionDraft.revisionId !== revisionId || !activeRevisionDraft.exercise1Image) {
          status.textContent = "ابدأ من التمرين الأول واضغط «التالي» أولاً.";
          return;
        }
        if (!file) { status.textContent = "أرفق صورة حل التمرين الثاني أولاً."; return; }
        button.disabled = true;
        status.textContent = "جارٍ تجهيز الحل الثاني وإرسال الحلين معاً...";
        try {
          const exercise2Image = await compressImage(file);
          const submissionId = user.uid + "__" + revisionId;
          const batch = writeBatch(db);
          batch.set(doc(db, "examRevisionSubmissions", submissionId), {
            studentUid: user.uid, revisionId, name, studentClass,
            status: "submitted", updatedAt: serverTimestamp()
          }, { merge: true });
          batch.set(doc(db, "examRevisionSubmissions", submissionId, "answers", "exercise1"), {
            studentUid: user.uid, revisionId, exerciseNumber: 1,
            imageData: activeRevisionDraft.exercise1Image, submittedAt: serverTimestamp()
          });
          batch.set(doc(db, "examRevisionSubmissions", submissionId, "answers", "exercise2"), {
            studentUid: user.uid, revisionId, exerciseNumber: 2,
            imageData: exercise2Image, submittedAt: serverTimestamp()
          });
          await batch.commit();
          activeRevisionDraft = null;
          status.textContent = "تم إرسال حلّي التمرينين بنجاح إلى الأستاذ.";
          document.getElementById("revisionWorkspace")?.remove();
          document.body.style.overflow = "";
          await openStudentProfile();
        } catch (error) {
          console.error("Revision submission error:", error);
          status.textContent = "تعذر إرسال الحلين: " + (error.message || "حاول مجدداً.");
          button.disabled = false;
        }
      };
    });
    document.querySelectorAll("[data-start-test]").forEach(button => {
      button.onclick = async () => {
        const message = $("profileExamNotice");
        button.disabled = true;
        message.classList.add("hidden");
        try {
          await beginStudentExam(button.dataset.startTest);
        } catch (error) {
          console.error("Profile exam start error:", error);
          message.textContent = error.message || "تعذر بدء الاختبار. حاول مجدداً.";
          message.classList.remove("hidden");
          button.disabled = false;
        }
      };
    });
  } catch (error) {
    console.error("Student profile error:", error);
    $("studentProfileContent").innerHTML = '<p>تعذر تحميل ملفك الشخصي. حاول مجدداً.</p>';
  }
}

$("studentProfileBtn").onclick = openStudentProfile;
$("closeStudentProfileBtn").onclick = () => {
  $("studentProfileCard").classList.add("hidden");
  $("startCard").classList.remove("hidden");
};

/* =========================================
   START EXAM
========================================= */

function setAuthMode(mode) {
  authMode = mode;
  $("authSubmitBtn").textContent = mode === "register"
    ? "إنشاء الحساب"
    : "تسجيل الدخول";
  $("registerModeBtn").textContent = mode === "register"
    ? "لديك حساب بالفعل؟ تسجيل الدخول"
    : "ليس لديك حساب؟ إنشاء حساب جديد";
  $("studentPin").autocomplete = mode === "register" ? "new-password" : "current-password";
  $("notice").classList.add("hidden");
}

$("registerModeBtn").onclick = () => setAuthMode(authMode === "login" ? "register" : "login");

async function beginStudentExam(testId) {
  const user = auth.currentUser;
  if (!user || user.email?.toLowerCase() === "afterdark706@gmail.com") {
    throw new Error("يرجى الدخول بحساب التلميذ، وليس حساب الأستاذ.");
  }

  const uid = user.uid;
  if (!testId) throw new Error("يرجى اختيار الوظيفة أولاً.");
  activeTestId = testId;
  const scheduleSnap=await getDoc(doc(db,"examTests",activeTestId));
  const schedule=scheduleSnap.exists()?scheduleSnap.data():null;
  if (!schedule) throw new Error("تعذر العثور على هذه الوظيفة.");
  activeTestName=schedule.title||"وظيفة";
  $("examDuration").textContent = "لا يوجد حد زمني — يمكنك إنجاز الوظيفة في أي وقت.";

  const previousRanking=await getDoc(doc(db,"publicRankings",uid+"__"+activeTestId));
  const legacy=activeTestId==="wazifa2"?await getDoc(doc(db,"publicRankings",uid)):{exists:()=>false};
  if(previousRanking.exists()||legacy.exists())throw new Error("لقد أرسلت هذا الاختبار بهذا الحساب من قبل.");

  await loadQuiz();
  $("nameLabel").textContent = name;

  // Focus mode: during the exam, keep only the site header and the quiz visible.
  document.body.classList.add("exam-mode");
  $("startCard").classList.add("hidden");
  $("rankingCard").classList.add("hidden");
  $("studentProfileCard").classList.add("hidden");
  $("examBankPublic").classList.add("hidden");
  $("quizCard").classList.remove("hidden");
  render();
}

$("authSubmitBtn").onclick = async () => {
  name = $("studentName").value.trim().replace(/\s+/g, " ");
  studentClass = $("studentClass").value;
  const pin = $("studentPin").value.trim();

  if (name.length < 3) {
    notice("يرجى كتابة الاسم واللقب الكامل.");
    return;
  }
  if (!classes.includes(studentClass)) {
    notice("يرجى اختيار القسم.");
    return;
  }
  if (!/^\d{6}$/.test(pin)) {
    notice("يجب إدخال رمز سري مكوّن من 6 أرقام بالضبط.");
    return;
  }

  $("authSubmitBtn").disabled = true;
  try {
    const authEmail = await makeStudentAuthEmail(name, studentClass, pin);

    if (authMode === "register") {
      const credential = await createUserWithEmailAndPassword(auth, authEmail, pin);
      await setDoc(doc(db, "studentProfiles", credential.user.uid), {
        name,
        studentClass,
        pin,
        loginMethod: "name-class-pin",
        createdAt: serverTimestamp()
      });
      try {
        await triggerKadriNotification("pupil_profile_created");
      } catch (pushError) {
        console.warn("New-profile teacher notification could not be triggered:", pushError);
      }
    } else {
      const credential = await signInWithEmailAndPassword(auth, authEmail, pin);
      const profile = await getDoc(doc(db, "studentProfiles", credential.user.uid));
      if (!profile.exists()) {
        await signOut(auth);
        throw new Error("لم نعثر على ملف التلميذ. تحقق من الاسم والقسم والرمز السري.");
      }
      const profileData = profile.data();
      if (profileData.name !== name || profileData.studentClass !== studentClass) {
        await signOut(auth);
        throw new Error("الاسم أو القسم أو الرمز السري غير صحيح.");
      }
      name = profileData.name;
      studentClass = profileData.studentClass;
    }

    await openStudentProfile();
  } catch (error) {
    console.error("Student account error:", error);
    const messages = {
      "auth/email-already-in-use": "يوجد ملف بهذه البيانات والرمز السري. اختر تسجيل الدخول.",
      "auth/weak-password": "الرمز السري غير مقبول. استخدم 6 أرقام.",
      "auth/invalid-credential": "الاسم أو القسم أو الرمز السري غير صحيح.",
      "auth/user-not-found": "لم يتم العثور على ملف بهذه البيانات. اختر إنشاء حساب جديد إذا كانت هذه أول مرة.",
      "auth/wrong-password": "الرمز السري غير صحيح.",
      "auth/network-request-failed": "تحقق من اتصال الإنترنت ثم حاول مجدداً.",
      "permission-denied": "تعذر حفظ ملفك. تحقق من اتصال الإنترنت وصلاحيات قاعدة البيانات."
    };
    notice(messages[error.code] || error.message || "تعذر إتمام العملية.");
  } finally {
    $("authSubmitBtn").disabled = false;
  }
};

onAuthStateChanged(auth, async user => {
  const isStudent = !!user && user.email?.toLowerCase() !== "afterdark706@gmail.com";
  $("studentProfileBtn").classList.toggle("hidden", !isStudent);
  if (!isStudent) return;
  try {
    const profile = await getDoc(doc(db, "studentProfiles", user.uid));
    if (profile.exists()) {
      name = profile.data().name;
      studentClass = profile.data().studentClass;
      await openStudentProfile();
    }
  } catch (error) {
    console.warn("Could not restore student profile:", error);
  }
});

setAuthMode("login");
watchHomeAnnouncements();

// Compress the single handwritten solution photo.
async function compressImage(file) {
  if (!file || !file.type.startsWith("image/")) {
    throw new Error("الملف المختار ليس صورة.");
  }

  const image = await createImageBitmap(file);
  const canvas = document.createElement("canvas");

  const maxSide = 1200;
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));

  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);

  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();

  let quality = 0.65;
  let blob;

  do {
    blob = await new Promise(resolve =>
      canvas.toBlob(resolve, "image/jpeg", quality)
    );

    if (!blob) throw new Error("تعذر ضغط الصورة.");

    quality -= 0.08;

  } while (blob.size > 500 * 1024 && quality >= 0.25);

  if (blob.size > 500 * 1024) {
    throw new Error("الصورة كبيرة جداً. اختر صورة أصغر.");
  }

  return await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

// Display the ranking for the student's class after submission.
async function showClassRanking(submissionId, score) {
  const container = document.createElement("div");
  container.id = "classRanking";
  container.style.marginTop = "20px";

  $("doneText").insertAdjacentElement("afterend", container);

  container.innerHTML = `
    <h3 style="margin-bottom:12px;">ترتيب القسم — ${esc(studentClass)}</h3>
    <p>جارٍ تحميل الترتيب...</p>
  `;

  try {
    const rankingQuery = query(
      collection(db, "publicRankings"),
      where("studentClass", "==", studentClass)
    );

    const snapshot = await getDocs(rankingQuery);

    const students = snapshot.docs.map(d => ({
      id: d.id,
      ...d.data()
    })).filter(student => (student.testId || "wazifa2") === activeTestId);

   students.sort(sortByFinalScore);

    let rows = "";
    let previousFinalScore = null;
let currentRank = 0;

students.forEach((student, index) => {
  const studentScore = Number(student.score || 0);
  const finalScore = getFinalScore(student);

  if (finalScore !== previousFinalScore) {
    currentRank = index + 1;
    previousFinalScore = finalScore;
  }

      const isCurrentStudent = student.id === submissionId;

      const manual = student.handwrittenMark;

      const finalMark =
        manual === null || manual === undefined || manual === ""
          ? "—"
          : `${(studentScore + Number(manual)).toFixed(2)} /20`;

      rows += `
        <tr style="${isCurrentStudent ? "background:#e8f5e9;font-weight:bold;" : ""}">
          <td style="padding:10px;text-align:center;">${currentRank} ${getRankMedal(currentRank)}</td>
          <td style="padding:10px;">${esc(student.name)}${isCurrentStudent ? " (أنت)" : ""}</td>
          <td style="padding:10px;text-align:center;direction:ltr;">${studentScore}/16</td>
          <td style="padding:10px;text-align:center;direction:ltr;">${finalMark}</td>
        </tr>
      `;
    });

    if (!students.length) {
      container.innerHTML = `
        <h3>ترتيب القسم — ${esc(studentClass)}</h3>
        <p>لا توجد نتائج أخرى حالياً.</p>
      `;
      return;
    }

    container.innerHTML = `
      <h3 style="margin-bottom:12px;">ترتيب القسم — ${esc(studentClass)}</h3>

      <div style="overflow-x:auto;">
        <table style="width:100%;border-collapse:collapse;text-align:right;">
          <thead>
            <tr style="background:#f1f1f1;">
              <th style="padding:10px;text-align:center;">الترتيب</th>
              <th style="padding:10px;">اسم التلميذ</th>
              <th style="padding:10px;text-align:center;">العلامة /16</th>
              <th style="padding:10px;text-align:center;">العلامة النهائية /20</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;

  } catch (error) {
    console.error("Ranking error:", error);

    container.innerHTML = `
      <h3>ترتيب القسم</h3>
      <p>تعذر تحميل الترتيب حالياً. يمكنك المحاولة لاحقاً.</p>
    `;
  }
}

function render() {
  $("progress").textContent = `${page + 1} / 17`;
  $("progressBar").style.width = `${((page + 1) / 17) * 100}%`;

  let html = "";

  if (page < 16) {
    const q = quiz.mcq[page];

    html = `
      <div class="question">
        <p class="qtitle">
          ${page + 1}. ${formatMathText(q.q)}
          <span class="qtype">— اختيار من متعدد</span>
        </p>

        ${q.options.map((option, i) => `
          <label class="option">
            <input type="radio" name="answer" value="${i}"
              ${answers[page] === i ? "checked" : ""}>
            <span>${formatMathText(option)}</span>
          </label>
        `).join("")}
      </div>`;

  } else {
    const q = quiz.imageQuestions[0];

    html = `
      <div class="question">
        <p class="qtitle">
          17. ${formatMathText(q.q)}
          <span class="qtype">— السؤال التطبيقي (4 نقاط)</span>
        </p>

        ${q.imageUrl ? `<img src="${esc(q.imageUrl)}" alt="رسم التمرين الهندسي" style="display:block;width:100%;max-width:760px;height:auto;margin:14px auto;border:1px solid #dbe3ee;border-radius:10px;">` : ""}

        <div class="filebox">
          <label>اختر صورة واضحة للحل الكامل
            <input type="file" id="answerFile"
              accept="image/*" capture="environment">
          </label>

          <span class="muted small" id="fileStatus">
            ${answerFile ? "تم اختيار صورة" : "لم يتم اختيار صورة بعد"}
          </span>
        </div>

        <p class="muted small">
          أرسل صورة واحدة تحتوي على الحل الكامل للسؤال.
          📸 التقط الصورة في إضاءة جيدة، واجعل الورقة كاملة داخل الإطار، وتأكد أن الكتابة والأرقام واضحة وحادة وغير مهزوزة، وأن الصورة لا تحتوي على ظل أو ضبابية قبل الإرسال.
        </p>
      </div>`;
  }

  $("questions").innerHTML = html;

  activateMathFields();

  if (page === 16) {
    $("answerFile").onchange = event => {
      answerFile = event.target.files[0] || null;

      $("fileStatus").textContent =
        answerFile?.name || "لم يتم اختيار صورة";
    };
  }

  $("prevBtn").disabled = page === 0;
  $("nextBtn").classList.toggle("hidden", page === 16);
  $("submitBtn").classList.toggle("hidden", page !== 16);
}

$("nextBtn").onclick = () => {
  if (page < 16) {
    const selected = document.querySelector(
      'input[name="answer"]:checked'
    );

    if (!selected) {
      notice("أجب عن السؤال قبل الانتقال.");
      return;
    }

    answers[page] = Number(selected.value);
  }

  page++;
  $("notice").classList.add("hidden");
  render();
};

$("prevBtn").onclick = () => {
  if (page > 0) {
    if (page < 16) {
      const selected = document.querySelector(
        'input[name="answer"]:checked'
      );

      if (selected) answers[page] = Number(selected.value);
    }

    page--;
    $("notice").classList.add("hidden");
    render();
  }
};

$("submitBtn").onclick = async () => {
  $("submitBtn").disabled = true;
  $("submitBtn").textContent = "جارٍ الإرسال...";

  try {
    if (!studentClass) {
      throw new Error("القسم غير محدد.");
    }

    if (!auth.currentUser) {
      throw new Error("انتهت جلسة الاتصال. أعد تحميل الصفحة.");
    }

    if (Object.keys(answers).length !== 16) {
      throw new Error("تحقق من إجابة الأسئلة الستة عشر.");
    }

    if (!answerFile) {
      throw new Error("يرجى إرفاق صورة الحل قبل الإرسال.");
    }

    const uid = auth.currentUser.uid;

    // Calculate the MCQ score.
    const score = quiz.mcq.reduce(
      (total, q, i) =>
        total + (answers[i] === Number(q.correct) ? 1 : 0),
      0
    );

    // Compress the photo before saving anything.
    const imageData = await compressImage(answerFile);

    // Each test has its own submission record.
    const submissionId = uid + "__" + activeTestId;

    // Save the submission and photo atomically.
    const batch = writeBatch(db);

    const submissionRef = doc(db, "submissions", submissionId);

    const imageRef = doc(
      db,
      "submissions",
      submissionId,
      "images",
      "solution"
    );

    batch.set(submissionRef, {
      name,
      studentUid: uid,
      studentClass,
      testId: activeTestId,
      testName: activeTestName,
      answers,
      score,
      imagesCount: 1,
      handwrittenMark: null,
      createdAt: serverTimestamp()
    });

    batch.set(imageRef, {
      questionNumber: 17,
      imageData,
      createdAt: serverTimestamp()
    });

    await batch.commit();

    // Notify the teacher that this pupil submitted the selected Wazifa.
    try {
      await triggerKadriNotification("pupil_submission_created", { testId: activeTestId });
    } catch (pushError) {
      console.warn("Submission teacher notification could not be triggered:", pushError);
    }

    // Publish the student's ranking entry.
    let rankingWarning = "";

    try {
      await setDoc(
        doc(db, "publicRankings", submissionId),
        {
          name,
          studentUid: uid,
          studentClass,
          testId: activeTestId,
          testName: activeTestName,
          score,
          handwrittenMark: null,
          createdAt: serverTimestamp()
        }
      );
    } catch (rankingError) {
      console.error("Ranking publication error:", rankingError);
      rankingWarning = " تعذر تحديث ترتيب القسم حالياً.";
    }

    document.body.classList.remove("exam-mode");
    $("quizCard").classList.add("hidden");
    $("doneCard").classList.remove("hidden");

    $("doneText").textContent =
      `تم حفظ إجاباتك. علامتك الأولية: ${score} / 16. السؤال التطبيقي من 4 نقاط، وسيصححه الأستاذ.${rankingWarning}`;

    await showClassRanking(submissionId, score);

  } catch (error) {
    console.error("Submission error:", error);

    if (error.code === "permission-denied") {
      notice(
        "تعذر قبول الإرسال. ربما أرسلت الاختبار من هذا الجهاز من قبل، أو توجد مشكلة في صلاحيات قاعدة البيانات."
      );
    } else {
      notice("تعذر الإرسال: " + error.message);
    }

    $("submitBtn").disabled = false;
    $("submitBtn").textContent = "إرسال الإجابات";
  }
};
