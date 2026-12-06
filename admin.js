
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";

import {
  getFirestore, doc, getDoc, setDoc,
  collection, getDocs, query, orderBy, where, deleteDoc, limit, onSnapshot,
  updateDoc, deleteField, serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

import {
  getAuth, signInWithEmailAndPassword,
  onAuthStateChanged, signOut
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";

import { firebaseConfig } from "./firebase-config.js";
import { triggerKadriNotification } from "./push-trigger.js";

const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);
const $ = id => document.getElementById(id);

let quiz = null;
let submissions = [];
let studentProfiles = [];
let studentBankDownloadCounts = {};
let selectedClass = "Class 9";
let selectedTestId="wazifa2";
let availableTests = [{ id: "wazifa2", title: "الوظيفة 2" }];

const classes = ["Class 9", "Class 10", "Class 11", "Class 12"];

function notice(t) {
  let noticeBox = $("notice");
  if (!noticeBox) {
    noticeBox = document.createElement("div");
    noticeBox.id = "notice";
    noticeBox.className = "notice";
    document.querySelector("main")?.appendChild(noticeBox);
  }
  if (!noticeBox) {
    console.error("Kadri_Class notice:", t);
    return;
  }
  noticeBox.textContent = t;
  noticeBox.classList.remove("hidden");
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[c]));
}

// Calculate the current total mark out of 20.
// If the handwritten mark is not entered yet, use the MCQ score temporarily.
function getRankingScore(student) {
  return Number(student.score || 0) +
    Number(student.handwrittenMark ?? 0);
}

// Sort by the current total mark, highest first.
function sortClassResults(results) {
  return [...results].sort((a, b) =>
    getRankingScore(b) - getRankingScore(a)
  );
}

// Assign equal ranks to pupils with equal marks.
function getAwardBadge(rank) {
  if (rank === 1) return '<span class="rank-medal gold">🥇 ذهبية</span>';
  if (rank === 2) return '<span class="rank-medal silver">🥈 فضية</span>';
  if (rank === 3) return '<span class="rank-medal bronze">🥉 برونزية</span>';
  return "";
}

function getRankedResults(results) {
  const sorted = sortClassResults(results);

  let previousScore = null;
  let currentRank = 0;

  return sorted.map((student, index) => {
    const currentScore = getRankingScore(student);

    if (currentScore !== previousScore) {
      currentRank = index + 1;
      previousScore = currentScore;
    }

    return {
      ...student,
      rank: currentRank
    };
  });
}

$("loginBtn").onclick = async () => {
  try {
    await signInWithEmailAndPassword(
      auth,
      $("email").value,
      $("password").value
    );
  } catch (e) {
    notice("تعذر تسجيل الدخول: " + e.message);
  }
};

$("logoutBtn").onclick = () => signOut(auth);

onAuthStateChanged(auth, async user => {
  const teacherEmail = "afterdark706@gmail.com";
  const isTeacherAccount = user
    && !user.isAnonymous
    && user.email?.trim().toLowerCase() === teacherEmail;

  if (isTeacherAccount) {
    $("loginCard").classList.add("hidden");
    $("dashboard").classList.remove("hidden");
    await loadAll();
  } else {
    $("loginCard").classList.remove("hidden");
    $("dashboard").classList.add("hidden");

    if (user && !user.isAnonymous) {
      notice("هذا الحساب ليس حساب الأستاذ المصرّح له. سجّل الدخول باستعمال " + teacherEmail);
    }
  }
});

async function loadAll() {
  // Load the main dashboard and published revision grading list at sign-in.
  // Large account and announcement collections are fetched when their
  // sections are first opened, keeping the teacher dashboard responsive.
  await loadActiveTest();
  await loadResults();
  await loadRevisionSubmissions();
}

// Load secondary collections only when the teacher opens their section.
let studentPinsLoaded = false;
let announcementsLoaded = false;

$("studentPinsPanel")?.addEventListener("toggle", () => {
  if ($("studentPinsPanel").open && !studentPinsLoaded) {
    loadStudentPins();
  }
});

$("announcementsNav")?.addEventListener("toggle", () => {
  if ($("announcementsNav").open && !announcementsLoaded) {
    loadAnnouncements();
    loadPushReports();
  }
});

$("refreshPushReportsBtn")?.addEventListener("click", loadPushReports);

async function loadPushReports() {
  const list = $("pushReportsList");
  if (!list) return;
  list.innerHTML = '<p class="muted small">جارٍ تحميل تقارير الإرسال...</p>';
  try {
    const reportsQuery = query(collection(db, "pushReports"), orderBy("sentAt", "desc"), limit(12));
    const snap = await getDocs(reportsQuery);
    if (snap.empty) {
      list.innerHTML = '<p class="muted small">لا توجد تقارير إرسال بعد.</p>';
      return;
    }
    const stamp = value => value?.toDate ? value.toDate().toLocaleString("ar-DZ") : "—";
    list.innerHTML = snap.docs.map(reportDoc => {
      const item = reportDoc.data();
      const recipients = Array.isArray(item.recipientResults) ? item.recipientResults : [];
      const accepted = recipients.filter(person => person.status === "success");
      const failed = recipients.filter(person => person.status === "failure");
      const noDevice = recipients.filter(person => person.status === "no_device");
      const renderPeople = (people, status) => people.length
        ? people.map(person => {
            const label = status === "success" ? "✓ قبله Firebase"
              : status === "no_device" ? "لا يملك جهازاً مسجلاً" : "✕ فشل الإرسال";
            const color = status === "success" ? "#15803d" : "#b91c1c";
            return `<div style="display:flex;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:8px 10px;border-bottom:1px solid #e2e8f0;">
              <span><strong>${esc(person.name || "تلميذ")}</strong><span class="muted small"> — ${esc(person.studentClass || "قسم غير محدد")}</span></span>
              <span style="color:${color};font-weight:700;">${label}</span>
            </div>`;
          }).join("")
        : '<p class="muted small" style="padding:8px;">لا يوجد تلاميذ في هذه القائمة.</p>';
      const reasons = item.failureReasons && Object.keys(item.failureReasons).length
        ? Object.entries(item.failureReasons).map(([code, count]) => `${esc(code)}: ${Number(count) || 0}`).join("، ")
        : "لا توجد";
      return `<article style="border:1px solid #dbeafe;background:white;border-radius:10px;padding:12px;margin:10px 0;">
        <strong>${esc(item.title || item.tag || "إشعار")}</strong>
        <div class="muted small" style="margin:5px 0;">${esc(stamp(item.sentAt))}</div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(105px,1fr));gap:8px;margin-top:10px;">
          <div><strong>${Number(item.targetCount) || 0}</strong><div class="muted small">أجهزة مستهدفة</div></div>
          <div><strong style="color:#15803d;">${Number(item.successCount) || 0}</strong><div class="muted small">قبله Firebase</div></div>
          <div><strong style="color:#b91c1c;">${Number(item.failureCount) || 0}</strong><div class="muted small">فشل على مستوى الجهاز</div></div>
          <div><strong>${Number(item.invalidTokenCount) || 0}</strong><div class="muted small">رموز غير صالحة حُذفت</div></div>
        </div>
        ${recipients.length ? `<details style="margin-top:12px;border-top:1px solid #e2e8f0;padding-top:10px;">
          <summary style="cursor:pointer;font-weight:700;">التلاميذ: ${accepted.length} نجح الإرسال، ${failed.length} فشل، ${noDevice.length} دون جهاز مسجل</summary>
          <h4 style="color:#15803d;margin:12px 0 4px;">✓ قبل Firebase الإرسال</h4><div style="border:1px solid #bbf7d0;border-radius:8px;">${renderPeople(accepted,"success")}</div>
          <h4 style="color:#b91c1c;margin:12px 0 4px;">✕ فشل الإرسال</h4><div style="border:1px solid #fecaca;border-radius:8px;">${renderPeople(failed,"failure")}</div>
          <h4 style="color:#b91c1c;margin:12px 0 4px;">○ لا يملكون جهازاً مسجلاً</h4><div style="border:1px solid #e2e8f0;border-radius:8px;">${renderPeople(noDevice,"no_device")}</div>
        </details>` : '<p class="muted small" style="margin-top:10px;">لا توجد تفاصيل فردية لهذا التقرير؛ قد يكون قديماً أو موجهاً للأستاذ فقط.</p>'}
        <div class="muted small" style="margin-top:8px;">أسباب الفشل: ${reasons}</div>
      </article>`;
    }).join("");
  } catch (error) {
    console.error("Push reports loading error:", error);
    list.innerHTML = '<p class="muted small">تعذر تحميل تقارير الإشعارات. تحقق من صلاحيات Firestore وقواعد البيانات.</p>';
  }
}

async function loadAnnouncements() {
  const list = $("adminAnnouncementsList");
  if (!list) return;
  list.innerHTML = '<p class="muted small">جارٍ تحميل الإشعارات...</p>';
  try {
    const snap = await getDocs(collection(db, "announcements"));
    announcementsLoaded = true;
    const items = snap.docs.map(d => ({ id: d.id, ...d.data() }));
    const stamp = value => value?.toMillis?.() ?? (value?.seconds ? value.seconds * 1000 : 0);
    items.sort((a, b) => stamp(b.createdAt) - stamp(a.createdAt));
    if (!items.length) {
      list.innerHTML = '<p class="muted small">لا توجد إشعارات منشورة حالياً.</p>';
      return;
    }
    list.innerHTML = items.map(item => {
      const date = item.createdAt?.toDate
        ? item.createdAt.toDate().toLocaleString("ar-DZ")
        : "—";
      return `
        <article style="border:2px solid #dc2626;background:#fff1f2;color:#b91c1c;border-radius:12px;padding:14px;margin:10px 0;">
          <div style="font-weight:800;font-size:1.05rem;">${esc(item.title || "إشعار هام")}</div>
          <p style="white-space:pre-wrap;margin:8px 0;color:#b91c1c;">${esc(item.message || "")}</p>
          <small style="color:#991b1b;">${esc(date)}</small>
          <button type="button" class="danger" data-delete-announcement="${esc(item.id)}" style="display:block;margin-top:10px;">حذف الإشعار</button>
        </article>`;
    }).join("");
    list.querySelectorAll("[data-delete-announcement]").forEach(button => {
      button.onclick = async () => {
        if (!confirm("هل تريد حذف هذا الإشعار من ملفات التلاميذ؟")) return;
        button.disabled = true;
        try {
          await deleteDoc(doc(db, "announcements", button.dataset.deleteAnnouncement));
          await loadAnnouncements();
          notice("تم حذف الإشعار.");
        } catch (error) {
          button.disabled = false;
          notice("تعذر حذف الإشعار: " + error.message);
        }
      };
    });
  } catch (error) {
    announcementsLoaded = false;
    console.error("Announcements loading error:", error);
    list.innerHTML = '<p class="muted small">تعذر تحميل الإشعارات. تحقق من صلاحيات Firestore.</p>';
  }
}

const sendPupilReminderBtn = $("sendPupilReminderBtn");
if (sendPupilReminderBtn) {
  sendPupilReminderBtn.onclick = async () => {
    const status = $("pupilReminderStatus");
    sendPupilReminderBtn.disabled = true;
    status.textContent = "جارٍ إرسال التذكير إلى أجهزة التلاميذ...";
    try {
      await triggerKadriNotification("manual_pupil_reminder");
      status.textContent = "تم تشغيل إرسال التذكير إلى التلاميذ.";
    } catch (error) {
      console.error("Manual pupil reminder failed:", error);
      status.textContent = "تعذر إرسال التذكير: " + error.message;
    } finally {
      sendPupilReminderBtn.disabled = false;
    }
  };
}

$("publishAnnouncementBtn").onclick = async () => {
  const title = $("announcementTitle").value.trim();
  const message = $("announcementMessage").value.trim();
  const button = $("publishAnnouncementBtn");
  const status = $("announcementStatus");
  if (title.length < 3) {
    status.textContent = "اكتب عنواناً واضحاً (3 أحرف على الأقل).";
    return;
  }
  if (!message) {
    status.textContent = "اكتب نص الإشعار قبل النشر.";
    return;
  }
  button.disabled = true;
  status.textContent = "جارٍ نشر الإشعار...";
  try {
    const ref = doc(collection(db, "announcements"));
    await setDoc(ref, { title, message, createdAt: serverTimestamp() });
    try {
      await triggerKadriNotification("teacher_announcement", { announcementId: ref.id });
      status.textContent = "تم نشر الإعلان وإحالة طلب الإشعار إلى خدمة الإرسال.";
    } catch (pushError) {
      console.warn("Announcement push trigger failed:", pushError);
      status.textContent = "تم نشر الإعلان، لكن تعذر تشغيل إشعار الهاتف: " + pushError.message;
    }
    $("announcementTitle").value = "";
    $("announcementMessage").value = "";
    if (!status.textContent.includes("تم نشر الإعلان")) status.textContent = "تم نشر الإشعار وظهر في ملفات التلاميذ.";
    await loadAnnouncements();
  } catch (error) {
    console.error("Announcement publish error:", error);
    status.textContent = "تعذر النشر: " + error.message;
  } finally {
    button.disabled = false;
  }
};

async function loadActiveTest() {
  try {
    const metaSnap = await getDoc(doc(db, "settings", "exams"));
    const meta = metaSnap.exists() ? metaSnap.data() : {};
    const listedTests = Array.isArray(meta.tests) ? meta.tests : [];
    availableTests = listedTests
      .filter(item => item?.id)
      .map(item => ({ id: item.id, title: item.title || item.name || item.id }));
    if (!availableTests.some(item => item.id === "wazifa2")) {
      availableTests.unshift({ id: "wazifa2", title: "الوظيفة 2" });
    }
    if (meta.activeTestId && !availableTests.some(item => item.id === meta.activeTestId)) {
      availableTests.push({ id: meta.activeTestId, title: "الوظيفة الحالية" });
    }

    selectedTestId = meta.activeTestId || "wazifa2";
    renderTestFilters();

    // Results may have finished loading before the active test setting.
    if (submissions.length) renderClassRanking();
  } catch (error) {
    console.error("Active exam setting error:", error);
    // Keep the safe default test ID if settings cannot be read.
  }
}

$("exportExamPdfBtn").onclick = exportSelectedExamPdf;

function printableQuestionText(value) {
  // Keep line breaks and MathJax delimiters, but do not allow arbitrary HTML.
  return esc(value)
    .replace(/&lt;br\s*\/?&gt;/gi, "<br>")
    .replace(/\n/g, "<br>");
}

async function exportSelectedExamPdf() {
  const exportButton = $("exportExamPdfBtn");
  const originalLabel = exportButton?.textContent || "تحميل PDF";
  if (exportButton) {
    exportButton.disabled = true;
    exportButton.textContent = "جارٍ تجهيز ملف PDF...";
  }

  // Open the document synchronously from the click to avoid popup blockers.
  const pdfWindow = window.open("", "_blank");
  if (!pdfWindow) {
    if (exportButton) {
      exportButton.disabled = false;
      exportButton.textContent = originalLabel;
    }
    alert("يرجى السماح بفتح النوافذ المنبثقة لتنزيل ملف PDF.");
    return;
  }

  pdfWindow.document.write(`
    <!doctype html><html lang="ar" dir="rtl"><head>
      <meta charset="UTF-8">
      <meta name="viewport" content="width=device-width,initial-scale=1">
      <title>تحميل الاختبار PDF</title>
      <style>
        * { box-sizing:border-box; }
        body { margin:0; padding:18px; font-family:Arial,Tahoma,sans-serif; direction:rtl; color:#111; line-height:1.8; background:#fff; }
        #pdfContent { width:100%; max-width:800px; margin:0 auto; background:#fff; }
        h1 { text-align:center; font-size:21px; margin:0 0 5px; }
        .subtitle { text-align:center; margin:0 0 22px; color:#444; }
        .question { border:1px solid #999; border-radius:8px; padding:12px 15px; margin:0 0 13px; break-inside:avoid; page-break-inside:avoid; }
        .question-title { font-weight:bold; margin-bottom:7px; }
        .choice { margin:4px 0; padding-right:12px; }
        .geometry-image { display:block; max-width:100%; max-height:430px; object-fit:contain; margin:12px auto; }
        .question-text { white-space:normal; overflow-wrap:anywhere; }
        mjx-container { direction:ltr; unicode-bidi:isolate; }
        mjx-assistive-mml { display:none !important; visibility:hidden !important; }
        mjx-container[display="true"] { display:block; text-align:center; margin:8px 0; }
      </style>
    </head><body><div id="pdfContent"><p>جارٍ تحميل الاختبار...</p></div></body></html>
  `);
  pdfWindow.document.close();

  try {
    const examSnap = await getDoc(doc(db, "examTests", selectedTestId));
    if (!examSnap.exists()) throw new Error("الاختبار المحدد غير موجود.");
    const exam = examSnap.data();
    const mcq = Array.isArray(exam.mcq) ? exam.mcq : [];
    const imageQuestions = Array.isArray(exam.imageQuestions) ? exam.imageQuestions : [];

    const mcqHtml = mcq.map((question, index) => `
      <section class="question">
        <div class="question-title">السؤال ${index + 1}:</div>
        <div class="question-text">${printableQuestionText(question.q || "")}</div>
        <div class="choices">
          ${(Array.isArray(question.options) ? question.options : []).map((option, optionIndex) => `
            <div class="choice">${["أ","ب","ج","د"][optionIndex] || (optionIndex + 1)} ) ${printableQuestionText(option)}</div>
          `).join("")}
        </div>
      </section>
    `).join("");

    const imageHtml = imageQuestions.map((question, index) => {
      const image = question.imageUrl
        ? `<img class="geometry-image" src="${esc(new URL(question.imageUrl, location.href).href)}" alt="صورة السؤال">`
        : "";
      return `
        <section class="question">
          <div class="question-title">السؤال ${mcq.length + index + 1}:</div>
          <div class="question-text">${printableQuestionText(question.q || "")}</div>
          ${image}
        </section>
      `;
    }).join("");

    const contentElement = pdfWindow.document.getElementById("pdfContent");
    contentElement.innerHTML = `
      <h1>${esc(exam.title || "اختبار الرياضيات")}</h1>
      <p class="subtitle">الاسم واللقب: ........................................　 القسم: ................　 التاريخ: ................</p>
      ${mcqHtml}${imageHtml}
    `;

    // Wait for question images and mathematical notation before rendering the PDF.
    await Promise.all(Array.from(contentElement.querySelectorAll("img")).map(img => {
      if (img.complete) return Promise.resolve();
      return new Promise(resolve => {
        img.onload = resolve;
        img.onerror = resolve;
      });
    }));

    // Load MathJax explicitly and wait for it so formulas are rendered before PDF capture.
    pdfWindow.MathJax = {
      tex: { inlineMath: [["\\(","\\)"], ["\\[","\\]"]] },
      options: { skipHtmlTags: ["script", "noscript", "style", "textarea", "pre"] }
    };
    await new Promise(resolve => {
      const mathScript = pdfWindow.document.createElement("script");
      mathScript.src = "https://cdn.jsdelivr.net/npm/mathjax@3/es5/tex-mml-chtml.js";
      mathScript.onload = resolve;
      mathScript.onerror = resolve;
      pdfWindow.document.head.appendChild(mathScript);
    });
    if (pdfWindow.MathJax?.startup?.promise) {
      await pdfWindow.MathJax.startup.promise;
    }
    if (pdfWindow.MathJax?.typesetPromise) {
      await pdfWindow.MathJax.typesetPromise([contentElement]);
    }

    // Use html2canvas + jsPDF directly. This avoids html2pdf.js,
    // whose worker chain can fail with "undefined is not iterable".
    const loadPdfScript = (src, label) => new Promise((resolve, reject) => {
      const script = pdfWindow.document.createElement("script");
      script.src = src;
      script.onload = resolve;
      script.onerror = () => reject(new Error("تعذر تحميل " + label + ". تحقق من اتصال الإنترنت ثم أعد المحاولة."));
      pdfWindow.document.head.appendChild(script);
    });

    await loadPdfScript(
      "https://cdnjs.cloudflare.com/ajax/libs/html2canvas/1.4.1/html2canvas.min.js",
      "أداة تجهيز صفحات PDF"
    );
    await loadPdfScript(
      "https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js",
      "مكتبة حفظ PDF"
    );

    if (typeof pdfWindow.html2canvas !== "function" ||
        typeof pdfWindow.jspdf?.jsPDF !== "function") {
      throw new Error("لم يتم تحميل أدوات إنشاء PDF بشكل صحيح.");
    }

    // Render the exam as a canvas, then add page-sized slices to jsPDF.
    const canvas = await pdfWindow.html2canvas(contentElement, {
      scale: 1.5,
      useCORS: true,
      allowTaint: false,
      backgroundColor: "#ffffff",
      logging: false,
      windowWidth: Math.max(contentElement.scrollWidth, 800)
    });

    if (!canvas || !canvas.width || !canvas.height) {
      throw new Error("تعذر تحويل محتوى الاختبار إلى صفحات.");
    }

    const { jsPDF } = pdfWindow.jspdf;
    const pdf = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4", compress: true });
    const margin = 10;
    const pageWidth = 210 - margin * 2;
    const pageHeight = 297 - margin * 2;
    const naturalSliceHeight = Math.floor(canvas.width * pageHeight / pageWidth);
    const naturalPageCount = Math.ceil(canvas.height / naturalSliceHeight);
    // Keep normal-sized pages when the exam needs four pages or fewer.
    // If it would exceed four pages, compact the full exam proportionally
    // across exactly four A4 pages. This applies to every future PDF export.
    const compactToFourPages = naturalPageCount > 4;
    const pageCount = compactToFourPages ? 4 : naturalPageCount;
    const sliceHeight = compactToFourPages
      ? Math.ceil(canvas.height / 4)
      : naturalSliceHeight;

    for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
      const y = pageIndex * sliceHeight;
      const currentHeight = Math.min(sliceHeight, canvas.height - y);
      if (currentHeight <= 0) break;

      const pageCanvas = pdfWindow.document.createElement("canvas");
      pageCanvas.width = canvas.width;
      pageCanvas.height = currentHeight;
      const context = pageCanvas.getContext("2d");
      if (!context) throw new Error("تعذر تجهيز صفحة PDF.");
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
      context.drawImage(canvas, 0, y, canvas.width, currentHeight, 0, 0, canvas.width, currentHeight);

      if (pageIndex > 0) pdf.addPage();
      const imageData = pageCanvas.toDataURL("image/jpeg", 0.92);
      // Preserve the image proportions and fit each page slice inside A4.
      const fitScale = Math.min(pageWidth / canvas.width, pageHeight / currentHeight);
      const renderedWidth = canvas.width * fitScale;
      const renderedHeight = currentHeight * fitScale;
      const x = margin + (pageWidth - renderedWidth) / 2;
      const top = margin + (pageHeight - renderedHeight) / 2;
      pdf.addImage(imageData, "JPEG", x, top, renderedWidth, renderedHeight, undefined, "FAST");
    }

    const safeName = String(exam.title || "وظيفة").replace(/[\\/:*?"<>|]/g, "-").trim() || "وظيفة";
    pdf.save(safeName + ".pdf");

    notice("تم تنزيل ملف PDF بنجاح.");
    setTimeout(() => pdfWindow.close(), 1200);
  } catch (error) {
    console.error("Exam PDF export error:", error, error?.stack);
    try {
      pdfWindow.document.body.innerHTML = "<p dir='rtl'>تعذر إنشاء ملف PDF: " + esc(error?.message || String(error)) + "</p>";
    } catch (_) {}
    notice("تعذر إنشاء PDF الاختبار: " + error.message);
  } finally {
    if (exportButton) {
      exportButton.disabled = false;
      exportButton.textContent = originalLabel;
    }
  }
}

$("refreshBtn").onclick = loadResults;
$("refreshRevisionMarksBtn")?.addEventListener("click", loadRevisionSubmissions);

async function loadRevisionSubmissions() {
  const list = $("revisionMarksList");
  if (!list) return;
  list.innerHTML = '<p class="muted small">جارٍ تحميل مراجعات التلاميذ...</p>';
  try {
    const [revisionsSnap, submissionsSnap, legacySnap] = await Promise.all([
      getDocs(collection(db, "examRevisions")),
      getDocs(collection(db, "examRevisionSubmissions")),
      getDoc(doc(db, "settings", "examRevision"))
    ]);

    const publishedRevisions = revisionsSnap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .filter(revision => revision.published !== false);

    if (legacySnap.exists()) {
      const legacy = legacySnap.data();
      const legacyItems = Array.isArray(legacy.revisions)
        ? legacy.revisions
        : (Array.isArray(legacy.exercises) && legacy.exercises.length === 2
            ? [{ id: "revision-legacy", title: legacy.title, published: legacy.published, exercises: legacy.exercises }]
            : []);
      for (const item of legacyItems) {
        if (item?.id && item.published !== false && !publishedRevisions.some(revision => revision.id === item.id)) {
          publishedRevisions.push({ ...item, id: item.id, title: item.title || "مراجعة الاختبار", legacy: true });
        }
      }
    }

    const records = [];
    for (const submissionDoc of submissionsSnap.docs) {
      const item = submissionDoc.data();
      const answers = await Promise.all([1, 2].map(number =>
        getDoc(doc(db, "examRevisionSubmissions", submissionDoc.id, "answers", "exercise" + number))
      ));
      const answerData = answers.map(s => s.exists() ? s.data() : null);
      records.push({
        id: submissionDoc.id,
        ...item,
        answers: answerData
      });
    }

    const stamp = value => value?.toMillis?.() ?? (value?.seconds ? value.seconds * 1000 : Number(value) || 0);
    records.sort((a, b) =>
      stamp(b.updatedAt || b.answers.find(Boolean)?.submittedAt) -
      stamp(a.updatedAt || a.answers.find(Boolean)?.submittedAt)
    );

    if (!publishedRevisions.length) {
      list.innerHTML = '<p class="muted small">لا توجد مراجعات منشورة حالياً. انشر مراجعة من صفحة «إضافة مراجعة الاختبار» لتظهر هنا.</p>';
      return;
    }

    list.innerHTML = publishedRevisions.map((revision, index) => {
      const revisionRecords = records.filter(item => item.revisionId === revision.id);
      const panelId = "revision-grading-" + index;
      return `
        <section style="margin:10px 0;border:1px solid #cbd5e1;border-radius:10px;background:#fff;overflow:hidden;">
          <button type="button" data-revision-open="${esc(panelId)}"
            aria-expanded="false"
            style="display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;padding:14px 16px;border:0;border-radius:0;background:#f1f5f9;color:#173b67;text-align:right;font-weight:800;cursor:pointer;">
            <span>${esc(revision.title || "مراجعة الاختبار")}</span>
            <span style="white-space:nowrap;font-size:.9em;">${revisionRecords.length} حل مرسل　⌄</span>
          </button>
          <div id="${panelId}" hidden style="padding:12px;">
            ${revisionRecords.length ? `
              <div class="table-scroll">
                <table style="width:100%;min-width:760px;border-collapse:collapse;">
                  <thead><tr>
                    <th>اسم التلميذ</th>
                    <th>الصورة 1</th>
                    <th>علامة التمرين 1 /10</th>
                    <th>الصورة 2</th>
                    <th>علامة التمرين 2 /10</th>
                    <th>العلامة النهائية /20</th>
                  </tr></thead>
                  <tbody>
                    ${revisionRecords.map(item => {
                      const m1 = item.exercise1Mark ?? "";
                      const m2 = item.exercise2Mark ?? "";
                      const total = m1 !== "" && m2 !== "" &&
                        Number.isFinite(Number(m1)) && Number.isFinite(Number(m2))
                        ? Number(m1) + Number(m2) : null;
                      return `
                        <tr>
                          <td><strong>${esc(item.name || "تلميذ")}</strong><div class="muted small">${esc(item.studentClass || "")}</div></td>
                          <td><button type="button" class="secondary" data-revision-image="${esc(item.id)}" data-image-number="1" ${item.answers[0]?.imageData ? "" : "disabled"}>عرض الصورة 1</button></td>
                          <td><input type="number" min="0" max="10" step="0.5" inputmode="decimal"
                            data-revision-mark="1" data-submission-id="${esc(item.id)}"
                            value="${esc(m1)}" placeholder="0 - 10" style="width:90px;padding:7px;"></td>
                          <td><button type="button" class="secondary" data-revision-image="${esc(item.id)}" data-image-number="2" ${item.answers[1]?.imageData ? "" : "disabled"}>عرض الصورة 2</button></td>
                          <td><input type="number" min="0" max="10" step="0.5" inputmode="decimal"
                            data-revision-mark="2" data-submission-id="${esc(item.id)}"
                            value="${esc(m2)}" placeholder="0 - 10" style="width:90px;padding:7px;"></td>
                          <td><strong data-revision-total="${esc(item.id)}">${total === null ? "—" : total + " /20"}</strong></td>
                        </tr>`;
                    }).join("")}
                  </tbody>
                </table>
              </div>
            ` : '<p class="muted small">هذه المراجعة منشورة، ولم يرسل أي تلميذ حلّه بعد.</p>'}
          </div>
        </section>`;
    }).join("");

    list.querySelectorAll("[data-revision-open]").forEach(button => {
      button.addEventListener("click", () => {
        const panel = document.getElementById(button.dataset.revisionOpen);
        if (!panel) return;
        const opening = panel.hidden;
        panel.hidden = !opening;
        button.setAttribute("aria-expanded", String(opening));
        const indicator = button.querySelector("span:last-child");
        if (indicator) indicator.textContent = indicator.textContent.replace(/[⌄⌃]/g, "") + (opening ? "　⌃" : "　⌄");
      });
    });
  } catch (error) {
    console.error("Revision grading load error:", error);
    list.innerHTML = '<p class="muted small">تعذر تحميل مراجعات التلاميذ: ' + esc(error.message) + '</p>';
  }
}

$("revisionMarksList")?.addEventListener("input", event => {
  const input = event.target.closest("[data-revision-mark]");
  if (!input) return;
  const id = input.dataset.submissionId;
  const row = input.closest("tr");
  const values = [1, 2].map(number =>
    row.querySelector('[data-revision-mark="' + number + '"]')?.value ?? ""
  );
  const total = values.every(value => value !== "" &&
    Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 10)
    ? Number(values[0]) + Number(values[1]) : null;
  const output = row.querySelector("[data-revision-total]");
  if (output) output.textContent = total === null ? "—" : total + " /20";
  input.setCustomValidity(input.value === "" ||
    (Number.isFinite(Number(input.value)) && Number(input.value) >= 0 && Number(input.value) <= 10)
    ? "" : "أدخل علامة بين 0 و10");
});

$("revisionMarksList")?.addEventListener("change", async event => {
  const input = event.target.closest("[data-revision-mark]");
  if (!input) return;
  const id = input.dataset.submissionId;
  const number = Number(input.dataset.revisionMark);
  const value = input.value.trim();
  if (value !== "" && (!Number.isFinite(Number(value)) || Number(value) < 0 || Number(value) > 10)) {
    input.reportValidity();
    return;
  }
  const row = input.closest("tr");
  const otherValue = row.querySelector('[data-revision-mark="' + (number === 1 ? 2 : 1) + '"]')?.value ?? "";
  const mark1 = number === 1 ? value : otherValue;
  const mark2 = number === 2 ? value : otherValue;
  const bothValid = mark1 !== "" && mark2 !== "" &&
    Number.isFinite(Number(mark1)) && Number(mark1) >= 0 && Number(mark1) <= 10 &&
    Number.isFinite(Number(mark2)) && Number(mark2) >= 0 && Number(mark2) <= 10;
  const update = {
    exercise1Mark: mark1 === "" ? deleteField() : Number(mark1),
    exercise2Mark: mark2 === "" ? deleteField() : Number(mark2),
    revisionMark: bothValid ? Number(mark1) + Number(mark2) : deleteField(),
    gradedAt: serverTimestamp()
  };
  input.disabled = true;
  try {
    await updateDoc(doc(db, "examRevisionSubmissions", id), update);
    const output = row.querySelector("[data-revision-total]");
    if (output) output.textContent = bothValid ? (Number(mark1) + Number(mark2)) + " /20" : "—";
    notice("تم حفظ علامة التمرين " + number + " بنجاح.");
  } catch (error) {
    notice("تعذر حفظ العلامة: " + error.message);
  } finally {
    input.disabled = false;
  }
});

$("revisionMarksList")?.addEventListener("click", event => {
  const button = event.target.closest("[data-revision-image]");
  if (!button) return;
  const id = button.dataset.revisionImage;
  const number = Number(button.dataset.imageNumber);
  const panel = button.closest("section");
  const revisionButton = panel?.querySelector("[data-revision-open]");
  const revisionIndex = Number((revisionButton?.dataset.revisionOpen || "").split("-").pop());
  const revisionSections = [...$("revisionMarksList").querySelectorAll(":scope > section")];
  const revisionSection = revisionSections[revisionIndex];
  const revisionId = revisionSection?.querySelector("[data-revision-open]")?.dataset.revisionOpen;
  const revisionName = revisionSection?.querySelector("[data-revision-open] span")?.textContent || "مراجعة الاختبار";
  const row = button.closest("tr");
  const pupilName = row?.querySelector("td:first-child strong")?.textContent || "التلميذ";
  const image = button.dataset.imageData;
  const submissionId = id;
  const modalId = "revisionAnswerImageModal";
  document.getElementById(modalId)?.remove();
  const modal = document.createElement("div");
  modal.id = modalId;
  modal.style.cssText = "position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.78);display:flex;align-items:center;justify-content:center;padding:14px;direction:rtl;";
  const box = document.createElement("div");
  box.style.cssText = "width:min(100%,950px);max-height:94vh;overflow:auto;background:#fff;border-radius:12px;padding:14px;";
  const heading = document.createElement("div");
  heading.style.cssText = "display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:12px;";
  const title = document.createElement("strong");
  title.textContent = "حل " + pupilName + " — الصورة " + number;
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = "إغلاق ✕";
  close.onclick = () => modal.remove();
  const img = document.createElement("img");
  img.alt = "صورة حل التلميذ";
  img.style.cssText = "display:block;max-width:100%;max-height:78vh;object-fit:contain;margin:auto;";
  heading.append(title, close);
  box.append(heading, img);
  modal.append(box);
  modal.addEventListener("click", e => { if (e.target === modal) modal.remove(); });
  document.body.append(modal);
  // Fetch the selected answer directly so image data is not embedded in button markup.
  getDoc(doc(db, "examRevisionSubmissions", submissionId, "answers", "exercise" + number))
    .then(snap => {
      if (!modal.isConnected) return;
      if (snap.exists() && snap.data().imageData) img.src = snap.data().imageData;
      else img.alt = "لم يتم العثور على الصورة.";
    })
    .catch(error => {
      console.error("Revision image loading error:", error);
      if (modal.isConnected) title.textContent = "تعذر تحميل الصورة: " + error.message;
    });
});

$("refreshRevisionMarksBtn")?.addEventListener("click", loadRevisionSubmissions);

function createClassFilters() {
  if ($("classFilters")) return;

  const table = $("resultsBody").closest("table");

  table.insertAdjacentHTML("beforebegin", `
    <div id="testFilters" style="display:flex;flex-wrap:wrap;gap:8px;margin:15px 0 8px;"></div>
    <div id="classFilters"
      style="display:flex;flex-wrap:wrap;gap:8px;margin:15px 0;">
      ${classes.map(c => `
        <button type="button"
          class="secondary"
          data-class="${c}"
          style="padding:10px 16px;border-radius:8px;cursor:pointer;">
          ${c}
        </button>
      `).join("")}
    </div>

    <div style="margin-bottom:15px">
      <button type="button" id="printClassBtn">
        طباعة نتائج القسم
      </button>
    </div>
  `);

  document.querySelectorAll("[data-class]").forEach(button => {
    button.onclick = () => {
      selectedClass = button.dataset.class;
      renderClassRanking();
    };
  });

  $("printClassBtn").onclick = printClass;
  renderTestFilters();
}

function renderTestFilters() {
  const container = $("testFilters");
  if (!container) return;
  container.innerHTML = availableTests.map(test => `
    <button type="button" data-test-filter="${esc(test.id)}"
      style="padding:10px 16px;border-radius:8px;cursor:pointer;border:2px solid ${selectedTestId === test.id ? "#173b67" : "#cbd5e1"};background:${selectedTestId === test.id ? "#173b67" : "#fff"};color:${selectedTestId === test.id ? "#fff" : "#173b67"};font-weight:700;">
      ${esc(test.title)}
    </button>
  `).join("");
  container.querySelectorAll("[data-test-filter]").forEach(button => {
    button.onclick = () => {
      selectedTestId = button.dataset.testFilter;
      renderTestFilters();
      renderClassRanking();
    };
  });
}

async function loadResults() {
  const refreshButton = $("refreshBtn");
  if (refreshButton) {
    refreshButton.disabled = true;
    refreshButton.textContent = "جارٍ التحديث...";
  }
  $("resultsBody").innerHTML = '<tr><td colspan="7">جارٍ تحميل النتائج...</td></tr>';

  try {
    const snap = await getDocs(
      query(
        collection(db, "submissions"),
        orderBy("createdAt", "desc")
      )
    );

    submissions = snap.docs.map(d => {
      const data = d.data();
      return {
        id: d.id,
        ...data,
        // Legacy records without testId belong to Wazifa 2 only.
        testId: data.testId || "wazifa2",
        testName: data.testName || "وظيفة 2"
      };
    });

    // Do not recreate public ranking documents while merely loading results.
    // Rankings are created at student submission and updated only when the
    // teacher changes a handwritten mark. This keeps intentional deletions intact.

    createClassFilters();
    renderClassRanking();
    await loadRevisionSubmissions();

  } catch (error) {
    notice("تعذر تحميل النتائج: " + error.message);
    $("resultsBody").innerHTML = '<tr><td colspan="7">تعذر تحميل النتائج. حاول التحديث.</td></tr>';
  } finally {
    if (refreshButton) {
      refreshButton.disabled = false;
      refreshButton.textContent = "تحديث النتائج";
    }
  }
}

async function loadStudentPins() {
  const body = $("studentPinsBody");
  if (!body) return;
  body.innerHTML = '<tr><td colspan="5">جارٍ تحميل حسابات التلاميذ...</td></tr>';

  // Load the essential pupil profiles first. A failure in the optional
  // download-statistics collection must never hide names or PINs.
  try {
    const snap = await getDocs(collection(db, "studentProfiles"));
    const timestampValue = value => {
      if (!value) return 0;
      if (typeof value.toMillis === "function") return value.toMillis();
      if (typeof value.seconds === "number") return value.seconds * 1000;
      if (value instanceof Date) return value.getTime();
      if (typeof value === "number") return value;
      const parsed = Date.parse(value);
      return Number.isFinite(parsed) ? parsed : 0;
    };
    studentProfiles = snap.docs
      .map(d => ({ id: d.id, ...d.data() }))
      .sort((a, b) => timestampValue(b.createdAt) - timestampValue(a.createdAt));
    studentPinsLoaded = true;
  } catch (error) {
    studentPinsLoaded = false;
    console.error("Student profiles loading error:", error);
    body.innerHTML = '<tr><td colspan="5">تعذر تحميل أسماء التلاميذ والرموز: ' + esc(error.message || "تحقق من صلاحيات Firestore") + '</td></tr>';
    return;
  }

  // Award a star only when a pupil has opened every current photo in
  // at least one bank. Banks use the same title + trimester grouping as the gallery.
  studentBankDownloadCounts = {};
  try {
    const [downloadsSnap, bankPhotosSnap] = await Promise.all([
      getDocs(collection(db, "examBankDownloads")),
      getDocs(collection(db, "examBank"))
    ]);
    const bankKeyForPhoto = photo => {
      const title = String(photo.title || "فرض أو اختبار").trim().toLocaleLowerCase("ar");
      const source = String(photo.trimester || "") + "|" + title;
      let hash = 2166136261;
      for (let i = 0; i < source.length; i++) {
        hash ^= source.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }
      return String(photo.trimester || "term1") + "_" + (hash >>> 0).toString(36);
    };
    const bankPhotoIds = {};
    bankPhotosSnap.docs.forEach(photoDoc => {
      const key = bankKeyForPhoto(photoDoc.data());
      if (!bankPhotoIds[key]) bankPhotoIds[key] = new Set();
      bankPhotoIds[key].add(photoDoc.id);
    });
    const openedByPupil = {};
    downloadsSnap.docs.forEach(downloadDoc => {
      const record = downloadDoc.data();
      if (!record.studentUid || !record.bankKey || !record.photoId) return;
      const currentPhotos = bankPhotoIds[record.bankKey];
      if (!currentPhotos?.has(record.photoId)) return;
      if (!openedByPupil[record.studentUid]) openedByPupil[record.studentUid] = {};
      if (!openedByPupil[record.studentUid][record.bankKey]) {
        openedByPupil[record.studentUid][record.bankKey] = new Set();
      }
      openedByPupil[record.studentUid][record.bankKey].add(record.photoId);
    });
    Object.entries(openedByPupil).forEach(([uid, banks]) => {
      const completedBank = Object.entries(banks).some(([bankKey, openedIds]) =>
        bankPhotoIds[bankKey]?.size > 0 && openedIds.size >= bankPhotoIds[bankKey].size
      );
      if (completedBank) studentBankDownloadCounts[uid] = 1;
    });
  } catch (error) {
    console.warn("Exam-bank completion statistics unavailable; pupil accounts will still be shown:", error);
  }
  renderStudentPins();
}

function renderStudentPins() {
  const search = ($("studentPinSearch")?.value || "").trim().toLowerCase();
  const filtered = studentProfiles.filter(p =>
    String(p.name || "").toLowerCase().includes(search) ||
    String(p.studentClass || "").toLowerCase().includes(search) ||
    String(p.studentClass || "").replace("Class ", "1م").includes(search)
  );
  $("studentPinsBody").innerHTML = filtered.length
    ? filtered.map(p => `
        <tr>
          <td>${esc(p.name || "—")}${studentBankDownloadCounts[p.id] > 0 ? '<strong title="فتح جميع صور بنك الفروض" style="color:#2563eb;margin-inline-start:5px;">*</strong>' : ""}</td>
          <td>${esc(String(p.studentClass || "").replace("Class ", "1م"))}</td>
          <td><strong style="direction:ltr;display:inline-block;">${p.pin ? esc(p.pin) : "غير متوفر — حساب قديم"}</strong></td>
          <td><button type="button" class="danger account-delete-btn" data-delete-student="${esc(p.id)}" title="حذف الحساب" aria-label="حذف حساب ${esc(p.name || "التلميذ")}">🗑️</button></td>
        </tr>
      `).join("")
    : '<tr><td colspan="5">لا توجد نتائج مطابقة.</td></tr>';
  $("studentPinsBody").querySelectorAll("[data-delete-student]").forEach(button => {
    button.addEventListener("click", () => deleteStudentAccount(button.dataset.deleteStudent, button));
  });
}

async function deleteStudentAccount(uid, button) {
  const pupil = studentProfiles.find(p => p.id === uid);
  if (!pupil) return;

  const label = pupil.name || "هذا التلميذ";
  const confirmed = confirm(
    "طلب حذف حساب التلميذ نهائياً؟\\n\\n" +
    "الاسم: " + label + "\\n" +
    "القسم: " + String(pupil.studentClass || "").replace("Class ", "1م") + "\\n\\n" +
    "سيتم حذف حساب تسجيل الدخول وملفه ومشاركاته وصور الحلول وترتيبه ورموز إشعاراته.\\n" +
    "يُنفّذ الحذف تلقائياً عبر خادم GitHub الآمن خلال دقائق قليلة.\\n" +
    "لا يمكن التراجع عن هذه العملية.\\n\\nهل تريد المتابعة؟"
  );
  if (!confirmed) return;

  button.disabled = true;
  button.textContent = "…";
  try {
    const requestRef = doc(db, "accountDeletionRequests", uid);
    const existing = await getDoc(requestRef);
    if (existing.exists() && ["pending", "processing"].includes(existing.data().status)) {
      notice("طلب حذف هذا الحساب قيد التنفيذ بالفعل.");
      return;
    }

    await setDoc(requestRef, {
      uid,
      status: "pending",
      requestedBy: auth.currentUser.uid,
      createdAt: serverTimestamp()
    });

    notice("تم إرسال طلب الحذف الآمن. سيُحذف الحساب وبياناته تلقائياً خلال دقائق.");
    // Check periodically for the server-side worker to finish the request.
    const checkCompletion = async () => {
      try {
        const statusSnap = await getDoc(requestRef);
        const status = statusSnap.exists() ? statusSnap.data().status : "";
        if (status === "completed") {
          studentProfiles = studentProfiles.filter(p => p.id !== uid);
          submissions = submissions.filter(s => s.studentUid !== uid);
          renderStudentPins();
          renderClassRanking();
          notice("تم حذف حساب التلميذ نهائياً من Firebase Authentication وFirestore.");
          return;
        }
        if (status === "failed") {
          notice("تعذر حذف الحساب آلياً: " + (statusSnap.data().error || "راجع سجلات GitHub Actions."));
          button.disabled = false;
          button.textContent = "🗑️";
          return;
        }
        window.setTimeout(checkCompletion, 10000);
      } catch (error) {
        console.warn("Account deletion status check:", error);
        window.setTimeout(checkCompletion, 15000);
      }
    };
    window.setTimeout(checkCompletion, 10000);
  } catch (error) {
    console.error("Secure deletion request error:", error);
    notice("تعذر إرسال طلب الحذف: " + (error.message || "خطأ غير معروف"));
    button.disabled = false;
    button.textContent = "🗑️";
  }
}

$("studentPinSearch").addEventListener("input", renderStudentPins);
$("refreshStudentPinsBtn").onclick = loadStudentPins;

// Keep the completion star in sync when a bank photo is added/deleted or
// when a pupil opens a photo. Deleted banks no longer have current photos,
// so their old view markers cannot keep the star visible.
let bankStarRefreshTimer = null;
const refreshBankCompletionStars = () => {
  if (!studentPinsLoaded || !$("studentPinsPanel")?.open) return;
  if (bankStarRefreshTimer) clearTimeout(bankStarRefreshTimer);
  bankStarRefreshTimer = window.setTimeout(() => {
    bankStarRefreshTimer = null;
    loadStudentPins();
  }, 350);
};
onSnapshot(collection(db, "examBank"), refreshBankCompletionStars, error => {
  console.warn("Exam-bank star refresh listener:", error);
});
onSnapshot(collection(db, "examBankDownloads"), refreshBankCompletionStars, error => {
  console.warn("Exam-bank download star refresh listener:", error);
});

function renderClassRanking() {
  const classResults = getRankedResults(
    submissions.filter(s => s.studentClass === selectedClass && (s.testId||"wazifa2")===selectedTestId)
  );

  document.querySelectorAll("[data-class]").forEach(button => {
    const active = button.dataset.class === selectedClass;
    button.style.background = active ? "#173b67" : "";
    button.style.color = active ? "#ffffff" : "";
  });

  if ($("printClassBtn")) {
    $("printClassBtn").textContent = `🖨 طباعة نتائج ${selectedClass}`;
  }
  const countAll = $("countAll");
  if (countAll) countAll.textContent = classResults.length;

  const avgScore = $("avgScore");
  if (avgScore) {
    avgScore.textContent = classResults.length
      ? (
          classResults.reduce((sum, s) => sum + getRankingScore(s), 0) /
          classResults.length
        ).toFixed(2)
      : "—";
  }

  const topScore = $("topScore");
  if (topScore) {
    topScore.textContent = classResults.length
      ? `${getRankingScore(classResults[0]).toFixed(2)} / 20`
      : "—";
  }

  $("resultsBody").innerHTML = classResults.length
    ? classResults.map(s => {
        const manual = s.handwrittenMark ?? "";

        const final = manual === ""
          ? "—"
          : getRankingScore(s).toFixed(2);

        return `
          <tr>
            <td class="rank">${s.rank} ${s.handwrittenMark == null ? "" : getAwardBadge(s.rank)}</td>
            <td>${esc(s.name)}</td>
            <td><b>${s.score ?? "—"}</b></td>

            <td>
              <input
                type="number"
                min="0"
                max="4"
                step="0.25"
                value="${manual}"
                placeholder="0 - 4"
                data-mark="${esc(s.id)}"
                style="width:85px;padding:7px"
              >
            </td>

            <td>
              <b data-final="${esc(s.id)}">${final}</b>
            </td>

            <td>
              ${s.createdAt?.toDate
                ? s.createdAt.toDate().toLocaleString("ar-DZ")
                : "—"}
            </td>

            <td>
              <button
                class="secondary detail-btn"
                data-detail="${esc(s.id)}">
                عرض الصور
              </button>
            </td>
          </tr>
        `;
      }).join("")
    : `
        <tr>
          <td colspan="7">
            لا توجد نتائج في ${selectedClass} بعد.
          </td>
        </tr>
      `;

  document.querySelectorAll("[data-mark]").forEach(input => {
    input.addEventListener("input", () => {
      const id = input.dataset.mark;
      const value = input.value.trim();

      const student = submissions.find(s => s.id === id);
      const finalCell = document.querySelector(`[data-final="${id}"]`);

      if (!finalCell) return;

      if (value === "") {
        finalCell.textContent = "—";
        input.setCustomValidity("");
        return;
      }

      const n = Number(value);

      if (!Number.isFinite(n) || n < 0 || n > 4) {
        input.setCustomValidity("أدخل علامة بين 0 و4");
        return;
      }

      input.setCustomValidity("");

      finalCell.textContent =
        (Number(student?.score || 0) + n).toFixed(2);
    });

    input.addEventListener("change", async () => {
      const id = input.dataset.mark;
      const value = input.value.trim();
      const student = submissions.find(s => s.id === id);

      if (!student) return;

      if (value === "") {
        try {
          input.disabled = true;

          await updateDoc(doc(db, "submissions", id), {
            handwrittenMark: deleteField()
          });

          delete student.handwrittenMark;

          // Also remove the handwritten mark from the public ranking.
          await setDoc(doc(db, "publicRankings", id), {
            name: student.name,
            studentClass: student.studentClass,
            score: student.score,
            handwrittenMark: deleteField()
          }, { merge: true });

          notice("تم حذف علامة الحلول الكتابية.");

          // Recalculate ranking after deleting the mark.
          renderClassRanking();

        } catch (error) {
          notice("تعذر حذف العلامة: " + error.message);
        } finally {
          input.disabled = false;
        }

        return;
      }

      const n = Number(value);

      if (!Number.isFinite(n) || n < 0 || n > 4) {
        input.setCustomValidity("أدخل علامة بين 0 و4");
        input.reportValidity();
        return;
      }

      input.setCustomValidity("");

      try {
        input.disabled = true;

        await updateDoc(doc(db, "submissions", id), {
          handwrittenMark: n
        });

        student.handwrittenMark = n;

        // Also publish the handwritten mark to the public ranking.
        await setDoc(doc(db, "publicRankings", id), {
          name: student.name,
          studentClass: student.studentClass,
          score: student.score,
          handwrittenMark: n
        }, { merge: true });

        notice("تم حفظ علامة الحلول الكتابية وتحديث الترتيب.");

        // Recalculate ranking immediately after saving the mark.
        renderClassRanking();

      } catch (error) {
        notice("تعذر حفظ العلامة: " + error.message);
      } finally {
        input.disabled = false;
      }
    });
  });

  document.querySelectorAll("[data-detail]").forEach(button => {
    button.onclick = () => showDetails(button.dataset.detail);
  });
}

function printClass() {
  // Printed results use the same final-mark ranking as the dashboard.
  const classResults = getRankedResults(
    submissions.filter(s => s.studentClass === selectedClass && (s.testId||"wazifa2")===selectedTestId)
  );

  const rows = classResults.map(s => {
    const manual = s.handwrittenMark ?? "";

    const final = manual === ""
      ? "—"
      : getRankingScore(s).toFixed(2);

    return `
      <tr>
        <td>${s.rank}</td>
        <td>${esc(s.name)}</td>
        <td>${s.score ?? "—"}</td>
        <td>${manual === "" ? "—" : manual}</td>
        <td>${final}</td>
      </tr>
    `;
  }).join("");

  const w = window.open("", "_blank");

  if (!w) {
    alert("اسمح بفتح النوافذ المنبثقة للطباعة.");
    return;
  }

  w.document.write(`
    <!DOCTYPE html>
    <html lang="ar" dir="rtl">
    <head>
      <meta charset="UTF-8">
      <title>نتائج ${selectedClass}</title>
      <style>
        body {
          font-family: Arial, sans-serif;
          direction: rtl;
          padding: 25px;
        }
        h2, p { text-align: center; }
        table {
          width: 100%;
          border-collapse: collapse;
          margin-top: 20px;
        }
        th, td {
          border: 1px solid #555;
          padding: 10px;
          text-align: center;
        }
        th { background: #eee; }
        @media print {
          body { padding: 0; }
        }
      </style>
    </head>
    <body>
      <h2>اختبار الرياضيات</h2>
      <h3 style="text-align:center">${selectedClass}</h3>
      <p>عدد التلاميذ: ${classResults.length}</p>

      <table>
        <thead>
          <tr>
            <th>الترتيب</th>
            <th>اسم التلميذ</th>
            <th>الاختيار المتعدد / 16</th>
            <th>الحلول الكتابية / 4</th>
            <th>العلامة النهائية / 20</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>

      <script>
        window.onload = () => window.print();
      <\/script>
    </body>
    </html>
  `);

  w.document.close();
}

async function showDetails(id) {
  document.getElementById("photoViewerModal")?.remove();

  const student = submissions.find(s => s.id === id);
  if (!student) return;

  const modal = document.createElement("div");
  modal.id = "photoViewerModal";

  modal.style.cssText = `
    position: fixed;
    inset: 0;
    z-index: 99999;
    background: rgba(0,0,0,0.75);
    display: flex;
    align-items: center;
    justify-content: center;
    padding: 15px;
    direction: rtl;
  `;

  const panel = document.createElement("div");
  panel.style.cssText = `
    background: white;
    color: #222;
    width: 100%;
    max-width: 850px;
    max-height: 90vh;
    overflow-y: auto;
    border-radius: 12px;
    padding: 20px;
  `;

  const header = document.createElement("div");
  header.style.cssText = `
    display: flex;
    justify-content: space-between;
    align-items: center;
    gap: 10px;
    margin-bottom: 15px;
  `;

  const title = document.createElement("h2");
  title.textContent = `حل التلميذ: ${student.name || ""}`;
  title.style.margin = "0";

  const closeBtn = document.createElement("button");
  closeBtn.textContent = "✕ إغلاق";
  closeBtn.style.cssText = `
    background: #b42318;
    color: white;
    border: none;
    border-radius: 7px;
    padding: 10px 16px;
    cursor: pointer;
    font-size: 15px;
  `;

  function closeViewer() {
    modal.remove();
    document.removeEventListener("keydown", handleEscape);
  }

  function handleEscape(event) {
    if (event.key === "Escape") closeViewer();
  }

  closeBtn.addEventListener("click", closeViewer);
  modal.addEventListener("click", event => {
    if (event.target === modal) closeViewer();
  });
  document.addEventListener("keydown", handleEscape);

  header.append(title, closeBtn);

  const info = document.createElement("p");
  info.textContent =
    `القسم: ${student.studentClass || ""} — العلامة الأولية: ${student.score ?? 0}/16`;

  const content = document.createElement("div");
  content.textContent = "جارٍ تحميل صورة الحل...";

  panel.append(header, info, content);
  modal.appendChild(panel);
  document.body.appendChild(modal);

  try {
    const imagesSnapshot = await getDocs(
      collection(db, "submissions", id, "images")
    );

    content.innerHTML = "";

    if (imagesSnapshot.empty) {
      content.textContent = "لم يتم العثور على صورة الحل.";
      return;
    }

    imagesSnapshot.forEach(imageDoc => {
      const image = imageDoc.data();

      const imageTitle = document.createElement("h3");
      imageTitle.textContent = "السؤال 17 — الحل الكامل";

      const img = document.createElement("img");
      img.src = image.imageData;
      img.alt = "صورة حل التلميذ";
      img.style.cssText = `
        display: block;
        max-width: 100%;
        height: auto;
        margin: 10px auto 25px;
        border: 1px solid #ddd;
        border-radius: 8px;
      `;

      content.append(imageTitle, img);
    });
  } catch (error) {
    console.error(error);
    content.textContent = "حدث خطأ أثناء تحميل الصورة. حاول مجدداً.";
  }
}


const enableTeacherPushBtn = $("enableTeacherPushBtn");
if (enableTeacherPushBtn) {
  const teacherPushStatus = $("teacherPushStatus");

  const registerTeacherPush = async (silent = false) => {
    enableTeacherPushBtn.disabled = true;
    if (!silent) teacherPushStatus.textContent = "جارٍ طلب الإذن وتسجيل جهاز الأستاذ...";
    try {
      const { enableKadriNotifications } = await import("./push-client.js");
      await enableKadriNotifications("teacher");
      teacherPushStatus.textContent = "✓ الإشعارات مفعّلة ومسجّلة لحساب الأستاذ على هذا الجهاز.";
      teacherPushStatus.style.color = "#15803d";
      enableTeacherPushBtn.textContent = "الإشعارات مفعّلة";
      enableTeacherPushBtn.disabled = true;
    } catch (error) {
      console.error("Teacher push setup error:", error);
      teacherPushStatus.textContent = error.message || "تعذر تفعيل الإشعارات. حاول مجدداً.";
      teacherPushStatus.style.color = "#b91c1c";
      enableTeacherPushBtn.textContent = "تفعيل الإشعارات مجدداً";
      enableTeacherPushBtn.disabled = false;
    }
  };

  enableTeacherPushBtn.onclick = () => registerTeacherPush(false);

  // If permission was granted earlier, register the teacher token again
  // and show the active state instead of asking for activation repeatedly.
  (async () => {
    try {
      const { hasKadriNotificationPermission } = await import("./push-client.js");
      if (await hasKadriNotificationPermission()) {
        await registerTeacherPush(true);
      } else {
        teacherPushStatus.textContent = "الإشعارات غير مفعّلة على هذا الجهاز.";
        teacherPushStatus.style.color = "#64748b";
        enableTeacherPushBtn.textContent = "تفعيل إشعارات الأستاذ";
        enableTeacherPushBtn.disabled = false;
      }
    } catch (error) {
      console.warn("Could not check teacher notification permission:", error);
      teacherPushStatus.textContent = "تعذر التحقق من حالة الإشعارات. يمكنك محاولة تفعيلها.";
      enableTeacherPushBtn.disabled = false;
    }
  })();
}
